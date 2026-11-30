import { useEffect, useRef, useState } from "react";
import {
  IssueRows,
  QueueRows,
  type BotListIssue,
  type BotListQueueItem,
} from "../desktop/BotLists";
import type { PanelSelection } from "../desktop/botWorkspace";
import "../../styles/AssistantListsPanel.css";

type PanelKey = "progress" | "queue" | "issues";

export type AssistantProgressItem = {
  issueId: string;
  title: string;
  unread: number;
  summary?: string;
  at?: number;
};

function formatProgressTime(at: number | undefined): string {
  if (typeof at !== "number" || !Number.isFinite(at)) return "";
  const date = new Date(at);
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

/**
 * The assistant's pending queue, Issue list and unread progress used to float
 * over the transcript. They now live in capsules just above the sender; a
 * capsule opens one floating panel at a time.
 */
export function AssistantListsPanel({
  queue,
  issues,
  progress,
  selected,
  onSelect,
  onOpenIssue,
  onOpenDock,
  onOpenProgressIssue,
  onMarkAllProgressRead,
}: {
  queue: BotListQueueItem[];
  issues: BotListIssue[];
  progress?: AssistantProgressItem[];
  selected: PanelSelection;
  onSelect: (panel: Exclude<PanelSelection, { kind: "none" }>) => void;
  onOpenIssue?: (issueId: string) => void;
  onOpenDock?: () => void;
  onOpenProgressIssue?: (issueId: string) => void;
  onMarkAllProgressRead?: () => void;
}) {
  const [open, setOpen] = useState<PanelKey | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const progressItems = progress ?? [];
  const hasProgress = progressItems.length > 0;
  const hasQueue = queue.length > 0;
  const hasIssues = issues.length > 0;
  const queueBusy = queue.some((item) => item.active);
  const issuesBusy = issues.some((item) => item.presence === "running");

  // A row can mark the open section read/empty (e.g. progress seen after
  // opening an issue). Drop the stale popover instead of showing "0 件".
  useEffect(() => {
    if (open === "progress" && progressItems.length === 0) setOpen(null);
    else if (open === "queue" && queue.length === 0) setOpen(null);
    else if (open === "issues" && issues.length === 0) setOpen(null);
  }, [open, progressItems.length, queue.length, issues.length]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      setOpen(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(null);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (!hasProgress && !hasQueue && !hasIssues) return null;

  const toggle = (key: PanelKey) =>
    setOpen((current) => (current === key ? null : key));

  const capsule = (
    key: PanelKey,
    title: string,
    count: number,
    busy = false,
  ) => (
    <button
      type="button"
      className={`assistant-capsule${open === key ? " is-open" : ""}`}
      aria-expanded={open === key}
      onClick={() => toggle(key)}
      data-testid={`assistant-lists-${key}-toggle`}
    >
      {busy ? (
        <i
          className="codicon codicon-loading codicon-modifier-spin assistant-capsule-spinner"
          aria-hidden="true"
          data-testid={`assistant-lists-${key}-busy`}
        />
      ) : null}
      {title} <span className="assistant-capsule-count">{count}</span>
    </button>
  );

  const progressUnread = progressItems.reduce(
    (sum, item) => sum + item.unread,
    0,
  );

  return (
    <div className="assistant-panels" ref={rootRef} data-testid="assistant-lists-panel">
      {open === "progress" && hasProgress ? (
        <div
          className="assistant-panels-popover"
          data-testid="assistant-lists-progress-body"
        >
          <div className="assistant-progress-head">
            <span className="assistant-progress-dot" aria-hidden="true" />
            <span>有 {progressItems.length} 件事有新进展</span>
            <span className="assistant-progress-total">共 {progressUnread} 条</span>
            <button
              type="button"
              className="assistant-progress-read"
              onClick={() => {
                onMarkAllProgressRead?.();
                setOpen(null);
              }}
            >
              全部已读
            </button>
          </div>
          <div className="assistant-panels-scroll">
            {progressItems.map((item) => (
              <button
                key={item.issueId}
                type="button"
                className="assistant-progress-row"
                onClick={() => onOpenProgressIssue?.(item.issueId)}
              >
                <span className="assistant-progress-dot" aria-hidden="true" />
                <span className="assistant-progress-main">
                  <span className="assistant-progress-title">{item.title}</span>
                  {item.summary ? (
                    <span className="assistant-progress-summary">
                      {item.summary}
                    </span>
                  ) : null}
                </span>
                <span className="assistant-progress-badge">{item.unread} 条</span>
                <span className="assistant-progress-time">
                  {formatProgressTime(item.at)}
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {open === "queue" && hasQueue ? (
        <div
          className="assistant-panels-popover"
          data-testid="assistant-lists-queue-body"
        >
          <div className="assistant-panels-scroll">
            <QueueRows queue={queue} selected={selected} onSelect={onSelect} />
          </div>
        </div>
      ) : null}
      {open === "issues" && hasIssues ? (
        <div
          className="assistant-panels-popover"
          data-testid="assistant-lists-issues-body"
        >
          <div className="assistant-panels-scroll">
            <IssueRows
              issues={issues}
              selected={selected}
              onSelect={onSelect}
              onOpenIssue={onOpenIssue}
              onOpenDock={onOpenDock}
            />
          </div>
        </div>
      ) : null}
      <div className="assistant-panels-capsules">
        {hasProgress ? capsule("progress", "进展", progressItems.length) : null}
        {hasQueue ? capsule("queue", "处理中消息", queue.length, queueBusy) : null}
        {hasIssues ? capsule("issues", "事项", issues.length, issuesBusy) : null}
      </div>
    </div>
  );
}
