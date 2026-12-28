import fs from "node:fs";
import path from "node:path";
import { getMuseHomeDir } from "@muse-work/provider";
import type { WsBroadcastEvent } from "../wsHub.js";
import { closeAgentLogger } from "../../utils/logger.js";
import { mapSdkMessages } from "../../utils/messageMapper.js";
import { enrichFileHistory, revertSnapshots } from "../../utils/fileHistoryDiff.js";
import {
  pageTranscript,
  TRANSCRIPT_INITIAL_LIMIT,
  type PageMessage,
} from "../../utils/transcriptPage.js";
import { pruneMissingImageRefs } from "../../utils/pruneMissingImages.js";
import {
  isRewindTargetMessage,
  toSerializableSlashCommand,
  toSerializableSkill,
  toSerializableWorkflowRuns,
  userMessageText,
} from "./serialization.js";
import { publishCompaction, wrapSystemInject } from "./ctx.js";
import type {
  OutboundImage,
  RunnerContext,
  SessionImage,
  SessionRunner,
} from "./ctx.js";

/** Task file name order matches TaskManager.listTasks(): numeric id first. */
function byTaskId(a: unknown, b: unknown): number {
  const idOf = (task: unknown) =>
    task && typeof task === "object" && "id" in task
      ? String((task as { id?: unknown }).id ?? "")
      : "";
  const an = parseInt(idOf(a), 10);
  const bn = parseInt(idOf(b), 10);
  if (!Number.isNaN(an) && !Number.isNaN(bn)) return an - bn;
  return idOf(a).localeCompare(idOf(b));
}

/**
 * Tasks live in `~/.muse-work/tasks/<sdk session id>/<id>.json` and outlive
 * the live agent runtime. The sender's task list must keep showing them once
 * the turn is over / the session is idle, so fall back to those files when the
 * in-memory `latestTasks` snapshot is gone (process restart, idle dispose).
 */
async function readPersistedTasks(
  home: string,
  diskIds: Array<string | undefined>,
): Promise<unknown[]> {
  for (const id of new Set(diskIds)) {
    if (!id) continue;
    const dir = path.join(getMuseHomeDir(home), "tasks", id);
    let files: string[];
    try {
      files = await fs.promises.readdir(dir);
    } catch {
      continue;
    }
    const taskFiles = files.filter((file) => file.endsWith(".json"));
    if (taskFiles.length === 0) continue;
    const tasks: unknown[] = [];
    for (const file of taskFiles) {
      try {
        tasks.push(
          JSON.parse(await fs.promises.readFile(path.join(dir, file), "utf8")),
        );
      } catch {
        // A half-written / corrupt task file must not hide the rest.
      }
    }
    if (tasks.length > 0) return tasks.sort(byTaskId);
  }
  return [];
}

function toSdkImages(images?: OutboundImage[]): SessionImage[] | undefined {
  if (!images || images.length === 0) return undefined;
  return images.map((img) => ({
    path: img.data,
    mimeType: img.mediaType || "image/png",
  }));
}

/**
 * Public SessionRunner methods (HTTP/WS-facing actions). Depends only on
 * agent (via ctx.agent) + core (via ctx.core) + ctx + serialization.
 */
export function createActions(ctx: RunnerContext): SessionRunner {
  const {
    store,
    hub,
    home,
    agents,
    agentLastUsed,
    agentIdentities,
    sessionPolicies,
    pending,
    disposed,
    turnEnded,
    turnHadOutput,
    aborting,
    agentLoading,
    loadingSeen,
    agentToolBinds,
    pendingAgentToolIds,
    unboundSubagentIds,
    knownAgentToolIds,
    latestTasks,
    latestBackgroundTasks,
    latestWorkflowRuns,
    latestMcp,
    latestTokens,
    titleGenerating,
  } = ctx;
  const core = ctx.core;
/** Hard cap on a transcript read: past it, only the tail is read and paging stops. */
const TRANSCRIPT_BYTES_MAX = 50 * 1024 * 1024;
  const agent = ctx.agent;

  function toPageMessages(messages: unknown[]): PageMessage[] {
    return (messages as PageMessage[]).filter(
      (message) => Boolean(message) && typeof message.id === "string",
    );
  }

  async function readDiskMessages(sessionId: string): Promise<PageMessage[]> {
    const session = store.get(sessionId);
    if (!session) return [];
    // SDK persists under museSessionId, not the server store's session id.
    const diskId = session.museSessionId ?? sessionId;
    const data = await agent.loadMainSessionFromDisk(diskId, session.workdir);
    return toPageMessages(data?.messages ?? []);
  }

  /**
   * Older-page read with a hard size cap: past 50 MiB the loader reads only the
   * tail and reports `truncated`, so paging stops instead of re-parsing the
   * whole file on every scroll-up.
   */
  async function readDiskMessagesForPage(
    sessionId: string,
  ): Promise<{ messages: PageMessage[]; truncated: boolean }> {
    const session = store.get(sessionId);
    if (!session) return { messages: [], truncated: false };
    const diskId = session.museSessionId ?? sessionId;
    const data = await agent.loadMainSessionFromDisk(diskId, session.workdir, {
      maxBytes: TRANSCRIPT_BYTES_MAX,
    });
    return {
      messages: toPageMessages(data?.messages ?? []),
      truncated: Boolean(data?.truncated),
    };
  }

  /** Newest messages only, read from the file tail (first page of the UI). */
  async function readRecentDiskMessages(
    sessionId: string,
    tail: number,
  ): Promise<{ messages: PageMessage[]; hasOlder: boolean }> {
    const session = store.get(sessionId);
    if (!session) return { messages: [], hasOlder: false };
    const diskId = session.museSessionId ?? sessionId;
    const data = await agent.loadMainSessionFromDisk(diskId, session.workdir, {
      tail,
    });
    return {
      messages: toPageMessages(data?.messages ?? []),
      hasOlder: Boolean(data?.hasOlder),
    };
  }

  /** Disk transcript when it exists; otherwise the live folded context (unsaved session). */
  async function transcriptForLookup(sessionId: string): Promise<PageMessage[]> {
    const disk = await readDiskMessages(sessionId);
    if (disk.length > 0) return disk;
    return (agents.get(sessionId)?.getMessages?.() ?? []) as PageMessage[];
  }

  async function loadPage(
    sessionId: string,
    opts?: { before?: string; limit?: number },
    read?: { tail?: boolean },
  ): Promise<{ messages: unknown[]; hasMore: boolean; truncated?: boolean }> {
    const session = store.get(sessionId);
    if (!session) {
      throw Object.assign(new Error(`session not found: ${sessionId}`), {
        statusCode: 404,
      });
    }
    // Older pages need the whole history to find the cursor. The first page
    // only needs a tail window: parsing a 100MB+ append-only transcript to
    // show its last 80 messages is what made session switches stall.
    const tail =
      read?.tail && !opts?.before
        ? Math.max(TRANSCRIPT_INITIAL_LIMIT, opts?.limit ?? 0) + 40
        : 0;
    let disk: PageMessage[];
    let hasOlder = false;
    let truncated = false;
    if (tail > 0) {
      const recent = await readRecentDiskMessages(sessionId, tail);
      disk = recent.messages;
      hasOlder = recent.hasOlder;
    } else {
      const capped = await readDiskMessagesForPage(sessionId);
      disk = capped.messages;
      truncated = capped.truncated;
    }
    const existing = agents.get(sessionId);
    if (existing) core.touchAgent(sessionId);
    const live = (existing?.getMessages?.() ?? []) as PageMessage[];
    const page = pageTranscript(
      disk,
      live,
      hasOlder ? { ...opts, hasOlder } : opts,
    );
    const nested = await agent.attachNestedMessages(
      sessionId,
      session.workdir,
      mapSdkMessages(page.messages),
    );
    return {
      messages: pruneMissingImageRefs(
        enrichFileHistory(nested, session.workdir, sessionId),
      ),
      // A truncated page is the floor: saying "more" would invite another read
      // of the same oversized file.
      hasMore: truncated ? false : page.hasMore,
      ...(truncated ? { truncated: true } : {}),
    };
  }

  function pushTranscript(
    sessionId: string,
    page: { messages: unknown[]; hasMore: boolean },
  ): void {
    hub.broadcast(sessionId, {
      type: "messages:replace",
      messages: pruneMissingImageRefs(page.messages),
      hasMore: page.hasMore,
    });
  }

  return {
    setOnTurnSettled(cb: (sessionId: string, result: { ok: boolean; error?: string }) => void) {
      ctx.onTurnSettled = cb;
    },

    setOnPermissionRequest(cb) {
      ctx.onPermissionRequest = cb;
    },

    isCompacting(sessionId) {
      return ctx.compacting.has(sessionId);
    },

    setOnCompactionChange(cb) {
      ctx.onCompactionChange = cb;
    },

    async appendSystemNote(sessionId, content) {
      const session = store.get(sessionId);
      if (!session) {
        throw Object.assign(new Error(`session not found: ${sessionId}`), {
          statusCode: 404,
        });
      }
      const existing = await agent.ensureAgent(sessionId);
      if (!existing.appendSystemNote) {
        throw Object.assign(new Error("appendSystemNote unavailable"), {
          statusCode: 501,
        });
      }
      await existing.appendSystemNote(wrapSystemInject(content));
    },

    async sendMessage(sessionId, content, images, source) {
      const session = store.get(sessionId);
      if (!session) {
        throw Object.assign(new Error(`session not found: ${sessionId}`), {
          statusCode: 404,
        });
      }

      const sdkImages = toSdkImages(images);
      if (!content.trim() && !sdkImages?.length) {
        throw Object.assign(new Error("content or images is required"), {
          statusCode: 400,
        });
      }

      // Fire-and-forget so HTTP can return { accepted: true } promptly.
      // If a turn is already in flight, the SDK enqueues the message internally
      // and dispatches it once loading drops (its own serialized queue).
      void agent.runTurn(sessionId, content, sdkImages, source);

      return { accepted: true };
    },

    async askBtw(sessionId, question, abortSignal) {
      const session = store.get(sessionId);
      if (!session) {
        throw Object.assign(new Error(`session not found: ${sessionId}`), {
          statusCode: 404,
        });
      }
      const existing = await agent.ensureAgent(sessionId);
      if (!existing.askBtw) {
        throw new Error("askBtw unavailable for this session");
      }
      return existing.askBtw(question, abortSignal);
    },

    async abortMessage(sessionId) {
      const session = store.get(sessionId);
      if (!session) {
        throw Object.assign(new Error(`session not found: ${sessionId}`), {
          statusCode: 404,
        });
      }

      core.interruptTurn(sessionId, { denyMessage: "Aborted by user" });

      return { ok: true };
    },

    async deleteQueuedMessageById(sessionId, messageId) {
      const session = store.get(sessionId);
      if (!session) {
        throw Object.assign(new Error(`session not found: ${sessionId}`), {
          statusCode: 404,
        });
      }
      const existing = agents.get(sessionId);
      if (!existing?.removeQueuedMessageById) {
        return { ok: false };
      }
      const removed = existing.removeQueuedMessageById(messageId);
      return { ok: removed };
    },

    async updateQueuedMessage(sessionId, messageId, patch) {
      const session = store.get(sessionId);
      if (!session) {
        throw Object.assign(new Error(`session not found: ${sessionId}`), {
          statusCode: 404,
        });
      }
      const existing = agents.get(sessionId);
      if (!existing?.updateQueuedMessageById) {
        return { ok: false };
      }
      const sdkPatch: { content?: string; images?: SessionImage[] } = {};
      if (typeof patch.content === "string") {
        sdkPatch.content = patch.content;
      }
      const sdkImages = toSdkImages(patch.images);
      if (sdkImages) {
        sdkPatch.images = sdkImages;
      }
      const updated = existing.updateQueuedMessageById(messageId, sdkPatch);
      return { ok: updated };
    },

    async getRuntimeState(sessionId) {
      const session = store.get(sessionId);
      if (!session) {
        throw Object.assign(new Error(`session not found: ${sessionId}`), {
          statusCode: 404,
        });
      }
      const existing = agents.get(sessionId);
      return {
        loading: existing?.isLoading?.() ?? agentLoading.get(sessionId) ?? false,
        queuedMessages: existing?.queuedMessages?.() ?? [],
      };
    },

    isPermissionPending(sessionId, permissionId) {
      return pending.get(permissionId)?.sessionId === sessionId;
    },

    async respondPermission(sessionId, permissionId, decision) {
      const entry = pending.get(permissionId);
      if (!entry || entry.sessionId !== sessionId) {
        throw Object.assign(new Error(`permission not found: ${permissionId}`), {
          statusCode: 404,
        });
      }
      pending.delete(permissionId);
      const behavior =
        decision.behavior === "deny" || decision.behavior === "allow"
          ? decision.behavior
          : "deny";
      entry.resolve({
        behavior,
        message:
          decision.message ??
          (behavior === "deny" ? "Denied by user" : undefined),
        newPermissionMode: decision.newPermissionMode,
        newPermissionRule: decision.newPermissionRule,
      });
      hub.broadcast(sessionId, { type: "permission:resolved", permissionId });
      return { ok: true };
    },

    async disposeSession(sessionId) {
      disposed.add(sessionId);
      turnEnded.delete(sessionId);
      turnHadOutput.delete(sessionId);
      aborting.delete(sessionId);
      agentLoading.delete(sessionId);
      loadingSeen.delete(sessionId);
      titleGenerating.delete(sessionId);
      closeAgentLogger(sessionId);
      agentToolBinds.delete(sessionId);
      pendingAgentToolIds.delete(sessionId);
      unboundSubagentIds.delete(sessionId);
      knownAgentToolIds.delete(sessionId);
      latestTasks.delete(sessionId);
      latestBackgroundTasks.delete(sessionId);
      latestWorkflowRuns.delete(sessionId);
      latestMcp.delete(sessionId);
      latestTokens.delete(sessionId);
      for (const [id, entry] of pending) {
        if (entry.sessionId === sessionId) {
          pending.delete(id);
          entry.resolve({
            behavior: "deny",
            message: "Session disposed",
          });
        }
      }
      const existing = agents.get(sessionId);
      agents.delete(sessionId);
      agentLastUsed.delete(sessionId);
      agentIdentities.delete(sessionId);
      sessionPolicies.delete(sessionId);
      if (existing) {
        await existing.dispose();
      }
      store.delete(sessionId);
    },

    /** 释放会话的 live agent（不动会话记录/消息）。agent 变更（如 agentName）后调用，下次 ensureAgent 重建。 */
    async reloadMemoryRules(sessionId) {
      const existing = agents.get(sessionId);
      if (!existing?.reloadMemoryRules) return false;
      try {
        await existing.reloadMemoryRules();
        return true;
      } catch {
        return false;
      }
    },

    async disposeAgent(sessionId) {
      const existing = agents.get(sessionId);
      agents.delete(sessionId);
      agentLastUsed.delete(sessionId);
      agentIdentities.delete(sessionId);
      if (existing) {
        await existing.dispose();
      }
      return { ok: true as const };
    },

    setSessionPolicy(sessionId, policy) {
      sessionPolicies.set(sessionId, policy);
      // The policy is part of the agent identity; drop the cached fingerprint
      // so the next ensureAgent rebuilds with the new prompt/tool set.
      agentIdentities.delete(sessionId);
    },

    async getMessages(sessionId) {
      const page = await loadPage(sessionId);
      return page.messages;
    },

    async getMessagePage(sessionId, opts) {
      return loadPage(sessionId, opts, { tail: !opts?.before });
    },

    async compact(sessionId) {
      const session = store.get(sessionId);
      if (!session) {
        throw Object.assign(new Error(`session not found: ${sessionId}`), {
          statusCode: 404,
        });
      }
      if (session.status === "running") {
        core.interruptTurn(sessionId, { denyMessage: "Aborted for compact" });
      }
      const existing = await agent.ensureAgent(sessionId);
      if (!existing.compact) {
        throw Object.assign(new Error("compact is not supported"), {
          statusCode: 501,
        });
      }
      try {
        await existing.compact();
        return { ok: true as const };
      } finally {
        publishCompaction(ctx, sessionId, false);
      }
    },

    async clear(sessionId) {
      const session = store.get(sessionId);
      if (!session) {
        throw Object.assign(new Error(`session not found: ${sessionId}`), {
          statusCode: 404,
        });
      }
      if (session.status === "running") {
        throw Object.assign(new Error("session is running"), {
          statusCode: 409,
        });
      }
      const existing = await agent.ensureAgent(sessionId);
      if (!existing.clearMessages) {
        throw Object.assign(new Error("clear is not supported"), {
          statusCode: 501,
        });
      }
      await existing.clearMessages();
      hub.broadcast(sessionId, {
        type: "messages:replace",
        messages: [],
        hasMore: false,
      });
      return { ok: true as const };
    },

    async listRewindCheckpoints(sessionId) {
      const session = store.get(sessionId);
      if (!session) {
        throw Object.assign(new Error(`session not found: ${sessionId}`), {
          statusCode: 404,
        });
      }
      await agent.ensureAgent(sessionId);
      const messages = await transcriptForLookup(sessionId);
      return messages.flatMap((message) => {
        if (!isRewindTargetMessage(message)) return [];
        const id = (message as { id: string }).id;
        return [{ id, content: userMessageText(message) }];
      });
    },

    async rewind(sessionId, messageId) {
      const session = store.get(sessionId);
      if (!session) {
        throw Object.assign(new Error(`session not found: ${sessionId}`), {
          statusCode: 404,
        });
      }
      if (session.status === "running") {
        core.interruptTurn(sessionId, { denyMessage: "Aborted for rewind" });
      }
      const existing = await agent.ensureAgent(sessionId);
      const messages = await transcriptForLookup(sessionId);
      const index = messages.findIndex(
        (message) =>
          isRewindTargetMessage(message) &&
          (message as { id: string }).id === messageId,
      );
      if (index < 0) {
        throw Object.assign(new Error(`checkpoint not found: ${messageId}`), {
          statusCode: 404,
        });
      }
      if (!existing.truncateHistory) {
        throw Object.assign(new Error("rewind is not supported"), {
          statusCode: 501,
        });
      }
      const inputContent = userMessageText(messages[index]);
      await existing.truncateHistory(index);
      pushTranscript(
        sessionId,
        await loadPage(sessionId, undefined, { tail: true }),
      );
      return { ok: true as const, inputContent };
    },

    async revertFileHistory(sessionId, messageIds: string[]) {
      const session = store.get(sessionId);
      if (!session) {
        throw Object.assign(new Error(`session not found: ${sessionId}`), {
          statusCode: 404,
        });
      }
      const existing = await agent.ensureAgent(sessionId);
      const live = existing.getMessages?.() ?? [];
      const disk = await readDiskMessages(sessionId);
      const messages = [...disk, ...live];
      const ids = Array.isArray(messageIds) ? messageIds : [messageIds];
      const snapshots = ids.flatMap((messageId) => {
        const target = messages.find(
          (m) => (m as { id?: string }).id === messageId,
        );
        if (!target) return [];
        return (
          (target as { blocks?: Array<{ type?: string; snapshots?: unknown[] }> })
            .blocks ?? []
        )
          .filter((b) => b.type === "file_history")
          .flatMap((b) => b.snapshots ?? []);
      });
      if (snapshots.length === 0) {
        throw Object.assign(new Error("no file history to revert"), {
          statusCode: 404,
        });
      }
      const revertedCount = revertSnapshots(
        snapshots as Array<{
          filePath?: string;
          snapshotPath?: string;
          operation?: string;
          timestamp?: number;
        }>,
      );
      pushTranscript(
        sessionId,
        await loadPage(sessionId, undefined, { tail: true }),
      );
      return { ok: true as const, revertedCount };
    },

    async setPermissionMode(sessionId, mode) {
      const session = store.get(sessionId);
      if (!session) {
        throw Object.assign(new Error(`session not found: ${sessionId}`), {
          statusCode: 404,
        });
      }
      const normalized =
        mode === "bypassPermissions" ? "bypassPermissions" : "acceptEdits";
      store.update(sessionId, { permissionMode: normalized });
      const existing = agents.get(sessionId);
      existing?.setPermissionMode?.(normalized);
      hub.broadcast(sessionId, {
        type: "permission-mode",
        mode: normalized,
      });
      return { ok: true as const, mode: normalized };
    },

    async getStatus(sessionId) {
      const session = store.get(sessionId);
      if (!session) {
        throw Object.assign(new Error(`session not found: ${sessionId}`), {
          statusCode: 404,
        });
      }
      const existing = agents.get(sessionId);
      const latestTotalTokens =
        latestTokens.get(sessionId) ?? existing?.latestTotalTokens ?? 0;
      return {
        sessionId: session.id,
        workdir: session.workdir,
        permissionMode: session.permissionMode,
        latestTotalTokens,
        museSessionId: session.museSessionId,
      };
    },

    async getMcpServers(sessionId) {
      const session = store.get(sessionId);
      if (!session) {
        throw Object.assign(new Error(`session not found: ${sessionId}`), {
          statusCode: 404,
        });
      }
      const cached = latestMcp.get(sessionId);
      if (cached) return cached;
      const existing = agents.get(sessionId);
      if (existing?.getMcpServers) {
        const servers = existing.getMcpServers() ?? [];
        latestMcp.set(sessionId, servers);
        return servers;
      }
      try {
        const created = await agent.ensureAgent(sessionId);
        const servers = created.getMcpServers?.() ?? [];
        latestMcp.set(sessionId, servers);
        return servers;
      } catch {
        return [];
      }
    },

    async connectMcpServer(sessionId, name) {
      const existing = await agent.ensureAgent(sessionId);
      const ok = (await existing.connectMcpServer?.(name)) ?? false;
      const servers = existing.getMcpServers?.() ?? [];
      latestMcp.set(sessionId, servers);
      hub.broadcast(sessionId, { type: "mcp:update", servers });
      return { ok };
    },

    async disconnectMcpServer(sessionId, name) {
      const existing = await agent.ensureAgent(sessionId);
      const ok = (await existing.disconnectMcpServer?.(name)) ?? false;
      const servers = existing.getMcpServers?.() ?? [];
      latestMcp.set(sessionId, servers);
      hub.broadcast(sessionId, { type: "mcp:update", servers });
      return { ok };
    },

    async getBackgroundTaskOutput(sessionId, taskId) {
      const existing = await agent.ensureAgent(sessionId);
      return existing.getBackgroundTaskOutput?.(taskId) ?? null;
    },

    async getBackgroundTasks(sessionId) {
      const session = store.get(sessionId);
      if (!session) {
        throw Object.assign(new Error(`session not found: ${sessionId}`), {
          statusCode: 404,
        });
      }
      return agent.reconcileBackgroundTasks(sessionId);
    },

    // 只要有任务就返回：运行中优先读最新的内存快照；空闲 / 重启后再从
    // tasks 目录把持久化的任务读回来，不再用会话状态把它藏起来。
    async getTasks(sessionId) {
      const session = store.get(sessionId);
      if (!session) {
        throw Object.assign(new Error(`session not found: ${sessionId}`), {
          statusCode: 404,
        });
      }
      const cached = latestTasks.get(sessionId);
      if (cached) return cached;
      // A context rotation (clear / handoff) issues a new transcript id while
      // the previous ids stay in the session lineage. The task files on disk
      // may still live under an older id, so try the current one first and
      // then walk the recorded ids newest → oldest.
      return readPersistedTasks(home, [
        session.museSessionId,
        session.id,
        ...(session.museSessionIds ?? []).slice().reverse(),
      ]);
    },

    async stopBackgroundTask(sessionId, taskId) {
      const existing = await agent.ensureAgent(sessionId);
      const ok = existing.stopBackgroundTask?.(taskId) ?? false;
      return { ok };
    },

    async getWorkflowRuns(sessionId) {
      const session = store.get(sessionId);
      if (!session) {
        throw Object.assign(new Error(`session not found: ${sessionId}`), {
          statusCode: 404,
        });
      }
      const existing = agents.get(sessionId);
      if (existing?.getWorkflowRuns) {
        const raw = (await existing.getWorkflowRuns()) ?? [];
        const runs = toSerializableWorkflowRuns(raw);
        latestWorkflowRuns.set(sessionId, runs);
        return runs;
      }
      // No live runtime: serve the cached snapshot (empty after idle TTL
      // destroyed the agent) instead of forcing agent creation.
      return latestWorkflowRuns.get(sessionId) ?? [];
    },

    async stopWorkflowRun(sessionId, runId) {
      const existing = await agent.ensureAgent(sessionId);
      existing.stopWorkflowRun?.(runId);
      return { ok: true as const };
    },

    async getSlashCommands(sessionId) {
      const session = store.get(sessionId);
      if (!session) {
        throw Object.assign(new Error(`session not found: ${sessionId}`), {
          statusCode: 404,
        });
      }
      // 斜杠命令来自 agent 运行时（SDK 内置 /subtask + userInvocable 技能注册的
      // 命令），不返回硬编码系统指令；优先用现有 agent，避免仅为展示弹窗创建。
      const existing = agents.get(sessionId);
      if (existing?.getSlashCommands) {
        return existing.getSlashCommands().map(toSerializableSlashCommand);
      }
      try {
        const created = await agent.ensureAgent(sessionId);
        return (created.getSlashCommands?.() ?? []).map(
          toSerializableSlashCommand,
        );
      } catch {
        return [];
      }
    },

    async getSkillsForWorkdir(workdir, sessionId) {
      const skills = await agent.getSkillsForWorkdir(workdir, sessionId);
      return skills.map(toSerializableSkill);
    },

    invalidateSkillsListCache() {
      agent.invalidateSkillsListCache();
    },

    invalidateAgentIdentities() {
      agentIdentities.clear();
    },

    snapshotEvents() {
      const events: WsBroadcastEvent[] = [];
      for (const session of store.list()) {
        if (disposed.has(session.id)) continue;
        const loadingNow = agentLoading.get(session.id) === true;
        const pendingReq = [...pending.values()].find(
          (entry) => entry.sessionId === session.id,
        );
        if (session.status === "idle" && !loadingNow && !pendingReq) {
          continue;
        }
        if (session.status !== "idle") {
          events.push({
            type: "session:status",
            status: session.status,
            sessionId: session.id,
          });
        }
        if (loadingNow) {
          events.push({
            type: "loading",
            loading: true,
            sessionId: session.id,
          });
        }
        if (pendingReq) {
          events.push({ ...pendingReq.request, sessionId: session.id });
        }
        const tasks = latestTasks.get(session.id);
        if (tasks && tasks.length > 0) {
          events.push({ type: "tasks:update", tasks, sessionId: session.id });
        }
        const background = latestBackgroundTasks.get(session.id);
        if (background && background.length > 0) {
          events.push({
            type: "background-tasks:update",
            tasks: background,
            sessionId: session.id,
          });
        }
        const runs = latestWorkflowRuns.get(session.id);
        if (runs && runs.length > 0) {
          events.push({
            type: "workflow-runs:update",
            runs,
            sessionId: session.id,
          });
        }
        const mcp = latestMcp.get(session.id);
        if (mcp && mcp.length > 0) {
          events.push({ type: "mcp:update", servers: mcp, sessionId: session.id });
        }
        const tokens = latestTokens.get(session.id);
        if (typeof tokens === "number") {
          events.push({
            type: "tokens:update",
            latestTotalTokens: tokens,
            sessionId: session.id,
          });
        }
        events.push({
          type: "permission-mode",
          mode: session.permissionMode,
          sessionId: session.id,
        });
      }
      return events;
    },

    async abortRunningTurns(reason) {
      let aborted = 0;
      for (const session of store.list()) {
        if (session.status !== "running") continue;
        if (core.hasPendingPermission(session.id)) continue;
        core.interruptTurn(session.id, { error: reason });
        aborted += 1;
      }
      return { aborted };
    },

    async shutdown() {
      let aborted = 0;
      for (const session of store.list()) {
        if (session.status !== "running") continue;
        core.interruptTurn(session.id, {
          error: "Server shutting down",
          denyMessage: "Server shutting down",
        });
        aborted += 1;
      }
      return { aborted };
    },

    getAgentCount() {
      return agents.size;
    },
  };
}
