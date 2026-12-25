import { ASSISTANT_TEXT_MAX } from "./messages.js";
import type { IssueAssistantEvent } from "../issue/events.js";

export type AssistantChatEvent = {
  type: "chat";
  from: string;
  message: string;
  user?: string;
  groupId?: string;
  images?: Array<{ data: string; mediaType: string }>;
  /** 事件触发时的毫秒时间戳。 */
  timestamp?: number;
  retry?: 1;
  turnError?: string;
};

export type AssistantAutomationEvent = {
  type: "automation";
  automationId: string;
  name: string;
  runId: string;
  workdir: string;
  status: "succeeded" | "failed" | "stopped" | "skipped";
  trigger: "cron" | "once" | "issue" | "manual";
  /** agent 有执行会话；remind 只是到点把 instruction 交给助手。 */
  mode: "agent" | "remind";
  /** 注册规则时留给助手的话。 */
  instruction?: string;
  error?: string;
  summary?: string;
  /** 事件触发时的毫秒时间戳。 */
  timestamp?: number;
  retry?: 1;
  turnError?: string;
};

export type AssistantEvent =
  | AssistantChatEvent
  | IssueAssistantEvent
  | AssistantAutomationEvent;

export type AssistantQueueView = {
  type: "chat" | "issue" | "automation" | "permission";
  title: string;
  /** 事件触发时的毫秒时间戳。没有则客户端留空时间。 */
  timestamp?: number;
  retry?: true;
  active?: true;
};

function queueView(
  view: AssistantQueueView,
  timestamp: number | undefined,
): AssistantQueueView {
  return typeof timestamp === "number" ? { ...view, timestamp } : view;
}

function clipQueueText(text: string): string {
  const chars = [...text.replace(/\s+/g, " ").trim()];
  if (chars.length <= 80) return chars.join("");
  return `${chars.slice(0, 80).join("")}…`;
}

export function collectQueueLabels(
  apps: Array<{ queueLabels?: Record<string, string> }>,
): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const app of apps) {
    for (const [from, label] of Object.entries(app.queueLabels ?? {})) {
      const key = from.trim();
      const text = label.trim();
      if (key && text) labels[key] = text;
    }
  }
  return labels;
}

function chatSourceLabel(from: string | undefined, queueLabels: Record<string, string>): string {
  if (!from || from === "muse") return "Muse";
  return queueLabels[from]?.trim() || from;
}

export function viewAssistantEvent(
  event: AssistantEvent,
  queueLabels: Record<string, string> = {},
): AssistantQueueView {
  const retry = event.retry === 1 ? ({ retry: true } as const) : {};
  if (event.type === "chat") {
    const who = chatSourceLabel(event.from, queueLabels);
    const body = clipQueueText(event.message) || (event.images?.length ? "图片" : "空消息");
    return queueView({ type: "chat", title: `${who}：${body}`, ...retry }, event.timestamp);
  }
  if (event.type === "automation") {
    return queueView(
      {
        type: "automation",
        title: `${event.name} · ${event.status}`,
        ...retry,
      },
      event.timestamp,
    );
  }
  if (event.type === "permission") {
    return queueView(
      {
        type: "permission",
        title: `${event.title || event.issueId} · ${event.toolName}`,
        ...retry,
      },
      event.timestamp,
    );
  }
  switch (event.type) {
    case "worker-turn":
      return queueView(
        {
          type: "issue",
          title: `worker-turn · ${event.outcome}${
            event.summary ? ` · ${clipQueueText(event.summary)}` : ""
          }`,
          ...retry,
        },
        event.timestamp,
      );
    case "worker-stalled":
      return queueView(
        { type: "issue", title: `worker-stalled · ${event.dispatchId}`, ...retry },
        event.timestamp,
      );
    case "worker-question":
      return queueView(
        {
          type: "issue",
          title: `worker-question · ${clipQueueText(event.question)}`,
          ...retry,
        },
        event.timestamp,
      );
    case "issue-answer":
      return queueView(
        {
          type: "issue",
          title: `issue-answer · ${clipQueueText(event.answer)}`,
          ...retry,
        },
        event.timestamp,
      );
    case "issue-closed":
      return queueView(
        {
          type: "issue",
          title: `${event.title || event.issueId} · ${
            event.status === "done" ? "已完成" : "已取消"
          }`,
          ...retry,
        },
        event.timestamp,
      );
    case "issue-changed":
      return queueView(
        {
          type: "issue",
          title: `${event.title || event.issueId} · ${event.status}`,
          ...retry,
        },
        event.timestamp,
      );
    case "issue-snapshot":
      return queueView(
        {
          type: "issue",
          title: `${event.snapshot.issue.title || event.issueId} · Issue 快照`,
          ...retry,
        },
        event.timestamp,
      );
  }
}

export const ASSISTANT_DESCRIPTION_NOTE =
  "description 在这里被截断了。拿不准就问用户，不要凭被截断的参数做决定。";

function truncateCodePoints(text: string, max: number): { text: string; truncated: boolean } {
  const chars = [...text];
  if (chars.length <= max) return { text, truncated: false };
  return { text: chars.slice(0, max).join(""), truncated: true };
}

/** 本地时间，带时区偏移，给模型看这条事件是什么时候触发的。 */
export function formatEventTimestamp(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  return [
    date.getFullYear(),
    "-",
    pad(date.getMonth() + 1),
    "-",
    pad(date.getDate()),
    "T",
    pad(date.getHours()),
    ":",
    pad(date.getMinutes()),
    ":",
    pad(date.getSeconds()),
    sign,
    pad(Math.floor(abs / 60)),
    ":",
    pad(abs % 60),
  ].join("");
}

function linesOf(fields: Array<[string, string | number | undefined]>): string {
  return fields
    .filter(([, value]) => value !== undefined && value !== "")
    .map(([key, value]) => `${key}: ${value}`)
    .join("\n");
}

function eventLines(
  event: Exclude<AssistantEvent, AssistantChatEvent | AssistantAutomationEvent>,
): Array<[string, string | number | undefined]> {
  const timestamp =
    event.timestamp === undefined ? undefined : formatEventTimestamp(event.timestamp);
  switch (event.type) {
    case "permission": {
      const description = truncateCodePoints(event.description, ASSISTANT_TEXT_MAX);
      return [
        ["type", "permission"],
        ["timestamp", timestamp],
        ["permissionId", event.permissionId],
        ["dispatchId", event.dispatchId],
        ["issueId", event.issueId],
        ["taskId", event.taskId],
        ["sessionId", event.sessionId],
        ["toolName", event.toolName],
        ["description", description.text],
        [
          "descriptionNote",
          description.truncated ? ASSISTANT_DESCRIPTION_NOTE : event.descriptionNote,
        ],
      ];
    }
    case "worker-turn":
      return [
        ["type", "worker-turn"],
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
        ["type", "worker-stalled"],
        ["timestamp", timestamp],
        ["issueId", event.issueId],
        ["taskId", event.taskId],
        ["dispatchId", event.dispatchId],
        ["lastActivityAt", event.lastActivityAt],
      ];
    case "worker-question":
      return [
        ["type", "worker-question"],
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
        ["type", "issue-answer"],
        ["timestamp", timestamp],
        ["issueId", event.issueId],
        ["question", event.question.text],
        ["options", event.question.options.join(" | ")],
        ["answer", event.answer],
      ];
    case "issue-closed":
      return [
        ["type", "issue-closed"],
        ["timestamp", timestamp],
        ["issueId", event.issueId],
        ["title", event.title],
        ["status", event.status],
        ["conclusion", event.conclusion],
        ["cancelReason", event.cancelReason],
      ];
    case "issue-changed":
      return [
        ["type", "issue-changed"],
        ["timestamp", timestamp],
        ["issueId", event.issueId],
        ["title", event.title],
        ["status", event.status],
        ["conclusion", event.conclusion],
        ["cancelReason", event.cancelReason],
      ];
    case "issue-snapshot":
      return [
        ["type", "issue-snapshot"],
        ["timestamp", timestamp],
        ["issueId", event.issueId],
        ["snapshot", event.snapshotText],
      ];
  }
}

export function formatAssistantEvent(event: AssistantEvent): string {
  let body: string;
  if (event.type === "chat") {
    body = linesOf([
      ["type", "chat"],
      ["timestamp", event.timestamp === undefined ? undefined : formatEventTimestamp(event.timestamp)],
      ["from", event.from],
      ["message", event.message],
      ["user", event.user],
      ["groupId", event.groupId],
      ["images", event.images && event.images.length > 0 ? String(event.images.length) : undefined],
    ]);
  } else if (event.type === "automation") {
    body = linesOf([
      ["type", "automation"],
      ["timestamp", event.timestamp === undefined ? undefined : formatEventTimestamp(event.timestamp)],
      ["automationId", event.automationId],
      ["name", event.name],
      ["runId", event.runId],
      ["workdir", event.workdir],
      ["status", event.status],
      ["trigger", event.trigger],
      ["mode", event.mode],
      ["instruction", event.instruction],
      ["error", event.error],
      ["summary", event.summary],
    ]);
  } else {
    body = linesOf(eventLines(event));
  }
  if (event.retry !== 1) return body;
  return `${body}\nretry: 1\nerror: ${event.turnError ?? ""}`;
}

export function formatAssistantEvents(events: AssistantEvent[]): string {
  return events.map((event) => formatAssistantEvent(event)).join("\n\n");
}
