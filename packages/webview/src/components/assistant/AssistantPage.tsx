import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type Ref,
  type MutableRefObject,
} from "react";
import { createPortal } from "react-dom";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { observeElementRect, useVirtualizer } from "@tanstack/react-virtual";
import type { Message as AgentMessage } from "@muse-work/agent";
import { MessageInput, type MessageInputHandle } from "../chat/MessageInput";
import {
  applyWatchedTranscriptEvent,
  type WatchedTranscriptEvent,
} from "./agentTranscript";
import { PanelToggleControl } from "../panels/PanelToggleControl";
import { MessageList } from "../chat/MessageList";
import { FileChip } from "../shared/FileChip";
import { ContextTag } from "../shared/ContextTag";
import { MarkdownView } from "../message/MarkdownView";
import { linkifyFilePaths, parseMentions } from "../../utils/messageUtils";
import { resolveWorkspaceFilePath } from "../../utils/filePathDisplay";
import {
  materializeAttachedImages,
  materializeMessageImages,
  revokeUnusedAttachedImageBlobs,
  revokeUnusedMessageImageBlobs,
} from "../../utils/messageImages";
import { ResolvedImage, useResolvedImageSrc } from "../message/ResolvedImage";
import { resolveImageSrc } from "../../utils/resolveImageSrc";
import { pathToFileUrl } from "../../utils/pathToFileUrl";
import { isImageFileName } from "../../utils/localFileMention";
import { fileBaseName } from "../../utils/fileLinkKind";
import { displayHomePath } from "../../utils/filePathDisplay";
import {
  copyTextToClipboard,
  showCopyResultToast,
} from "../../utils/clipboard";
import { IssueTypeIcon } from "../issue/IssueTypeIcon";
import {
  readAssistantTranscriptCache,
  writeAssistantTranscriptCache,
} from "../../muse/assistantTranscriptCache";
import type { AttachedImage, VsCodeApi } from "../../types";
import {
  classifyAssistantHref,
  collectAssistantFilePaths,
  isHtmlPreviewPath,
  splitAssistantFileLines,
  stripClosedFileLinks,
} from "./assistantLinks";
import { openImagePreview, type PreviewImage } from "../message/imagePreview";
import "../../styles/Message.css";
import "../../styles/MessageInput.css";
import "../../styles/AssistantPage.css";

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
      /** 同一条事项连续跑了几轮（相邻同进度合并）。 */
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

export type AssistantLine = {
  id: string;
  at: number;
  role: "user" | "assistant";
  message: string;
  images?: Array<{ data: string; mediaType: string }>;
  app?: string;
  /** 这条回复引用的 Issue。标题引用可点击并切到它。 */
  issueId?: string;
  /** 助手本轮的 id；同一轮的多条消息共用。 */
  turnId?: string;
  /** 系统事件行（开单/关单/回合结束/自动化）；message 为空。 */
  event?: AssistantChatEvent;
};

export type AssistantQueueItem = {
  type: "chat" | "issue" | "automation" | "permission";
  title: string;
  retry?: true;
  active?: true;
};

type AssistantDisplayRow =
  | { kind: "line"; id: string; line: AssistantLine }
  | { kind: "receipt"; id: string; turnId: string; lines: AssistantLine[] }
  | { kind: "time"; id: string; at: number; label: string };

const CHAT_TIME_WINDOW_MS = 5 * 60 * 1000;

function clockLabel(at: number): string {
  const date = new Date(at);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function chatTimeLabel(at: number, first: boolean): string {
  const date = new Date(at);
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  if (sameDay) return first ? `今天 ${clockLabel(at)}` : clockLabel(at);
  return `${date.getMonth() + 1}月${date.getDate()}日 ${clockLabel(at)}`;
}

function asChatEvent(raw: unknown): AssistantChatEvent | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  const str = (input: unknown, max = 200): string | undefined =>
    typeof input === "string" && input.trim() ? [...input.trim()].slice(0, max).join("") : undefined;
  const num = (input: unknown): number =>
    typeof input === "number" && Number.isFinite(input) ? Math.max(0, Math.floor(input)) : 0;
  if (value.kind === "issue-created") {
    const issueId = str(value.issueId, 120);
    const title = str(value.title, 120);
    const type = str(value.type, 40);
    return issueId && title
      ? { kind: "issue-created", issueId, title, ...(type ? { type } : {}) }
      : undefined;
  }
  if (value.kind === "issue-closed") {
    const issueId = str(value.issueId, 120);
    const title = str(value.title, 120);
    const status = value.status === "completed" || value.status === "cancelled" ? value.status : undefined;
    if (!issueId || !title || !status) return undefined;
    const note = str(value.note, 400);
    const type = str(value.type, 40);
    return {
      kind: "issue-closed",
      issueId,
      title,
      status,
      ...(note ? { note } : {}),
      ...(type ? { type } : {}),
    };
  }
  if (value.kind === "issue-turn") {
    const issueId = str(value.issueId, 120);
    const title = str(value.title, 120);
    if (!issueId || !title) return undefined;
    const rounds = num(value.rounds);
    const type = str(value.type, 40);
    return {
      kind: "issue-turn",
      issueId,
      title,
      done: num(value.done),
      total: num(value.total),
      ...(type ? { type } : {}),
      ...(rounds > 1 ? { rounds } : {}),
    };
  }
  if (value.kind === "automation") {
    const automationId = str(value.automationId, 120);
    const name = str(value.name, 120);
    const status =
      value.status === "succeeded" || value.status === "failed" || value.status === "stopped" || value.status === "skipped"
        ? value.status
        : undefined;
    if (!automationId || !name || !status) return undefined;
    const summary = str(value.summary, 400);
    const error = str(value.error, 400);
    return {
      kind: "automation",
      automationId,
      name,
      status,
      ...(summary ? { summary } : {}),
      ...(error ? { error } : {}),
    };
  }
  return undefined;
}

/**
 * 同一轮里超过一个 Issue 的连续 assistant 消息合成一张回执。
 * 只有全部带 issueId 才合；否则原样显示，避免把无归属消息吞掉。
 */
function buildAssistantRows(lines: AssistantLine[]): AssistantDisplayRow[] {
  const rows: AssistantDisplayRow[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.role !== "assistant" || !line.turnId) {
      rows.push({ kind: "line", id: line.id, line });
      index += 1;
      continue;
    }
    let end = index + 1;
    while (
      end < lines.length &&
      lines[end].role === "assistant" &&
      lines[end].turnId === line.turnId
    ) {
      end += 1;
    }
    const run = lines.slice(index, end);
    const issueIds = new Set(run.flatMap((item) => (item.issueId ? [item.issueId] : [])));
    if (run.length >= 2 && issueIds.size >= 2 && run.every((item) => item.issueId)) {
      rows.push({ kind: "receipt", id: `receipt:${line.turnId}`, turnId: line.turnId, lines: run });
      index = end;
      continue;
    }
    rows.push({ kind: "line", id: line.id, line });
    index += 1;
  }

  // 同一条事项连续几轮都没推进清单时，别刷一屏一样的「3/5」，并成「又跑了 N 轮」。
  const merged: AssistantDisplayRow[] = [];
  for (const row of rows) {
    const prev = merged[merged.length - 1];
    const current = row.kind === "line" ? row.line.event : undefined;
    const before = prev?.kind === "line" ? prev.line.event : undefined;
    if (
      prev?.kind === "line" &&
      row.kind === "line" &&
      current?.kind === "issue-turn" &&
      before?.kind === "issue-turn" &&
      current.issueId === before.issueId &&
      current.done === before.done &&
      current.total === before.total
    ) {
      const rounds = (before.rounds ?? 1) + 1;
      merged[merged.length - 1] = {
        ...prev,
        line: { ...prev.line, event: { ...before, rounds } },
      };
      continue;
    }
    merged.push(row);
  }

  // IM 那套时间：5 分钟一段，段与段之间一条时间，段内所有消息/事件都不带时间。
  const out: AssistantDisplayRow[] = [];
  let lastAt: number | undefined;
  let first = true;
  for (const row of merged) {
    const at = row.kind === "line" ? row.line.at : row.kind === "receipt" ? row.lines[0]?.at ?? 0 : row.at;
    if (lastAt === undefined || at - lastAt > CHAT_TIME_WINDOW_MS) {
      out.push({ kind: "time", id: `time:${row.id}`, at, label: chatTimeLabel(at, first) });
      first = false;
    }
    out.push(row);
    lastAt = at;
  }
  return out;
}

export type AssistantPageApi = {
  listAssistantQueue?: () => Promise<{ items: AssistantQueueItem[] }>;
  listAssistantMessages: (query?: { before?: string; limit?: number }) => Promise<{
    messages: AssistantLine[];
    hasMore: boolean;
  }>;
  sendAssistantMessage: (
    message: string,
    images?: Array<{ data: string; mediaType: string }>,
  ) => Promise<unknown>;
  clearAssistantMessages?: () => Promise<unknown>;
  runAssistantHandoff?: () => Promise<unknown>;
  getAssistantSession?: () => Promise<{
    sessionId: string;
    title?: string;
    workdir?: string;
    working?: boolean;
    compacting?: boolean;
  }>;
  getMessages?: (
    sessionId: string,
    query?: { before?: string; limit?: number },
  ) => Promise<{ messages: unknown[]; hasMore?: boolean }>;
};

function mergeTranscriptTail<T extends { id: string }>(
  prev: T[],
  tail: T[],
  keepOlder: boolean,
): T[] {
  if (!keepOlder || prev.length === 0) return tail;
  const incoming = new Set(tail.map((message) => message.id));
  const prefix = prev.filter((message) => message.id && !incoming.has(message.id));
  return [...prefix, ...tail];
}

/** Matches .assistant-log padding-top (--space-4) and .assistant-column gap. */
const LOG_SCROLL_MARGIN = 16;
const LOG_ROW_GAP = 18;
const LOG_ROW_ESTIMATE = 96;

const logRowHeights = new Map<string, number>();

type AssistantComposerDraft = { text: string; images: AttachedImage[] };

// 助手页切走会卸载整页。未发送的内容留在这里，回来时再填进输入框。
let assistantComposerDraft: AssistantComposerDraft = { text: "", images: [] };

function readAssistantComposerDraft(): AssistantComposerDraft {
  return assistantComposerDraft;
}

function writeAssistantComposerDraft(draft: AssistantComposerDraft) {
  assistantComposerDraft = { text: draft.text, images: draft.images.slice() };
}

export function clearAssistantComposerDraft() {
  assistantComposerDraft = { text: "", images: [] };
}

const noopHost: VsCodeApi = {
  postMessage: () => {},
  getState: () => null,
  setState: () => {},
};

const CHANNEL_IMAGE_TAG = /\[img\](https?:\/\/[^\s[\]]+)\[\/img\]/gi;

/** 渠道把图片写成 `[img]url[/img]`。抽出来单独显示，正文里不再留这串标记。 */
function channelImageUrls(message: string): { text: string; urls: string[] } {
  const urls: string[] = [];
  const text = message
    .replace(CHANNEL_IMAGE_TAG, (_match, url: string) => {
      urls.push(url);
      return "";
    })
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text, urls };
}

/** 气泡上来源条。muse 和空渠道不标。 */
function sourceApp(app: string | undefined): string | undefined {
  const value = app?.trim();
  if (!value || value === "muse") return undefined;
  return value;
}

function withIssueQuote(html: string, issueId: string | undefined): string {
  const id = issueId?.trim();
  if (!id || !html.includes("<blockquote>")) return html;
  const safe = id.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return html.replace(
    "<blockquote>",
    `<blockquote class="assistant-issue-quote" data-issue-id="${safe}">`,
  );
}

/** Absolute paths stay links until the host says they cannot be opened. */
function keepsFileLinkUntilProbe(filePath: string): boolean {
  return (
    filePath.startsWith("/") ||
    filePath.startsWith("~/") ||
    /^[A-Za-z]:[\\/]/.test(filePath)
  );
}

function markdownHtml(text: string, closed: ReadonlySet<string> = new Set()): string {
  const html = marked.parse(linkifyFilePaths(text), { gfm: true, breaks: true });
  const safe = DOMPurify.sanitize(typeof html === "string" ? html : "", {
    ALLOWED_TAGS: [
      "p",
      "br",
      "strong",
      "b",
      "em",
      "i",
      "code",
      "pre",
      "ul",
      "ol",
      "li",
      "a",
      "h1",
      "h2",
      "h3",
      "h4",
      "blockquote",
    ],
    ALLOWED_ATTR: ["href", "class"],
  });
  return stripClosedFileLinks(safe, closed);
}

function asLine(value: unknown): AssistantLine | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as { line?: AssistantLine; id?: string; role?: string; message?: string; at?: number };
  const line = record.line?.role ? record.line : record;
  if (
    (line.role === "user" || line.role === "assistant") &&
    typeof line.id === "string" &&
    typeof line.message === "string"
  ) {
    const app = sourceApp(
      typeof (line as { app?: unknown }).app === "string"
        ? (line as { app: string }).app
        : undefined,
    );
    const event = asChatEvent((line as { event?: unknown }).event);
    return {
      id: line.id,
      at: typeof line.at === "number" ? line.at : Date.now(),
      role: line.role,
      message: line.message,
      ...(event ? { event } : {}),
      ...(app ? { app } : {}),
      ...(typeof (line as { issueId?: unknown }).issueId === "string" &&
      (line as { issueId: string }).issueId.trim()
        ? { issueId: (line as { issueId: string }).issueId.trim() }
        : {}),
      ...(typeof (line as { turnId?: unknown }).turnId === "string" &&
      (line as { turnId: string }).turnId.trim()
        ? { turnId: (line as { turnId: string }).turnId.trim() }
        : {}),
      ...(Array.isArray((line as { images?: unknown }).images)
        ? {
            images: materializeAttachedImages(
              (
                (line as {
                  images: Array<{ data?: string; mediaType?: string }>;
                }).images
              ).flatMap((img) =>
                img && typeof img.data === "string" && img.data
                  ? [
                      {
                        data: img.data,
                        mediaType:
                          typeof img.mediaType === "string" && img.mediaType
                            ? img.mediaType
                            : "image/png",
                      },
                    ]
                  : [],
              ),
            ),
          }
        : {}),
    };
  }
  return undefined;
}

function normalizeAssistantLines(values: unknown[]): AssistantLine[] {
  return values.flatMap((value) => {
    const line = asLine(value);
    return line ? [line] : [];
  });
}

function revokeAssistantLineImages(
  previous: AssistantLine[],
  next: AssistantLine[],
): void {
  const prevImages = previous.flatMap((line) => line.images ?? []);
  const nextImages = next.flatMap((line) => line.images ?? []);
  revokeUnusedAttachedImageBlobs(prevImages, nextImages);
}

function asQueueItem(value: unknown): AssistantQueueItem | undefined {
  if (!value || typeof value !== "object") return undefined;
  const item = value as { type?: string; title?: string; retry?: unknown; active?: unknown };
  if (
    item.type !== "chat" &&
    item.type !== "issue" &&
    item.type !== "automation" &&
    item.type !== "permission"
  ) {
    return undefined;
  }
  if (typeof item.title !== "string" || !item.title) return undefined;
  return {
    type: item.type,
    title: item.title,
    ...(item.retry === true ? { retry: true } : {}),
    ...(item.active === true ? { active: true } : {}),
  };
}

function assignInputRef(
  ref: Ref<MessageInputHandle> | undefined,
  value: MessageInputHandle | null,
) {
  if (!ref) return;
  if (typeof ref === "function") {
    ref(value);
    return;
  }
  (ref as MutableRefObject<MessageInputHandle | null>).current = value;
}

function AssistantComposer({
  vscode,
  workdir,
  mentionIssues,
  inputRef,
  onSend,
  onOpenFile,
  onOpenIssue,
}: {
  vscode: VsCodeApi;
  workdir?: string;
  mentionIssues?: Array<{ id: string; title: string; type?: string }>;
  inputRef?: Ref<MessageInputHandle>;
  onSend: (
    text: string,
    images?: Array<{ data: string; mediaType: string }>,
  ) => void;
  onOpenFile?: (path: string, startLine?: number, endLine?: number) => void;
  onOpenIssue?: (issueId: string) => void;
}) {
  const focusRef = useRef<MessageInputHandle | null>(null);
  // 挂载时拍一份草稿。输入过程中不把草稿再传回 inputContent，避免光标被重置。
  const [initialDraft] = useState(() => readAssistantComposerDraft());
  const persistDraft = useCallback((draft: AssistantComposerDraft) => {
    writeAssistantComposerDraft(draft);
  }, []);
  return (
    <MessageInput
      ref={(handle) => {
        focusRef.current = handle;
        assignInputRef(inputRef, handle);
      }}
      vscode={vscode}
      isStreaming={false}
      workdir={workdir}
      onOpenFile={onOpenFile}
      mentionIssues={mentionIssues}
      mentionIssuesOnly
      onOpenIssue={onOpenIssue}
      hideSessionCommands
      placeholder="想让我做的事，写在这里"
      inputContent={initialDraft.text || undefined}
      initialAttachedImages={
        initialDraft.images.length > 0 ? initialDraft.images : undefined
      }
      onPersistDraft={persistDraft}
      onAbortMessage={() => {}}
      onSendMessage={(text, images) => {
        onSend(text, images);
        focusRef.current?.focus();
      }}
    />
  );
}

function UserShot({
  src,
  alt,
  gallery,
  index,
  onPreviewImage,
}: {
  src: string;
  alt: string;
  gallery: PreviewImage[];
  index: number;
  onPreviewImage: (
    src: string,
    alt: string,
    gallery: PreviewImage[],
    index: number,
  ) => void;
}) {
  const resolved = useResolvedImageSrc(src);
  return (
    <button
      type="button"
      className="assistant-user-shot"
      disabled={!resolved}
      onClick={() => {
        if (!resolved) return;
        // Resolution is synchronous, so the gallery opens in the same tick.
        onPreviewImage(
          resolved,
          alt,
          gallery.map((item) => ({ ...item, url: resolveImageSrc(item.url) })),
          index,
        );
      }}
    >
      <ResolvedImage src={src} alt={alt} draggable={false} />
    </button>
  );
}

function UserLine({
  line,
  onOpenFile,
  onPreviewImage,
}: {
  line: AssistantLine;
  onOpenFile?: (path: string) => void;
  onPreviewImage: (
    src: string,
    alt: string,
    gallery: PreviewImage[],
    index: number,
  ) => void;
}) {
  const { text, urls } = channelImageUrls(line.message);
  const parts = parseMentions(
    text,
    line.images?.map((img, index) => ({
      data: img.data,
      filename: `图片 ${index + 1}`,
    })),
  );
  const referenced = new Set<string>();
  const shots: Array<{ src: string; alt: string }> = [];
  const body = parts.map((part, index) => {
    if (part.type === "mention" && part.isImage && part.imageData) {
      referenced.add(part.imageData);
      shots.push({
        src: part.imageData,
        alt: part.path || `图片 ${shots.length + 1}`,
      });
      return null;
    }
    if (part.issueId) {
      return (
        <ContextTag
          key={index}
          name={part.fileName || part.issueId}
          path={part.issueId}
          tooltip={part.fileName || part.issueId}
        />
      );
    }
    if (part.type === "mention" || part.type === "selection") {
      const name =
        (part.path || part.fileName || "文件")
          .replace(/[/\\]$/, "")
          .split(/[/\\]/)
          .pop() || "文件";
      const path = part.path || part.fileName || "";
      return (
        <ContextTag
          key={index}
          name={name}
          path={path}
          onClick={path && onOpenFile ? () => onOpenFile(path) : undefined}
        />
      );
    }
    if (!part.content) return null;
    return (
      <span key={index} className="assistant-user-text">
        {part.content}
      </span>
    );
  });
  for (const url of urls) {
    shots.push({ src: url, alt: `图片 ${shots.length + 1}` });
  }
  line.images
    ?.filter((img) => !referenced.has(img.data))
    .forEach((img) => {
      shots.push({ src: img.data, alt: `图片 ${shots.length + 1}` });
    });
  const hasBody = body.some(Boolean);
  const gallery = shots.map((shot) => ({ url: shot.src, alt: shot.alt }));
  const source = sourceApp(line.app);
  return (
    <div className="assistant-bubble-row assistant-bubble-row-user">
      {source ? <div className="assistant-bubble-source">{source}</div> : null}
      <div className="assistant-bubble assistant-bubble-user">
        <div className="assistant-user-content">
          {hasBody ? <div className="assistant-user-body">{body}</div> : null}
          {shots.length > 0 ? (
            <div className="assistant-user-images">
              {shots.map((shot, index) => (
                <UserShot
                  key={`${index}:${shot.alt}`}
                  src={shot.src}
                  alt={shot.alt}
                  gallery={gallery}
                  index={index}
                  onPreviewImage={onPreviewImage}
                />
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function AssistantBubbleBody({
  line,
  closedFilePaths,
  onLinkClick,
  onOpenAttachment,
  onSelectIssue,
  onPreviewImage,
}: {
  line: AssistantLine;
  closedFilePaths: ReadonlySet<string>;
  onLinkClick: (event: MouseEvent) => void;
  onOpenAttachment: (
    path: string,
    images?: { paths: string[]; index: number },
  ) => void;
  onSelectIssue?: (issueId: string) => void;
  onPreviewImage: (
    src: string,
    alt: string,
    gallery: PreviewImage[],
    index: number,
  ) => void;
}) {
  const { text, urls } = channelImageUrls(line.message);
  const shots = [...urls, ...(line.images ?? []).map((img) => img.data)];
  const gallery = shots.map((src, index) => ({ url: src, alt: `图片 ${index + 1}` }));
  const parts = parseMentions(text).filter(
    (part) => part.issueId || part.content.trim(),
  );
  return (
    <>
      {parts.map((part, index) => {
        if (part.issueId) {
          return (
            <ContextTag
              key={`${line.id}:issue:${index}`}
              name={part.fileName || part.issueId}
              path={part.issueId}
              tooltip={part.fileName || part.issueId}
            />
          );
        }
        const { text: body, files } = splitAssistantFileLines(part.content);
        const imagePaths = files.filter(
          (file) => isImageFileName(file) && !closedFilePaths.has(file),
        );
        return (
          <div key={`${line.id}:text:${index}`}>
            {body.trim() ? (
              <MarkdownView
                className="message-content markdown-content"
                onClick={(event) => {
                  const quote = (event.target as HTMLElement).closest(
                    "blockquote.assistant-issue-quote",
                  );
                  if (quote && line.issueId && onSelectIssue) {
                    event.preventDefault();
                    onSelectIssue(line.issueId);
                    return;
                  }
                  onLinkClick(event);
                }}
                html={withIssueQuote(
                  markdownHtml(body, closedFilePaths),
                  line.issueId,
                )}
              />
            ) : null}
            {files.length > 0 ? (
              <div className="assistant-file-list">
                {files.map((path) => {
                  const open = imagePaths.includes(path)
                    ? (target: string) =>
                        onOpenAttachment(target, {
                          paths: imagePaths,
                          index: imagePaths.indexOf(target),
                        })
                    : onOpenAttachment;
                  return (
                    <FileChip
                      key={path}
                      path={path}
                      closed={closedFilePaths.has(path)}
                      onOpen={open}
                    />
                  );
                })}
              </div>
            ) : null}
          </div>
        );
      })}
      {shots.length > 0 ? (
        <div className="assistant-user-images">
          {shots.map((src, index) => (
            <UserShot
              key={`${line.id}:${index}`}
              src={src}
              alt={`图片 ${index + 1}`}
              gallery={gallery}
              index={index}
              onPreviewImage={onPreviewImage}
            />
          ))}
        </div>
      ) : null}
    </>
  );
}

function AssistantTurnReceipt({
  row,
  titleFor,
  onSelectIssue,
  renderLine,
}: {
  row: Extract<AssistantDisplayRow, { kind: "receipt" }>;
  titleFor: (issueId: string) => string;
  onSelectIssue?: (issueId: string) => void;
  renderLine: (line: AssistantLine) => React.ReactNode;
}) {
  const groups: Array<{ issueId: string; line: AssistantLine; count: number }> = [];
  for (const line of row.lines) {
    if (!line.issueId) continue;
    const existing = groups.find((group) => group.issueId === line.issueId);
    if (existing) {
      existing.line = line;
      existing.count += 1;
    } else {
      groups.push({ issueId: line.issueId, line, count: 1 });
    }
  }
  return (
    <section className="assistant-turn-receipt" data-testid="assistant-turn-receipt">
      <header className="assistant-turn-receipt-head">
        <span>本轮结果</span>
      </header>
      <div className="assistant-turn-receipt-rows">
        {groups.map((group) => (
          <button
            key={group.issueId}
            type="button"
            className="assistant-turn-receipt-row"
            onClick={() => onSelectIssue?.(group.issueId)}
          >
            <span className="assistant-turn-receipt-title">{titleFor(group.issueId)}</span>
            <span className="assistant-turn-receipt-text">{group.line.message}</span>
            {group.count > 1 ? (
              <span className="assistant-turn-receipt-count">还有 {group.count - 1} 条</span>
            ) : null}
            <span className="assistant-turn-receipt-action">看进展</span>
          </button>
        ))}
      </div>
      <details className="assistant-turn-receipt-more">
        <summary>展开本轮 {row.lines.length} 条消息</summary>
        <div className="assistant-turn-receipt-messages">
          {row.lines.map((line) => (
            <div key={line.id}>{renderLine(line)}</div>
          ))}
        </div>
      </details>
    </section>
  );
}


/** 事件行：开单、关单、自动化跑完走卡片；回合结束走中间的系统行。 */
function AssistantEventRow({
  event,
  at,
  onSelectIssue,
}: {
  event: AssistantChatEvent;
  at: number;
  onSelectIssue?: (issueId: string) => void;
}): React.ReactElement {
  if (event.kind === "issue-turn") {
    const progress = event.total > 0 ? `清单 ${event.done}/${event.total}` : "";
    const meta =
      event.rounds && event.rounds > 1
        ? `又跑了 ${event.rounds} 轮${progress ? ` · 还是 ${event.done}/${event.total}` : ""}`
        : `跑完一轮${progress ? ` · ${progress}` : ""}`;
    return (
      <div className="assistant-sysline" data-testid="assistant-event" data-kind="issue-turn">
        <span className="assistant-sysline-rule" aria-hidden />
        <span className="assistant-sysline-text">
          {/* 系统行不放图标：这里不是入口，图标容易看着像能点。 */}
          {/* 事项名可能很长：截断标题，保住后面的进度。 */}
          <span className="assistant-sysline-title" title={event.title}>
            「{event.title}」
          </span>
          <span className="assistant-sysline-meta">{meta}</span>
        </span>
        <span className="assistant-sysline-rule" aria-hidden />
      </div>
    );
  }

  const completed = event.kind === "issue-closed" && event.status === "completed";
  const cancelled = event.kind === "issue-closed" && event.status === "cancelled";
  const kicker =
    event.kind === "issue-created"
      ? "创建事项"
      : completed
        ? "完成事项"
        : cancelled
          ? "取消事项"
          : "定时任务";
  const title =
    event.kind === "automation"
      ? `「${event.name}」${
          event.status === "succeeded"
            ? "跑完了"
            : event.status === "failed"
              ? "没跑成"
              : event.status === "stopped"
                ? "停下了"
                : "跳过了"
        }`
      : `「${event.title}」`;
  // 完成事项只做索引，结论在「看总结」里，不再截一段放卡片上。
  const note =
    event.kind === "automation"
      ? event.error ?? event.summary
      : event.kind === "issue-closed" && cancelled && event.note
        ? `原因：${event.note}`
        : undefined;
  const action = event.kind === "issue-created" ? "看事项" : event.kind === "issue-closed" ? "看总结" : null;
  const mod = event.kind === "automation" ? "automation" : completed ? "done" : cancelled ? "cancel" : "created";
  const className = `assistant-event assistant-event--${mod}`;
  const plainTitle = event.kind === "automation" ? event.name : event.title;

  return (
    <div className={className} data-testid="assistant-event" data-kind={event.kind}>
      <span className="assistant-event-icon">
        {event.kind === "automation" ? (
          <i className="codicon codicon-clock" aria-hidden />
        ) : (
          <IssueTypeIcon type={event.type} />
        )}
      </span>
      <div className="assistant-event-body">
        <div className="assistant-event-kicker">{kicker}</div>
        {/* 卡上只留标题；长标题截断后靠 title 看全名。 */}
        <div className="assistant-event-title" title={plainTitle}>
          {title}
        </div>
        {note ? <div className="assistant-event-note">{note}</div> : null}
      </div>
      {/* 时间补右侧空白：事件卡以前是时间线上唯一不带时间的一行。 */}
      {at > 0 ? (
        <time className="assistant-event-time" dateTime={new Date(at).toISOString()}>
          {clockLabel(at)}
        </time>
      ) : null}
      {action && onSelectIssue && event.kind !== "automation" ? (
        <button
          type="button"
          className="assistant-event-action"
          onClick={() => onSelectIssue(event.issueId)}
        >
          {action}
        </button>
      ) : null}
    </div>
  );
}

export const AssistantPage: React.FC<{
  api: AssistantPageApi;
  vscode?: VsCodeApi;
  showPanelToggle?: boolean;
  onToggleDock?: () => void;
  onOpenFile?: (path: string, startLine?: number, endLine?: number) => void;
  onOpenUrl?: (url: string) => void;
  /** 浏览器元素评论、diff 评论写进这个输入框。 */
  inputRef?: Ref<MessageInputHandle>;
  /** 输入框 @ 只能点名这些进行中的 Issue（助手的输入框不列文件）。 */
  mentionIssues?: Array<{ id: string; title: string; type?: string }>;
  /** 待处理 / 事项面板，挂到 sender 上方。轨迹页不传。 */
  composerLead?: ReactNode;
  /** 没有对话记录时替换「还没有消息」。有记录时不渲染。 */
  emptyState?: ReactNode;
  /** 桌面 Muse Bot 已在 sender 上方挂上待处理列表时，不再在消息列里重复一份。 */
  hideQueue?: boolean;
  /**
   * 桌面标签栏上的挂点。传入后「对话 / 轨迹」画到这里，
   * 不再在消息列顶上另起一行「Muse Bot」标题。
   */
  viewSwitchHost?: HTMLElement | null;
  /** Muse Bot 轨迹页要收起待处理和事项面板。 */
  onViewModeChange?: (mode: "chat" | "transcript") => void;
  /** 分栏时左侧输入框聚焦，用来清掉离开主页期间攒下的未读和通知。 */
  onComposerFocusChange?: (focused: boolean) => void;
  /** 点击回复里的事项标题，切到这条 Issue。 */
  onSelectIssue?: (issueId: string) => void;
  /** 从 sender 的 @ issue chip 查看该事项（打开详情）。 */
  onOpenIssue?: (issueId: string) => void;
}> = ({
  api,
  vscode = noopHost,
  showPanelToggle = false,
  onToggleDock,
  onOpenFile,
  onOpenUrl,
  inputRef,
  mentionIssues,
  composerLead,
  emptyState,
  hideQueue = false,
  viewSwitchHost,
  onViewModeChange,
  onComposerFocusChange,
  onSelectIssue,
  onOpenIssue,
}) => {
  // Seed from the last visit so coming back from 会话 paints the conversation
  // immediately; the mount fetch below still refreshes it in the background.
  const cachedTranscript = readAssistantTranscriptCache(api);
  const [lines, setLines] = useState<AssistantLine[]>(
    () => cachedTranscript?.lines ?? [],
  );
  const [hasMore, setHasMore] = useState(
    () => cachedTranscript?.hasMore ?? false,
  );
  const rows = useMemo(() => buildAssistantRows(lines), [lines]);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"chat" | "transcript">("chat");
  useEffect(() => {
    onViewModeChange?.(mode);
  }, [mode, onViewModeChange]);
  useEffect(() => () => onComposerFocusChange?.(false), [onComposerFocusChange]);
  const [agentMessages, setAgentMessages] = useState<AgentMessage[]>([]);
  const [agentHasMore, setAgentHasMore] = useState(false);
  const agentMessagesRef = useRef(agentMessages);
  agentMessagesRef.current = agentMessages;
  const agentHasMoreRef = useRef(false);
  const agentSessionRef = useRef<string | undefined>(undefined);
  const olderLoadedRef = useRef(false);
  const loadingAgentOlder = useRef(false);
  const [agentWorkdir, setAgentWorkdir] = useState<string | undefined>();
  const [openableFilePaths, setOpenableFilePaths] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [answeredFilePaths, setAnsweredFilePaths] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const probedFilePaths = useRef<Set<string>>(new Set());
  const [agentError, setAgentError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [queue, setQueue] = useState<AssistantQueueItem[]>([]);
  const scroller = useRef<HTMLDivElement>(null);
  const atTail = useRef(true);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const loadingOlder = useRef(false);
  const previewClosers = useRef<Set<() => void>>(new Set());
  useEffect(() => {
    const closers = previewClosers.current;
    return () => {
      for (const close of closers) close();
      closers.clear();
    };
  }, []);
  const previewImage = useCallback((
    src: string,
    alt: string,
    gallery?: PreviewImage[],
    index?: number,
  ) => {
    previewClosers.current.add(openImagePreview(src, alt, gallery, index));
  }, []);

  // The virtualizer must be sized by display rows, not raw lines: one receipt
  // row collapses a whole turn of per-Issue messages, so `lines.length` can be
  // larger than `rows.length`. Sizing by lines left phantom rows at the end of
  // the spacer — a blank gap between the last bubble and 「工作中…」.
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: (index) =>
      logRowHeights.get(rows[index]?.id ?? "") ?? LOG_ROW_ESTIMATE,
    measureElement: (node, entry) => {
      const element = node as HTMLElement;
      const box = entry?.borderBoxSize?.[0]?.blockSize;
      const measured = typeof box === "number" ? box : element.offsetHeight;
      const height = measured > 0 ? Math.round(measured) : 0;
      const id = rows[Number(element.getAttribute("data-index"))]?.id;
      if (id && height > 0) logRowHeights.set(id, height);
      if (height > 0) return height;
      return (id && logRowHeights.get(id)) || LOG_ROW_ESTIMATE;
    },
    overscan: 8,
    gap: LOG_ROW_GAP,
    scrollMargin: LOG_SCROLL_MARGIN,
    // anchorTo "end" keeps the visible row in place when older lines are
    // prepended, and follows new lines only while already at the bottom.
    anchorTo: "end",
    followOnAppend: true,
    getItemKey: (index) => rows[index]?.id ?? index,
    directDomUpdates: true,
    directDomUpdatesMode: "position",
    useFlushSync: false,
    useAnimationFrameWithResizeObserver: true,
    observeElementRect: (instance, cb) =>
      observeElementRect(instance, (rect) => {
        cb(rect.height > 0 ? rect : { width: rect.width || 800, height: 100_000 });
      }),
  });

  const measureRow = useCallback(
    (node: HTMLDivElement | null) => {
      virtualizer.measureElement(node);
    },
    [virtualizer],
  );

  const filePathKey = lines
    .flatMap((line) => collectAssistantFilePaths(line.message))
    .join("\n");

  const closedFilePaths = useMemo(() => {
    const closed = new Set<string>();
    if (!agentWorkdir || !filePathKey) return closed;
    for (const filePath of new Set(filePathKey.split("\n"))) {
      const key = `${agentWorkdir}\0${filePath}`;
      if (openableFilePaths.has(key)) continue;
      // A full path is a file the user can open now. Hide it only after the
      // host says that click would not open anything.
      if (keepsFileLinkUntilProbe(filePath) && !answeredFilePaths.has(key)) continue;
      closed.add(filePath);
    }
    return closed;
  }, [agentWorkdir, filePathKey, openableFilePaths, answeredFilePaths]);

  useEffect(() => {
    probedFilePaths.current = new Set();
    setOpenableFilePaths(new Set());
    setAnsweredFilePaths(new Set());
  }, [agentWorkdir]);

  useEffect(() => {
    if (!agentWorkdir || !filePathKey) return;
    const pending = [...new Set(filePathKey.split("\n"))].filter(
      (filePath) => !probedFilePaths.current.has(`${agentWorkdir}\0${filePath}`),
    );
    if (pending.length === 0) return;
    const requestId = `probe-${Date.now()}-${pending.length}`;
    let cancelled = false;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as {
        command?: string;
        requestId?: string;
        openable?: unknown;
      } | null;
      if (!data || data.command !== "probeFileLinksResult" || data.requestId !== requestId) {
        return;
      }
      if (cancelled) return;
      const openable = new Set(
        Array.isArray(data.openable)
          ? data.openable.filter((item): item is string => typeof item === "string")
          : [],
      );
      const answered = pending.map((filePath) => `${agentWorkdir}\0${filePath}`);
      for (const key of answered) probedFilePaths.current.add(key);
      setAnsweredFilePaths((prev) => {
        const next = new Set(prev);
        for (const key of answered) next.add(key);
        return next;
      });
      const found = pending.filter((filePath) => openable.has(filePath));
      if (found.length === 0) return;
      setOpenableFilePaths((prev) => {
        const next = new Set(prev);
        for (const filePath of found) next.add(`${agentWorkdir}\0${filePath}`);
        return next;
      });
    };
    window.addEventListener("message", onMessage);
    vscode.postMessage({
      command: "probeFileLinks",
      requestId,
      workdir: agentWorkdir,
      paths: pending,
    });
    return () => {
      cancelled = true;
      window.removeEventListener("message", onMessage);
    };
  }, [agentWorkdir, filePathKey, vscode]);

  const appendLine = useCallback((line: AssistantLine) => {
    setLines((prev) => {
      if (prev.some((item) => item.id === line.id)) return prev;
      return [...prev, line];
    });
  }, []);

  // Keep the cross-mount snapshot in sync with every load, append and clear.
  useEffect(() => {
    writeAssistantTranscriptCache(api, { lines, hasMore });
  }, [lines, hasMore]);

  useEffect(() => {
    let cancelled = false;
    void api
      .listAssistantMessages({ limit: 50 })
      .then((page) => {
        if (cancelled) return;
        const next = normalizeAssistantLines(page.messages);
        setLines((prev) => {
          revokeAssistantLineImages(prev, next);
          return next;
        });
        setHasMore(page.hasMore);
        atTail.current = true;
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  useEffect(() => {
    if (!api.listAssistantQueue) return;
    let cancelled = false;
    void api.listAssistantQueue().then((page) => {
      if (!cancelled) setQueue(page.items.flatMap((item) => asQueueItem(item) ?? []));
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [api]);

  useEffect(() => {
    if (!api.getAssistantSession) return;
    let cancelled = false;
    void api.getAssistantSession().then((info) => {
      if (cancelled) return;
      if (info.workdir) setAgentWorkdir(info.workdir);
      if (info.working) setWorking(true);
      if (typeof info.compacting === "boolean") setCompacting(info.compacting);
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [api]);

  // 会话记录 shows the assistant session's own transcript. The socket already
  // carries that session's events (the client subscribes to every session), but
  // the host bridge drops anything that is not the current session; the view
  // asks it to watch this one and applies the events as they land. One fetch
  // on entry seeds the history, the rest is push — no polling.
  useEffect(() => {
    if (mode !== "transcript" || !api.getAssistantSession || !api.getMessages) {
      return;
    }
    let cancelled = false;
    let watchedId: string | undefined;

    const watch = (sessionId: string) => {
      if (watchedId === sessionId) return;
      if (watchedId) {
        vscode.postMessage({
          command: "watchSession",
          sessionId: watchedId,
          watching: false,
        });
      }
      watchedId = sessionId;
      vscode.postMessage({
        command: "watchSession",
        sessionId,
        watching: true,
      });
    };

    const load = () => {
      void api
        .getAssistantSession!()
        .then(async (info) => {
          if (cancelled) return;
          watch(info.sessionId);
          if (agentSessionRef.current !== info.sessionId) {
            agentSessionRef.current = info.sessionId;
            olderLoadedRef.current = false;
          }
          const page = await api.getMessages!(info.sessionId);
          if (cancelled) return;
          if (typeof info.compacting === "boolean") setCompacting(info.compacting);
          setAgentWorkdir(info.workdir);
          const incoming = materializeMessageImages(
            page.messages as AgentMessage[],
          ) as AgentMessage[];
          setAgentMessages((prev) =>
            mergeTranscriptTail(prev, incoming, olderLoadedRef.current),
          );
          if (!olderLoadedRef.current) {
            const hasMore = Boolean(page.hasMore);
            agentHasMoreRef.current = hasMore;
            setAgentHasMore(hasMore);
          }
          setAgentError(null);
          setWorking(Boolean(info.working));
        })
        .catch((err: unknown) => {
          if (!cancelled) {
            setAgentError(err instanceof Error ? err.message : String(err));
          }
        });
    };

    const onMessage = (event: MessageEvent) => {
      const data = event.data as
        | { command?: string; sessionId?: string; event?: unknown; working?: unknown }
        | null;
      if (data?.command === "watchedSessionEvent") {
        if (!watchedId || data.sessionId !== watchedId || !data.event) return;
        setAgentMessages((prev) =>
          applyWatchedTranscriptEvent(
            prev,
            data.event as WatchedTranscriptEvent,
          ),
        );
        return;
      }
      // Turn finished: reconcile once so anything the deltas could not express
      // (compaction rewriting blocks, tool results trimmed server-side) lands.
      if (data?.command === "assistant:status" && data.working === false) {
        load();
      }
    };

    window.addEventListener("message", onMessage);
    load();
    return () => {
      cancelled = true;
      window.removeEventListener("message", onMessage);
      if (watchedId) {
        vscode.postMessage({
          command: "watchSession",
          sessionId: watchedId,
          watching: false,
        });
      }
    };
  }, [api, mode, vscode]);

  const loadOlderAgent = useCallback(async () => {
    const sessionId = agentSessionRef.current;
    const before = agentMessagesRef.current[0]?.id;
    if (
      !sessionId ||
      !before ||
      !agentHasMoreRef.current ||
      loadingAgentOlder.current ||
      !api.getMessages
    ) {
      return;
    }
    loadingAgentOlder.current = true;
    try {
      const page = await api.getMessages(sessionId, { before, limit: 40 });
      const older = materializeMessageImages(
        page.messages as AgentMessage[],
      ) as AgentMessage[];
      olderLoadedRef.current = true;
      const hasMore = Boolean(page.hasMore);
      agentHasMoreRef.current = hasMore;
      setAgentHasMore(hasMore);
      setAgentMessages((prev) => {
        const ids = new Set(prev.map((message) => message.id));
        return [...older.filter((message) => message.id && !ids.has(message.id)), ...prev];
      });
      setAgentError(null);
    } catch (err) {
      setAgentError(err instanceof Error ? err.message : String(err));
    } finally {
      loadingAgentOlder.current = false;
    }
  }, [api]);

  useLayoutEffect(() => {
    if (mode !== "chat") return;
    const el = scroller.current;
    if (!el) return;
    atTail.current = true;
    setShowScrollToBottom(false);
    el.scrollTop = el.scrollHeight;
  }, [mode]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && atTail.current) el.scrollTop = el.scrollHeight;
  }, [lines, working, compacting]);

  const resetTranscript = useCallback(() => {
    olderLoadedRef.current = false;
    agentHasMoreRef.current = false;
    setLines((prev) => {
      revokeAssistantLineImages(prev, []);
      return [];
    });
    setHasMore(false);
    setAgentMessages((prev) => {
      revokeUnusedMessageImageBlobs(prev, []);
      return [];
    });
    setAgentHasMore(false);
    setError(null);
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as {
        command?: string;
        line?: unknown;
        working?: boolean;
        compacting?: boolean;
        items?: unknown;
      };
      if (data?.command === "assistant:queue" && Array.isArray(data.items)) {
        setQueue(data.items.flatMap((item) => asQueueItem(item) ?? []));
        return;
      }
      if (data?.command === "assistant:status") {
        setWorking(Boolean(data.working));
        if (typeof data.compacting === "boolean") setCompacting(data.compacting);
        else if (!data.working) setCompacting(false);
        if (data.working || data.compacting) atTail.current = true;
        return;
      }
      if (data?.command === "assistant:cleared") {
        resetTranscript();
        return;
      }
      if (data?.command !== "assistant:chat") return;
      const line = asLine(data.line);
      if (!line) return;
      const follow = atTail.current;
      appendLine(line);
      if (!follow) atTail.current = false;
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [appendLine, resetTranscript]);

  const loadOlder = useCallback(async () => {
    const first = lines[0];
    if (!first || !hasMore || loadingOlder.current) return;
    loadingOlder.current = true;
    try {
      const page = await api.listAssistantMessages({ before: first.id, limit: 50 });
      setHasMore(page.hasMore);
      // Line ids are the virtualizer keys, so inserting older rows keeps the
      // row that was on screen in place.
      const older = normalizeAssistantLines(page.messages);
      setLines((prev) => {
        const ids = new Set(prev.map((line) => line.id));
        return [...older.filter((line) => !ids.has(line.id)), ...prev];
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      loadingOlder.current = false;
    }
  }, [api, hasMore, lines]);

  const showMissingFileToast = (path: string) => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          command: "showToast",
          toast: {
            id: "file-open-missing",
            message: `文件不存在：${displayHomePath(path)}`,
            actionLabel: "在 Finder 中显示",
            action: { type: "revealInFinder", path },
            autoDismissMs: 12000,
          },
        },
      }),
    );
  };

  const openHref = (
    href: string,
    images?: { paths: string[]; index: number },
  ) => {
    const target = classifyAssistantHref(href);
    if (!target) return;
    if (target.kind === "file") {
      const resolved = resolveWorkspaceFilePath(target.path, agentWorkdir);
      if (closedFilePaths.has(target.path)) {
        showMissingFileToast(resolved);
        return;
      }
      // Pictures belong in the image preview, not in a text tab. A message
      // with several attachments opens as one gallery.
      if (isImageFileName(target.path)) {
        const paths = images?.paths?.length ? images.paths : [target.path];
        const gallery = paths.map((path) => {
          const absolute =
            path === target.path
              ? resolved
              : resolveWorkspaceFilePath(path, agentWorkdir);
          return { url: resolveImageSrc(absolute), alt: fileBaseName(absolute) };
        });
        const index =
          images && images.index >= 0 && images.index < gallery.length
            ? images.index
            : 0;
        previewImage(gallery[index].url, gallery[index].alt, gallery, index);
        return;
      }
      if (isHtmlPreviewPath(target.path)) {
        onOpenUrl?.(pathToFileUrl(resolved));
        return;
      }
      onOpenFile?.(resolved, target.startLine, target.endLine);
      return;
    }
    if (target.kind === "browser") {
      onOpenUrl?.(target.url);
      return;
    }
    vscode.postMessage({ command: "openExternal", url: target.url });
  };

  const handleLinkClick = (event: MouseEvent) => {
    const anchor = (event.target as Element | null)?.closest?.("a");
    const href = anchor?.getAttribute("href");
    if (!href) return;
    event.preventDefault();
    openHref(href);
  };

  async function send(
    text: string,
    images?: Array<{ data: string; mediaType: string }>,
  ) {
    const message = text.replace(/\u00A0/g, " ").trim();
    const attached = (images ?? []).filter((img) => img.data);
    if (!message && attached.length === 0) return;
    if (/^\/clear(?:\s|$)/.test(message)) {
      if (working || !api.clearAssistantMessages) return;
      setError(null);
      try {
        await api.clearAssistantMessages();
        resetTranscript();
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        if (!detail.includes("409")) setError(detail);
      }
      return;
    }
    if (/^\/(?:handoff|收工)(?:\s|$)/.test(message)) {
      if (working || !api.runAssistantHandoff) return;
      setError(null);
      try {
        await api.runAssistantHandoff();
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        setError(
          detail.includes("409")
            ? "助手还在处理事情，等这一轮结束再收工。"
            : detail,
        );
      }
      return;
    }
    setWorking(true);
    atTail.current = true;
    setShowScrollToBottom(false);
    setError(null);
    try {
      const line = asLine(
        await api.sendAssistantMessage(
          message,
          attached.length > 0 ? attached : undefined,
        ),
      );
      atTail.current = true;
      if (line) appendLine(line);
    } catch (err) {
      setWorking(false);
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const viewSwitch = (
    <div className="assistant-header-actions">
      <div
        className="assistant-view-switch"
        role="group"
        aria-label="查看内容"
        data-mode={mode}
      >
        <button
          type="button"
          aria-pressed={mode === "chat"}
          onClick={() => setMode("chat")}
        >
          对话
        </button>
        <button
          type="button"
          aria-pressed={mode === "transcript"}
          onClick={() => setMode("transcript")}
        >
          轨迹
        </button>
      </div>
      {showPanelToggle && onToggleDock ? (
        <PanelToggleControl onToggleDock={onToggleDock} />
      ) : null}
    </div>
  );

  return (
    <div className="assistant-page">
      {viewSwitchHost !== undefined ? (
        viewSwitchHost ? createPortal(viewSwitch, viewSwitchHost) : null
      ) : (
        <header className="assistant-header">
          <div className="assistant-header-title">小盏</div>
          {viewSwitch}
        </header>
      )}
      {hideQueue ? null : (
      <section className="assistant-queue" aria-label="待处理队列">
        <div className="assistant-queue-card">
        <div className="assistant-queue-title">
          待处理{queue.length > 0 ? ` ${queue.length}` : ""}
        </div>
        {queue.length === 0 ? (
          <p className="assistant-queue-empty">没有等待的事件</p>
        ) : (
          <ol className="assistant-queue-list">
            {queue.map((item, index) => (
              <li key={`${item.type}-${index}`}>
                <span className="assistant-queue-state">
                  {item.active ? (compacting ? "压缩中" : "处理中") : "等待"}
                </span>
                <span className="assistant-queue-kind">
                  {item.type === "chat"
                    ? "聊天"
                    : item.type === "issue"
                      ? "Issue"
                      : item.type === "permission"
                        ? "权限"
                        : "自动化"}
                </span>
                <span className="assistant-queue-label">{item.title}</span>
                {item.retry ? <span className="assistant-queue-retry">重试</span> : null}
              </li>
            ))}
          </ol>
        )}
        </div>
      </section>
      )}
      {mode === "transcript" ? (
        <div className="assistant-transcript">
          {agentError ? <p className="assistant-error">{agentError}</p> : null}
          {agentMessages.length === 0 && !agentError ? (
            <p className="assistant-empty">还没有消息</p>
          ) : (
            <MessageList
              messages={agentMessages}
              vscode={vscode}
              workdir={agentWorkdir}
              onOpenFile={(path, startLine, endLine) =>
                onOpenFile?.(
                  resolveWorkspaceFilePath(path, agentWorkdir),
                  startLine,
                  endLine,
                )
              }
              onOpenPreview={onOpenUrl}
              openHttpInBrowser
              isCompacting={compacting}
              hasOlderMessages={agentHasMore}
              onLoadOlder={() => {
                void loadOlderAgent();
              }}
            />
          )}
        </div>
      ) : (
      <>
      <div className="assistant-log-wrap">
      <div
        className="assistant-log assistant-log--virtual"
        ref={scroller}
        onScroll={(event) => {
          const el = event.currentTarget;
          const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
          atTail.current = distance < 48;
          const visible = distance > 48;
          setShowScrollToBottom((prev) => (prev === visible ? prev : visible));
          if (el.scrollTop < 24) void loadOlder();
        }}
      >
        <div className="assistant-column">
          {lines.length === 0 ? (
            emptyState ?? <p className="assistant-empty">还没有消息</p>
          ) : null}
          <div
            ref={virtualizer.containerRef}
            className="virtual-spacer"
          />
          {virtualizer.getVirtualItems().map((virtualRow) => {
            const row = rows[virtualRow.index];
            if (!row) return null;
            const renderAssistantLine = (line: AssistantLine) => {
              const source = sourceApp(line.app);
              const copyText =
                line.role === "assistant"
                  ? channelImageUrls(line.message).text
                  : "";
              return (
                <div className="assistant-bubble-row assistant-bubble-row-assistant">
                  {source ? (
                    <div className="assistant-bubble-source">{source}</div>
                  ) : null}
                  <div className="assistant-bubble assistant-bubble-assistant">
                    <AssistantBubbleBody
                      line={line}
                      closedFilePaths={closedFilePaths}
                      onLinkClick={handleLinkClick}
                      onOpenAttachment={openHref}
                      onSelectIssue={onSelectIssue}
                      onPreviewImage={previewImage}
                    />
                  </div>
                  {copyText ? (
                    <button
                      type="button"
                      className="assistant-copy-btn"
                      aria-label="复制回复"
                      title="复制回复"
                      onClick={() => {
                        void copyTextToClipboard(copyText).then(
                          showCopyResultToast,
                        );
                      }}
                    >
                      <i className="codicon codicon-copy" aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              );
            };
            return (
              <div
                key={virtualRow.key}
                data-index={virtualRow.index}
                ref={measureRow}
                className="virtual-row"
              >
                {row.kind === "time" ? (
                  <div className="assistant-time-sep" data-testid="assistant-time-sep">
                    {row.label}
                  </div>
                ) : row.kind === "receipt" ? (
                  <AssistantTurnReceipt
                    row={row}
                    onSelectIssue={onSelectIssue}
                    titleFor={(issueId) =>
                      mentionIssues?.find((issue) => issue.id === issueId)?.title ??
                      issueId
                    }
                    renderLine={renderAssistantLine}
                  />
                ) : row.line.role === "user" ? (
                  <UserLine
                    line={row.line}
                    onOpenFile={(path) =>
                      onOpenFile?.(resolveWorkspaceFilePath(path, agentWorkdir))
                    }
                    onPreviewImage={previewImage}
                  />
                ) : row.line.event ? (
                  <AssistantEventRow
                    event={row.line.event}
                    at={row.line.at}
                    onSelectIssue={onSelectIssue}
                  />
                ) : (
                  renderAssistantLine(row.line)
                )}
              </div>
            );
          })}
          {compacting ? (
            <div className="message-list-status-hint" data-testid="compaction-hint">
              <span className="message-list-status-dot" aria-hidden="true" />
              <span className="message-list-status-label">正在压缩对话…</span>
            </div>
          ) : working ? (
            <div className="message-list-status-hint" data-testid="thinking-hint">
              <span className="message-list-status-dot" aria-hidden="true" />
              <span className="message-list-status-label text-shimmer">工作中....</span>
            </div>
          ) : null}
        </div>
      </div>
      {showScrollToBottom ? (
        <button
          type="button"
          className="scroll-to-bottom-btn"
          data-testid="assistant-scroll-to-bottom-btn"
          aria-label="回到底部"
          title="回到底部"
          onClick={() => {
            // Virtualized rows remeasure after the jump and change
            // scrollHeight on the next frame. Pull to the bottom again a few
            // frames so we land on the real tail, not the pre-measure one.
            const el = scroller.current;
            if (!el) return;
            atTail.current = true;
            setShowScrollToBottom(false);
            let tries = 0;
            const settle = () => {
              const node = scroller.current;
              if (!node || !atTail.current) return;
              node.scrollTop = node.scrollHeight;
              tries += 1;
              if (tries < 4) requestAnimationFrame(settle);
            };
            settle();
          }}
        >
          <i className="codicon codicon-arrow-down" aria-hidden="true" />
        </button>
      ) : null}
      </div>
      {error ? <p className="assistant-error">{error}</p> : null}
      <div
        className="assistant-composer"
        onFocus={() => onComposerFocusChange?.(true)}
        onBlur={(event) => {
          const next = event.relatedTarget;
          if (next instanceof Node && event.currentTarget.contains(next)) return;
          onComposerFocusChange?.(false);
        }}
      >
        {composerLead}
        <AssistantComposer
          vscode={vscode}
          workdir={agentWorkdir}
          mentionIssues={mentionIssues}
          inputRef={inputRef}
          onOpenFile={onOpenFile}
          onOpenIssue={onOpenIssue ?? onSelectIssue}
          onSend={(text, images) => {
            void send(text, images);
          }}
        />
      </div>
      </>
      )}
    </div>
  );
};
