import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureDefaultConfigs } from "../../src/services/agentConfig.js";
import { createSessionStore, type SessionStore } from "../../src/services/sessionStore.js";
import { createIssueStore, type IssueStore } from "../../src/services/issue/store.js";
import { createIssueService, type IssueService } from "../../src/services/issue/service.js";
import { createIssueFollow } from "../../src/services/issue/follow.js";
import { createIssueDispatcher, type IssueDispatcher } from "../../src/services/issue/dispatcher.js";
import type { AssistantChatEvent } from "../../src/services/assistant/messages.js";
import type {
  IssueNotifier,
  PermissionInfo,
  WorkerTurnPayload,
} from "../../src/services/issue/events.js";

export interface CapturedNotice {
  kind: string;
  payload: unknown;
}

export interface FakeRunner {
  sent: Array<{ sessionId: string; content: string }>;
  aborts: string[];
  respondCalls: Array<{ sessionId: string; permissionId: string; behavior: string }>;
  pending: Set<string>;
  messages: unknown[];
  failSend: string | undefined;
  runner: {
    sendMessage: (
      sessionId: string,
      content: string,
      images?: unknown,
      source?: string,
    ) => Promise<{ accepted: true }>;
    abortMessage: (sessionId: string) => Promise<{ ok: true }>;
    getMessages: (sessionId: string) => Promise<unknown[]>;
    getMessagePage: (
      sessionId: string,
      opts?: { limit?: number },
    ) => Promise<{ messages: unknown[]; hasMore: boolean }>;
    respondPermission: (
      sessionId: string,
      permissionId: string,
      decision: unknown,
    ) => Promise<{ ok: true }>;
    isPermissionPending: (sessionId: string, permissionId: string) => boolean;
  };
}

export function createFakeRunner(): FakeRunner {
  const fake: FakeRunner = {
    sent: [],
    aborts: [],
    respondCalls: [],
    pending: new Set(),
    messages: [],
    failSend: undefined,
    runner: {
      async sendMessage(sessionId, content) {
        if (fake.failSend) throw new Error(fake.failSend);
        fake.sent.push({ sessionId, content });
        return { accepted: true };
      },
      async abortMessage(sessionId) {
        fake.aborts.push(sessionId);
        return { ok: true };
      },
      async getMessages() {
        return fake.messages;
      },
      async getMessagePage(_sessionId, opts) {
        const limit = opts?.limit ?? 50;
        return {
          messages: fake.messages.slice(-limit),
          hasMore: fake.messages.length > limit,
        };
      },
      async respondPermission(sessionId, permissionId, decision) {
        fake.respondCalls.push({
          sessionId,
          permissionId,
          behavior: (decision as { behavior: string }).behavior,
        });
        fake.pending.delete(`${sessionId}:${permissionId}`);
        return { ok: true };
      },
      isPermissionPending(sessionId, permissionId) {
        return fake.pending.has(`${sessionId}:${permissionId}`);
      },
    },
  };
  return fake;
}

export function createCaptureNotifier(): {
  notifier: IssueNotifier;
  notices: CapturedNotice[];
  workerTurns(): WorkerTurnPayload[];
  permissions(): PermissionInfo[];
} {
  const notices: CapturedNotice[] = [];
  const notifier: IssueNotifier = {
    workerTurn(payload) {
      notices.push({ kind: "workerTurn", payload });
    },
    workerQuestion(payload) {
      notices.push({ kind: "workerQuestion", payload });
    },
    workerStalled(payload) {
      notices.push({ kind: "workerStalled", payload });
    },
    issueAnswer(payload) {
      notices.push({ kind: "issueAnswer", payload });
    },
    issueClosed(payload) {
      notices.push({ kind: "issueClosed", payload });
    },
    issueChanged(payload) {
      notices.push({ kind: "issueChanged", payload });
    },
    issueSnapshot(payload) {
      notices.push({ kind: "issueSnapshot", payload });
    },
    permission(payload) {
      notices.push({ kind: "permission", payload });
    },
  };
  return {
    notifier,
    notices,
    workerTurns: () =>
      notices
        .filter((notice) => notice.kind === "workerTurn")
        .map((notice) => notice.payload as WorkerTurnPayload),
    permissions: () =>
      notices
        .filter((notice) => notice.kind === "permission")
        .map((notice) => (notice.payload as { info: PermissionInfo }).info),
  };
}

export interface CoreEnv {
  home: string;
  workdir: string;
  store: IssueStore;
  sessions: SessionStore;
  service: IssueService;
  notices: CapturedNotice[];
  notifier: IssueNotifier;
  aborted: string[];
  close(): void;
}

export function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function createCoreEnv(opts: {
  now?: () => number;
  onChatEvent?: (event: AssistantChatEvent) => void;
  cleanupWorktrees?: (issue: Issue) => void | Promise<unknown>;
} = {}): CoreEnv {
  const home = tempDir("muse-issue-home-");
  const workdir = tempDir("muse-issue-workdir-");
  ensureDefaultConfigs(home);
  const store = createIssueStore({
    home,
    ...(opts.now ? { now: opts.now } : {}),
  });
  const sessions = createSessionStore({ home });
  const follow = createIssueFollow({ home, store, sessions });
  const capture = createCaptureNotifier();
  const aborted: string[] = [];
  const service = createIssueService({
    store,
    notifier: capture.notifier,
    follow,
    abortWorker: (sessionId) => {
      aborted.push(sessionId);
      return Promise.resolve({ ok: true });
    },
    sessionSummary: (sessionId) => {
      const session = sessions.get(sessionId);
      if (!session) return null;
      return {
        id: session.id,
        title: session.title,
        status: session.status,
        workdir: session.workdir,
        lastActiveAt: session.lastActiveAt,
      };
    },
    onChange: () => undefined,
    ...(opts.onChatEvent ? { onChatEvent: opts.onChatEvent } : {}),
    ...(opts.cleanupWorktrees ? { cleanupWorktrees: opts.cleanupWorktrees } : {}),
  });
  return {
    home,
    workdir,
    store,
    sessions,
    service,
    notices: capture.notices,
    notifier: capture.notifier,
    aborted,
    close() {
      store.close();
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(workdir, { recursive: true, force: true });
    },
  };
}

export interface DispatcherEnv extends CoreEnv {
  dispatcher: IssueDispatcher;
  fake: FakeRunner;
  broadcasts: unknown[];
}

export function createDispatcherEnv(
  opts: { now?: () => number } = {},
): DispatcherEnv {
  const core = createCoreEnv(opts);
  const fake = createFakeRunner();
  const broadcasts: unknown[] = [];
  const dispatcher = createIssueDispatcher({
    store: core.store,
    service: core.service,
    sessions: core.sessions,
    runner: fake.runner as never,
    hub: {
      broadcastAll: (event: { type: "issue:changed" }) => {
        broadcasts.push(event);
      },
    },
    home: core.home,
    notifier: core.notifier,
    ...(opts.now ? { now: opts.now } : {}),
  });
  return { ...core, dispatcher, fake, broadcasts };
}

export function makeSession(
  env: CoreEnv,
  options: { title?: string; workdir?: string; origin?: "user" | "assistant" | "automation" } = {},
) {
  return env.sessions.create({
    workdir: options.workdir ?? env.workdir,
    model: "test-model",
    title: options.title ?? "测试会话",
    ...(options.origin ? { origin: options.origin } : {}),
  });
}
