import type { Deliverable } from "./store.js";
import type {
  DispatchQuestion,
  Issue,
  IssueProgressNode,
  IssueQuestion,
  IssueStatus,
  IssueTask,
  IssueWorker,
  TaskDispatch,
} from "./types.js";
import { userMessageText } from "../sessionRunner/serialization.js";
import type { AssistantChatEvent } from "../assistant/messages.js";

export type IssueActor = "assistant" | { sessionId: string };
export type IssueActorOrUser = IssueActor | "user";

export type WorkerTurnOutcome = "succeeded" | "failed" | "blocked" | "idle" | "error";

export interface PermissionInfo {
  permissionId: string;
  dispatchId: string;
  issueId: string;
  taskId: string;
  sessionId: string;
  toolName: string;
  description: string;
  createdAt: number;
}

export interface IssueSnapshot {
  issue: Issue;
  tasks: IssueTask[];
  workers: IssueWorker[];
  activeDispatches: TaskDispatch[];
  pendingQuestions: DispatchQuestion[];
  progress: IssueProgressNode[];
  deliverables: Deliverable[];
}

type EventBase = { timestamp?: number; retry?: 1; turnError?: string };

export type AssistantWorkerTurnEvent = EventBase & {
  type: "worker-turn";
  issueId: string;
  taskId: string;
  dispatchId: string;
  outcome: WorkerTurnOutcome;
  result?: string;
  files?: string[];
  reason?: string;
  summary?: string;
};

export type AssistantWorkerStalledEvent = EventBase & {
  type: "worker-stalled";
  issueId: string;
  taskId: string;
  dispatchId: string;
  lastActivityAt: number;
};

export type AssistantWorkerQuestionEvent = EventBase & {
  type: "worker-question";
  questionId: string;
  dispatchId: string;
  issueId: string;
  taskId: string;
  question: string;
  options?: string[];
};

export type AssistantIssueAnswerEvent = EventBase & {
  type: "issue-answer";
  issueId: string;
  question: IssueQuestion;
  answer: string;
};

export type AssistantIssueClosedEvent = EventBase & {
  type: "issue-closed";
  issueId: string;
  title: string;
  status: "done" | "canceled";
  conclusion?: string;
  cancelReason?: string;
};

export type AssistantIssueChangedEvent = EventBase & {
  type: "issue-changed";
  issueId: string;
  title: string;
  status: IssueStatus;
  conclusion?: string;
  cancelReason?: string;
};

export type AssistantIssueSnapshotEvent = EventBase & {
  type: "issue-snapshot";
  issueId: string;
  snapshot: IssueSnapshot;
  snapshotText: string;
};

export type AssistantPermissionEvent = EventBase & {
  type: "permission";
  permissionId: string;
  dispatchId: string;
  issueId: string;
  taskId: string;
  sessionId: string;
  title?: string;
  workdir?: string;
  toolName: string;
  description: string;
  descriptionNote?: string;
};

export type IssueAssistantEvent =
  | AssistantWorkerTurnEvent
  | AssistantWorkerStalledEvent
  | AssistantWorkerQuestionEvent
  | AssistantIssueAnswerEvent
  | AssistantIssueClosedEvent
  | AssistantIssueChangedEvent
  | AssistantIssueSnapshotEvent
  | AssistantPermissionEvent;

export interface WorkerTurnPayload {
  issueId: string;
  taskId: string;
  dispatchId: string;
  outcome: WorkerTurnOutcome;
  result?: string;
  files?: string[];
  reason?: string;
  summary?: string;
}

export interface IssueNotifier {
  workerTurn(payload: WorkerTurnPayload): void;
  workerQuestion(payload: {
    issueId: string;
    taskId: string;
    question: DispatchQuestion;
  }): void;
  workerStalled(payload: {
    issueId: string;
    taskId: string;
    dispatchId: string;
    lastActivityAt: number;
  }): void;
  issueAnswer(payload: {
    issue: Issue;
    question: IssueQuestion;
    answer: string;
    actor: IssueActorOrUser;
  }): void;
  issueClosed(payload: {
    issue: Issue;
    actor: IssueActorOrUser;
  }): void;
  issueChanged(payload: { issue: Issue; actor: IssueActorOrUser }): void;
  issueSnapshot(payload: { issue: Issue; snapshot: IssueSnapshot }): void;
  permission(payload: { issue: Issue; info: PermissionInfo }): void;
}

export const NOOP_ISSUE_NOTIFIER: IssueNotifier = {
  workerTurn() {},
  workerQuestion() {},
  workerStalled() {},
  issueAnswer() {},
  issueClosed() {},
  issueChanged() {},
  issueSnapshot() {},
  permission() {},
};

/** Text of the last assistant message (nested tool sub-messages included). */
export function lastAssistantText(
  messages: unknown[],
  maxChars = 8_000,
  includeNested = true,
): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (!message || typeof message !== "object") continue;
    if ((message as { role?: string }).role !== "assistant") continue;
    const nestedParts: string[] = [];
    if (includeNested) {
      const blocks = (message as { blocks?: unknown[] }).blocks;
      if (Array.isArray(blocks)) {
        for (const block of blocks) {
          if (!block || typeof block !== "object") continue;
          const nested = (block as { nestedMessages?: unknown[] }).nestedMessages;
          if (!Array.isArray(nested) || nested.length === 0) continue;
          const inner = lastAssistantText(nested, maxChars, includeNested);
          if (inner) nestedParts.push(inner);
        }
      }
    }
    const own = userMessageText(message);
    const text = [...nestedParts, own].filter(Boolean).join("\n\n");
    if (!text) continue;
    if (text.length <= maxChars) return text;
    return `${text.slice(0, maxChars)}\n…（结论已截断）`;
  }
  return "";
}

function linesOf(fields: Array<[string, string | number | undefined]>): string {
  return fields
    .filter(([, value]) => value !== undefined && value !== "")
    .map(([key, value]) => `${key}: ${value}`)
    .join("\n");
}

function eventFields(event: IssueAssistantEvent): Array<[string, string | number | undefined]> {
  const timestamp = event.timestamp === undefined ? undefined : event.timestamp;
  switch (event.type) {
    case "worker-turn":
      return [
        ["type", event.type],
        ["timestamp", timestamp],
        ["issueId", event.issueId],
        ["taskId", event.taskId],
        ["dispatchId", event.dispatchId],
        ["outcome", event.outcome],
        ["result", event.result],
        ["files", event.files?.join(", ")],
        ["reason", event.reason],
        ["summary", event.summary],
      ];
    case "worker-stalled":
      return [
        ["type", event.type],
        ["timestamp", timestamp],
        ["issueId", event.issueId],
        ["taskId", event.taskId],
        ["dispatchId", event.dispatchId],
        ["lastActivityAt", event.lastActivityAt],
      ];
    case "worker-question":
      return [
        ["type", event.type],
        ["timestamp", timestamp],
        ["questionId", event.questionId],
        ["dispatchId", event.dispatchId],
        ["issueId", event.issueId],
        ["taskId", event.taskId],
        ["question", event.question],
        ["options", event.options?.join(" | ")],
      ];
    case "issue-answer":
      return [
        ["type", event.type],
        ["timestamp", timestamp],
        ["issueId", event.issueId],
        ["question", event.question.text],
        ["options", event.question.options.join(" | ")],
        ["answer", event.answer],
      ];
    case "issue-closed":
      return [
        ["type", event.type],
        ["timestamp", timestamp],
        ["issueId", event.issueId],
        ["title", event.title],
        ["status", event.status],
        ["conclusion", event.conclusion],
        ["cancelReason", event.cancelReason],
      ];
    case "issue-changed":
      return [
        ["type", event.type],
        ["timestamp", timestamp],
        ["issueId", event.issueId],
        ["title", event.title],
        ["status", event.status],
        ["conclusion", event.conclusion],
        ["cancelReason", event.cancelReason],
      ];
    case "issue-snapshot":
      return [
        ["type", event.type],
        ["timestamp", timestamp],
        ["issueId", event.issueId],
      ];
    case "permission":
      return [
        ["type", event.type],
        ["timestamp", timestamp],
        ["permissionId", event.permissionId],
        ["dispatchId", event.dispatchId],
        ["issueId", event.issueId],
        ["taskId", event.taskId],
        ["sessionId", event.sessionId],
        ["toolName", event.toolName],
        ["description", event.description],
      ];
  }
}

/** Plain text form used for the manual follow session's system messages. */
export function formatIssueEvent(event: IssueAssistantEvent): string {
  if (event.type === "issue-snapshot") {
    return linesOf(eventFields(event)) + "\n\n" + event.snapshotText;
  }
  return linesOf(eventFields(event));
}

export function formatIssueSnapshotText(snapshot: IssueSnapshot): string {
  const { issue } = snapshot;
  const out: string[] = [];
  out.push(`Issue ${issue.id}`);
  out.push(`标题：${issue.title}`);
  out.push(`类型：${issue.type} · 状态：${issue.status} · 跟进：${issue.followMode}`);
  if (issue.followSessionId) out.push(`绑定跟进会话：${issue.followSessionId}`);
  if (issue.question) {
    out.push(`问题：${issue.question.text}`);
    out.push(`选项：${issue.question.options.join(" | ")}`);
  }
  if (issue.answer) out.push(`已回答：${issue.answer}`);
  if (issue.waitReason) out.push(`等待原因：${issue.waitReason}`);
  if (issue.conclusion) out.push(`结论：${issue.conclusion}`);
  if (issue.cancelReason) out.push(`取消原因：${issue.cancelReason}`);
  out.push("");
  out.push(`描述：\n${issue.description.trim() || "（无）"}`);
  out.push("");
  out.push(`Tasks（${snapshot.tasks.length}）：`);
  for (const task of snapshot.tasks) {
    out.push(
      `- [${task.status}] ${task.title}（${task.id}）` +
        (task.deps.length > 0 ? ` deps: ${task.deps.join(",")}` : ""),
    );
    if (task.spec.trim()) out.push(`  spec: ${task.spec.trim()}`);
    if (task.result) out.push(`  result: ${task.result}`);
    if (task.files?.length) out.push(`  files: ${task.files.join(", ")}`);
    if (task.reason) out.push(`  reason: ${task.reason}`);
  }
  if (snapshot.tasks.length === 0) out.push("（无）");
  out.push("");
  out.push(`活跃 Dispatch（${snapshot.activeDispatches.length}）：`);
  for (const dispatch of snapshot.activeDispatches) {
    out.push(
      `- ${dispatch.id} · task ${dispatch.taskId} · worker ${dispatch.workerId} · ${dispatch.status} · lastActivityAt ${dispatch.lastActivityAt}`,
    );
  }
  if (snapshot.activeDispatches.length === 0) out.push("（无）");
  if (snapshot.pendingQuestions.length > 0) {
    out.push("");
    out.push("待回答问题：");
    for (const question of snapshot.pendingQuestions) {
      out.push(
        `- ${question.id} · dispatch ${question.dispatchId}：${question.text}` +
          (question.options?.length ? `（${question.options.join(" | ")}）` : ""),
      );
    }
  }
  out.push("");
  out.push(`交付产物（${snapshot.deliverables.length}）：`);
  for (const item of snapshot.deliverables) {
    out.push(
      item.source === "manual"
        ? `- ${item.path}（人工跟进${item.note ? ` · ${item.note}` : ""}）`
        : `- ${item.path}（task ${item.taskId} · ${item.taskTitle}）`,
    );
  }
  if (snapshot.deliverables.length === 0) out.push("（无）");
  out.push("");
  out.push("最近进展（新→旧）：");
  for (const node of snapshot.progress) {
    out.push(`- [${node.kind}] ${node.summary}`);
  }
  if (snapshot.progress.length === 0) out.push("（无）");
  return out.join("\n");
}

function isSessionActor(actor: IssueActorOrUser, sessionId: string): boolean {
  return typeof actor === "object" && actor.sessionId === sessionId;
}

export function createIssueEventRouter(options: {
  getIssue: (id: string) => Issue | undefined;
  enqueue: (event: IssueAssistantEvent) => void;
  sendToSession: (sessionId: string, text: string) => void;
  /** Append an event card to the assistant transcript. */
  onChatEvent?: (event: AssistantChatEvent) => void;
  getTaskCounts?: (issueId: string) => { done: number; total: number };
}): IssueNotifier {
  function enqueueAssistant(event: IssueAssistantEvent): void {
    options.enqueue(event);
  }

  function manualFollower(issue: Issue): string | undefined {
    return issue.followMode === "manual" ? issue.followSessionId : undefined;
  }

  function deliverToFollower(issue: Issue, event: IssueAssistantEvent): void {
    if (issue.followMode === "assistant") {
      enqueueAssistant(event);
      return;
    }
    const sessionId = manualFollower(issue);
    if (sessionId) options.sendToSession(sessionId, formatIssueEvent(event));
  }

  return {
    workerTurn(payload) {
      const issue = options.getIssue(payload.issueId);
      if (!issue) return;
      deliverToFollower(issue, { type: "worker-turn", ...payload });
      if (issue.followMode === "assistant") {
        const counts = options.getTaskCounts?.(issue.id) ?? { done: 0, total: 0 };
        options.onChatEvent?.({
          kind: "issue-turn",
          issueId: issue.id,
          title: issue.title,
          done: counts.done,
          total: counts.total,
          type: issue.type,
        });
      }
    },
    workerQuestion(payload) {
      const issue = options.getIssue(payload.issueId);
      if (!issue) return;
      deliverToFollower(issue, {
        type: "worker-question",
        questionId: payload.question.id,
        dispatchId: payload.question.dispatchId,
        issueId: payload.issueId,
        taskId: payload.taskId,
        question: payload.question.text,
        ...(payload.question.options ? { options: payload.question.options } : {}),
      });
    },
    workerStalled(payload) {
      const issue = options.getIssue(payload.issueId);
      if (!issue) return;
      deliverToFollower(issue, { type: "worker-stalled", ...payload });
    },
    issueAnswer({ issue, question, answer, actor }) {
      if (issue.followMode === "assistant") {
        if (actor !== "assistant") {
          enqueueAssistant({ type: "issue-answer", issueId: issue.id, question, answer });
        }
        return;
      }
      const sessionId = manualFollower(issue);
      if (!sessionId || isSessionActor(actor, sessionId)) return;
      options.sendToSession(
        sessionId,
        formatIssueEvent({
          type: "issue-answer",
          issueId: issue.id,
          question,
          answer,
        }),
      );
    },
    issueClosed({ issue, actor }) {
      const status = issue.status === "canceled" ? "canceled" : "done";
      const event: AssistantIssueClosedEvent = {
        type: "issue-closed",
        issueId: issue.id,
        title: issue.title,
        status,
        ...(issue.conclusion ? { conclusion: issue.conclusion } : {}),
        ...(issue.cancelReason ? { cancelReason: issue.cancelReason } : {}),
      };
      if (actor !== "assistant") enqueueAssistant(event);
      const sessionId = manualFollower(issue);
      if (sessionId && !isSessionActor(actor, sessionId)) {
        options.sendToSession(sessionId, formatIssueEvent(event));
      }
    },
    issueChanged({ issue, actor }) {
      const event: AssistantIssueChangedEvent = {
        type: "issue-changed",
        issueId: issue.id,
        title: issue.title,
        status: issue.status,
        ...(issue.conclusion ? { conclusion: issue.conclusion } : {}),
        ...(issue.cancelReason ? { cancelReason: issue.cancelReason } : {}),
      };
      if (issue.followMode === "assistant") {
        if (actor !== "assistant") enqueueAssistant(event);
        return;
      }
      const sessionId = manualFollower(issue);
      if (sessionId && !isSessionActor(actor, sessionId)) {
        options.sendToSession(sessionId, formatIssueEvent(event));
      }
    },
    issueSnapshot({ issue, snapshot }) {
      const event: AssistantIssueSnapshotEvent = {
        type: "issue-snapshot",
        issueId: issue.id,
        snapshot,
        snapshotText: formatIssueSnapshotText(snapshot),
      };
      if (issue.followMode === "assistant") {
        enqueueAssistant(event);
        return;
      }
      const sessionId = manualFollower(issue);
      if (sessionId) options.sendToSession(sessionId, formatIssueEvent(event));
    },
    permission({ issue, info }) {
      const current = options.getIssue(issue.id) ?? issue;
      deliverToFollower(current, {
        type: "permission",
        permissionId: info.permissionId,
        dispatchId: info.dispatchId,
        issueId: info.issueId,
        taskId: info.taskId,
        sessionId: info.sessionId,
        title: issue.title,
        toolName: info.toolName,
        description: info.description,
      });
    },
  };
}
