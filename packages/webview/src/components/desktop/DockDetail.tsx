import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { MuseApiClient } from "../../muse/apiClient";
import type { DesktopIssueGroup, DesktopSessionEntry } from "../../types";
import { issueStatusLabel } from "../../utils/issueStatusLabel";
import { IssueDetail } from "../issue/IssueDetail";
import { IssueTypeIcon } from "../issue/IssueTypeIcon";
import { formatIssueClock } from "../../utils/issueFormat";
import { issueGroupActivity } from "../session/SessionStatusGlyph";
import { SessionStatusGlyph } from "../session/SessionStatusGlyph";

export const DOCK_DETAIL_RAIL_WIDTH = 232;
export const DOCK_DETAIL_RAIL_MIN_WIDTH = 200;
export const DOCK_DETAIL_RAIL_MAX_WIDTH = 360;
/** Narrowest readable detail column left beside the rail. */
export const DOCK_DETAIL_RAIL_MIN_CONTENT = 520;

const RAIL_WIDTH_STORAGE_KEY = "muse.dockDetailRailWidth";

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

/** @deprecated list entries are DesktopIssueGroup; kept as a readable alias. */
export type DockDetailIssue = DesktopIssueGroup;

export type DockDetailSelection =
  | { kind: "issue"; issue: DesktopIssueGroup }
  | { kind: "queue"; typeLabel: string; title: string; body: string }
  | { kind: "none" };

export interface DockDetailProps {
  selection: DockDetailSelection;
  visible?: boolean;
  api: MuseApiClient;
  /** Active issues shown in the rail. */
  issues?: DesktopIssueGroup[];
  /** Terminal issues (done / canceled) shown in the rail. */
  closedIssues?: DesktopIssueGroup[];
  onSelectIssue?: (issueId: string) => void;
  /** Open a manual follow / worker session as an ordinary chat tab. */
  onOpenConversation?: (tab: {
    sessionId: string;
    kind: "manual" | "worker";
    issueId: string;
    title: string;
    workdir?: string;
  }) => void;
  onFocusAssistant?: () => void;
  onOpenArtifact?: (
    path: string,
    workdir?: string,
    gallery?: string[],
  ) => void;
  onChanged?: () => void;
  /** Ordinary sessions that can be selected as the manual follow session. */
  candidateSessions?: DesktopSessionEntry[];
  recentWorkdirs?: string[];
  issueSessions?: DesktopSessionEntry[];
  workdirFallback?: string;
}

function useBoxWidth(ref: { current: HTMLElement | null }, watch: unknown): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setWidth(el.clientWidth);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, watch]);
  return width;
}

function IssueRailRow({
  issue,
  current,
  onSelect,
}: {
  issue: DesktopIssueGroup;
  current: boolean;
  onSelect: (issueId: string) => void;
}) {
  const running = issueGroupActivity(issue).presence === "running";
  return (
    <button
      type="button"
      className={`issue-rail-row${current ? " is-current" : ""}`}
      data-testid={`dock-detail-rail-issue-${issue.issueId}`}
      aria-current={current ? "true" : undefined}
      onClick={() => onSelect(issue.issueId)}
    >
      <span className="issue-rail-main">
        <span className="issue-rail-title">
          {running ? (
            <SessionStatusGlyph kind="running" label="AI 运行中" />
          ) : (
            <IssueTypeIcon type={issue.type} />
          )}
          {issue.title}
        </span>
        <span className="issue-rail-meta">
          {issueStatusLabel(issue.status)}
          {issue.taskCounts
            ? ` · ${issue.taskCounts.complete}/${issue.taskCounts.total} 个任务`
            : ""}
          {issue.latestProgress ? ` · ${formatIssueClock(issue.latestProgress.createdAt)}` : ""}
        </span>
      </span>
    </button>
  );
}

export function DockDetail({
  selection,
  visible = true,
  api,
  issues = [],
  closedIssues = [],
  onSelectIssue,
  onOpenConversation,
  onFocusAssistant,
  onOpenArtifact,
  onChanged,
  candidateSessions,
  recentWorkdirs,
  issueSessions,
  workdirFallback,
}: DockDetailProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const width = useBoxWidth(rootRef, selection.kind);
  const [railWidth, setRailWidth] = useState(readDockDetailRailWidth);
  const [headerHost, setHeaderHost] = useState<HTMLDivElement | null>(null);
  const effectiveRailWidth = clampDockDetailRailWidth(railWidth, width);
  const fits = dockDetailRailFits(width, effectiveRailWidth);
  const [railOpen, setRailOpen] = useState(true);
  const [peek, setPeek] = useState(false);
  const selectedIssueId =
    selection.kind === "issue" ? selection.issue.issueId : "";
  const railCount = issues.length + closedIssues.length;
  const currentIssue = selection.kind === "issue" ? selection.issue : undefined;
  const selectedGroup = currentIssue;

  useEffect(() => {
    if (fits) setPeek(false);
  }, [fits]);

  // Selecting another Issue resets the narrow overlay so it never stays open
  // over fresh content.
  useEffect(() => {
    setPeek(false);
  }, [selectedIssueId]);

  const activeRailIssues = issues.filter((issue) => issue.status !== "pending");
  const pendingRailIssues = issues.filter((issue) => issue.status === "pending");

  const renderRailGroup = (
    key: string,
    label: string,
    entries: DesktopIssueGroup[],
  ) => {
    if (entries.length === 0) return null;
    return (
      <section
        className="issue-rail-section"
        data-testid={`issue-rail-group-${key}`}
        key={key}
      >
        <div className="issue-rail-section-head">
          <span>{label}</span>
          <span className="issue-rail-section-count">{entries.length}</span>
        </div>
        <div className="issue-rail-rows">
          {entries.map((issue) => (
            <IssueRailRow
              key={issue.issueId}
              issue={issue}
              current={issue.issueId === selectedIssueId}
              onSelect={(issueId) => {
                setPeek(false);
                onSelectIssue?.(issueId);
              }}
            />
          ))}
        </div>
      </section>
    );
  };

  const renderRail = () => (
    <div className="dock-detail-rail-inner issue-rail-inner" data-testid="dock-detail-rail">
      <div className="issue-rail-head">
        <span>事项</span>
        <span className="issue-rail-count">{issues.length + closedIssues.length}</span>
      </div>
      <div className="issue-rail-scroll">
        {renderRailGroup("working", "进行中", activeRailIssues)}
        {renderRailGroup("pending", "待办", pendingRailIssues)}
        {renderRailGroup("closed", "已完成", closedIssues)}
        {issues.length === 0 && closedIssues.length === 0 ? (
          <div className="issue-empty">暂无事项</div>
        ) : null}
      </div>
    </div>
  );

  const showColumn = railCount > 0 && fits && railOpen;
  const showPeek = railCount > 0 && !fits && peek;

  if (selection.kind === "none") {
    return (
      <div className="dock-detail" data-testid="dock-detail" ref={rootRef}>
        <div className="dock-detail-stage">
          <div className="dock-detail-scroll dock-detail-scroll--empty">
            <div className="dock-detail-empty" data-testid="dock-detail-empty">
              <i className="codicon codicon-note" aria-hidden />
              <p>选择一个事项查看详情</p>
            </div>
          </div>
          {showColumn ? (
            <aside
              className="dock-detail-rail"
              style={{ "--dock-detail-rail-width": `${effectiveRailWidth}px` } as CSSProperties}
            >
              {renderRail()}
            </aside>
          ) : null}
        </div>
      </div>
    );
  }

  if (selection.kind === "queue") {
    return (
      <div
        className="dock-detail dock-detail--queue"
        data-testid="dock-detail"
        ref={rootRef}
      >
        <p className="dock-detail-kind">{selection.typeLabel}</p>
        <h2 className="dock-detail-title">{selection.title}</h2>
        {selection.body ? <p className="dock-detail-body">{selection.body}</p> : null}
      </div>
    );
  }

  return (
    <div className="dock-detail" data-testid="dock-detail" ref={rootRef}>
      <div className="dock-detail-topbar" data-testid="dock-detail-topbar" ref={setHeaderHost} />
      <div className="dock-detail-stage">
        <div className="dock-detail-scroll issue-detail-scroll">
          <div className="dock-detail-content">
            <IssueDetail
              issueId={selection.issue.issueId}
              api={api}
              summary={selectedGroup}
              issueSessions={issueSessions}
              candidateSessions={candidateSessions}
              recentWorkdirs={recentWorkdirs}
              workdirFallback={workdirFallback}
              onChanged={() => onChanged?.()}
              onOpenConversation={(tab) => onOpenConversation?.(tab)}
              onFocusAssistant={onFocusAssistant}
              onOpenArtifact={onOpenArtifact}
              headerHost={headerHost}
              issueListVisible={showColumn || showPeek}
              onToggleIssueList={
                railCount > 0
                  ? () => {
                      if (fits) setRailOpen((value) => !value);
                      else setPeek((value) => !value);
                    }
                  : undefined
              }
            />
          </div>
        </div>
        {showColumn ? (
          <aside
            className="dock-detail-rail"
            style={
              {
                "--dock-detail-rail-width": `${effectiveRailWidth}px`,
              } as CSSProperties
            }
          >
            {renderRail()}
          </aside>
        ) : null}
        {showPeek ? (
          <aside className="dock-detail-rail dock-detail-rail--peek">{renderRail()}</aside>
        ) : null}
      </div>
    </div>
  );
}

export default DockDetail;
