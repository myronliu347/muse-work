import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getMuseHomeDir } from "@muse-work/provider";

export const ASSISTANT_SLICE_BYTES = 1_048_576;
export const ASSISTANT_PAGE_SIZE = 50;
export const ASSISTANT_SEARCH_MAX_FILES = 8;
export const ASSISTANT_SEARCH_MAX_BYTES = 8_388_608;
export const ASSISTANT_TEXT_MAX = 8000;

export type MuseChatRole = "user" | "assistant";

export interface MuseChatImage {
  data: string;
  mediaType: string;
}

export interface MuseChatLine {
  id: string;
  at: number;
  role: MuseChatRole;
  message: string;
  images?: MuseChatImage[];
  /** 这条消息来自哪个渠道。缺省表示 Muse 里的对话。 */
  app?: string;
  /** 渠道发出去的消息 id，用来撤回。 */
  msgIds?: string[];
  /** 这句在说的 Issue。用于进展归属，以及引用标题的点击跳转。 */
  issueId?: string;
  /** 助手本轮的 id；同一轮的多条消息共用。 */
  turnId?: string;
  /**
   * 这条消息附带的本地文件绝对路径。进展账本的「产物」直接取它，不再让
   * 模型在 RecordProgress 里另抄一遍——抄漏了详情页就会挂着上一轮的旧截图。
   */
  files?: string[];
  /**
   * 系统事件行：开单、关单、回合结束、自动化跑完。message 为空，界面上按
   * 事件卡 / 系统行渲染，不占气泡。
   */
  event?: AssistantChatEvent;
}

export type AssistantChatEvent =
  | { kind: "issue-created"; issueId: string; title: string; type?: string }
  | {
      kind: "issue-closed";
      issueId: string;
      title: string;
      status: "completed" | "cancelled";
      note?: string;
      type?: string;
    }
  | {
      kind: "issue-turn";
      issueId: string;
      title: string;
      done: number;
      total: number;
      type?: string;
      /** 连在一起的同进度回合，界面折叠成一条时带回轮数。 */
      rounds?: number;
    }
  | {
      kind: "automation";
      automationId: string;
      name: string;
      status: "succeeded" | "failed" | "stopped" | "skipped";
      summary?: string;
      error?: string;
    };

const CHAT_EVENT_KINDS = new Set([
  "issue-created",
  "issue-closed",
  "issue-turn",
  "automation",
]);

function chatEventText(value: unknown, max = 200): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return [...trimmed].slice(0, max).join("");
}

function normalizeChatEvent(raw: unknown): AssistantChatEvent | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  const kind = typeof value.kind === "string" ? value.kind : "";
  if (!CHAT_EVENT_KINDS.has(kind)) return undefined;
  if (kind === "issue-created") {
    const issueId = chatEventText(value.issueId, 120);
    const title = chatEventText(value.title, 120);
    const type = chatEventText(value.type, 40);
    if (!issueId || !title) return undefined;
    return { kind, issueId, title, ...(type ? { type } : {}) };
  }
  if (kind === "issue-closed") {
    const issueId = chatEventText(value.issueId, 120);
    const title = chatEventText(value.title, 120);
    const status = value.status === "cancelled" ? "cancelled" : value.status === "completed" ? "completed" : "";
    if (!issueId || !title || !status) return undefined;
    const note = chatEventText(value.note, 400);
    const type = chatEventText(value.type, 40);
    return {
      kind,
      issueId,
      title,
      status,
      ...(note ? { note } : {}),
      ...(type ? { type } : {}),
    };
  }
  if (kind === "issue-turn") {
    const issueId = chatEventText(value.issueId, 120);
    const title = chatEventText(value.title, 120);
    const done = typeof value.done === "number" && Number.isFinite(value.done) ? Math.max(0, Math.floor(value.done)) : 0;
    const total = typeof value.total === "number" && Number.isFinite(value.total) ? Math.max(0, Math.floor(value.total)) : 0;
    const type = chatEventText(value.type, 40);
    if (!issueId || !title) return undefined;
    return { kind, issueId, title, done, total, ...(type ? { type } : {}) };
  }
  const automationId = chatEventText(value.automationId, 120);
  const name = chatEventText(value.name, 120);
  const status =
    value.status === "succeeded" || value.status === "failed" || value.status === "stopped" || value.status === "skipped"
      ? value.status
      : "";
  if (!automationId || !name || !status) return undefined;
  const summary = chatEventText(value.summary, 400);
  const error = chatEventText(value.error, 400);
  return {
    kind: "automation",
    automationId,
    name,
    status,
    ...(summary ? { summary } : {}),
    ...(error ? { error } : {}),
  };
}

export interface MuseChatPage {
  messages: MuseChatLine[];
  hasMore: boolean;
}

export interface MuseChatSearchHit extends MuseChatLine {
  truncated?: boolean;
}

export interface MuseChatSearchPage {
  messages: MuseChatSearchHit[];
  hasMore: boolean;
  truncatedScan?: boolean;
}

function messagesDir(home: string): string {
  return path.join(getMuseHomeDir(home), "db", "assistant-messages");
}

function listSliceNames(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => /^\d{6}\.jsonl$/.test(name))
    .sort();
}

export function normalizeAssistantImages(raw: unknown): MuseChatImage[] {
  if (!Array.isArray(raw)) return [];
  const images: MuseChatImage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const data = (item as { data?: unknown }).data;
    const mediaType = (item as { mediaType?: unknown }).mediaType;
    if (typeof data !== "string" || !data) continue;
    images.push({
      data,
      mediaType:
        typeof mediaType === "string" && mediaType ? mediaType : "image/png",
    });
    if (images.length >= 20) break;
  }
  return images;
}

function normalizeMsgIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const ids: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !item.trim()) continue;
    ids.push(item.trim());
    if (ids.length >= 20) break;
  }
  return ids;
}

function normalizeChatFiles(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const files: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const filePath = item.trim();
    if (!filePath || seen.has(filePath)) continue;
    seen.add(filePath);
    files.push(filePath);
    if (files.length >= 20) break;
  }
  return files;
}

function parseLine(raw: string): MuseChatLine | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const record = JSON.parse(trimmed) as MuseChatLine;
    if (!record || typeof record.id !== "string" || !record.id) return undefined;
    if (record.role !== "user" && record.role !== "assistant") return undefined;
    if (typeof record.message !== "string") return undefined;
    const images = normalizeAssistantImages(
      (record as { images?: unknown }).images,
    );
    if (images.length > 0) record.images = images;
    else delete record.images;
    const app = (record as { app?: unknown }).app;
    if (typeof app === "string" && app.trim()) record.app = app.trim();
    else delete record.app;
    const msgIds = normalizeMsgIds((record as { msgIds?: unknown }).msgIds);
    if (msgIds.length > 0) record.msgIds = msgIds;
    else delete record.msgIds;
    const issueId = (record as { issueId?: unknown }).issueId;
    if (typeof issueId === "string" && issueId.trim()) record.issueId = issueId.trim();
    else delete record.issueId;
    const turnId = (record as { turnId?: unknown }).turnId;
    if (typeof turnId === "string" && turnId.trim()) record.turnId = turnId.trim();
    else delete record.turnId;
    const files = normalizeChatFiles((record as { files?: unknown }).files);
    if (files.length > 0) record.files = files;
    else delete record.files;
    const event = normalizeChatEvent((record as { event?: unknown }).event);
    if (event) record.event = event;
    else delete record.event;
    return record;
  } catch {
    return undefined;
  }
}

function readSlice(dir: string, name: string): MuseChatLine[] {
  const content = fs.readFileSync(path.join(dir, name), "utf8");
  const lines: MuseChatLine[] = [];
  for (const raw of content.split("\n")) {
    const line = parseLine(raw);
    if (line) lines.push(line);
  }
  return lines;
}

function capLimit(limit?: number): number {
  if (limit === undefined || !Number.isFinite(limit) || limit < 1) {
    return ASSISTANT_PAGE_SIZE;
  }
  return Math.min(Math.floor(limit), ASSISTANT_PAGE_SIZE);
}

function sliceCodePoints(text: string, max: number): { text: string; truncated: boolean } {
  const chars = [...text];
  if (chars.length <= max) return { text, truncated: false };
  return { text: chars.slice(0, max).join(""), truncated: true };
}

/**
 * 相邻且进度相同的 issue-turn 事件只是同一件事在空转。
 * 取页时把它们折成一条并带 rounds，避免几百条空事件把真正说过的历史挤出一页。
 * 返回 undefined 表示这条不参与折叠。
 */
function issueTurnEventKey(line: MuseChatLine): string | undefined {
  const event = line.event;
  if (!event || event.kind !== "issue-turn") return undefined;
  return `${event.issueId}\u0000${event.done}\u0000${event.total}`;
}

export function createAssistantMessageLog(options: {
  home: string;
  now?: () => number;
  newId?: () => string;
}): {
  append(
    role: MuseChatRole,
    message: string,
    images?: MuseChatImage[],
    app?: string,
    msgIds?: string[],
    issueId?: string,
    turnId?: string,
    files?: string[],
  ): MuseChatLine;
  appendEvent(event: AssistantChatEvent): MuseChatLine;
  clear(): void;
  page(args?: { before?: string; limit?: number }): MuseChatPage;
  search(args: { q: string; before?: string; limit?: number }): MuseChatSearchPage;
} {
  const now = () => options.now?.() ?? Date.now();
  const newId = () => options.newId?.() ?? crypto.randomUUID();
  const dir = messagesDir(options.home);

  function writeLine(base: Omit<MuseChatLine, "id">): MuseChatLine {
    const line: MuseChatLine = { id: newId(), ...base };
    fs.mkdirSync(dir, { recursive: true });
    const names = listSliceNames(dir);
    let name = names.at(-1) ?? "000001.jsonl";
    let filePath = path.join(dir, name);
    if (names.length > 0 && fs.statSync(filePath).size >= ASSISTANT_SLICE_BYTES) {
      const next = Number(name.slice(0, 6)) + 1;
      name = `${String(next).padStart(6, "0")}.jsonl`;
      filePath = path.join(dir, name);
    }
    fs.appendFileSync(filePath, `${JSON.stringify(line)}\n`);
    return line;
  }

  function append(
    role: MuseChatRole,
    message: string,
    images?: MuseChatImage[],
    app?: string,
    msgIds?: string[],
    issueId?: string,
    turnId?: string,
    files?: string[],
  ): MuseChatLine {
    const kept = normalizeAssistantImages(images);
    const keptIds = normalizeMsgIds(msgIds);
    const keptIssueId = typeof issueId === "string" ? issueId.trim() : "";
    const keptTurnId = typeof turnId === "string" ? turnId.trim() : "";
    const keptFiles = normalizeChatFiles(files);
    return writeLine({
      at: now(),
      role,
      message,
      ...(kept.length > 0 ? { images: kept } : {}),
      ...(app ? { app } : {}),
      ...(keptIds.length > 0 ? { msgIds: keptIds } : {}),
      ...(keptIssueId ? { issueId: keptIssueId } : {}),
      ...(keptTurnId ? { turnId: keptTurnId } : {}),
      ...(keptFiles.length > 0 ? { files: keptFiles } : {}),
    });
  }

  /** 事件行不是谁说的话，正文留空；界面按 event 渲染成卡片或系统行。 */
  function appendEvent(event: AssistantChatEvent): MuseChatLine {
    return writeLine({ at: now(), role: "assistant", message: "", event });
  }

  function clear(): void {
    for (const name of listSliceNames(dir)) {
      fs.rmSync(path.join(dir, name), { force: true });
    }
  }

  function page(args?: { before?: string; limit?: number }): MuseChatPage {
    const limit = capLimit(args?.limit);
    const names = listSliceNames(dir);
    const collected: MuseChatLine[] = [];
    let seenBefore = !args?.before;
    let previousEventKey: string | undefined;

    for (let i = names.length - 1; i >= 0 && collected.length <= limit; i--) {
      const parsed = readSlice(dir, names[i]);
      for (let j = parsed.length - 1; j >= 0; j--) {
        const line = parsed[j];
        if (!seenBefore) {
          if (line.id === args?.before) seenBefore = true;
          continue;
        }
        const eventKey = issueTurnEventKey(line);
        if (eventKey !== undefined && eventKey === previousEventKey) {
          const previous = collected[collected.length - 1];
          if (previous?.event?.kind === "issue-turn") {
            previous.event = {
              ...previous.event,
              rounds: (previous.event.rounds ?? 1) + 1,
            };
            // 折叠后保留这段里最早的时间，时间分隔线仍落在真实位置。
            previous.at = line.at;
            continue;
          }
        }
        previousEventKey = eventKey;
        collected.push(
          line.event?.kind === "issue-turn"
            ? { ...line, event: { ...line.event, rounds: 1 } }
            : line,
        );
        if (collected.length > limit) break;
      }
    }

    if (!seenBefore) return { messages: [], hasMore: false };
    const hasMore = collected.length > limit;
    return {
      messages: (hasMore ? collected.slice(0, limit) : collected).reverse(),
      hasMore,
    };
  }

  function search(args: { q: string; before?: string; limit?: number }): MuseChatSearchPage {
    const limit = capLimit(args.limit);
    const names = listSliceNames(dir);
    const hits: MuseChatLine[] = [];
    let bytes = 0;
    let filesRead = 0;
    let truncatedScan = false;
    let hasMore = false;
    let seenBefore = !args.before;

    for (let i = names.length - 1; i >= 0; i--) {
      if (filesRead >= ASSISTANT_SEARCH_MAX_FILES || bytes >= ASSISTANT_SEARCH_MAX_BYTES) {
        truncatedScan = true;
        break;
      }
      const content = fs.readFileSync(path.join(dir, names[i]), "utf8");
      filesRead += 1;
      bytes += Buffer.byteLength(content);
      const parsed: MuseChatLine[] = [];
      for (const raw of content.split("\n")) {
        const line = parseLine(raw);
        if (line) parsed.push(line);
      }
      for (let j = parsed.length - 1; j >= 0; j--) {
        const line = parsed[j];
        if (!seenBefore) {
          if (line.id === args.before) seenBefore = true;
          continue;
        }
        if (!line.message.includes(args.q)) continue;
        if (hits.length >= limit) {
          hasMore = true;
          break;
        }
        hits.push(line);
      }
      if (hasMore) break;
      if (bytes >= ASSISTANT_SEARCH_MAX_BYTES && i > 0) {
        truncatedScan = true;
        break;
      }
    }

    const messages = hits.reverse().map((line) => {
      const clipped = sliceCodePoints(line.message, ASSISTANT_TEXT_MAX);
      return clipped.truncated
        ? { ...line, message: clipped.text, truncated: true as const }
        : line;
    });
    return truncatedScan
      ? { messages, hasMore, truncatedScan: true }
      : { messages, hasMore };
  }

  return { append, appendEvent, clear, page, search };
}
