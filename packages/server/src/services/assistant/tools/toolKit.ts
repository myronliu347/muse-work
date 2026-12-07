import fs from "node:fs";
import path from "node:path";
import type { ToolPlugin, ToolResult } from "@muse-work/agent";
import type { IssueStore } from "../../issueStore.js";
import type { SessionStore } from "../../sessionStore.js";
import type { SessionRunner } from "../../sessionRunner/index.js";
import type { AutomationStore } from "../../automationStore.js";
import type { WsHub } from "../../wsHub.js";
import type { AssistantChatEvent, createAssistantMessageLog } from "../messages.js";
import { openIssueSession } from "../../issueOpen.js";
import type { ServerWorktree } from "../../gitWorktree.js";
import type { TavilyOptions } from "../tavily.js";
import type { IssueUpdate, IssueUpdateInput } from "../../issueProgress.js";
import type { AssistantTurnContext } from "../runtime.js";

type Log = ReturnType<typeof createAssistantMessageLog>;

export type AssistantToolDeps = {
  home: string;
  issues: IssueStore;
  sessions: SessionStore;
  runner: SessionRunner;
  automations: AutomationStore;
  log: Log;
  hub: WsHub;
  recordIssueUpdate?: (
    issueId: string,
    input: IssueUpdateInput,
    opts?: { allowClosed?: boolean },
  ) => IssueUpdate | undefined;
  getTurnContext?: () => AssistantTurnContext | undefined;
  /** SendMessage 成功时调用，用来判断这一轮有没有回过人。 */
  onReplySent?: () => void;
  apps?: import("@muse-work/plugin-sdk").AssistantApp[];
  extraTools?: import("@muse-work/plugin-sdk").AssistantTool[];
  openIssue?: typeof openIssueSession;
  /** 测试可替换。缺省时服务器自己执行 git worktree add。 */
  createWorktree?: (args: { workdir: string; baseBranch?: string }) => Promise<ServerWorktree>;
  /** 测试可替换 Tavily 的密钥和 fetch。 */
  tavily?: TavilyOptions;
};

/** 事件行写进聊天记录并广播；界面按卡片/系统行渲染。 */
export function emitChatEvent(deps: AssistantToolDeps, event: AssistantChatEvent): void {
  const line = deps.log.appendEvent(event);
  deps.hub.broadcastAll({ type: "assistant:chat", line });
}

export function fail(error: string): ToolResult {
  return { success: false, content: "", error };
}

export function ok(value: unknown): ToolResult {
  return { success: true, content: JSON.stringify(value) };
}

export function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function messageIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
}

export function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const items: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed) items.push(trimmed);
  }
  return items;
}

/** 附件必须是存在的本地绝对路径；有问题时返回给模型看的说明。 */
export function localFile(filePath: string): string | undefined {
  if (!path.isAbsolute(filePath)) return `need an absolute path: ${filePath}`;
  try {
    if (!fs.statSync(filePath).isFile()) return `file not found: ${filePath}`;
  } catch {
    return `file not found: ${filePath}`;
  }
  return undefined;
}

export function compactText(value: unknown, max = 80): string {
  const raw = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!raw) return "";
  const chars = [...raw];
  return chars.length <= max ? raw : `${chars.slice(0, max).join("")}…`;
}

export function tool(
  name: string,
  description: string,
  parameters: Record<string, unknown>,
  run: (args: Record<string, unknown>) => Promise<ToolResult>,
  formatCompactParams: (params: Record<string, unknown>) => string,
): ToolPlugin {
  return {
    name,
    config: {
      type: "function",
      function: { name, description, parameters },
    },
    execute: (args) => run(args),
    formatCompactParams: (params) => formatCompactParams(params),
  };
}
