import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";
import type { DesktopIssueGroup, DesktopIssueUpdate, Task } from "../../types";
import { issueSidebarStatusLabel } from "../../utils/issueStatusLabel";
import { displayHomePath } from "../../utils/filePathDisplay";
import { FileChip } from "../shared/FileChip";
import { FileIcon } from "../panels/FileIcon";
import { IssueRowContent, type BotListIssue } from "./BotLists";
import { Disclosure } from "../shared/Disclosure";
import type { IssuePresence } from "../session/SessionStatusGlyph";
import { MarkdownView } from "../message/MarkdownView";
import { Tooltip } from "../shared/Tooltip";
import { ConfirmDialog } from "../dialogs/ConfirmDialog";
import { issueTabSessionId } from "./botWorkspace";
import { markIssueSeen } from "../../muse/issueSeen";
import { ResizableSplit } from "../shared/ResizableSplit";

/** Issue column. Docked to the right of the detail pane, like the other panel rails. */
export const DOCK_DETAIL_RAIL_WIDTH = 232;
export const DOCK_DETAIL_RAIL_MIN_WIDTH = 200;
export const DOCK_DETAIL_RAIL_MAX_WIDTH = 360;
/** Narrowest readable detail column left beside the rail. */
export const DOCK_DETAIL_RAIL_MIN_CONTENT = 520;

const RAIL_WIDTH_STORAGE_KEY = "muse.dockDetailRailWidth";
/** Must match the server's first archive page. */
const CLOSED_ISSUE_PAGE_SIZE = 20;
/** Mirrors the server's ISSUE_UPDATE_LIMIT: the ledger keeps no more rows. */
const CLOSED_ARTIFACTS_UPDATE_LIMIT = 30;

/** Keep the rail wide enough to read and narrow enough to leave the detail room. */
export function clampDockDetailRailWidth(value: number, paneWidth = 0): number {
  const maxByPane =
    paneWidth > 0
      ? Math.max(
          DOCK_DETAIL_RAIL_MIN_WIDTH,
          paneWidth - DOCK_DETAIL_RAIL_MIN_CONTENT,
        )
      : DOCK_DETAIL_RAIL_MAX_WIDTH;
  const max = Math.min(DOCK_DETAIL_RAIL_MAX_WIDTH, maxByPane);
  return Math.min(max, Math.max(DOCK_DETAIL_RAIL_MIN_WIDTH, Math.round(value)));
}

/** True when the dock can hold the issue column without squeezing the detail. */
export function dockDetailRailFits(
  width: number,
  railWidth = DOCK_DETAIL_RAIL_WIDTH,
): boolean {
  if (width <= 0) return false;
  return width >= railWidth + DOCK_DETAIL_RAIL_MIN_CONTENT;
}

function railWidthPersistenceEnabled(): boolean {
  try {
    return process.env.NODE_ENV !== "test";
  } catch {
    return true;
  }
}

export function readDockDetailRailWidth(): number {
  if (!railWidthPersistenceEnabled()) return DOCK_DETAIL_RAIL_WIDTH;
  try {
    const raw = globalThis.localStorage?.getItem(RAIL_WIDTH_STORAGE_KEY);
    const value = raw ? Number(raw) : Number.NaN;
    return Number.isFinite(value)
      ? clampDockDetailRailWidth(value)
      : DOCK_DETAIL_RAIL_WIDTH;
  } catch {
    return DOCK_DETAIL_RAIL_WIDTH;
  }
}

function saveDockDetailRailWidth(value: number): void {
  if (!railWidthPersistenceEnabled()) return;
  try {
    globalThis.localStorage?.setItem(RAIL_WIDTH_STORAGE_KEY, String(value));
  } catch {
    /* private mode / blocked storage */
  }
}

export type DockDetailIssue = {
  issueId: string;
  title: string;
  type?: string;
  priority?: string;
  statusLabel?: string;
  /** 已有规划 / 执行会话；缺省当作进行中。没有会话的进「待办」分组。 */
  started?: boolean;
  latestUpdate?: { summary: string; at: number };
  unreadCount?: number;
  presence?: IssuePresence | null;
  /** Closed issues only: completion time used to group the archive. */
  closedAt?: number;
  /** Closed issues only: raw status, used to build the local read-only preview. */
  status?: string;
  closeNote?: string;
  workdir?: string;
  baseBranch?: string;
  /** Cancelled issues stay out of the rail until 显示已取消 is on. */
  cancelled?: boolean;
};

function useBoxWidth(ref: { current: HTMLElement | null }, watch: unknown): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setWidth(el.clientWidth);
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, watch]);
  return width;
}

/** The issue AI summary only changes when the Issue gets new progress. */
const closeSummaryCache = new Map<string, { key: string; summary: string }>();
const closeSummaryRequests = new Map<
  string,
  { key: string; promise: Promise<string> }
>();

/** The tree carries no long-form body; fetch it on demand and key by updatedAt. */
type ClosedIssueDetail = {
  issueId: string;
  description: string;
  items: DesktopIssueGroup["items"];
};
const closedIssueDetails = new Map<string, ClosedIssueDetail>();
const closedIssueDetailRequests = new Map<string, Promise<ClosedIssueDetail>>();

function loadClosedIssueDetail(
  load: (issueId: string) => Promise<{
    description?: string;
    items?: DesktopIssueGroup["items"];
  }>,
  issueId: string,
  cacheKey: string,
): Promise<ClosedIssueDetail> {
  const cached = closedIssueDetails.get(cacheKey);
  if (cached) return Promise.resolve(cached);
  const pending = closedIssueDetailRequests.get(cacheKey);
  if (pending) return pending;
  const request = load(issueId)
    .then((detail) => {
      const next: ClosedIssueDetail = {
        issueId,
        description: detail.description ?? "",
        items: detail.items ?? [],
      };
      closedIssueDetails.set(cacheKey, next);
      return next;
    })
    .finally(() => {
      closedIssueDetailRequests.delete(cacheKey);
    });
  closedIssueDetailRequests.set(cacheKey, request);
  return request;
}

const CHECK_STATUS_ORDER = ["running", "pending", "done"] as const;
/** 本轮改动默认只露前几个，其余展开看。 */
const CHANGED_FILES_PREVIEW = 5;

/** Hover 400ms 才出 tooltip，划过多行时不闪一串。 */
const DETAIL_TOOLTIP_DELAY_MS = 400;

const CHECK_STATUS_LABEL: Record<string, string> = {
  running: "进行中",
  pending: "待办",
  done: "完成",
};

const UPDATE_KIND_LABEL: Record<DesktopIssueUpdate["kind"], string> = {
  assistant: "小盏",
  turn: "回合",
  status: "状态",
  checklist: "清单",
  permission: "待批准",
  result: "结果",
};

function formatUpdateTime(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(
    date.getMinutes(),
  ).padStart(2, "0")}`;
}

function mergeUpdates(
  base: DesktopIssueUpdate[],
  extra: DesktopIssueUpdate[],
): DesktopIssueUpdate[] {
  const byId = new Map<string, DesktopIssueUpdate>();
  for (const update of [...base, ...extra]) {
    if (!byId.has(update.id)) byId.set(update.id, update);
  }
  return [...byId.values()].sort((a, b) => b.at - a.at);
}

function uniquePaths(paths: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of paths) {
    const path = value?.trim();
    if (!path || seen.has(path)) continue;
    seen.add(path);
    result.push(path);
  }
  return result;
}

function detailMarkdown(text: string): string {
  const html = marked.parse(text, { gfm: true, breaks: true });
  return DOMPurify.sanitize(typeof html === "string" ? html : "", {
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
      "hr",
      "table",
      "thead",
      "tbody",
      "tr",
      "th",
      "td",
      "del",
    ],
    ALLOWED_ATTR: ["href", "class"],
  });
}

function DetailMarkdown({ text }: { text: string }) {
  return (
    <MarkdownView className="dock-detail-md" html={detailMarkdown(text)} />
  );
}

/** 标题只在真的被截断时才给 tooltip；完整可见时不重复一遍。 */
function DetailTitle({ title }: { title: string }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const [truncated, setTruncated] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      setTruncated(el.scrollWidth > el.clientWidth + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [title]);
  return (
    <Tooltip
      showDelay={DETAIL_TOOLTIP_DELAY_MS}
      text={title}
      position="bottom"
      content={<span className="dock-detail-path-tip">{title}</span>}
      disabled={!truncated}
      className="dock-detail-title-wrap"
    >
      <h2 ref={ref} className="dock-detail-title">
        {title}
      </h2>
    </Tooltip>
  );
}

export type DockDetailSelection =
  | { kind: "issue"; issue: DesktopIssueGroup }
  | { kind: "queue"; typeLabel: string; title: string; body: string }
  | { kind: "none" };

export interface DockDetailProps {
  selection: DockDetailSelection;
  actionLabel: "打开会话" | "切到会话" | null;
  onOpenSession: (issueId: string) => void;
  onOpenInEditor?: (workdir: string) => void;
  onRevealInFinder?: (workdir: string) => void;
  /** Open issues. The detail page lists them in the right rail. */
  issues?: DockDetailIssue[];
  /** Completed / cancelled issues, folded under 已完成 in the same rail. */
  closedIssues?: DockDetailIssue[];
  onSelectIssue?: (issueId: string) => void;
  /** 待办事项还没有会话：打开规划弹窗，先开会话。 */
  onOpenPlanning?: (issueId: string) => void;
  /** 待办事项可以就地改标题 / 描述 / 优先级 / 类型。 */
  onEditIssue?: (issueId: string) => void;
  /** 待办事项还没开会话，可以直接删掉。 */
  onDeleteIssue?: (issueId: string) => void;
  /** 已结束事项按页加载；不一次拉回整个归档。 */
  onLoadClosedIssues?: (
    offset: number,
    limit: number,
  ) => Promise<{
    issues: DockDetailIssue[];
    hasMore: boolean;
    total: number;
  }>;
  /** 点击本轮改动文件：打开 diff。 */
  onOpenChangedFile?: (path: string) => void;
  /** 点击产物附件：图片看大图（同组图片可左右切换）、HTML 进浏览器、其余开文件。 */
  onOpenArtifact?: (
    path: string,
    workdir?: string,
    /** 当前展示的全部产物路径，图片预览用它组画廊。 */
    gallery?: string[],
  ) => void;
  /** 已结束 Issue 的描述 / 清单不在 grouped 接口里，选中后按需拉取。 */
  onLoadIssue?: (issueId: string) => Promise<{
    description?: string;
    items?: DesktopIssueGroup["items"];
  }>;
  /** single 模式没有 Issue 清单，详情里展示这条会话的 taskList。 */
  onLoadTasks?: (sessionId: string) => Promise<Task[]>;
  /**
   * Loads an Issue's progress. Open issues start with the newest 8 rows; a
   * closed issue's archive entry carries none, so its 产物 section pulls a page
   * through here once it is selected.
   */
  onLoadUpdates?: (
    issueId: string,
    opts?: { limit?: number; before?: string },
  ) => Promise<{ updates: DesktopIssueUpdate[]; hasMore: boolean }>;
  /** 当前会话里仍未处理的审批；用来立刻隐藏已经批过的旧卡。 */
  pendingPermissionIds?: ReadonlySet<string>;
  currentSessionId?: string;
  /** 直接完成/取消 Issue，不需要再发一轮消息。 */
  onCompleteIssue?: (issueId: string, note: string) => Promise<void>;
  onCancelIssue?: (issueId: string, note: string) => Promise<void>;
  onGenerateSummary?: (issueId: string) => Promise<string>;
  /**
   * Files of the newest turn, straight from the chat transcript. Progress rows
   * written before changed files were captured (or dropped by compaction) have
   * none; this keeps 本轮改动 visible without rewriting old progress files.
   */
  recentChangedFiles?: string[];
  /**
   * True while this detail page is the dock layer the user can actually see.
   * Progress that lands while it is open counts as read; a hidden detail tab
   * must not clear the unread marker.
   */
  visible?: boolean;
}

function priorityText(priority: string): string {
  return /^p\d$/i.test(priority) ? priority.toUpperCase() : priority;
}

function workdirLabel(workdir: string): string {
  const normalized = workdir.replace(/\\/g, "/").replace(/\/+$/, "");
  return normalized.split("/").pop() || workdir;
}

function fileName(filePath: string): string {
  return filePath.replace(/\\/g, "/").split("/").pop() || filePath;
}

/** 同名文件才补目录：取父路径最后两段，够区分又不把整条路径塞进列表。 */
function fileDirLabel(filePath: string): string {
  const parts = filePath.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts.slice(0, -1).slice(-2).join("/");
}

function duplicateFileNames(paths: string[]): Set<string> {
  const counts = new Map<string, number>();
  for (const path of paths) {
    const name = fileName(path);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return new Set(
    [...counts.entries()]
      .filter(([, count]) => count > 1)
      .map(([name]) => name),
  );
}

/**
 * 说明折起来的预览是纯文本，不能把 `-` / `**` / 链接语法原样露出来；
 * 只取第一行，超过 80 字补省略号（窄宽度下 CSS 也会再兜一层）。
 */
function descriptionPreviewText(description: string): string | undefined {
  const line = description
    .split("\n")
    .map((value) => value.trim())
    .find(Boolean);
  if (!line) return undefined;
  const plain = line
    .replace(/^#{1,6}\s+/, "")
    .replace(/^>\s?/, "")
    .replace(/^[-*+]\s+/, "")
    .replace(/^\d+[.)]\s+/, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/([*_])(.*?)\1/g, "$2")
    .replace(/`([^`]*)`/g, "$1")
    .trim();
  if (!plain) return undefined;
  return plain.length > 80 ? `${plain.slice(0, 80)}…` : plain;
}

function issueEnvironment(issue: DesktopIssueGroup): {
  workdir: string;
  worktreeBranch: string;
  baseBranch: string;
} {
  const sessionId = issueTabSessionId(issue);
  const session =
    issue.sessions.find((item) => item.sessionId === sessionId) ??
    issue.sessions[0];
  return {
    workdir: session?.workdir || issue.workdir || "",
    worktreeBranch: session?.worktreeBranch || "",
    baseBranch: session?.baseBranch || issue.baseBranch || "",
  };
}

function DetailIconButton({
  label,
  disabled,
  pressed,
  testId,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  pressed?: boolean;
  testId?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip showDelay={DETAIL_TOOLTIP_DELAY_MS} text={label} position="bottom">
      <button
        type="button"
        className="preview-pane-button"
        aria-label={label}
        aria-pressed={pressed}
        data-testid={testId}
        disabled={disabled}
        onClick={onClick}
      >
        {children}
      </button>
    </Tooltip>
  );
}

function completionDateLabel(at: number, now: number): string {
  if (!at) return "更早";
  const date = new Date(at);
  const today = new Date(now);
  const startOfDay = (value: Date) =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const dayDiff = Math.round(
    (startOfDay(today) - startOfDay(date)) / 86_400_000,
  );
  if (dayDiff <= 0) return "今天";
  if (dayDiff === 1) return "昨天";
  const monthDay = `${date.getMonth() + 1}月${date.getDate()}日`;
  return date.getFullYear() === today.getFullYear()
    ? monthDay
    : `${date.getFullYear()}年${monthDay}`;
}

function groupByCompletionDate(
  issues: DockDetailIssue[],
): Array<{ label: string; issues: DockDetailIssue[] }> {
  const now = Date.now();
  const groups = new Map<string, DockDetailIssue[]>();
  const sorted = [...issues].sort(
    (a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0),
  );
  for (const issue of sorted) {
    const label = completionDateLabel(issue.closedAt ?? 0, now);
    const rows = groups.get(label);
    if (rows) rows.push(issue);
    else groups.set(label, [issue]);
  }
  return [...groups].map(([label, rows]) => ({ label, issues: rows }));
}

function RailRow({
  issue,
  current,
  closed = false,
  todo = false,
  onSelect,
  onOpenPlanning,
  onEditIssue,
}: {
  issue: DockDetailIssue;
  current: boolean;
  closed?: boolean;
  /** 待办：还没有会话，行右侧给「打开会话 / 编辑」。 */
  todo?: boolean;
  onSelect: (issueId: string) => void;
  onOpenPlanning?: (issueId: string) => void;
  onEditIssue?: (issueId: string) => void;
}) {
  const openPlanning = todo ? onOpenPlanning : undefined;
  const editIssue = todo ? onEditIssue : undefined;
  return (
    <li
      className={`dock-detail-rail-item${openPlanning || editIssue ? " dock-detail-rail-item--todo" : ""}`}
    >
      <button
        type="button"
        className={`dock-detail-rail-row${closed ? " dock-detail-rail-row--closed" : ""}`}
        aria-current={current ? "true" : undefined}
        onClick={() => onSelect(issue.issueId)}
      >
        <IssueRowContent
          issue={
            {
              issueId: issue.issueId,
              title: issue.title,
              priority: issue.priority ?? "p1",
              type: issue.type,
              presence: issue.presence ?? null,
              // 待办分组已经把状态说完了，行里不再重复「待规划」。
              ...(issue.statusLabel && !todo
                ? { statusLabel: issue.statusLabel }
                : {}),
              ...(issue.latestUpdate ? { latestUpdate: issue.latestUpdate } : {}),
              ...(issue.unreadCount ? { unreadCount: issue.unreadCount } : {}),
            } satisfies BotListIssue
          }
        />
      </button>
      {openPlanning || editIssue ? (
        <span className="dock-detail-rail-actions">
          {openPlanning ? (
            <Tooltip showDelay={DETAIL_TOOLTIP_DELAY_MS} text="打开会话" position="bottom" wrap={false}>
              <button
                type="button"
                className="dock-detail-rail-action"
                aria-label="打开会话"
                data-testid={`dock-detail-rail-open-${issue.issueId}`}
                onClick={(event) => {
                  event.stopPropagation();
                  openPlanning(issue.issueId);
                }}
              >
                <i className="codicon codicon-comment" aria-hidden />
              </button>
            </Tooltip>
          ) : null}
          {editIssue ? (
            <Tooltip showDelay={DETAIL_TOOLTIP_DELAY_MS} text="编辑" position="bottom" wrap={false}>
              <button
                type="button"
                className="dock-detail-rail-action"
                aria-label="编辑"
                data-testid={`dock-detail-rail-edit-${issue.issueId}`}
                onClick={(event) => {
                  event.stopPropagation();
                  editIssue(issue.issueId);
                }}
              >
                <i className="codicon codicon-edit" aria-hidden />
              </button>
            </Tooltip>
          ) : null}
        </span>
      ) : null}
    </li>
  );
}

function IssueRail({
  issues,
  closedIssues,
  currentId,
  mode,
  open,
  railWidth,
  onSelect,
  onSelectClosed,
  onOpenPlanning,
  onEditIssue,
  onLoadMore,
  loadingMore = false,
  hasMore = false,
}: {
  issues: DockDetailIssue[];
  closedIssues: DockDetailIssue[];
  currentId: string;
  mode: "column" | "peek";
  open: boolean;
  railWidth: number;
  onSelect: (issueId: string) => void;
  onSelectClosed: (issueId: string) => void;
  onOpenPlanning?: (issueId: string) => void;
  onEditIssue?: (issueId: string) => void;
  onLoadMore?: () => void;
  loadingMore?: boolean;
  hasMore?: boolean;
}) {
  // 归档默认展开：进事项详情的常见目的是回看刚做完的那几条，收起是一次显式动作。
  const [closedOpen, setClosedOpen] = useState(true);
  const [showCancelled, setShowCancelled] = useState(false);
  const innerRef = useRef<HTMLDivElement>(null);
  const collapsed = mode === "column" && !open;
  useEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    if (collapsed) el.setAttribute("inert", "");
    else el.removeAttribute("inert");
  }, [collapsed]);
  // 分成进行中 / 待办：没有会话的事项以前混在同一个列表里，点开是空壳。
  const startedIssues = issues.filter((issue) => issue.started !== false);
  const todoIssues = issues.filter((issue) => issue.started === false);
  const completed = closedIssues.filter((issue) => !issue.cancelled);
  const cancelled = closedIssues.filter((issue) => issue.cancelled);
  const completedGroups = groupByCompletionDate(completed);
  const cancelledGroups = groupByCompletionDate(cancelled);
  return (
    <aside
      className={`dock-detail-rail${mode === "peek" ? " dock-detail-rail--peek" : ""}${mode === "column" && !open ? " dock-detail-rail--collapsed" : ""}`}
      data-testid="dock-detail-rail"
      data-mode={mode}
      data-open={open ? "true" : "false"}
      style={
        mode === "peek"
          ? ({ "--dock-detail-rail-width": `${railWidth}px` } as CSSProperties)
          : undefined
      }
      aria-label="事项"
      aria-hidden={mode === "column" && !open ? true : undefined}
    >
      <div className="dock-detail-rail-inner" ref={innerRef}>
        <h3 className="dock-detail-rail-title">
          事项
          <span>{issues.length}</span>
        </h3>
        <div className="dock-detail-rail-body">
          {startedIssues.length > 0 ? (
            <section
              className="dock-detail-rail-group"
              data-testid="dock-detail-rail-group-started"
            >
              <div className="dock-detail-rail-group-head">
                <span className="dock-detail-rail-group-label">进行中</span>
                <span className="dock-detail-rail-group-count">
                  {startedIssues.length}
                </span>
              </div>
              <ul className="dock-detail-rail-rows">
                {startedIssues.map((issue) => (
                  <RailRow
                    key={issue.issueId}
                    issue={issue}
                    current={issue.issueId === currentId}
                    onSelect={onSelect}
                  />
                ))}
              </ul>
            </section>
          ) : null}
          {todoIssues.length > 0 ? (
            <section
              className="dock-detail-rail-group"
              data-testid="dock-detail-rail-group-todo"
            >
              <div className="dock-detail-rail-group-head">
                <span className="dock-detail-rail-group-label">待办</span>
                <span className="dock-detail-rail-group-count">
                  {todoIssues.length}
                </span>
              </div>
              <ul className="dock-detail-rail-rows">
                {todoIssues.map((issue) => (
                  <RailRow
                    key={issue.issueId}
                    issue={issue}
                    current={issue.issueId === currentId}
                    todo
                    onSelect={onSelect}
                    onOpenPlanning={onOpenPlanning}
                    onEditIssue={onEditIssue}
                  />
                ))}
              </ul>
            </section>
          ) : null}
          {closedIssues.length > 0 ? (
            <section className="dock-detail-rail-closed">
              <button
                type="button"
                className="dock-detail-rail-closed-toggle"
                data-testid="dock-detail-rail-closed-toggle"
                aria-expanded={closedOpen}
                onClick={() => setClosedOpen((value) => !value)}
              >
                <span className="dock-detail-rail-closed-label">已完成</span>
                <span className="dock-detail-rail-closed-count">
                  {completed.length}
                  {hasMore ? "+" : ""}
                </span>
                <i
                  className={`codicon codicon-chevron-${closedOpen ? "down" : "right"}`}
                  aria-hidden
                />
              </button>
              {closedOpen ? (
                <div data-testid="dock-detail-rail-closed-rows">
                  {completedGroups.map((group) => (
                    <div className="dock-detail-rail-date" key={group.label}>
                      <div className="dock-detail-rail-date-label">
                        {group.label}
                      </div>
                      <ul className="dock-detail-rail-rows">
                        {group.issues.map((issue) => (
                          <RailRow
                            key={issue.issueId}
                            issue={issue}
                            current={issue.issueId === currentId}
                            closed
                            onSelect={onSelectClosed}
                          />
                        ))}
                      </ul>
                    </div>
                  ))}
                  {cancelled.length > 0 ? (
                    <>
                      {showCancelled ? (
                        <div data-testid="dock-detail-rail-cancelled">
                          {cancelledGroups.map((group) => (
                            <div
                              className="dock-detail-rail-date"
                              key={`cancelled-${group.label}`}
                            >
                              <div className="dock-detail-rail-date-label">
                                已取消 · {group.label}
                              </div>
                              <ul className="dock-detail-rail-rows">
                                {group.issues.map((issue) => (
                                  <RailRow
                                    key={issue.issueId}
                                    issue={issue}
                                    current={issue.issueId === currentId}
                                    closed
                                    onSelect={onSelectClosed}
                                  />
                                ))}
                              </ul>
                            </div>
                          ))}
                        </div>
                      ) : null}
                      <button
                        type="button"
                        className="dock-detail-rail-cancelled-toggle"
                        data-testid="dock-detail-rail-cancelled-toggle"
                        aria-expanded={showCancelled}
                        onClick={() => setShowCancelled((value) => !value)}
                      >
                        {showCancelled
                          ? "隐藏已取消"
                          : `显示已取消 ${cancelled.length}`}
                      </button>
                    </>
                  ) : null}
                  {hasMore ? (
                    <button
                      type="button"
                      className="dock-detail-rail-load-more"
                      data-testid="dock-detail-rail-load-more"
                      disabled={loadingMore}
                      onClick={onLoadMore}
                    >
                      {loadingMore ? "加载中…" : "加载更多"}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
      </div>
    </aside>
  );
}

function dockIssueToGroup(issue: DockDetailIssue): DesktopIssueGroup {
  return {
    issueId: issue.issueId,
    title: issue.title,
    description: "",
    priority: issue.priority ?? "p1",
    ...(issue.type ? { type: issue.type } : {}),
    status:
      issue.status ?? (issue.cancelled ? "cancelled" : "completed"),
    items: [],
    ...(issue.closeNote ? { closeNote: issue.closeNote } : {}),
    ...(issue.closedAt !== undefined ? { closedAt: issue.closedAt } : {}),
    ...(issue.closedAt !== undefined ? { updatedAt: issue.closedAt } : {}),
    ...(issue.workdir ? { workdir: issue.workdir } : {}),
    ...(issue.baseBranch ? { baseBranch: issue.baseBranch } : {}),
    sessions: [],
  };
}

export function DockDetail({
  selection: selectionProp,
  actionLabel,
  onOpenSession,
  onOpenInEditor,
  onRevealInFinder,
  issues = [],
  closedIssues = [],
  onSelectIssue,
  onOpenPlanning,
  onEditIssue,
  onDeleteIssue,
  onLoadClosedIssues,
  onOpenChangedFile,
  onOpenArtifact,
  onLoadIssue,
  onLoadTasks,
  onLoadUpdates,
  pendingPermissionIds,
  currentSessionId,
  onCompleteIssue,
  onCancelIssue,
  onGenerateSummary,
  recentChangedFiles = [],
  visible = true,
}: DockDetailProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLDivElement>(null);
  // A closed issue is previewed locally: it must not replace the current issue
  // or its tab. The parent selection still drives the rest of the workspace.
  const [previewIssue, setPreviewIssue] = useState<DesktopIssueGroup | null>(null);
  const selection: DockDetailSelection = previewIssue
    ? { kind: "issue", issue: previewIssue }
    : selectionProp;
  const width = useBoxWidth(rootRef, selection.kind);
  const [railWidth, setRailWidth] = useState(readDockDetailRailWidth);
  // A persisted width from a wider window must not hide the rail in a smaller
  // one; clamp it for this pane without overwriting the preference.
  const effectiveRailWidth = clampDockDetailRailWidth(railWidth, width);
  const fits = dockDetailRailFits(width, effectiveRailWidth);
  const [open, setOpen] = useState(true);
  const [peek, setPeek] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [loadedIssue, setLoadedIssue] = useState<ClosedIssueDetail | null>(null);
  const [closedLoading, setClosedLoading] = useState(false);
  const [extraClosedIssues, setExtraClosedIssues] = useState<DockDetailIssue[]>([]);
  const [closedHasMore, setClosedHasMore] = useState(
    closedIssues.length >= CLOSED_ISSUE_PAGE_SIZE,
  );
  const [closedMoreLoading, setClosedMoreLoading] = useState(false);
  const [latestExpanded, setLatestExpanded] = useState(false);
  const [extraUpdates, setExtraUpdates] = useState<DesktopIssueUpdate[]>([]);
  /**
   * Closed issues arrive without their progress (the archive payload stays
   * small), but their artifacts live in the same ledger. Fetch it once per
   * selected issue so 完成后的详情 still has a 产物 section.
   */
  const [closedUpdates, setClosedUpdates] = useState<{
    issueId: string;
    updates: DesktopIssueUpdate[];
  } | null>(null);
  const closedUpdatesKeyRef = useRef("");
  const [updatesExpanded, setUpdatesExpanded] = useState(false);
  const [changesExpanded, setChangesExpanded] = useState(false);
  const [updatesLoaded, setUpdatesLoaded] = useState(false);
  const [loadingUpdates, setLoadingUpdates] = useState(false);
  const [closeKind, setCloseKind] = useState<"complete" | "cancel" | null>(null);
  const [closeNote, setCloseNote] = useState("");
  const [closeBusy, setCloseBusy] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [closeLoading, setCloseLoading] = useState(false);
  const [closePreview, setClosePreview] = useState(true);
  const closeRequestRef = useRef(0);
  const closedKey = closedIssues.map((issue) => issue.issueId).join("\0");
  const allClosedIssues = useMemo(() => {
    const byId = new Map<string, DockDetailIssue>();
    for (const issue of [...closedIssues, ...extraClosedIssues]) {
      byId.set(issue.issueId, issue);
    }
    return [...byId.values()].sort(
      (a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0),
    );
  }, [closedIssues, extraClosedIssues]);
  const parentSelectionKey =
    selectionProp.kind === "issue"
      ? `issue:${selectionProp.issue.issueId}`
      : selectionProp.kind;
  const railCurrentId =
    previewIssue?.issueId ??
    (selectionProp.kind === "issue" ? selectionProp.issue.issueId : "");
  const railIssues = issues.length + allClosedIssues.length;
  // The empty page always offers the list: a column when it fits, otherwise
  // the same peek overlay used by a narrow dock.
  const emptyPage = selectionProp.kind === "none" && previewIssue === null;
  const columnVisible =
    railIssues > 0 && fits && (emptyPage || selection.kind === "issue");
  const showColumn = columnVisible && (open || emptyPage);
  const showPeek =
    railIssues > 0 &&
    !fits &&
    (emptyPage || (peek && selection.kind === "issue"));

  useEffect(() => {
    setPreviewIssue(null);
  }, [parentSelectionKey]);

  useEffect(() => {
    setExtraClosedIssues([]);
    setClosedHasMore(closedIssues.length >= CLOSED_ISSUE_PAGE_SIZE);
    setClosedMoreLoading(false);
  }, [closedKey]);

  const selectOpenIssue = (issueId: string) => {
    if (emptyPage) setOpen(true);
    setPreviewIssue(null);
    onSelectIssue?.(issueId);
  };

  const selectClosedIssue = (issueId: string) => {
    const issue = allClosedIssues.find((item) => item.issueId === issueId);
    if (!issue) return;
    if (emptyPage) setOpen(true);
    setPreviewIssue(dockIssueToGroup(issue));
    // Keep the overlay open in a narrow dock so the list does not vanish when
    // the read-only preview takes over the detail pane.
    if (!fits) setPeek(true);
  };

  const loadMoreClosedIssues = async (): Promise<void> => {
    if (!onLoadClosedIssues || closedMoreLoading || !closedHasMore) return;
    setClosedMoreLoading(true);
    try {
      const page = await onLoadClosedIssues(
        allClosedIssues.length,
        CLOSED_ISSUE_PAGE_SIZE,
      );
      setExtraClosedIssues((current) => [...current, ...page.issues]);
      setClosedHasMore(page.hasMore);
    } catch {
      /* Keep the button so the user can retry. */
    } finally {
      setClosedMoreLoading(false);
    }
  };

  const selectedIssue = selection.kind === "issue" ? selection.issue : undefined;
  const selectedIssueId = selectedIssue?.issueId ?? "";
  const selectedClosed = Boolean(
    selectedIssue &&
      (selectedIssue.status === "completed" ||
        selectedIssue.status === "cancelled" ||
        selectedIssue.closedAt !== undefined),
  );
  const selectedSingleMode = selectedIssue?.agentMode === "single";
  const selectedTaskSessionId = selectedSingleMode
    ? issueTabSessionId(selectedIssue)
    : undefined;
  const selectedTasksRunning = Boolean(
    selectedIssue?.sessions.some(
      (session) =>
        session.sessionId === selectedTaskSessionId && session.running,
    ),
  );
  const [sessionTasks, setSessionTasks] = useState<Task[]>([]);
  const tasksRevisionRef = useRef(0);
  // Open and closed issues both arrive without their body now; short
  // descriptions may still ride in older payloads, so only fetch when blank.
  const selectedNeedsBody = selectedIssue
    ? !selectedIssue.description?.trim()
    : false;
  // The cached detail carries both the description and the checklist. A
  // checklist edit only bumps issue.updatedAt (not descriptionUpdatedAt), so
  // keying on the description timestamp showed the previous items forever.
  const selectedItemsKey = (selectedIssue?.items ?? [])
    .map((item) => `${item.id}\u0001${item.status}\u0001${item.content}`)
    .join("\u0002");
  const selectedBodyKey = `${selectedIssueId}:${selectedIssue?.descriptionUpdatedAt ?? 0}:${selectedItemsKey}`;

  useEffect(() => {
    if (fits) setPeek(false);
  }, [fits]);

  useEffect(() => {
    setLoadedIssue(null);
    setClosedLoading(false);
  }, [selectedIssueId]);

  useEffect(() => {
    tasksRevisionRef.current += 1;
    setSessionTasks([]);
  }, [selectedTaskSessionId]);

  // Task changes arrive as sessionTasks events for any Issue session, so the
  // detail does not need to poll /tasks.
  useEffect(() => {
    if (!selectedTaskSessionId) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as {
        command?: string;
        sessionId?: string;
        tasks?: unknown;
      };
      if (data?.command !== "sessionTasks" || data.sessionId !== selectedTaskSessionId) {
        return;
      }
      tasksRevisionRef.current += 1;
      setSessionTasks(Array.isArray(data.tasks) ? (data.tasks as Task[]) : []);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [selectedTaskSessionId]);

  useEffect(() => {
    if (
      !selectedSingleMode ||
      !selectedTaskSessionId ||
      !onLoadTasks ||
      !visible ||
      !selectedTasksRunning
    ) {
      return;
    }
    const revision = tasksRevisionRef.current;
    let cancelled = false;
    void onLoadTasks(selectedTaskSessionId)
      .then((tasks) => {
        if (!cancelled && tasksRevisionRef.current === revision) {
          setSessionTasks(tasks);
        }
      })
      .catch(() => {
        if (!cancelled && tasksRevisionRef.current === revision) {
          setSessionTasks([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    onLoadTasks,
    selectedSingleMode,
    selectedTaskSessionId,
    selectedTasksRunning,
    visible,
  ]);

  useEffect(() => {
    if (!selectedNeedsBody || !selectedIssueId || !onLoadIssue) return;
    let cancelled = false;
    const cached = closedIssueDetails.get(selectedBodyKey);
    if (cached) {
      setLoadedIssue(cached);
      setClosedLoading(false);
      return;
    }
    setClosedLoading(true);
    loadClosedIssueDetail(onLoadIssue, selectedIssueId, selectedBodyKey)
      .then((detail) => {
        if (!cancelled) setLoadedIssue(detail);
      })
      .catch(() => {
        const empty: ClosedIssueDetail = {
          issueId: selectedIssueId,
          description: "",
          items: [],
        };
        // Show the fallback, but do not cache a failed fetch: the effect only
        // reruns when the body key changes, so a reopen should get a retry.
        if (!cancelled) setLoadedIssue(empty);
      })
      .finally(() => {
        if (!cancelled) setClosedLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [onLoadIssue, selectedBodyKey, selectedIssueId, selectedNeedsBody]);

  useEffect(() => {
    setLatestExpanded(false);
    setExtraUpdates([]);
    setClosedUpdates(null);
    closedUpdatesKeyRef.current = "";
    setUpdatesExpanded(false);
    setChangesExpanded(false);
    setUpdatesLoaded(false);
    setCloseKind(null);
    setCloseNote("");
    setCloseBusy(false);
    setCloseError(null);
    setCloseLoading(false);
    setClosePreview(true);
    closeRequestRef.current += 1;
  }, [selection.kind === "issue" ? selection.issue.issueId : ""]);

  // The archive payload carries no progress rows. Pull the ledger once for the
  // selected closed issue so 产物 survives close; the same request also works
  // if an open issue is closed while its detail stays on screen.
  const loadClosedUpdatesRef = useRef(onLoadUpdates);
  useEffect(() => {
    loadClosedUpdatesRef.current = onLoadUpdates;
  }, [onLoadUpdates]);
  useEffect(() => {
    if (!selectedClosed) {
      // A reopened issue must pull a fresh page if it is closed again.
      closedUpdatesKeyRef.current = "";
      return;
    }
    if (!selectedIssueId || !visible) return;
    const load = loadClosedUpdatesRef.current;
    if (!load) return;
    const key = `${selectedIssueId}:closed`;
    if (closedUpdatesKeyRef.current === key) return;
    // The parent recreates `onLoadUpdates` on most renders, so it is kept in a
    // ref: putting it in the deps below would cancel an in-flight request and
    // then skip the retry because the key is already claimed.
    closedUpdatesKeyRef.current = key;
    let cancelled = false;
    void load(selectedIssueId, { limit: CLOSED_ARTIFACTS_UPDATE_LIMIT })
      .then((page) => {
        // A host stub or an older server may omit the array entirely.
        if (!cancelled) {
          setClosedUpdates({
            issueId: selectedIssueId,
            updates: Array.isArray(page.updates) ? page.updates : [],
          });
        }
      })
      .catch(() => {
        // Keep the empty state; a reopen retries because the reset effect
        // clears the key when the selected issue changes.
        if (!cancelled) closedUpdatesKeyRef.current = "";
      });
    return () => {
      cancelled = true;
    };
  }, [selectedClosed, selectedIssueId, visible]);

  // The catch-up bar treats every update newer than this issue's watermark as
  // unread. While the detail page is on screen the user reads updates as they
  // land, so advance the watermark with them; otherwise a page left open makes
  // already-read progress resurface as soon as another issue moves.
  const seenIssueId =
    visible && selection.kind === "issue" ? selection.issue.issueId : null;
  const seenUpdateAt =
    visible && selection.kind === "issue"
      ? (selection.issue.updates ?? []).reduce(
          (newest, update) => Math.max(newest, update.at),
          0,
        )
      : 0;
  useEffect(() => {
    if (!seenIssueId || !seenUpdateAt) return;
    markIssueSeen(seenIssueId, seenUpdateAt);
  }, [seenIssueId, seenUpdateAt]);

  useEffect(() => {
    // The empty page has no toolbar to reopen the list, so its auto-peek stays.
    if (!showPeek || emptyPage) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (railRef.current?.contains(target)) return;
      if (toggleRef.current?.contains(target)) return;
      setPeek(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [emptyPage, showPeek]);

  const renderRail = (mode: "column" | "peek", railW: number, isOpen: boolean) => (
    <IssueRail
      issues={issues}
      closedIssues={allClosedIssues}
      currentId={railCurrentId}
      mode={mode}
      open={isOpen}
      railWidth={railW}
      onSelect={(issueId) => {
        selectOpenIssue(issueId);
        setPeek(false);
      }}
      onSelectClosed={selectClosedIssue}
      onOpenPlanning={onOpenPlanning}
      onEditIssue={onEditIssue}
      onLoadMore={() => void loadMoreClosedIssues()}
      loadingMore={closedMoreLoading}
      hasMore={closedHasMore}
    />
  );

  const railMaxWidth =
    width > 0
      ? Math.min(
          DOCK_DETAIL_RAIL_MAX_WIDTH,
          Math.max(
            DOCK_DETAIL_RAIL_MIN_WIDTH,
            width - DOCK_DETAIL_RAIL_MIN_CONTENT,
          ),
        )
      : DOCK_DETAIL_RAIL_MAX_WIDTH;

  const renderStage = (content: ReactNode) => (
    <div className="dock-detail-stage">
      <ResizableSplit
        className="dock-detail-stage-layout"
        side="end"
        width={showColumn ? effectiveRailWidth : 0}
        minWidth={showColumn ? DOCK_DETAIL_RAIL_MIN_WIDTH : 0}
        maxWidth={showColumn ? railMaxWidth : undefined}
        onWidthChange={(next) => {
          const clamped = clampDockDetailRailWidth(next, width);
          setRailWidth(clamped);
          saveDockDetailRailWidth(clamped);
        }}
        visible={visible && showColumn}
        disabled={!showColumn}
        contentStyle={{ display: "flex", overflow: "hidden" }}
        sideStyle={{ display: "flex" }}
        separatorClassName="dock-detail-rail-resize"
        separatorTestId="dock-detail-rail-resize"
        separatorLabel="调整事项列表宽度"
        separatorHidden={!showColumn}
        sideContent={
          columnVisible
            ? renderRail("column", effectiveRailWidth, showColumn)
            : null
        }
      >
        {content}
      </ResizableSplit>
      {showPeek ? (
        <div ref={railRef}>{renderRail("peek", railWidth, true)}</div>
      ) : null}
    </div>
  );

  if (selection.kind === "none") {
    return (
      <div className="dock-detail" data-testid="dock-detail" ref={rootRef}>
        {renderStage(
          <div className="dock-detail-scroll dock-detail-scroll--empty">
            <div className="dock-detail-empty" data-testid="dock-detail-empty">
              <i className="codicon codicon-note" aria-hidden />
              <p>选择一个事项查看详情</p>
            </div>
          </div>,
        )}
      </div>
    );
  }

  if (selection.kind === "queue") {
    return (
      <div className="dock-detail dock-detail--queue" data-testid="dock-detail" ref={rootRef}>
        <p className="dock-detail-kind">{selection.typeLabel}</p>
        <h2 className="dock-detail-title">{selection.title}</h2>
        {selection.body ? (
          <p className="dock-detail-body">{selection.body}</p>
        ) : null}
      </div>
    );
  }

  const issue = selection.issue;
  const closed = issue.status === "completed" || issue.status === "cancelled";
  const status = closed
    ? issue.status === "cancelled"
      ? "已取消"
      : "已完成"
    : issueSidebarStatusLabel({
        status: issue.status,
        agentMode: issue.agentMode,
        running: issue.sessions.some((session) => session.running),
        sessionStatus: issue.sessions.find((session) => session.sessionStatus)
          ?.sessionStatus,
      });
  const loadedForIssue =
    loadedIssue?.issueId === issue.issueId ? loadedIssue : null;
  const description =
    loadedForIssue?.description?.trim() || issue.description?.trim() || "";
  const checklistItems = loadedForIssue?.items ?? issue.items;
  const sessionTaskItems: DesktopIssueGroup["items"] = (sessionTasks ?? []).map(
    (task) => ({
      id: task.id,
      content: task.subject,
      status:
        task.status === "completed"
          ? "done"
          : task.status === "in_progress"
            ? "running"
            : "pending",
    }),
  );
  const descriptionPreview = descriptionPreviewText(description);
  const environment = issueEnvironment(issue);
  const workdir = environment.workdir;

  const priority = priorityText(issue.priority);
  const priorityKey = priority.toLowerCase();

  const baseUpdates = issue.updates ?? [];
  const updates = mergeUpdates(baseUpdates, extraUpdates);
  const activeIssue =
    issue.status !== "completed" && issue.status !== "cancelled";
  // A result stays in the file after an undo; once the Issue is active again,
  // do not let the old "已完成/已取消" result keep winning the latest card.
  const displayUpdates = activeIssue
    ? updates.filter(
        (update) =>
          !(
            update.kind === "result" &&
            (update.status === "completed" || update.status === "cancelled")
          ),
      )
    : updates;
  const primaryUpdate =
    displayUpdates.find(
      (update) => update.kind === "assistant" || update.kind === "result",
    ) ??
    displayUpdates.find((update) => update.kind === "turn") ??
    displayUpdates[0];
  const nextStep =
    displayUpdates.find((update) => update.kind === "assistant" && update.next)
      ?.next ??
    issue.items.find((item) => item.status !== "done")?.content;
  // 「本轮改动」必须只属于最新一轮。旧做法把全部历史 update 的
  // changedFiles 并起来，会累积前几轮的文件，和「最近一次修改」对不上。
  // 优先使用最新一轮的 snapshot 文件（与变更面板的 最近一次修改 同源），
  // 快照不在时再退回最新 turn 的账本记录；没有 turn 的测试/旧数据兼容
  // 最近一条带 changedFiles 的 update。
  const latestTurn = updates.find((update) => update.kind === "turn");
  const ledgerChangedFiles = uniquePaths(
    latestTurn
      ? (latestTurn.changedFiles ?? [])
      : (updates.find((update) => (update.changedFiles?.length ?? 0) > 0)
          ?.changedFiles ?? []),
  );
  const snapshotChangedFiles = previewIssue
    ? []
    : uniquePaths(recentChangedFiles);
  const changedFiles =
    snapshotChangedFiles.length > 0
      ? snapshotChangedFiles
      : ledgerChangedFiles;
  const changedFileDuplicateNames = duplicateFileNames(changedFiles);
  // 产物累计去重。updates 已按时间倒序（见 mergeUpdates），所以最新一轮的
  // 附件天然排在最前，被替代的旧截图跟在后面，不再盖住这一轮的结果。
  // 归档接口不带进展，已结束事项改用按需拉回的那一页。
  const closedLedgerUpdates =
    closed && closedUpdates?.issueId === issue.issueId
      ? closedUpdates.updates
      : [];
  const artifactUpdates = closed
    ? mergeUpdates(updates, closedLedgerUpdates)
    : updates;
  const artifactFiles = uniquePaths(
    artifactUpdates.flatMap((update) => update.files ?? []),
  );
  const artifactChips = artifactFiles.map((filePath) => (
    <FileChip
      key={filePath}
      path={filePath}
      onOpen={(path) =>
        onOpenArtifact?.(path, selectedIssue?.workdir, artifactFiles)
      }
    />
  ));
  // 主卡已经展示最新一条；时间线只留历史增量。空回合标记没有信息量，
  // 全部从时间线隐藏，避免“回合结束”刷屏；最新的 turn 仍由主卡兜底。
  const timelineUpdates = displayUpdates.filter(
    (update) => update.id !== primaryUpdate?.id && update.kind !== "turn",
  );
  const visibleUpdates = timelineUpdates.slice(0, updatesExpanded ? 30 : 4);
  const latestHasMore =
    Boolean(primaryUpdate) &&
    (primaryUpdate!.summary.length > 180 || Boolean(primaryUpdate!.detail));
  // The expand/collapse control is about timeline rows, not the raw update
  // count: hidden turn rows can make "查看全部" fetch more data without adding
  // a single visible row. Do not leave a dead "收起" behind for that case.
  const canLoadMore =
    Boolean(onLoadUpdates) &&
    (timelineUpdates.length > 8 ||
      (!updatesLoaded &&
        (issue.updateCount ?? baseUpdates.length) > baseUpdates.length));
  const permissionUpdate = updates.find((update) => {
    if (
      update.kind !== "permission" ||
      !update.permissionId ||
      !update.sessionId ||
      update.resolved
    ) {
      return false;
    }
    if (
      updates.some(
        (entry) =>
          entry.kind === "status" &&
          entry.permissionId === update.permissionId,
      )
    ) {
      return false;
    }
    // The live confirmation list is authoritative for the session on screen.
    // Old progress rows can lack a resolution record, so do not trust them
    // when we can see that this session is no longer waiting.
    if (
      pendingPermissionIds &&
      currentSessionId &&
      update.sessionId === currentSessionId
    ) {
      return pendingPermissionIds.has(update.permissionId);
    }
    return true;
  });
  const closable =
    issue.status !== "completed" && issue.status !== "cancelled";
  // 没开会话的待办：完成 / 取消没有意义，只留删除。
  const hasSession = Boolean(issueTabSessionId(issue));
  const suggestedCloseNote =
    [...displayUpdates]
      .filter((update) => update.kind === "assistant" || update.kind === "result")
      .sort((a, b) => b.at - a.at)
      .find((update) => update.summary.trim())?.summary.trim() ??
    (changedFiles.length > 0
      ? `完成，改动 ${changedFiles.length} 个文件`
      : "已完成");
  const progressCacheKey = [
    updates[0]?.id ?? "empty",
    issue.title,
    issue.description ?? "",
  ].join("\0");

  const openClose = (kind: "complete" | "cancel") => {
    const requestId = closeRequestRef.current + 1;
    closeRequestRef.current = requestId;
    setCloseKind(kind);
    setCloseNote(kind === "complete" ? suggestedCloseNote : "");
    // Completion reads the generated conclusion; cancellation starts as an
    // editable reason because there is no AI summary to preview.
    setClosePreview(kind === "complete");
    setCloseError(null);
    setCloseLoading(false);
    if (kind !== "complete" || !onGenerateSummary) return;
    const cached = closeSummaryCache.get(issue.issueId);
    if (cached?.key === progressCacheKey) {
      setCloseNote(cached.summary);
      return;
    }
    setCloseLoading(true);
    const pending = closeSummaryRequests.get(issue.issueId);
    let request: Promise<string>;
    if (pending?.key === progressCacheKey) {
      request = pending.promise;
    } else {
      request = onGenerateSummary(issue.issueId);
      closeSummaryRequests.set(issue.issueId, {
        key: progressCacheKey,
        promise: request,
      });
      void request.then(
        () => {
          const current = closeSummaryRequests.get(issue.issueId);
          if (current?.promise === request) {
            closeSummaryRequests.delete(issue.issueId);
          }
        },
        () => {
          const current = closeSummaryRequests.get(issue.issueId);
          if (current?.promise === request) {
            closeSummaryRequests.delete(issue.issueId);
          }
        },
      );
    }
    void request
      .then((summary) => {
        const next = summary.trim();
        if (!next) return;
        // Cache even if the dialog was closed while the request was in flight.
        closeSummaryCache.set(issue.issueId, {
          key: progressCacheKey,
          summary: next,
        });
        if (closeRequestRef.current !== requestId) return;
        // Only replace the fallback if the user has not started editing it.
        setCloseNote((current) =>
          current === suggestedCloseNote ? next : current,
        );
      })
      .catch(() => {
        // Fall back to the latest progress note; the dialog stays usable.
      })
      .finally(() => {
        if (closeRequestRef.current === requestId) setCloseLoading(false);
      });
  };

  const submitClose = async (): Promise<void> => {
    if (!closeKind || closeBusy) return;
    const note = closeNote.trim();
    if (!note) return;
    setCloseBusy(true);
    setCloseError(null);
    try {
      if (closeKind === "complete") {
        await onCompleteIssue?.(issue.issueId, note);
      } else {
        await onCancelIssue?.(issue.issueId, note);
      }
      window.postMessage(
        {
          command: "showToast",
          toast: {
            id: `issue-${closeKind}-${issue.issueId}`,
            message:
              closeKind === "complete"
                ? `已完成「${issue.title}」`
                : `已取消「${issue.title}」`,
            actionLabel: "撤销",
            action: { type: "undoIssueClose", issueId: issue.issueId },
            autoDismissMs: 5000,
          },
        },
        "*",
      );
      setCloseKind(null);
    } catch (err) {
      setCloseError(err instanceof Error ? err.message : String(err));
    } finally {
      setCloseBusy(false);
    }
  };

  const copyField = async (value: string, field: string): Promise<void> => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        const area = document.createElement("textarea");
        area.value = value;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.left = "-9999px";
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        area.remove();
      }
      setCopiedField(field);
      window.setTimeout(() => {
        setCopiedField((current) => (current === field ? null : current));
      }, 1200);
    } catch {
      // 复制失败就不给反馈，和文件标签的「复制路径」一致。
    }
  };

  const loadAllUpdates = async (): Promise<void> => {
    if (updatesExpanded) {
      setUpdatesExpanded(false);
    setChangesExpanded(false);
      return;
    }
    if (!onLoadUpdates || loadingUpdates) return;
    setLoadingUpdates(true);
    try {
      const page = await onLoadUpdates(issue.issueId, { limit: 30 });
      setExtraUpdates(page.updates);
      setUpdatesLoaded(true);
      setUpdatesExpanded(true);
    } finally {
      setLoadingUpdates(false);
    }
  };

  return (
    <div className="dock-detail" data-testid="dock-detail" ref={rootRef}>
      <div className="preview-pane-toolbar dock-detail-toolbar" data-testid="dock-detail-toolbar">
        <div className="dock-detail-toolbar-main">
          <DetailTitle title={issue.title} />
          <div className="dock-detail-tags">
            <span className="dock-detail-tag">{status}</span>
            <span className={`dock-detail-tag dock-detail-tag--${priorityKey}`}>
              {priority}
            </span>
          </div>
        </div>
        <div className="dock-detail-actions">
          {!closed && closable && !hasSession && onDeleteIssue ? (
            <div className="dock-detail-close-actions">
              <Tooltip showDelay={DETAIL_TOOLTIP_DELAY_MS} text="删除" position="bottom" wrap={false}>
                <button
                  type="button"
                  className="dock-detail-delete"
                  aria-label="删除"
                  data-testid="dock-detail-delete"
                  onClick={() => setDeleteOpen(true)}
                >
                  <i className="codicon codicon-trash" aria-hidden />
                </button>
              </Tooltip>
            </div>
          ) : null}
          {!closed && closable && hasSession && (onCompleteIssue || onCancelIssue) ? (
            <div className="dock-detail-close-actions">
              {onCompleteIssue ? (
                <Tooltip showDelay={DETAIL_TOOLTIP_DELAY_MS} text="完成" position="bottom" wrap={false}>
                  <button
                    type="button"
                    className="dock-detail-complete"
                    aria-label="完成"
                    onClick={() => openClose("complete")}
                  >
                    <i className="codicon codicon-check" aria-hidden />
                  </button>
                </Tooltip>
              ) : null}
              {onCancelIssue ? (
                <Tooltip showDelay={DETAIL_TOOLTIP_DELAY_MS} text="取消" position="bottom" wrap={false}>
                  <button
                    type="button"
                    className="dock-detail-cancel"
                    aria-label="取消"
                    onClick={() => openClose("cancel")}
                  >
                    <i className="codicon codicon-close" aria-hidden />
                  </button>
                </Tooltip>
              ) : null}
            </div>
          ) : null}
          {!closed && actionLabel ? (
            <DetailIconButton
              label={actionLabel}
              onClick={() => onOpenSession(issue.issueId)}
            >
              <i className="codicon codicon-comment" aria-hidden />
            </DetailIconButton>
          ) : null}
          {!closed && (onOpenInEditor || onRevealInFinder) ? (
            <>
              {onOpenInEditor ? (
                <DetailIconButton
                  label="在 IDE 中打开"
                  disabled={!workdir}
                  onClick={() => {
                    if (workdir) onOpenInEditor?.(workdir);
                  }}
                >
                  <i className="codicon codicon-code" aria-hidden />
                </DetailIconButton>
              ) : null}
              {onRevealInFinder ? (
                <DetailIconButton
                  label="在访达中打开"
                  disabled={!workdir}
                  onClick={() => {
                    if (workdir) onRevealInFinder?.(workdir);
                  }}
                >
                  <i className="codicon codicon-folder" aria-hidden />
                </DetailIconButton>
              ) : null}
            </>
          ) : null}
          {railIssues > 0 ? (
            <div ref={toggleRef}>
              <DetailIconButton
                label={showColumn || showPeek ? "收起事项列表" : "事项列表"}
                pressed={showColumn || showPeek}
                testId="dock-detail-issues-toggle"
                onClick={() => {
                  if (fits) {
                    setOpen((value) => !value);
                    return;
                  }
                  setPeek((value) => !value);
                }}
              >
                <i className="codicon codicon-list-tree" aria-hidden />
              </DetailIconButton>
            </div>
          ) : null}
        </div>
      </div>
      {renderStage(
        <div className="dock-detail-scroll">
          <div className="dock-detail-content">
            {primaryUpdate ? (
              <section className="dock-detail-progress" data-testid="dock-detail-progress">
                <div className="dock-detail-progress-head">
                  <span className="dock-detail-section">
                    {primaryUpdate.kind === "turn" ? "最近状态" : "最新进展"}
                  </span>
                  <span className="dock-detail-progress-time">
                    {formatUpdateTime(primaryUpdate.at)}
                  </span>
                </div>
                {latestExpanded && primaryUpdate.detail ? (
                  <div className="dock-detail-progress-full">
                    <DetailMarkdown text={primaryUpdate.detail} />
                  </div>
                ) : (
                  <p
                    className={
                      latestHasMore && !latestExpanded
                        ? "dock-detail-progress-text is-clamped"
                        : "dock-detail-progress-text"
                    }
                  >
                    {primaryUpdate.summary}
                  </p>
                )}
                {latestHasMore ? (
                  <button
                    type="button"
                    className="dock-detail-progress-more"
                    onClick={() => setLatestExpanded((value) => !value)}
                  >
                    {latestExpanded ? "收起" : "展开全文"}
                  </button>
                ) : null}
                {primaryUpdate.kind === "turn" ? (
                  <p className="dock-detail-progress-note">
                    这一轮的文字结论在会话里；这里只记系统状态。
                  </p>
                ) : null}
                {nextStep ? (
                  <div className="dock-detail-next">
                    <span>下一步</span>
                    <p>{nextStep}</p>
                  </div>
                ) : null}
                {artifactFiles.length > 0 ? (
                  <div className="dock-detail-artifacts-inline" data-testid="dock-detail-artifacts">
                    <span className="dock-detail-artifacts-label">产物</span>
                    {artifactChips}
                  </div>
                ) : null}
              </section>
            ) : null}

            {closed && issue.closeNote?.trim() ? (
              <section className="dock-detail-result" data-testid="dock-detail-result">
                <div className="dock-detail-progress-head">
                  <span className="dock-detail-section">
                    {issue.status === "cancelled" ? "取消原因" : "完成结论"}
                  </span>
                </div>
                <DetailMarkdown text={issue.closeNote} />
              </section>
            ) : null}

            {closed && !primaryUpdate && artifactFiles.length > 0 ? (
              <section className="dock-detail-artifacts" data-testid="dock-detail-artifacts">
                <div className="dock-detail-progress-head">
                  <span className="dock-detail-section">产物</span>
                  <span className="dock-detail-progress-time">
                    {artifactFiles.length} 个文件
                  </span>
                </div>
                <div className="dock-detail-artifact-chips">
                  {artifactChips}
                </div>
              </section>
            ) : null}

            {permissionUpdate ? (
              <section className="dock-detail-permission" data-testid="dock-detail-permission">
                <div className="dock-detail-progress-head">
                  <span className="dock-detail-section">待你批准</span>
                  <span className="dock-detail-progress-time">
                    {formatUpdateTime(permissionUpdate.at)}
                  </span>
                </div>
                <p className="dock-detail-progress-text">{permissionUpdate.summary}</p>
                {permissionUpdate.detail ? (
                  <p className="dock-detail-progress-note">{permissionUpdate.detail}</p>
                ) : null}
                <p className="dock-detail-progress-note">
                  在对话里的确认框处理这次审批。
                </p>
              </section>
            ) : null}

            {checklistItems.length > 0 ? (
              <Checklist items={checklistItems} />
            ) : issue.agentMode === "single" && sessionTaskItems.length > 0 ? (
              <Checklist
                items={sessionTaskItems}
                title="任务清单"
                testId="dock-detail-task-list"
              />
            ) : null}

            {changedFiles.length > 0 ? (
              <section className="dock-detail-changes" data-testid="dock-detail-changes">
                <div className="dock-detail-progress-head">
                  <span className="dock-detail-section">本轮改动</span>
                  <span className="dock-detail-progress-time">
                    {changedFiles.length} 个文件
                  </span>
                  {changedFiles.length > CHANGED_FILES_PREVIEW ? (
                    <button
                      type="button"
                      className="dock-detail-updates-more"
                      onClick={() => setChangesExpanded((value) => !value)}
                    >
                      {changesExpanded ? "收起" : "展开全部"}
                    </button>
                  ) : null}
                </div>
                <div className="dock-detail-file-list">
                  {(changesExpanded
                    ? changedFiles
                    : changedFiles.slice(0, CHANGED_FILES_PREVIEW)
                  ).map((filePath) => {
                    const name = fileName(filePath);
                    const dir = changedFileDuplicateNames.has(name)
                      ? fileDirLabel(filePath)
                      : "";
                    return (
                      <Tooltip
                        showDelay={DETAIL_TOOLTIP_DELAY_MS}
                        key={filePath}
                        text={filePath}
                        position="bottom-right"
                        content={<span className="dock-detail-path-tip">{filePath}</span>}
                        wrap={false}
                      >
                        <button
                          type="button"
                          className="dock-detail-file-row"
                          onClick={() => onOpenChangedFile?.(filePath)}
                        >
                          <span className="dock-detail-file-icon" aria-hidden>
                            <FileIcon
                              name={name}
                              className="dock-detail-file-icon-img"
                            />
                          </span>
                          <span className="dock-detail-file-name">{name}</span>
                          {dir ? (
                            <span className="dock-detail-file-dir">· {dir}</span>
                          ) : null}
                          <span className="dock-detail-file-action">查看代码</span>
                        </button>
                      </Tooltip>
                    );
                  })}
                </div>
              </section>
            ) : null}

            {visibleUpdates.length === 1 && visibleUpdates[0].kind === "status" ? (
              <div className="dock-detail-status-line" data-testid="dock-detail-status-line">
                <span>{formatUpdateTime(visibleUpdates[0].at)}</span>
                <span>状态</span>
                <span>{visibleUpdates[0].summary}</span>
              </div>
            ) : visibleUpdates.length > 0 ? (
              <section className="dock-detail-timeline" data-testid="dock-detail-timeline">
                <div className="dock-detail-progress-head">
                  <span className="dock-detail-section">进展</span>
                  <span className="dock-detail-progress-time">
                    {visibleUpdates.length} 条
                  </span>
                  {canLoadMore ? (
                    <button
                      type="button"
                      className="dock-detail-updates-more"
                      disabled={loadingUpdates}
                      onClick={() => void loadAllUpdates()}
                    >
                      {loadingUpdates ? "加载中…" : updatesExpanded ? "收起" : "查看全部"}
                    </button>
                  ) : updatesLoaded ? (
                    <span className="dock-detail-updates-done">没有更多</span>
                  ) : null}
                </div>
                <ol className="dock-detail-update-list">
                  {visibleUpdates.map((update) => (
                    <li key={update.id} data-kind={update.kind}>
                      <span className="dock-detail-update-time">{formatUpdateTime(update.at)}</span>
                      <span className="dock-detail-update-kind">
                        {update.kind === "permission" && update.resolved
                          ? "已处理"
                          : UPDATE_KIND_LABEL[update.kind]}
                      </span>
                      <span className="dock-detail-update-text">{update.summary}</span>
                    </li>
                  ))}
                </ol>
              </section>
            ) : null}

            {closed && closedLoading ? (
              <p
                className="dock-detail-progress-note"
                data-testid="dock-detail-closed-loading"
              >
                正在加载事项描述…
              </p>
            ) : null}

            {description ? (
              <Disclosure
                key={`${issue.issueId}:${updates.length === 0 ? "open" : "closed"}`}
                className="dock-detail-description"
                testId="dock-detail-description"
                title="任务说明"
                preview={descriptionPreview}
                defaultOpen={updates.length === 0}
              >
                <div className="dock-detail-description-body">
                  <DetailMarkdown text={description} />
                </div>
              </Disclosure>
            ) : null}
            <dl className="dock-detail-fields">
              <div>
                <dt>工作目录</dt>
                <dd>
                  {workdir ? (
                    <span className="dock-detail-workdir-row">
                      <Tooltip
                        showDelay={DETAIL_TOOLTIP_DELAY_MS}
                        text={displayHomePath(workdir)}
                        position="bottom"
                        content={
                          <span className="dock-detail-workdir-tip">
                            {displayHomePath(workdir)}
                          </span>
                        }
                      >
                        <span className="dock-detail-workdir">{workdirLabel(workdir)}</span>
                      </Tooltip>
                      <Tooltip showDelay={DETAIL_TOOLTIP_DELAY_MS} text={copiedField === "workdir" ? "已复制" : "复制路径"} position="bottom">
                        <button
                          type="button"
                          className="dock-detail-workdir-copy"
                          aria-label="复制路径"
                          data-testid="dock-detail-workdir-copy"
                          onClick={() => void copyField(workdir, "workdir")}
                        >
                          <i
                            className={`codicon ${copiedField === "workdir" ? "codicon-check" : "codicon-copy"}`}
                            aria-hidden
                          />
                        </button>
                      </Tooltip>
                    </span>
                  ) : (
                    "—"
                  )}
                </dd>
              </div>
              {environment.worktreeBranch ? (
                <div>
                  <dt>分支</dt>
                  <dd>
                    <span className="dock-detail-workdir-row">
                      <span
                        className="dock-detail-workdir"
                        title={environment.worktreeBranch}
                      >
                        {environment.worktreeBranch}
                      </span>
                      <Tooltip
                        showDelay={DETAIL_TOOLTIP_DELAY_MS}
                        text={copiedField === "branch" ? "已复制" : "复制 Worktree 分支"}
                        position="bottom"
                      >
                        <button
                          type="button"
                          className="dock-detail-workdir-copy"
                          aria-label="复制 Worktree 分支"
                          data-testid="dock-detail-branch-copy"
                          onClick={() =>
                            void copyField(environment.worktreeBranch, "branch")
                          }
                        >
                          <i
                            className={`codicon ${copiedField === "branch" ? "codicon-check" : "codicon-copy"}`}
                            aria-hidden
                          />
                        </button>
                      </Tooltip>
                    </span>
                  </dd>
                </div>
              ) : null}
              {environment.baseBranch ? (
                <div>
                  <dt>基准分支</dt>
                  <dd>
                    <span className="dock-detail-workdir-row">
                      <span
                        className="dock-detail-workdir"
                        title={environment.baseBranch}
                      >
                        {environment.baseBranch}
                      </span>
                      <Tooltip
                        showDelay={DETAIL_TOOLTIP_DELAY_MS}
                        text={copiedField === "base" ? "已复制" : "复制基准分支"}
                        position="bottom"
                      >
                        <button
                          type="button"
                          className="dock-detail-workdir-copy"
                          aria-label="复制基准分支"
                          data-testid="dock-detail-base-branch-copy"
                          onClick={() =>
                            void copyField(environment.baseBranch, "base")
                          }
                        >
                          <i
                            className={`codicon ${copiedField === "base" ? "codicon-check" : "codicon-copy"}`}
                            aria-hidden
                          />
                        </button>
                      </Tooltip>
                    </span>
                  </dd>
                </div>
              ) : null}
            </dl>
          </div>
        </div>,
      )}

      {deleteOpen ? (
        <ConfirmDialog
          title={`删除「${issue.title}」？`}
          description="删除后不能恢复。这条事项还没开过会话，不会留下会话记录。"
          confirmText="删除"
          onConfirm={() => {
            setDeleteOpen(false);
            onDeleteIssue?.(issue.issueId);
          }}
          onCancel={() => setDeleteOpen(false)}
        />
      ) : null}
      {closeKind ? (
        <ConfirmDialog
          title={
            closeKind === "complete"
              ? `完成「${issue.title}」？`
              : `取消「${issue.title}」？`
          }
          description={
            closeKind === "complete"
              ? "结果说明会写进这条事项的最终进展。"
              : "取消原因会写进这条事项的最终进展。"
          }
          confirmText={closeKind === "complete" ? "完成" : "取消事项"}
          confirmDisabled={closeBusy || closeLoading || !closeNote.trim()}
          onCancel={() => {
            closeRequestRef.current += 1;
            setCloseLoading(false);
            if (!closeBusy) setCloseKind(null);
          }}
          onConfirm={() => void submitClose()}
        >
          <div className="dock-detail-close-tabs">
            <button
              type="button"
              className={closePreview ? "is-active" : undefined}
              aria-pressed={closePreview}
              onClick={() => setClosePreview(true)}
            >
              预览
            </button>
            <button
              type="button"
              className={!closePreview ? "is-active" : undefined}
              aria-pressed={!closePreview}
              onClick={() => setClosePreview(false)}
            >
              编辑
            </button>
          </div>
          {closePreview ? (
            <div className="dock-detail-close-preview" data-testid="dock-detail-close-preview">
              {closeNote.trim() ? (
                <DetailMarkdown text={closeNote} />
              ) : (
                <p className="dock-detail-close-empty">
                  {closeKind === "complete" ? "还没有结果说明" : "还没有取消原因"}
                </p>
              )}
            </div>
          ) : (
            <textarea
              className="dock-detail-close-note"
              data-testid="dock-detail-close-note"
              value={closeNote}
              onChange={(event) => setCloseNote(event.target.value)}
              placeholder={
                closeKind === "complete" ? "一句结果结论" : "一句取消原因"
              }
              autoFocus
            />
          )}
          {closeLoading ? (
            <p className="dock-detail-close-loading" data-testid="dock-detail-close-loading">
              <span className="dock-detail-close-spinner" aria-hidden />
              正在让事项 AI 生成总结…
            </p>
          ) : null}
          {closeError ? (
            <p className="dock-detail-close-error">{closeError}</p>
          ) : null}
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

function CheckItem({
  item,
}: {
  item: DesktopIssueGroup["items"][number];
}) {
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el || open) return;
    const measure = () => {
      setOverflows(el.scrollHeight > el.clientHeight + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [item.content, open]);

  return (
    <li data-status={item.status} data-expanded={open ? "true" : "false"}>
      <span
        className={`dock-detail-check-badge${item.status === "done" ? " dock-detail-check-badge--done" : ""}`}
        {...(item.status === "done"
          ? { role: "img", "aria-label": "完成" }
          : {})}
      >
        {item.status === "done" ? (
          <span className="dock-detail-check-done-mark" aria-hidden>
            <span className="dock-detail-check-dot" />
          </span>
        ) : (
          CHECK_STATUS_LABEL[item.status] ?? item.status
        )}
      </span>
      <div
        ref={bodyRef}
        className={open ? "dock-detail-check-body" : "dock-detail-check-body is-collapsed"}
        onClick={() => {
          if (!open && overflows) setOpen(true);
        }}
      >
        <DetailMarkdown text={item.content} />
      </div>
      {overflows ? (
        <button
          type="button"
          className="dock-detail-check-more"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? "收起" : "查看"}
        </button>
      ) : null}
    </li>
  );
}

function Checklist({
  items,
  title = "执行清单",
  testId = "dock-detail-checklist",
}: {
  items: DesktopIssueGroup["items"];
  title?: string;
  testId?: string;
}) {
  const ranked = [...items].sort((a, b) => {
    const ai = CHECK_STATUS_ORDER.indexOf(a.status as (typeof CHECK_STATUS_ORDER)[number]);
    const bi = CHECK_STATUS_ORDER.indexOf(b.status as (typeof CHECK_STATUS_ORDER)[number]);
    return (ai === -1 ? CHECK_STATUS_ORDER.length : ai) - (bi === -1 ? CHECK_STATUS_ORDER.length : bi);
  });
  const counts = ranked.reduce<Record<string, number>>((acc, item) => {
    acc[item.status] = (acc[item.status] ?? 0) + 1;
    return acc;
  }, {});
  const summary = [...CHECK_STATUS_ORDER, ...Object.keys(counts).filter(
    (status) => !CHECK_STATUS_ORDER.includes(status as (typeof CHECK_STATUS_ORDER)[number]),
  )].filter((status) => counts[status]);
  // 全部完成时行里只剩对勾，状态列收窄；有文字状态时才保留 42px 对齐。
  const allDone = ranked.length > 0 && ranked.every((item) => item.status === "done");

  return (
    <section className="dock-detail-checks" data-testid={testId}>
      <div className="dock-detail-check-head">
        <h3 className="dock-detail-section">{title}</h3>
        <div className="dock-detail-check-summary">
          {summary.map((status) => (
            <span key={status} data-status={status}>
              {CHECK_STATUS_LABEL[status] ?? status} {counts[status]}
            </span>
          ))}
        </div>
      </div>
      <ol
        className={`dock-detail-check-list${allDone ? " dock-detail-check-list--compact" : ""}`}
      >
        {ranked.map((item) => (
          <CheckItem key={item.id} item={item} />
        ))}
      </ol>
    </section>
  );
}
