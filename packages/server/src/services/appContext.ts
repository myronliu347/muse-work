import {
  createCodexProvider,
  createDeepSeekProvider,
  createOpenAiCompatibleProvider,
  createProviderRegistry,
  DEEPSEEK_API_KEY_ENV,
  getMuseHomeDir,
  loadProvidersConfig,
  reconcileActiveProvider,
  type AiProvider,
  type ProviderRegistry,
} from "@muse-work/provider";
import path from "node:path";
import type { AssistantApp, AssistantTool, SettingsPanel } from "@muse-work/plugin-sdk";
import type { AssistantBridge } from "../plugins/hostPlugins.js";
import {
  loadHostPlugins,
  prepareHostPlugins,
  resolveHostPluginSpecs,
  startPreparedPlugins,
  createAssistantBridge,
  livePluginLogger,
  type PreparedPlugin,
} from "../plugins/hostPlugins.js";
import { selectCodeMakerProvider, syncNeteasePlugin } from "../plugins/neteaseInstall.js";
import { getLogger } from "../utils/logger.js";
import { resolveHome } from "../utils/paths.js";
import {
  createSessionRunner,
  type CreateAgent,
  type CreateSessionRunnerOptions,
  type SessionAgent,
  type SessionRunner,
} from "./sessionRunner/index.js";
import { createSessionStore, type SessionStore } from "./sessionStore.js";
import { createWsHub, type WsHub } from "./wsHub.js";
import { ensureDefaultConfigs } from "./agentConfig.js";
import { ensureDefaultMuseUserSettings } from "./museAgentSettings.js";
import { createIssueDispatcher } from "./issue/dispatcher.js";
import { ensureMwOnPath } from "./issue/mwPath.js";
import { createIssueFollow } from "./issue/follow.js";
import { createIssueEventRouter } from "./issue/events.js";
import { createIssueService } from "./issue/service.js";
import { collectIssueWorktreeRemovals } from "./issue/worktree.js";
import { removeWorktree } from "./gitWorktree.js";
import {
  createIssueStore,
  type IssueStore,
  type IssueDispatcher,
  type IssueService,
} from "./issue/index.js";
import {
  createAutomationStore,
  type AutomationStore,
} from "./automationStore.js";
import { createAutomationRuntime } from "./automationRuntime.js";
import { buildAssistantSystemPrompt } from "./assistant/prompt.js";
import { createHostSessionPolicyResolver } from "./sessionPolicy.js";
import {
  createAssistantMessageLog,
  type AssistantChatEvent,
} from "./assistant/messages.js";
import { collectQueueLabels } from "./assistant/events.js";
import { createAssistantQueue } from "./assistant/queue.js";
import {
  createAssistantRuntime,
  type AssistantTurnContext,
} from "./assistant/runtime.js";
import { createAssistantTools } from "./assistant/tools.js";
import { lastAssistantText } from "./issue/events.js";
import { resolveAutoMemoryDirectory } from "@muse-work/agent";
import { createMemoryDreamStore } from "./memoryDreams.js";
import { backfillAssistantTranscripts } from "./assistantTranscripts.js";
import { createMemoryDreamEngine } from "./memoryDreamEngine.js";
import { createMemoryDreamScheduler } from "./memoryDreamScheduler.js";
import {
  createAssistantHandoff,
  createAssistantHandoffScheduler,
} from "./assistantHandoff.js";

export { resolveHome };

export type { CreateAgent, SessionAgent };

export interface AppContext {
  home: string;
  registry: ProviderRegistry;
  store: SessionStore;
  hub: WsHub;
  runner: SessionRunner;
  issueStore: IssueStore;
  issueService: IssueService;
  automationStore: AutomationStore;
  automationRuntime: ReturnType<typeof createAutomationRuntime>;
  memoryDreamStore: ReturnType<typeof createMemoryDreamStore>;
  memoryDreamScheduler: ReturnType<typeof createMemoryDreamScheduler>;
  issueDispatcher: IssueDispatcher;
  assistantLog: ReturnType<typeof createAssistantMessageLog>;
  assistantRuntime: ReturnType<typeof createAssistantRuntime>;
  assistantHandoff: ReturnType<typeof createAssistantHandoff>;
  pluginRoutes: import("../plugins/hostPlugins.js").PluginRoute[];
  settingsPanels: SettingsPanel[];
  /** Bind plugin listeners after the logger is configured and before the main server listens. */
  startHostPlugins(requestedMainPort: number): Promise<void>;
}

export interface CreateAppContextOptions {
  /** User home used for `~/.muse-work` paths. Overrides `MUSE_HOME`. */
  home?: string;
  /** Injectable Agent factory for tests. */
  createAgent?: CreateAgent;
  /** Loader for subagent transcripts (tests); defaults to SDK disk read. */
  loadSubagentMessages?: (
    subagentId: string,
    workdir: string,
  ) => Promise<unknown[] | null>;
  /** Injectable clock for automation tick tests. */
  now?: () => Date;
  /** Providers contributed by host plugins. Later ids override built-ins. */
  extraProviders?: AiProvider[];
  pluginRoutes?: import("../plugins/hostPlugins.js").PluginRoute[];
  preparedPlugins?: PreparedPlugin[];
  apps?: AssistantApp[];
  extraTools?: AssistantTool[];
  settingsPanels?: SettingsPanel[];
  assistantBridge?: AssistantBridge;
}

export interface CreateSessionServicesOptions {
  home: string;
  registry: ProviderRegistry;
  createAgent?: CreateAgent;
  loadSubagentMessages?: CreateAppContextOptions["loadSubagentMessages"];
  getAssistantTools?: () => import("@muse-work/agent").ToolPlugin[];
  issueSessionRole?: (sessionId: string) => "follow" | "worker" | null;
  resolveSessionPolicy?: CreateSessionRunnerOptions["resolveSessionPolicy"];
}

export function createSessionServices(
  options: CreateSessionServicesOptions,
): Pick<AppContext, "store" | "hub" | "runner"> {
  const store = createSessionStore({ home: options.home });
  const hub = createWsHub();
  const runner = createSessionRunner({
    store,
    hub,
    registry: options.registry,
    home: options.home,
    createAgent: options.createAgent,
    loadSubagentMessages: options.loadSubagentMessages,
    getAssistantTools: options.getAssistantTools,
    issueSessionRole: options.issueSessionRole,
    resolveSessionPolicy: options.resolveSessionPolicy,
  });
  hub.setSnapshotProvider(() => runner.snapshotEvents());
  return { store, hub, runner };
}

export function createAppContext(
  options?: CreateAppContextOptions,
): AppContext {
  const home = resolveHome(options?.home);
  // 桌面 app 不会把 npm bin 放进系统 PATH；给所有 Bash 工具进程补上 skill 的 mw 启动器。
  ensureMwOnPath(process.env);
  // 启动时若无 scenario-models.json 则写默认场景模型
  ensureDefaultConfigs(home);
  ensureDefaultMuseUserSettings(home);

  const getConfig = () => loadProvidersConfig(home);

  const codex = createCodexProvider({
    home,
    getConfig: () => getConfig().providers.codex,
    openBrowser: () => {},
    fetch: globalThis.fetch.bind(globalThis),
  });

  const openai = createOpenAiCompatibleProvider({
    getConfig: () => getConfig().providers["openai-compatible"],
    getApiKey: () => {
      const cfg = getConfig().providers["openai-compatible"];
      if (cfg.apiKey) return cfg.apiKey;
      const envName = cfg.apiKeyEnv ?? "MUSE_OPENAI_API_KEY";
      return process.env[envName];
    },
  });

  const deepseek = createDeepSeekProvider({
    getConfig: () => getConfig().providers.deepseek,
    getApiKey: () => {
      const cfg = getConfig().providers.deepseek;
      if (cfg.apiKey?.trim()) return cfg.apiKey.trim();
      const envName = cfg.apiKeyEnv ?? DEEPSEEK_API_KEY_ENV;
      const value = process.env[envName];
      return value?.trim() || undefined;
    },
  });

  const registry = createProviderRegistry(
    [deepseek, codex, openai, ...(options?.extraProviders ?? [])],
    home,
  );
  reconcileActiveProvider(registry, home);
  const issues = createIssueStore({ home });
  const automations = createAutomationStore({ home });
  const apps = options?.apps ?? [];
  const assistantSystemPrompt = buildAssistantSystemPrompt(
    apps.map((app) => app.prompt ?? "").filter(Boolean),
  );
  let assistantTools: ReturnType<typeof createAssistantTools> | undefined;
  const sessions = createSessionServices({
    home,
    registry,
    createAgent: options?.createAgent,
    loadSubagentMessages: options?.loadSubagentMessages,
    getAssistantTools: () => assistantTools ?? [],
    issueSessionRole: (sessionId) =>
      issues.getWorker(sessionId)
        ? "worker"
        : issues.getIssueByFollowSession(sessionId)
          ? "follow"
          : null,
    resolveSessionPolicy: createHostSessionPolicyResolver({
      home,
      issues,
      assistantSystemPrompt,
    }),
  });
  // Rotated assistant segments lose their session link; adopt them once so the
  // dream allowlist (session records only) still sees the assistant's old days.
  backfillAssistantTranscripts({ home, store: sessions.store });
  const assistantLog = createAssistantMessageLog({ home });
  const appendChatEvent = (event: AssistantChatEvent) => {
    const line = assistantLog.appendEvent(event);
    sessions.hub.broadcastAll({ type: "assistant:chat", line });
  };
  const assistantQueue = createAssistantQueue({
    home,
    queueLabels: collectQueueLabels(apps),
  });
  const assistantSessionId = () =>
    sessions.store.list().find((session) => session.origin === "assistant")?.id;
  const publishAssistantStatus = (working: boolean) => {
    const sessionId = assistantSessionId();
    sessions.hub.broadcastAll({
      type: "assistant:status",
      working,
      compacting: sessionId
        ? sessions.runner.isCompacting(sessionId)
        : false,
    });
  };
  let currentAssistantTurn: AssistantTurnContext | undefined;
  /** 最近一次 SendMessage 成功所在的一轮。用来抓「有人说话却没回」的回合。 */
  let repliedTurnId: string | undefined;
  const extraTools = options?.extraTools ?? [];
  const assistantRuntime = createAssistantRuntime({
    home,
    sessions: sessions.store,
    runner: sessions.runner,
    queue: assistantQueue,
    onActivity: (working) => {
      publishAssistantStatus(working);
    },
    onQueue: (items) => {
      sessions.hub.broadcastAll({ type: "assistant:queue", items });
    },
    wasReplied: (turnId) => repliedTurnId === turnId,
    onTurnStart: (context) => {
      currentAssistantTurn = context;
      repliedTurnId = undefined;
    },
    onTurnEnd: () => {
      currentAssistantTurn = undefined;
    },
  });
  const assistantHandoff = createAssistantHandoff({
    home,
    sessions: sessions.store,
    runner: sessions.runner,
    issues,
    assistantLog,
    hub: sessions.hub,
    isBusy: () => assistantRuntime.working(),
    beginAssistantExclusive: () => assistantRuntime.beginExclusive(),
    endAssistantExclusive: () => assistantRuntime.endExclusive(),
    now: options?.now,
  });
  const assistantHandoffScheduler = createAssistantHandoffScheduler({
    service: assistantHandoff,
    now: options?.now,
  });
  const issueNotifier = createIssueEventRouter({
    getIssue: (id) => issues.getIssue(id),
    enqueue: (event) => assistantRuntime.enqueue(event),
    sendToSession: (sessionId, text) => {
      void sessions.runner
        .sendMessage(sessionId, text, undefined, "system-inject")
        .catch((err: unknown) => {
          getLogger().warn("issue follow session message failed", {
            sessionId,
            error: err instanceof Error ? err.message : String(err),
          });
        });
    },
    onChatEvent: appendChatEvent,
    getTaskCounts: (issueId) => {
      const tasks = issues.listTasks(issueId);
      return {
        done: tasks.filter((task) => task.status === "complete").length,
        total: tasks.length,
      };
    },
  });
  const issueFollow = createIssueFollow({
    home,
    store: issues,
    sessions: sessions.store,
  });
  const issueService = createIssueService({
    store: issues,
    notifier: issueNotifier,
    follow: issueFollow,
    onChange: () => sessions.hub.broadcastAll({ type: "issue:changed" }),
    sessionSummary: (sessionId) => {
      const session = sessions.store.get(sessionId);
      if (!session) return null;
      return {
        id: session.id,
        title: session.title,
        status: session.status,
        workdir: session.workdir,
        lastActiveAt: session.lastActiveAt,
      };
    },
    abortWorker: (sessionId) => sessions.runner.abortMessage(sessionId),
    cleanupWorktrees: (issue) => {
      const followSession = issue.followSessionId
        ? sessions.store.get(issue.followSessionId)
        : undefined;
      const removals = collectIssueWorktreeRemovals({
        workers: issues.listWorkers(issue.id),
        followSession,
      });
      return Promise.all(removals.map((removal) => removeWorktree(removal))).then(
        () => undefined,
      );
    },
    onChatEvent: appendChatEvent,
  });
  const dispatcher = createIssueDispatcher({
    store: issues,
    service: issueService,
    sessions: sessions.store,
    runner: sessions.runner,
    hub: sessions.hub,
    home,
    notifier: issueNotifier,
  });
  assistantTools = createAssistantTools({
    home,
    issues,
    dispatcher,
    sessions: sessions.store,
    runner: sessions.runner,
    automations,
    log: assistantLog,
    hub: sessions.hub,
    getTurnContext: () => currentAssistantTurn,
    onReplySent: () => {
      if (currentAssistantTurn) repliedTurnId = currentAssistantTurn.turnId;
    },
    apps,
    extraTools,
  });
  if (options?.assistantBridge) {
    options.assistantBridge.recordInbound = (event) => {
      if (!event.message.trim()) return;
      const line = assistantLog.append("user", event.message, undefined, event.app);
      sessions.hub.broadcastAll({ type: "assistant:chat", line });
    };
    options.assistantBridge.enqueue = (event) => {
      assistantRuntime.enqueue({
        type: "chat",
        from: event.from,
        message: event.message,
        ...(event.user ? { user: event.user } : {}),
        ...(event.groupId ? { groupId: event.groupId } : {}),
      });
    };
  }
  const memoryDreams = createMemoryDreamStore({ home, now: options?.now });
  const memoryDreamEngine = createMemoryDreamEngine({
    home,
    sessions: sessions.store,
    runner: sessions.runner,
    draftRoot: path.join(getMuseHomeDir(home), "dreams", "drafts"),
    skillPass: true,
  });
  const memoryDreamScheduler = createMemoryDreamScheduler({
    home,
    store: memoryDreams,
    engine: memoryDreamEngine,
    memoryDirFor: (workdir) => resolveAutoMemoryDirectory(workdir),
    draftRoot: path.join(getMuseHomeDir(home), "dreams", "drafts"),
    runner: sessions.runner,
    sessions: sessions.store,
    resolveAssistantSessionId: () =>
      sessions.store.list().find((session) => session.origin === "assistant")?.id,
    now: options?.now,
    onChanged: () => sessions.hub.broadcastAll({ type: "memory-dream:changed" }),
    resolveAssistantWorkdir: () =>
      sessions.store.list().find((session) => session.origin === "assistant")
        ?.workdir,
  });

  const automationRuntime = createAutomationRuntime({
    store: automations,
    hub: sessions.hub,
    sessions: sessions.store,
    runner: sessions.runner,
    home,
    now: options?.now,
    issueStore: issues,
    onRunSettled: (run, automation) => {
      void (async () => {
        let summary: string | undefined;
        if (run.sessionId) {
          try {
            const text = lastAssistantText(
              await sessions.runner.getMessages(run.sessionId),
            );
            summary = text || undefined;
          } catch {
            summary = undefined;
          }
        }
        if (
          run.status !== "succeeded" &&
          run.status !== "failed" &&
          run.status !== "stopped" &&
          run.status !== "skipped"
        ) {
          return;
        }
        appendChatEvent({
          kind: "automation",
          automationId: automation.id,
          name: automation.name,
          status: run.status,
          ...(summary ? { summary } : {}),
          ...(run.error ? { error: run.error } : {}),
        });
        assistantRuntime.enqueue({
          type: "automation",
          automationId: automation.id,
          name: automation.name,
          runId: run.id,
          workdir: automation.workdir,
          status: run.status,
          trigger: run.trigger.type,
          mode: automation.mode === "remind" ? "remind" : "agent",
          instruction: automation.assistantHint.trim() || undefined,
          error: run.error,
          summary,
        });
      })();
    },
  });
  sessions.runner.setOnPermissionRequest((sessionId, request) => {
    dispatcher.handlePermissionRequest(sessionId, request);
  });
  sessions.runner.setOnCompactionChange((sessionId, isCompacting) => {
    if (!isCompacting) assistantRuntime.onCompactionSettled(sessionId);
    if (sessionId !== assistantSessionId()) return;
    sessions.hub.broadcastAll({
      type: "assistant:status",
      working: assistantRuntime.working(),
      compacting: isCompacting,
    });
  });
  sessions.runner.setOnTurnSettled((sessionId, result) => {
    void dispatcher.handleTurnSettled(sessionId, result);
    automationRuntime.handleTurnSettled(sessionId, result);
    memoryDreamScheduler.handleTurnSettled(sessionId, result);
    assistantRuntime.onAssistantTurnSettled(sessionId, result);
  });
  automationRuntime.start();
  memoryDreams.failStaleRunning("进程退出");
  memoryDreamScheduler.start();
  assistantHandoffScheduler.start();
  void assistantRuntime.start();
  dispatcher.start();
  const preparedPlugins = options?.preparedPlugins ?? [];
  return {
    ...sessions,
    home,
    registry,
    pluginRoutes: options?.pluginRoutes ?? [],
    settingsPanels: options?.settingsPanels ?? [],
    startHostPlugins(requestedMainPort: number) {
      return startPreparedPlugins(preparedPlugins, requestedMainPort, getLogger());
    },
    issueStore: issues,
    issueService,
    automationStore: automations,
    automationRuntime,
    memoryDreamStore: memoryDreams,
    memoryDreamScheduler,
    issueDispatcher: dispatcher,
    assistantLog,
    assistantRuntime,
    assistantHandoff,
  };
}

/** Load host plugins, register them, then build the app context. */
export async function openHostedAppContext(
  options?: CreateAppContextOptions,
): Promise<AppContext> {
  const home = resolveHome(options?.home);
  // Resolve on every write: the entry point configures the file logger after
  // this context exists, and a captured logger would be closed on reconfigure.
  const logger = livePluginLogger(() => getLogger());
  if (process.env.MUSE_NETEASE_PLUGIN !== "0" && resolveHostPluginSpecs(home) !== "none") {
    await syncNeteasePlugin({ home, logger });
  }
  const bridge = createAssistantBridge();
  const plugins = await loadHostPlugins(home, logger);
  const prepared = await prepareHostPlugins({ home, plugins, logger, bridge });
  if (prepared.prepared.some((slot) => slot.plugin.id === "netease")) {
    selectCodeMakerProvider(home);
  }
  return createAppContext({
    ...options,
    home,
    extraProviders: [
      ...(options?.extraProviders ?? []),
      ...prepared.contributions.providers,
    ],
    pluginRoutes: [
      ...(options?.pluginRoutes ?? []),
      ...prepared.contributions.routes,
    ],
    preparedPlugins: prepared.prepared,
    apps: prepared.contributions.apps,
    extraTools: prepared.contributions.tools,
    settingsPanels: prepared.contributions.panels,
    assistantBridge: bridge,
  });
}
