import { useState } from "react";
import type { DesktopIssueProgress } from "../../types";
import {
  formatIssueClock,
  issueProgressKindLabel,
  visibleIssueProgressDetail,
} from "../../utils/issueFormat";

const PROGRESS_PREVIEW = 4;

export interface IssueProgressTimelineProps {
  nodes: DesktopIssueProgress[];
  taskTitleById?: Record<string, string>;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  /** Details already shown elsewhere (e.g. the complete conclusion card). */
  hiddenDetailTexts?: readonly string[];
}

function tone(kind: string, summary: string): string {
  if (kind === "worker-progress") return "progress";
  if (kind === "question-asked" || kind === "question-answered") return "warning";
  if (kind === "artifact-added") return "success";
  if (kind === "dispatch-started") return "progress";
  if (kind === "dispatch-finished" || kind === "task-status") {
    return /完成|成功|succeeded|complete/i.test(summary) ? "success" : "neutral";
  }
  if (kind === "issue-created") return "success";
  return "neutral";
}

/** 自动 Issue 进展时间线（newest first），按游标加载更早的节点。 */
export function IssueProgressTimeline({
  nodes,
  taskTitleById,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  hiddenDetailTexts,
}: IssueProgressTimelineProps) {
  const [expanded, setExpanded] = useState(false);
  if (nodes.length === 0) {
    return (
      <div className="issue-empty" data-testid="issue-progress-empty">
        还没有进展
      </div>
    );
  }
  const visibleNodes = expanded ? nodes : nodes.slice(0, PROGRESS_PREVIEW);

  return (
    <div className="issue-timeline" data-testid="issue-progress-timeline">
      {visibleNodes.map((node) => (
        <div
          key={node.id}
          className={`issue-timeline-row issue-timeline-row--${tone(node.kind, node.summary)}`}
          data-kind={node.kind}
        >
          <span className="issue-timeline-time">
            {formatIssueClock(node.createdAt)}
          </span>
          <span className="issue-timeline-mark" aria-hidden="true" />
          <div className="issue-timeline-body">
            <div className="issue-timeline-head">
              <span className="issue-timeline-kind">
                {issueProgressKindLabel(node.kind)}
              </span>
              {node.taskId ? (
                <span className="issue-timeline-task">
                  {taskTitleById?.[node.taskId] ?? node.taskId}
                </span>
              ) : null}
            </div>
            <div className="issue-timeline-summary">{node.summary}</div>
            {visibleIssueProgressDetail(node, hiddenDetailTexts) ? (
              <div className="issue-timeline-detail">
                {visibleIssueProgressDetail(node, hiddenDetailTexts)}
              </div>
            ) : null}
          </div>
        </div>
      ))}
      {nodes.length > PROGRESS_PREVIEW ? (
        <button
          type="button"
          className="issue-section-toggle"
          data-testid="issue-progress-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "收起" : `展开全部（${nodes.length} 条）`}
        </button>
      ) : null}
      {expanded && hasMore && onLoadMore ? (
        <button
          type="button"
          className="issue-btn issue-btn--ghost issue-timeline-more"
          data-testid="issue-progress-more"
          disabled={loadingMore}
          onClick={onLoadMore}
        >
          {loadingMore ? "加载中…" : "加载更早的进展"}
        </button>
      ) : null}
    </div>
  );
}

export default IssueProgressTimeline;
