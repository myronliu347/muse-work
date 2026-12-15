import { allTreeSessions, postToWebview, showServerToast } from "./utils.js";
import type { BridgeCtx, WorkdirStatePatch } from "./ctx.js";

export type DesktopCreateWorktreeMsg = {
  workdir?: string;
  baseBranch?: string;
  name?: string;
  text?: string;
  images?: unknown;
  /** When set, hostBridge forwards to Electron without minting a session. */
  requestId?: string;
};

export interface DesktopModule {
  rememberRecentWorkdir: (path: string) => void;
  emitWorkdirState: (patch?: WorkdirStatePatch) => void;
  handleDesktopCreateWorktree: (msg: DesktopCreateWorktreeMsg) => Promise<void>;
}

export function createDesktopModule(ctx: BridgeCtx): DesktopModule {
  /** Skip auto-minted `~/.muse-work` scratch dirs, `~/.muse-work/worktrees/…`, and leftover `.wave/worktrees/…`（旧树兼容，刻意保留判定）。 */
  const isTransientWorkdir = (dir: string): boolean => {
    const segments = dir.split(/[\\/]/).filter(Boolean);
    return segments.some(
      (seg, i) =>
        seg === ".muse-work" ||
        seg === ".dev-muse-work" ||
        (seg === ".wave" && segments[i + 1] === "worktrees"),
    );
  };
  /** Adds a workdir to the recents list; transient dirs never enter it. */
  const rememberRecentWorkdir = (path: string): void => {
    if (isTransientWorkdir(path)) return;
    ctx.recentWorkdirs = [
      path,
      ...ctx.recentWorkdirs.filter((p) => p !== path),
    ].slice(0, 10);
  };

  const syncChatWorkdir = (workdir: string | undefined) => {
    postToWebview({ command: "updateWorkdir", workdir });
  };

  const emitWorkdirState = (patch?: WorkdirStatePatch) => {
    if (patch?.clearWorkdir) {
      ctx.currentWorkdir = "";
      if (patch.clearSession) ctx.sessionId = null;
    } else if (typeof patch?.workdir === "string" && patch.workdir) {
      ctx.currentWorkdir = patch.workdir;
      rememberRecentWorkdir(patch.workdir);
      void ctx.api.rememberWorkdir(patch.workdir).catch(() => {
        // The local UI can still use the workdir; the next server call retries.
      });
      if (patch.clearSession) ctx.sessionId = null;
    }
    if (patch?.recentWorkdirs) {
      ctx.recentWorkdirs = patch.recentWorkdirs;
    }
    if (typeof patch?.homeDir === "string" && patch.homeDir) {
      ctx.homeDir = patch.homeDir;
    }
    const workdir = ctx.currentWorkdir || undefined;
    postToWebview({
      command: "desktopWorkdirState",
      workdir,
      recentWorkdirs: ctx.recentWorkdirs,
      host: "local",
      ...(ctx.homeDir ? { homeDir: ctx.homeDir } : {}),
    });
    syncChatWorkdir(workdir);
  };

  const applySelectedWorkdir = (path: string) => {
    ctx.suppressWorkdirPush = false;
    ctx.rememberRecentWorkdir(path);
    ctx.emitWorkdirState({
      workdir: path,
      recentWorkdirs: ctx.recentWorkdirs,
      clearSession: true,
    });
  };

  // Keep createSession workdir in sync when Electron main (or tests) push state.
  window.addEventListener("message", (event: MessageEvent) => {
    const message = event.data as {
      command?: string;
      workdir?: string;
      recentWorkdirs?: string[];
      homeDir?: string;
      requestId?: string;
      name?: string;
      path?: string;
      branch?: string;
      baseBranch?: string;
      repoRoot?: string;
      error?: string;
    };
    if (message?.command === "desktopPrepareQuit") {
      void (async () => {
        const ids = new Set<string>();
        if (ctx.sessionId && !ctx.pendingNewSession) ids.add(ctx.sessionId);
        for (const s of allTreeSessions(ctx)) {
          if (s.running) ids.add(s.id);
        }
        await ctx.handleAbortMessage();
        for (const id of ids) {
          if (id === ctx.sessionId) continue;
          try {
            await ctx.api.abortMessage(id);
          } catch {
            // best-effort
          }
        }
        ctx.setLoading(false);
        ctx.publishAgentBusy();
        ctx.outer?.postMessage({ command: "desktopPrepareQuitDone" });
      })();
      return;
    }
    if (message?.command === "museServerLifecycle") {
      const state = (message as { state?: string }).state;
      if (state === "restarting") {
        showServerToast("本地服务已退出，正在重新拉起…");
        return;
      }
      if (state === "ready") {
        showServerToast("本地服务已恢复");
        void (async () => {
          await (typeof ctx.ws.reconnectNow === "function"
            ? ctx.ws.reconnectNow()
            : ctx.ws.connect("*"));
          await ctx.resyncAfterReconnect();
        })();
        return;
      }
      if (state === "resume") {
        void (async () => {
          await (typeof ctx.ws.reconnectNow === "function"
            ? ctx.ws.reconnectNow()
            : ctx.ws.connect("*"));
          await ctx.resyncAfterReconnect();
        })();
        return;
      }
      if (state === "dead" || state === "failed") {
        showServerToast("本地服务无法恢复，请重启应用");
        ctx.resetChatStreaming();
      }
      return;
    }
    if (message?.command === "desktopWorkdirSelected") {
      if (typeof message.workdir === "string" && message.workdir) {
        applySelectedWorkdir(message.workdir);
      }
      return;
    }
    if (message?.command !== "desktopWorkdirState") return;
    if (typeof message.homeDir === "string" && message.homeDir) {
      ctx.homeDir = message.homeDir;
    }
    if (Array.isArray(message.recentWorkdirs)) {
      ctx.recentWorkdirs = message.recentWorkdirs.filter(
        (p) => typeof p === "string" && !isTransientWorkdir(p),
      );
    }
    if (ctx.suppressWorkdirPush) return;
    if (typeof message.workdir === "string" && message.workdir) {
      if (message.workdir !== ctx.currentWorkdir) {
        ctx.sessionId = null;
      }
      ctx.currentWorkdir = message.workdir;
      syncChatWorkdir(ctx.currentWorkdir);
    }
  });

  const handleDesktopCreateWorktree = async (
    msg: DesktopCreateWorktreeMsg,
  ): Promise<void> => {
    const workdir =
      (typeof msg.workdir === "string" && msg.workdir) || ctx.currentWorkdir;
    const text = (msg.text ?? "").trim();
    const images = ctx.normalizeOutboundImages(msg.images);
    if (!workdir) {
      postToWebview({
        command: "updateErrorBlock",
        error: "创建 worktree 失败：未选择仓库目录",
      });
      return;
    }
    if (!text && images.length === 0) return;

    let created: {
      name: string;
      path: string;
      branch: string;
      baseBranch: string;
      repoRoot: string;
    };
    try {
      const result = await ctx.api.createWorktree({
        workdir,
        ...(msg.baseBranch ? { baseBranch: msg.baseBranch } : {}),
        ...(msg.name ? { name: msg.name } : {}),
      });
      created = result;
    } catch (err) {
      postToWebview({
        command: "updateErrorBlock",
        error: `创建 worktree 失败：${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }

    // Switch createSession into the new worktree path.
    ctx.suppressWorkdirPush = false;
    ctx.pendingNewSession = true;
    ctx.emitWorkdirState({
      workdir: created.path,
      recentWorkdirs: ctx.recentWorkdirs,
      clearSession: true,
    });

    try {
      await ctx.ensureWs();
      const session = await ctx.api.createSession(created.path, {
        ...(ctx.draftModel ? { model: ctx.draftModel } : {}),
        permissionMode: ctx.draftPermissionMode,
        worktreeName: created.name,
        worktreeBranch: created.branch,
        baseBranch: created.baseBranch,
        worktreeRepoRoot: created.repoRoot,
      });
      await ctx.api.selectSession(session.id);
      ctx.sessionId = session.id;
      ctx.pendingNewSession = false;
      ctx.draftModel = undefined;
      ctx.draftPermissionMode = "acceptEdits";
      ctx.emitCurrentSession(session);
      await ctx.refreshTree();
      await ctx.handleSendMessage({ text, images });
    } catch (err) {
      postToWebview({
        command: "updateErrorBlock",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return { rememberRecentWorkdir, emitWorkdirState, handleDesktopCreateWorktree };
}
