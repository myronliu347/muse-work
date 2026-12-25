import type { AssistantApp } from "@muse-work/plugin-sdk";
import { userMessageText } from "../../sessionRunner/serialization.js";
import { ASSISTANT_TEXT_MAX } from "../messages.js";
import {
  compactText,
  fail,
  localFile,
  ok,
  stringList,
  text,
  tool,
  type AssistantToolDeps,
} from "./toolKit.js";

const SEND_MESSAGE_BODY_MAX = 200;
const SEND_MESSAGE_FILES_MAX = 10;

function userWantsFullText(log: AssistantToolDeps["log"]): boolean {
  const messages = log.page({ limit: 50 }).messages;
  for (let i = messages.length - 1; i >= 0; i--) {
    const line = messages[i];
    if (line?.role !== "user") continue;
    return /写在聊天里|全文|不要附件/.test(line.message);
  }
  return false;
}

type SessionWindowLine = {
  id?: string;
  role: string;
  text: string;
  truncated?: true;
};

function windowSessionLines(
  messages: unknown[],
  before?: string,
): { messages: SessionWindowLine[]; omitted: number } {
  const lines: SessionWindowLine[] = [];
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const role = (message as { role?: string }).role;
    if (role !== "user" && role !== "assistant") continue;
    const content = userMessageText(message);
    if (!content) continue;
    const id = (message as { id?: string }).id;
    lines.push({
      ...(typeof id === "string" && id ? { id } : {}),
      role,
      text: content,
    });
  }

  let end = lines.length;
  if (before) {
    const index = lines.findIndex((line) => line.id === before);
    if (index >= 0) end = index;
  }

  const selected: SessionWindowLine[] = [];
  let used = 0;
  let oldest = end;
  for (let i = end - 1; i >= 0; i--) {
    const line = lines[i]!;
    const room = ASSISTANT_TEXT_MAX - used;
    if (room <= 0) break;
    const chars = [...line.text];
    if (chars.length <= room) {
      selected.push(line);
      used += chars.length;
      oldest = i;
      continue;
    }
    if (selected.length === 0) {
      selected.push({
        ...(line.id ? { id: line.id } : {}),
        role: line.role,
        text: chars.slice(chars.length - room).join(""),
        truncated: true,
      });
      oldest = i;
    }
    break;
  }
  selected.reverse();
  return { messages: selected, omitted: oldest };
}

function composeOutbound(message: string, extras: string[]): string {
  const lines: string[] = [];
  for (const extra of extras) {
    if (!message.includes(extra)) lines.push(extra);
  }
  return [message, ...lines].filter(Boolean).join("\n");
}

function issueMentionLabel(title: string): string {
  const cleaned = title.replace(/[\[\]\r\n]/g, " ").replace(/\s+/g, " ").trim();
  return cleaned || "Issue";
}

type AtTarget = { type: "issue" | "user"; id: string };

function parseAts(value: unknown): AtTarget[] | string {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return "ats 必须是数组";
  const ats: AtTarget[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return "ats 每一项都要有 type 和 id";
    const type = (item as { type?: unknown }).type;
    const id = text((item as { id?: unknown }).id);
    if (type !== "issue" && type !== "user") return "at type 只能是 issue 或 user";
    if (!id) return "at id required";
    ats.push({ type, id });
  }
  return ats;
}

function withIssueLead(message: string, lead: string, joiner: string): string {
  if (message === lead || message.startsWith(`${lead}${joiner}`) || message.startsWith(`${lead} `)) {
    return message;
  }
  return message ? `${lead}${joiner}${message}` : lead;
}

function truncateCodePoints(input: string, max: number): { text: string; truncated?: true } {
  const chars = [...input];
  if (chars.length <= max) return { text: input };
  return { text: chars.slice(0, max).join(""), truncated: true };
}

export function createMessageTools(deps: AssistantToolDeps) {
  const channels = deps.apps ?? [];
  const sendDescription = [
    "人只能看见这次调用。回合正文不会发出去，写在那里等于没说。短回复也走这里。这条只对人说话。app 为 muse。ats 用来 @；引用 Issue 任何渠道都能传，@ 人的类型看各 app 说明。本地图片和文件用 files 传绝对路径，链接用 links。正文超过 200 字且没有 files 会被拒绝。",
    ...channels.map((app) => app.description),
  ].join("");
  return [
    tool(
      "SendMessage",
      sendDescription,
      {
        type: "object",
        properties: {
          message: { type: "string" },
          app: { type: "string", enum: ["muse", ...(deps.apps ?? []).map((app) => app.id)] },
          user: { type: "string" },
          groupId: { type: "string" },
          ats: {
            type: "array",
            items: {
              type: "object",
              properties: {
                type: { type: "string", enum: ["issue", "user"] },
                id: { type: "string" },
              },
              required: ["type", "id"],
            },
            description:
              "引用 Issue 用 { type: issue, id }，任何渠道都能传：Muse 会渲染成可点击引用，其他渠道把标题写在正文开头。支持 @ 人的渠道（如 POPO 群）另按该 app 说明传 { type: user, id }。换了才加引用，跟上一条是同一条时不加。连着发几条不用每条都传。",
          },
          files: { type: "array", items: { type: "string" } },
          links: { type: "array", items: { type: "string" } },
        },
        required: ["message", "app"],
      },
      async (args) => {
        let message = typeof args.message === "string" ? args.message.trim() : "";
        const files = [...new Set(stringList(args.files))];
        const links = stringList(args.links);
        if (files.length > SEND_MESSAGE_FILES_MAX) {
          return fail(`最多 ${SEND_MESSAGE_FILES_MAX} 个文件`);
        }
        if (
          files.length === 0 &&
          [...message].length > SEND_MESSAGE_BODY_MAX &&
          !userWantsFullText(deps.log)
        ) {
          return fail(
            "正文超过 200 字。收成一两句，或把报告写成文件，用 files 附上绝对路径。",
          );
        }
        const parsedAts = parseAts(args.ats);
        if (typeof parsedAts === "string") return fail(parsedAts);
        const issueAts = parsedAts.filter((at) => at.type === "issue");
        const userAts = parsedAts.filter((at) => at.type === "user");
        let citedIssueId: string | undefined;
        // A stale @ is not a reason to drop the whole message: skip the missing
        // quote and let the assistant see a warning instead of a send failure.
        const missingAts: string[] = [];
        if (args.app === "muse" && userAts.length > 0) return fail("muse 只能 @ issue");
        if (issueAts.length > 0) {
          // Muse 用它渲染可点击引用；其他渠道把标题写进正文，同时把 issue
          // 从透传的 ats 里摘掉，插件只处理自己的 @ 人。
          const quotes: string[] = [];
          for (const at of issueAts) {
            const issue = deps.issues.getIssue(at.id);
            if (!issue) {
              missingAts.push(at.id);
              continue;
            }
            quotes.push(`> ${issueMentionLabel(issue.title)}`);
            citedIssueId = issue.id;
          }
          if (quotes.length > 0) {
            message = withIssueLead(message, quotes.join("\n"), "\n\n");
          }
        }
        const atsWarnings =
          missingAts.length > 0
            ? [`ignored missing issue ats: ${[...new Set(missingAts)].join(", ")}`]
            : [];
        if (!message && files.length === 0 && links.length === 0) return fail("message required");
        for (const filePath of files) {
          const problem = localFile(filePath);
          if (problem) return fail(problem);
        }
        const recordBody = composeOutbound(message, [...links, ...files]);
        if (args.app === "muse") {
          const line = deps.log.append(
            "assistant",
            recordBody,
            undefined,
            undefined,
            undefined,
            citedIssueId,
            undefined,
            files,
          );
          deps.hub.broadcastAll({ type: "assistant:chat", line });
          deps.onReplySent?.();
          return ok({
            line,
            ...(atsWarnings.length > 0 ? { warnings: atsWarnings } : {}),
          });
        }
        const channel = channels.find((app) => app.id === args.app);
        if (!channel) return fail(`unknown app: ${String(args.app ?? "")}`);
        let result: Awaited<ReturnType<AssistantApp["send"]>>;
        try {
          result = await channel.send({
            ...args,
            ats: userAts,
            message,
            files,
            links,
          });
        } catch (err: unknown) {
          return fail(err instanceof Error ? err.message : String(err));
        }
        if (!result.success) return fail(result.error || "send failed");
        let body: Record<string, unknown> = {};
        if (result.content) {
          try {
            const parsed = JSON.parse(result.content) as unknown;
            if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
          } catch {
            body = { content: result.content };
          }
        }
        if (result.line) {
          const line = deps.log.append(
            "assistant",
            result.line.message,
            undefined,
            result.line.app,
            result.line.msgIds,
            citedIssueId,
          );
          deps.hub.broadcastAll({ type: "assistant:chat", line });
          body.line = line;
        }
        if (atsWarnings.length > 0) {
          const existing = Array.isArray(body.warnings)
            ? (body.warnings as unknown[])
            : [];
          body.warnings = [...existing, ...atsWarnings];
        }
        deps.onReplySent?.();
        return { success: true, content: JSON.stringify(body) };
      },
      (params) => compactText(params.message),
    ),
    tool(
      "ReadSessionMessages",
      "查看一个会话的最近消息（worker / follow session / 自动化运行）。最多 8000 字，超长的最新一条只保留结尾。omitted 大于 0 表示前面还有消息，把本页最早一条的 id 作为 before 再查。sessionId、dispatchId、runId 至少给一个。",
      {
        type: "object",
        properties: {
          sessionId: { type: "string" },
          dispatchId: { type: "string" },
          runId: { type: "string" },
          before: { type: "string" },
        },
      },
      async (args) => {
        const sessionIdArg = text(args.sessionId);
        const dispatchId = text(args.dispatchId);
        const runId = text(args.runId);
        const before = text(args.before);
        if (!sessionIdArg && !dispatchId && !runId) {
          return fail("sessionId, dispatchId or runId required");
        }
        const readTexts = async (sessionId: string) => {
          const messages = await deps.runner.getMessages(sessionId);
          return windowSessionLines(messages, before);
        };
        const result: Record<string, unknown> = {};
        if (sessionIdArg) {
          result.messages = await readTexts(sessionIdArg);
        }
        if (dispatchId) {
          const dispatch = deps.issues.getDispatch(dispatchId);
          if (!dispatch) return fail("dispatch not found");
          result.messages = await readTexts(dispatch.workerId);
        }
        if (runId) {
          const run = deps.automations.getRun(runId);
          if (!run) return fail("not found");
          result.messages = run.sessionId ? await readTexts(run.sessionId) : [];
        }
        return ok(result);
      },
      (params) =>
        compactText(params.sessionId) ||
        compactText(params.dispatchId) ||
        compactText(params.runId),
    ),
    tool(
      "ListMuseMessages",
      "从最新一片往前查询对话记录。没有 app 的是 Muse 里的对话。",
      {
        type: "object",
        properties: {
          before: { type: "string" },
          q: { type: "string" },
          limit: { type: "number" },
        },
      },
      async (args) => {
        const before = text(args.before) || undefined;
        const limit = typeof args.limit === "number" ? args.limit : undefined;
        const q = text(args.q);
        const page = q
          ? deps.log.search({ q, before, limit })
          : deps.log.page({ before, limit });
        // 事件行是给界面看的记录，不是对话，别混进给模型的历史里。
        const messages = page.messages.filter((line) => !line.event);
        return ok({
          ...page,
          messages: messages.map((line) => {
            const clipped = truncateCodePoints(line.message, ASSISTANT_TEXT_MAX);
            const truncated =
              clipped.truncated ||
              ("truncated" in line && line.truncated === true);
            return {
              id: line.id,
              at: line.at,
              role: line.role,
              ...(line.app ? { app: line.app } : {}),
              ...(line.msgIds && line.msgIds.length > 0 ? { msgIds: line.msgIds } : {}),
              message: clipped.text,
              ...(truncated ? { truncated: true } : {}),
            };
          }),
        });
      },
      (params) => compactText(params.q),
    ),
  ];
}
