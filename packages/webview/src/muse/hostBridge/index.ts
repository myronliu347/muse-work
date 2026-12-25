import type { VsCodeApi } from "../../types";
import {
  MUSE_PROVIDERS_CHANGED_EVENT,
  notifyProvidersChanged,
} from "../providersEvents.js";
import type { MuseWsEvent, MuseWsStatus } from "../wsClient.js";
import { createAuthModule } from "./auth.js";
import { createChatModule } from "./chat.js";
import { createConfirmModule, type ConfirmationResponseMsg } from "./confirm.js";
import { createBridgeCtx, type HostBridgeOptions } from "./ctx.js";
import { createDesktopModule, type DesktopCreateWorktreeMsg } from "./desktop.js";
import { createSessionModule } from "./session.js";
import { createTasksModule } from "./tasks.js";
import { allTreeSessions, postToWebview, showServerToast } from "./utils.js";
import type { PendingPermission } from "./utils.js";

export { buildSidebarModel, isAuthError } from "./utils.js";
export type { HostBridgeOptions } from "./ctx.js";

type BridgeMsg = { command?: string; [k: string]: unknown };

/** Commands the bridge now serves itself through /workdirs and /fs/*. */
const BRIDGE_LOCAL_COMMANDS = new Set([
  "desktopReady",
  "requestFileSuggestions",
  "desktopListDir",
  "desktopSearchContent",
  "probeFileLinks",
  "openFile",
  "previewImage",
  "desktopSelectRecentWorkdir",
  "desktopRemoveRecentWorkdir",
  "desktopGetWorkspaceDiff",
  "desktopReadDiffSides",
  "desktopGetBranchDiff",
  "desktopListCommits",
  "desktopGetCommitDiff",
  "desktopRevertWorkspaceDiff",
  "desktopListGitBranches",
  "desktopCreateWorktree",
  "desktopRemoveWorktree",
]);

/**
 * Minimal host bridge: maps legacy webview postMessage commands onto Muse HTTP/WS.
 * Compatible subset: login / logout / sendMessage / confirmationResponse (+ auth bootstrap).
 * Also bootstraps desktop workdir state so DesktopApp is not stuck on loading.
 */
export function createHostBridge(opts: HostBridgeOptions): VsCodeApi {
  // E2E harnesses set this so ChatApp talks to the mock outer host only —
  // no HTTP/WS, no overwriting injected desktopSessionTree / toasts.
  if (
    typeof window !== "undefined" &&
    (window as Window & { __MUSE_E2E_PASS_THROUGH__?: boolean })
      .__MUSE_E2E_PASS_THROUGH__
  ) {
    return (
      opts.outer ?? {
        postMessage: () => {},
        getState: () => null,
        setState: () => {},
      }
    );
  }

  const ctx = createBridgeCtx(opts);
  const session = createSessionModule(ctx);
  const desktop = createDesktopModule(ctx);
  const auth = createAuthModule(ctx);
  const chat = createChatModule(ctx);
  const tasks = createTasksModule(ctx);
  const confirm = createConfirmModule(ctx);

  // Wire cross-domain registration points after all modules are assembled.
  // Static imports between domain modules stay acyclic; everything crosses
  // through ctx at runtime.
  ctx.emitChatWs = chat.emitChatWs;
  ctx.activateSession = session.activateSession;
  ctx.handleSendMessage = chat.handleSendMessage;
  ctx.handleAbortMessage = chat.handleAbortMessage;
  ctx.resetChatStreaming = chat.resetChatStreaming;
  ctx.patchTreeSession = session.patchTreeSession;
  ctx.refreshTree = session.refreshTree;
  ctx.loadMessages = session.loadMessages;
  ctx.applyGrouped = session.applyGrouped;
  ctx.emitCurrentSession = session.emitCurrentSession;
  ctx.emitWorkdirState = desktop.emitWorkdirState;
  ctx.rememberRecentWorkdir = desktop.rememberRecentWorkdir;
  ctx.handleDesktopCreateWorktree = desktop.handleDesktopCreateWorktree;
  ctx.refreshAuth = auth.refreshAuth;
  ctx.maybePromptAuthDialog = auth.maybePromptAuthDialog;
  ctx.maybePatchTitle = auth.maybePatchTitle;
  ctx.normalizeOutboundImages = auth.normalizeOutboundImages;
  ctx.pushSessionControlState = tasks.pushSessionControlState;
  ctx.setRunningWork = tasks.setRunningWork;
  ctx.showPermissionConfirmation = confirm.showPermissionConfirmation;
  ctx.clearPendingPermission = confirm.clearPendingPermission;

  const resyncAfterReconnect = async (): Promise<void> => {
    try {
      const grouped = await ctx.refreshTree();
      const sessions = allTreeSessions(grouped);
      const runningIds = new Set(
        sessions.filter((s) => s.status === "running").map((s) => s.id),
      );
      for (const id of [...ctx.pendingPermissions.keys()]) {
        if (!runningIds.has(id)) ctx.pendingPermissions.delete(id);
      }
      for (const s of sessions) {
        if (!runningIds.has(s.id)) {
          ctx.patchTreeSession(s.id, { waitingConfirmation: false });
        }
      }
      if (!ctx.sessionId || ctx.pendingNewSession) return;
      await ctx.loadMessages(ctx.sessionId);
      if (!runningIds.has(ctx.sessionId)) {
        ctx.resetChatStreaming();
      }
    } catch {
      // Server may still be down; leave UI as-is until the next attempt.
    }
  };
  ctx.resyncAfterReconnect = resyncAfterReconnect;

  // A turn can end without this window driving it: 小盏 aborts another session,
  // an automation stops a run, or the app was backgrounded when the event went
  // out. The tree then keeps `running: true` on that session — sender stop
  // button and sidebar dot stay lit until the page is reloaded. Re-read the
  // tree from REST on every settle so API status wins, exactly like a refresh.
  let treeReconcileTimer: ReturnType<typeof setTimeout> | undefined;
  const reconcileTree = async () => {
    const grouped = await ctx.refreshTree();
    if (!ctx.sessionId || ctx.pendingNewSession) return;
    const running = allTreeSessions(grouped).some(
      (session) =>
        session.id === ctx.sessionId && session.status === "running",
    );
    // The focused pane may hold a stream whose end we never saw (event went to
    // a sibling window, or we were asleep). API status is the truth here. Keep
    // the local abort guard: resetChatStreaming would drop it and let a
    // straggler from the stopped turn light the session up again.
    if (!running && !ctx.aborted) ctx.resetChatStreaming();
  };
  const scheduleTreeReconcile = () => {
    if (treeReconcileTimer !== undefined) return;
    treeReconcileTimer = setTimeout(() => {
      treeReconcileTimer = undefined;
      void reconcileTree().catch(() => {
        // Offline or shutting down: the next settle or reconnect retries.
      });
    }, 250);
  };
  if (typeof window !== "undefined") {
    window.addEventListener("focus", scheduleTreeReconcile);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") scheduleTreeReconcile();
    });
  }

  const emitWs = (event: MuseWsEvent) => {
    if (event.type === "auth:changed") {
      const status = event.status as
        | { state?: string; providerId?: string }
        | undefined;
      if (typeof status?.providerId === "string") {
        ctx.activeProviderId = status.providerId;
      }
      postToWebview({
        command: "authStatusResponse",
        isAuthenticated: status?.state === "authenticated",
      });
      // Mid-turn token expiry is WS `auth:changed`, not an HTTP send failure.
      // Welcome login CTA is gone once the conversation has messages, so the
      // re-login dialog has to open from this event.
      if (
        status?.state === "unauthenticated" ||
        status?.state === "expired"
      ) {
        auth.promptReauth();
      }
      return;
    }

    if (event.type === "session:unread") {
      ctx.patchTreeSession(event.sessionId, { unreadDone: event.unreadDone });
      return;
    }

    if (event.type === "session:titled") {
      ctx.patchTreeSession(event.sessionId, { title: event.title });
      if (event.sessionId === ctx.sessionId) {
        const cur = ctx.treeById().get(event.sessionId);
        if (cur) ctx.emitCurrentSession(cur);
      }
      return;
    }

    // Issue 任何变更（REST / 插件脚本）：broadcastAll 的 sessionId 恒为 "*"，
    // 不能走下方活跃会话过滤。所有 pane 都收，由 messageRouter 触发树刷新。
    if (event.type === "issue:changed") {
      postToWebview({ command: "issue:changed" });
      return;
    }

    if (event.type === "automation:changed") {
      postToWebview({ command: "automation:changed" });
      return;
    }

    if (event.type === "providers:changed") {
      notifyProvidersChanged();
      return;
    }

    if (event.type === "assistant:chat") {
      postToWebview({ command: "assistant:chat", line: event.line });
      return;
    }

    if (event.type === "assistant:cleared") {
      postToWebview({ command: "assistant:cleared" });
      return;
    }

    if (event.type === "assistant:status") {
      postToWebview({
        command: "assistant:status",
        working: event.working,
        ...(typeof event.compacting === "boolean"
          ? { compacting: event.compacting }
          : {}),
      });
      return;
    }

    if (event.type === "assistant:queue") {
      postToWebview({ command: "assistant:queue", items: event.items });
      return;
    }

    if (event.type === "permission:resolved") {
      const pending = ctx.pendingPermissions.get(event.sessionId);
      if (pending?.permissionId === event.permissionId) {
        ctx.clearPendingPermission(event.sessionId);
      }
      postToWebview({
        command: "hideConfirmation",
        confirmationId: event.permissionId,
      });
      return;
    }

    if (event.type === "permission:request") {
      const pending: PendingPermission = {
        permissionId: event.permissionId,
        toolName: event.toolName,
        description: event.description,
        toolInput: event.toolInput,
        suggestedPrefix: event.suggestedPrefix,
        hidePersistentOption: event.hidePersistentOption,
        permissionMode: event.permissionMode,
        toolCallId: event.toolCallId,
      };
      ctx.pendingPermissions.set(event.sessionId, pending);
      // Sidebar must show waiting even when this session is not focused.
      ctx.patchTreeSession(event.sessionId, {
        waitingConfirmation: true,
        running: true,
      });
      if (event.sessionId === ctx.sessionId) {
        ctx.showPermissionConfirmation(event.sessionId, pending);
      }
      return;
    }

    if (event.type === "session:status") {
      const hasPending = ctx.pendingPermissions.has(event.sessionId);
      const running = event.status === "running" || hasPending;
      ctx.patchTreeSession(event.sessionId, {
        status: event.status,
        running,
        // Do not wipe waitingConfirmation while a permission is still pending.
        ...(hasPending ? {} : { waitingConfirmation: false }),
      });
      // Settled status for a session this window did not drive (外面 abort /
      // 自动化停跑) — reconcile so the tree cannot stay "running".
      if (!running) scheduleTreeReconcile();
      if (event.sessionId === ctx.sessionId && event.status === "error") {
        ctx.emitChatWs(event);
      }
      return;
    }

    if (event.type === "loading") {
      const hasPending = ctx.pendingPermissions.has(event.sessionId);
      // Keep sidebar spinner for background sessions; ChatApp only for focus.
      ctx.patchTreeSession(event.sessionId, {
        running: event.loading || hasPending,
      });
      // loading:false is the turn-settled signal for every session, including
      // ones aborted from outside this window.
      if (!event.loading) scheduleTreeReconcile();
      if (event.sessionId === ctx.sessionId) {
        ctx.emitChatWs(event);
      }
      return;
    }

    if (event.type === "compaction:state") {
      if (event.isCompacting) ctx.compactingSessions.add(event.sessionId);
      else ctx.compactingSessions.delete(event.sessionId);
      if (event.sessionId === ctx.sessionId) {
        ctx.emitChatWs(event);
      }
      return;
    }

    if (event.type === "error:block") {
      ctx.compactingSessions.delete(event.sessionId);
      if (event.sessionId === ctx.sessionId) {
        ctx.emitChatWs(event);
      }
      return;
    }

    if (event.type === "tasks:update") {
      // The dock detail watches tasks for an Issue session that is not the
      // active chat session; ChatApp still gets its own updateTasks below.
      postToWebview({
        command: "sessionTasks",
        sessionId: event.sessionId,
        tasks: event.tasks,
      });
    }
    if (event.type === "background-tasks:update") {
      ctx.setRunningWork(event.sessionId, "tasks", event.tasks);
    }
    if (event.type === "workflow-runs:update") {
      ctx.setRunningWork(event.sessionId, "workflows", event.runs);
    }

    // Wrapped surfaces (助手的轨迹) follow another session's transcript; hand
    // them the same events under a separate command so ChatApp's reducer never
    // sees them.
    if (ctx.watchedSessionIds.has(event.sessionId)) {
      postToWebview({
        command: "watchedSessionEvent",
        sessionId: event.sessionId,
        event,
      });
      if (event.sessionId !== ctx.sessionId) return;
    }

    // Chat / streaming events only drive ChatApp for the active session.
    if (event.sessionId !== ctx.sessionId) return;
    ctx.emitChatWs(event);
  };

  ctx.ws.onEvent(emitWs);
  ctx.ws.onStatus?.((status: MuseWsStatus) => {
    if (status === "closed") {
      showServerToast("连接已断开，正在重连…");
      return;
    }
    if (status !== "open") return;
    if (!ctx.wsEverOpened) {
      ctx.wsEverOpened = true;
      return;
    }
    showServerToast("已重新连接");
    void resyncAfterReconnect();
  });

  const errorMessage = (err: unknown): string =>
    err instanceof Error ? err.message : String(err);
  const workdirFor = (msg: BridgeMsg): string => {
    const fromMsg =
      typeof msg.workdir === "string" ? msg.workdir.trim() : "";
    return fromMsg || ctx.currentWorkdir;
  };
  const paneAndRequest = (msg: BridgeMsg) => ({
    ...(typeof msg.paneId === "string" ? { paneId: msg.paneId } : {}),
    ...(typeof msg.requestId === "string" ? { requestId: msg.requestId } : {}),
  });

  const handleOpenFile = (msg: BridgeMsg) => {
    const filePath = typeof msg.path === "string" ? msg.path : "";
    if (!filePath) return;
    const fileGroupKey =
      typeof msg.fileGroupKey === "string" && msg.fileGroupKey
        ? msg.fileGroupKey
        : undefined;
    const base = {
      ...(typeof msg.paneId === "string" ? { paneId: msg.paneId } : {}),
      requestedPath: filePath,
      ...(fileGroupKey ? { fileGroupKey } : {}),
    };
    void ctx.api
      .openWorkspaceFile({
        workdir: workdirFor(msg),
        path: filePath,
        ...(typeof msg.startLine === "number"
          ? { startLine: msg.startLine }
          : {}),
        ...(typeof msg.endLine === "number" ? { endLine: msg.endLine } : {}),
      })
      .then((result) => {
        if (result.kind === "file") {
          postToWebview({
            command: "desktopFileContent",
            ...base,
            fileView: result.fileView,
          });
          return;
        }
        if (result.kind === "quick-open") {
          postToWebview({
            command: "openQuickOpen",
            ...(typeof msg.paneId === "string" ? { paneId: msg.paneId } : {}),
            query: result.query,
            path: result.path,
            ...(fileGroupKey ? { fileGroupKey } : {}),
          });
          return;
        }
        showServerToast(result.message);
        postToWebview({
          command: "desktopFileContent",
          ...base,
          fileView: result.fileView,
        });
      })
      .catch((err: unknown) => {
        showServerToast(errorMessage(err));
        postToWebview({
          command: "desktopFileContent",
          ...base,
          fileView: { path: filePath, host: "local", error: errorMessage(err) },
        });
      });
  };

  const handleCreateWorktreeRequest = async (msg: BridgeMsg) => {
    const requestId =
      typeof msg.requestId === "string" ? msg.requestId : undefined;
    const base = {
      ...(requestId ? { requestId } : {}),
      ...(typeof msg.paneId === "string" ? { paneId: msg.paneId } : {}),
    };
    const workdir = workdirFor(msg);
    if (!workdir) {
      postToWebview({
        command: "desktopWorktreeCreated",
        ...base,
        error: "无法确定仓库目录",
      });
      return;
    }
    try {
      const created = await ctx.api.createWorktree({
        workdir,
        ...(typeof msg.baseBranch === "string" && msg.baseBranch
          ? { baseBranch: msg.baseBranch }
          : {}),
        ...(typeof msg.name === "string" && msg.name.trim()
          ? { name: msg.name.trim() }
          : {}),
      });
      postToWebview({
        command: "desktopWorktreeCreated",
        ...base,
        name: created.name,
        path: created.path,
        branch: created.branch,
        baseBranch: created.baseBranch,
        repoRoot: created.repoRoot,
        isNew: created.isNew,
      });
    } catch (err) {
      postToWebview({
        command: "desktopWorktreeCreated",
        ...base,
        error: errorMessage(err),
      });
    }
  };

  const dispatch: Record<string, (msg: BridgeMsg) => void> = {
    desktopReady: () => void session.handleDesktopReady(),
    watchSession: (msg) => {
      const id = typeof msg.sessionId === "string" ? msg.sessionId.trim() : "";
      if (!id) return;
      if (msg.watching === false) ctx.watchedSessionIds.delete(id);
      else ctx.watchedSessionIds.add(id);
    },
    newSession: (msg) => {
      const workdir =
        typeof msg.workdir === "string" && msg.workdir
          ? msg.workdir
          : undefined;
      void session.handleNewSession(workdir);
    },
    desktopSelectSession: (msg) => {
      const id =
        typeof msg.sessionId === "string" ? msg.sessionId : undefined;
      if (id) void ctx.activateSession(id);
    },
    desktopDeleteSession: (msg) => {
      const id =
        typeof msg.sessionId === "string" ? msg.sessionId : undefined;
      if (id) void session.handleDeleteSession(id);
    },
    desktopTogglePinSession: (msg) => {
      const id =
        typeof msg.sessionId === "string" ? msg.sessionId : undefined;
      if (id && typeof msg.pinned === "boolean") {
        void session.handleTogglePin(id, msg.pinned);
      }
    },
    desktopRenameSession: (msg) => {
      const id =
        typeof msg.sessionId === "string" ? msg.sessionId : undefined;
      const title = typeof msg.title === "string" ? msg.title : undefined;
      if (id && title) void session.handleRenameSession(id, title);
    },
    setSessionModel: (msg) => {
      const model = typeof msg.model === "string" ? msg.model : undefined;
      if (model) void session.handleSetSessionModel(model);
    },
    desktopSelectWorkdir: () => {
      ctx.suppressWorkdirPush = false;
    },
    desktopSelectRecentWorkdir: (msg) => {
      const path = typeof msg.path === "string" ? msg.path : undefined;
      if (path) {
        ctx.suppressWorkdirPush = false;
        ctx.rememberRecentWorkdir(path);
        ctx.emitWorkdirState({
          workdir: path,
          recentWorkdirs: ctx.recentWorkdirs,
          clearSession: true,
        });
      }
    },
    desktopRemoveRecentWorkdir: (msg) => {
      const path = typeof msg.path === "string" ? msg.path : undefined;
      if (!path) return;
      void ctx.api
        .removeRecentWorkdir(path)
        .then((state) => {
          ctx.recentWorkdirs = state.recentWorkdirs;
          if (state.homeDir) ctx.homeDir = state.homeDir;
          if (ctx.currentWorkdir === path) {
            if (state.workdir) {
              ctx.emitWorkdirState({
                workdir: state.workdir,
                recentWorkdirs: state.recentWorkdirs,
                clearSession: true,
                ...(state.homeDir ? { homeDir: state.homeDir } : {}),
              });
            } else {
              ctx.emitWorkdirState({
                clearWorkdir: true,
                recentWorkdirs: state.recentWorkdirs,
                ...(state.homeDir ? { homeDir: state.homeDir } : {}),
              });
            }
          } else {
            ctx.emitWorkdirState({
              recentWorkdirs: state.recentWorkdirs,
              ...(state.homeDir ? { homeDir: state.homeDir } : {}),
            });
          }
        })
        .catch((err: unknown) => showServerToast(errorMessage(err)));
    },
    requestFileSuggestions: (msg) => {
      const requestId =
        typeof msg.requestId === "string" ? msg.requestId : undefined;
      const filterText =
        typeof msg.filterText === "string" ? msg.filterText : "";
      const dir = typeof msg.dir === "string" ? msg.dir : "";
      const workdir = workdirFor(msg);
      if (!workdir) {
        postToWebview({
          command: "fileSuggestionsError",
          error: "未选择工作目录",
          requestId,
        });
        return;
      }
      void ctx.api
        .findWorkspaceFiles(workdir, {
          q: filterText.trim(),
          ...(dir ? { dir } : {}),
          ...(typeof msg.source === "string" ? { source: msg.source } : {}),
        })
        .then(({ suggestions }) => {
          postToWebview({
            command: "fileSuggestionsResponse",
            suggestions,
            filterText,
            requestId,
          });
        })
        .catch((err: unknown) => {
          postToWebview({
            command: "fileSuggestionsError",
            error: errorMessage(err),
            requestId,
          });
        });
    },
    desktopListDir: (msg) => {
      const requestId =
        typeof msg.requestId === "string" ? msg.requestId : "";
      const dir = typeof msg.dir === "string" ? msg.dir : "";
      void ctx.api
        .listFsTree(workdirFor(msg), dir, true)
        .then(({ entries }) => {
          postToWebview({
            command: "desktopListDirResult",
            requestId,
            dir,
            entries,
          });
        })
        .catch((err: unknown) => {
          showServerToast(errorMessage(err));
          postToWebview({
            command: "desktopListDirResult",
            requestId,
            dir,
            entries: [],
          });
        });
    },
    desktopSearchContent: (msg) => {
      const requestId =
        typeof msg.requestId === "string" ? msg.requestId : "";
      const workdir = workdirFor(msg);
      const query = typeof msg.query === "string" ? msg.query : "";
      if (!workdir) {
        postToWebview({
          command: "desktopSearchContentResult",
          requestId,
          results: [],
          totalMatches: 0,
        });
        return;
      }
      void ctx.api
        .searchWorkspaceContent(workdir, {
          q: query,
          caseSensitive: Boolean(msg.caseSensitive),
          wholeWord: Boolean(msg.wholeWord),
          regex: Boolean(msg.regex),
        })
        .then((out) => {
          postToWebview({
            command: "desktopSearchContentResult",
            requestId,
            results: out.results,
            totalMatches: out.totalMatches,
            truncated: out.truncated,
            error: out.error,
          });
        })
        .catch((err: unknown) => {
          postToWebview({
            command: "desktopSearchContentResult",
            requestId,
            results: [],
            totalMatches: 0,
            error: errorMessage(err),
          });
        });
    },
    probeFileLinks: (msg) => {
      const workdir = workdirFor(msg);
      const paths = Array.isArray(msg.paths)
        ? msg.paths.filter(
            (item): item is string =>
              typeof item === "string" && item.length > 0,
          )
        : [];
      if (!workdir) {
        postToWebview({
          command: "probeFileLinksResult",
          requestId: msg.requestId,
          openable: [],
        });
        return;
      }
      void ctx.api
        .probeWorkspaceLinks(workdir, paths)
        .then(({ openable }) => {
          postToWebview({
            command: "probeFileLinksResult",
            requestId: msg.requestId,
            openable,
          });
        })
        .catch(() => {
          postToWebview({
            command: "probeFileLinksResult",
            requestId: msg.requestId,
            openable: [],
          });
        });
    },
    openFile: handleOpenFile,
    previewImage: handleOpenFile,
    desktopGetWorkspaceDiff: (msg) => {
      const base = paneAndRequest(msg);
      void ctx.api
        .getWorkspaceDiff(workdirFor(msg))
        .then((result) => {
          postToWebview({ command: "desktopWorkspaceDiff", ...base, result });
        })
        .catch((err: unknown) => {
          postToWebview({
            command: "desktopWorkspaceDiff",
            ...base,
            result: { kind: "error", message: errorMessage(err) },
          });
        });
    },
    desktopReadDiffSides: (msg) => {
      const base = paneAndRequest(msg);
      const filePath = typeof msg.path === "string" ? msg.path : "";
      const oldRev = typeof msg.oldRev === "string" ? msg.oldRev : "";
      const snapshotPath =
        typeof msg.snapshotPath === "string" ? msg.snapshotPath : undefined;
      const workdir = workdirFor(msg);
      const fail = (error: string) =>
        postToWebview({ command: "desktopDiffFileSides", ...base, error });
      if (!workdir || !filePath || (!oldRev && !snapshotPath)) {
        fail("无法读取文件");
        return;
      }
      void ctx.api
        .getDiffSides(workdir, {
          path: filePath,
          oldRev,
          ...(typeof msg.newRev === "string" ? { newRev: msg.newRev } : {}),
          ...(typeof msg.oldPath === "string" ? { oldPath: msg.oldPath } : {}),
          ...(snapshotPath ? { snapshotPath } : {}),
        })
        .then((result) => {
          postToWebview({ command: "desktopDiffFileSides", ...base, ...result });
        })
        .catch((err: unknown) => fail(errorMessage(err)));
    },
    desktopGetBranchDiff: (msg) => {
      const base = paneAndRequest(msg);
      const baseBranch =
        typeof msg.baseBranch === "string" && msg.baseBranch
          ? msg.baseBranch
          : undefined;
      void ctx.api
        .getBranchDiff(workdirFor(msg), baseBranch)
        .then((result) => {
          postToWebview({ command: "desktopWorkspaceDiff", ...base, result });
        })
        .catch((err: unknown) => {
          postToWebview({
            command: "desktopWorkspaceDiff",
            ...base,
            result: { kind: "error", message: errorMessage(err) },
          });
        });
    },
    desktopListCommits: (msg) => {
      const paneId =
        typeof msg.paneId === "string" ? { paneId: msg.paneId } : {};
      void ctx.api
        .listGitCommits(workdirFor(msg))
        .then((result) => {
          postToWebview({ command: "desktopCommits", ...paneId, result });
        })
        .catch((err: unknown) => {
          postToWebview({
            command: "desktopCommits",
            ...paneId,
            result: { kind: "error", message: errorMessage(err) },
          });
        });
    },
    desktopGetCommitDiff: (msg) => {
      const base = paneAndRequest(msg);
      const rev = typeof msg.rev === "string" ? msg.rev : "";
      void ctx.api
        .getCommitDiff(workdirFor(msg), rev)
        .then((result) => {
          postToWebview({ command: "desktopWorkspaceDiff", ...base, result });
        })
        .catch((err: unknown) => {
          postToWebview({
            command: "desktopWorkspaceDiff",
            ...base,
            result: { kind: "error", message: errorMessage(err) },
          });
        });
    },
    desktopRevertWorkspaceDiff: (msg) => {
      const paneId =
        typeof msg.paneId === "string" ? { paneId: msg.paneId } : {};
      const paths = Array.isArray(msg.paths)
        ? msg.paths.filter((p): p is string => typeof p === "string")
        : undefined;
      void ctx.api
        .revertWorkspaceDiff(workdirFor(msg), paths)
        .then((result) => {
          postToWebview({
            command: "desktopWorkspaceDiffReverted",
            ...paneId,
            ok: result.ok,
            ...(result.ok ? {} : { error: result.error }),
          });
        })
        .catch((err: unknown) => {
          postToWebview({
            command: "desktopWorkspaceDiffReverted",
            ...paneId,
            ok: false,
            error: errorMessage(err),
          });
        });
    },
    desktopListGitBranches: (msg) => {
      const workdir = workdirFor(msg);
      void ctx.api
        .listGitBranches(workdir)
        .then((result) => {
          postToWebview({
            command: "desktopGitBranches",
            workdir,
            ...(typeof msg.paneId === "string" ? { paneId: msg.paneId } : {}),
            result,
          });
        })
        .catch(() => {
          postToWebview({
            command: "desktopGitBranches",
            workdir,
            ...(typeof msg.paneId === "string" ? { paneId: msg.paneId } : {}),
            result: null,
          });
        });
    },
    desktopRemoveWorktree: (msg) => {
      const path = typeof msg.path === "string" ? msg.path : "";
      const branch = typeof msg.branch === "string" ? msg.branch : "";
      const repoRoot = typeof msg.repoRoot === "string" ? msg.repoRoot : "";
      if (!path || !branch || !repoRoot) return;
      void ctx.api.removeWorktree({ path, branch, repoRoot }).catch(() => {
        // Removal is best-effort cleanup; the session is already gone.
      });
    },
    login: () => void auth.handleLogin(),
    saveDeepSeekKey: (msg) => {
      const apiKey = typeof msg.apiKey === "string" ? msg.apiKey : "";
      void ctx.api
        .saveDeepSeekApiKey(apiKey)
        .then(() => {
          postToWebview({ command: "deepseekKeyResponse", success: true });
          void auth.refreshAuth();
        })
        .catch((err: unknown) => {
          postToWebview({
            command: "deepseekKeyResponse",
            success: false,
            error: err instanceof Error ? err.message : String(err),
          });
        });
    },
    logout: () => void auth.handleLogout(),
    sendMessage: (msg) => void chat.handleSendMessage(msg as { text?: string }),
    abortMessage: (msg) =>
      void chat.handleAbortMessage(msg as { sessionId?: string }),
    deleteQueuedMessageById: (msg) =>
      void chat.handleDeleteQueuedMessageById(msg as { id?: string }),
    updateQueuedMessage: (msg) =>
      void chat.handleUpdateQueuedMessage(
        msg as { id?: string; text?: string; images?: unknown },
      ),
    requestSlashCommands: () => void chat.handleRequestSlashCommands(),
    clearChat: () => void chat.handleClearChat(),
    compactChat: () => void chat.handleCompactChat(),
    listRewindCheckpoints: () => void chat.handleListRewindCheckpoints(),
    loadOlderMessages: (msg) => {
      const before = typeof msg.before === "string" ? msg.before : "";
      if (before) void session.loadOlderMessages(before);
    },
    rewindToMessage: (msg) =>
      void chat.handleRewindToMessage(msg as { messageId?: string }),
    setPermissionMode: (msg) =>
      void chat.handleSetPermissionMode(msg as { mode?: string }),
    desktopRefreshSessionTree: () =>
      void session.handleRefreshSessionTree().catch(() => {
        // 侧栏保持旧数据，下次任意刷新兜底
      }),
    desktopLoadMoreClosedIssues: () =>
      void session.loadMoreClosedIssues().catch(() => {
        // keep the current page; retry on next click
      }),
    desktopClearUnread: (msg) => {
      const sessionIds = Array.isArray(msg.sessionIds)
        ? msg.sessionIds.filter((id): id is string => typeof id === "string")
        : [];
      session.clearUnreadSessions(sessionIds);
    },
    getMcpServers: () => void chat.handleGetMcpServers(),
    connectMcpServer: (msg) =>
      void chat.handleConnectMcpServer(msg as { serverName?: string }),
    disconnectMcpServer: (msg) =>
      void chat.handleDisconnectMcpServer(msg as { serverName?: string }),
    getStatus: () => void tasks.handleGetStatus(),
    getBackgroundTasks: () => void tasks.handleGetBackgroundTasks(),
    stopBackgroundTask: (msg) =>
      void tasks.handleStopBackgroundTask(msg as { taskId?: string }),
    getBackgroundTaskOutput: (msg) =>
      void tasks.handleGetBackgroundTaskOutput(msg as { taskId?: string }),
    getWorkflowRuns: () => void tasks.handleGetWorkflowRuns(),
    stopWorkflowRun: (msg) =>
      void tasks.handleStopWorkflowRun(msg as { runId?: string }),
    desktopCreateWorktree: (msg) => {
      // Open-planning tags requestId and waits for desktopWorktreeCreated.
      // The bridge creates it through the server and does not mint a session.
      if (typeof msg.requestId === "string" && msg.requestId) {
        void handleCreateWorktreeRequest(msg);
        return;
      }
      void ctx.handleDesktopCreateWorktree(
        msg as DesktopCreateWorktreeMsg,
      );
    },
    confirmationResponse: (msg) =>
      void confirm.handleConfirmationResponse(msg as ConfirmationResponseMsg),
    webviewReady: () => void ctx.refreshAuth(),
    getAuthStatus: () => void ctx.refreshAuth(),
    openExternal: (msg) => {
      if (typeof msg.url === "string") ctx.openExternal(msg.url);
    },
  };

  const bridge: VsCodeApi = {
    postMessage(raw: unknown) {
      // Mirror native commands to the outer host (Electron IPC / e2e harness)
      // so tests can observe them. Commands in BRIDGE_LOCAL_COMMANDS are served
      // by the bridge through HTTP/WS and never touch Electron.
      const msg = raw as BridgeMsg;
      const command = msg?.command;
      if (!(command && BRIDGE_LOCAL_COMMANDS.has(command))) {
        opts.outer?.postMessage(raw);
      }
      if (!command) {
        return;
      }
      dispatch[command]?.(msg);
    },
    getState() {
      return ctx.state ?? opts.outer?.getState() ?? null;
    },
    setState(next: unknown) {
      ctx.state = next;
      opts.outer?.setState(next);
    },
  };

  // Bootstrap auth once the bridge is created (ChatApp also requests via webviewReady).
  if (!ctx.bootstrapped) {
    ctx.bootstrapped = true;
    queueMicrotask(() => {
      void ctx.refreshAuth();
    });
    if (typeof window !== "undefined") {
      window.addEventListener(MUSE_PROVIDERS_CHANGED_EVENT, () => {
        void ctx.refreshAuth();
      });
    }
  }

  return bridge;
}

export function resolveMuseServerUrl(): string {
  if (typeof window !== "undefined") {
    const protocol = window.location?.protocol;
    if ((protocol === "http:" || protocol === "https:") && window.location.origin) {
      return window.location.origin;
    }
  }
  const w = window as Window & {
    __MUSE_SERVER_URL__?: string;
    museServerUrl?: string;
    museServerBaseUrl?: string;
  };
  return (
    w.museServerBaseUrl ||
    w.__MUSE_SERVER_URL__ ||
    w.museServerUrl ||
    "http://127.0.0.1:8787"
  );
}
