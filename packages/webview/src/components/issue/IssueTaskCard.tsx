import type {
  MuseDispatch,
  MuseIssueProgressNode,
  MuseIssueTask,
  MuseIssueWorkerView,
} from "../../muse/apiClient";
import { formatIssueClock, formatIssueDateTime, shortId } from "../../utils/issueFormat";
import { IssueMarkdown } from "./IssueMarkdown";
import type { ConversationTab } from "../desktop/botWorkspace";

export const TASK_STATUS_LABEL: Record<string, string> = {
  pending: "等待依赖",
  ready: "可派发",
  dispatched: "执行中",
  failed: "失败",
  complete: "完成",
  blocked: "阻塞",
};

export interface IssueTaskCardProps {
  task: MuseIssueTask;
  index: number;
  /** Task id → display label (deps show "依赖 T1"). */
  taskLabels: Record<string, string>;
  dispatch?: MuseDispatch;
  worker?: MuseIssueWorkerView;
  /** Latest progress node for this task. */
  progress?: MuseIssueProgressNode;
  workdir?: string;
  onOpenWorker?: (tab: ConversationTab) => void;
}

function depsLabel(deps: string[], labels: Record<string, string>): string {
  return deps.map((id) => labels[id] ?? id).join("、");
}

/** A calm one-line preview for long Markdown payloads; full text stays in the disclosure. */
function previewText(text: string, max = 90): string {
  const plain = text
    .replace(/```[\s\S]*?```/g, " [代码] ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_~-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...plain];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : plain;
}

export function IssueTaskCard({
  task,
  index,
  taskLabels,
  dispatch,
  worker,
  progress,
  workdir,
  onOpenWorker,
}: IssueTaskCardProps) {
  const status = task.status;
  const workerSessionId = worker?.id ?? dispatch?.workerId;
  const workerLabel = (
    worker?.session?.title?.trim() || shortId(workerSessionId)
  ).replace(/^(?:Worker|工作会话) · /, "");
  const showProgress =
    Boolean(progress) &&
    (status === "dispatched" || progress?.kind === "worker-progress");
  const workerWorkdir = worker?.workdir ?? workdir;

  return (
    <article
      className={`issue-task-card issue-task-card--${status}`}
      data-testid={`issue-task-${task.id}`}
      data-status={status}
    >
      <header className="issue-task-head">
        <span className="issue-task-index">#{index + 1}</span>
        <span className="issue-task-title">{task.title}</span>
        <span
          className={`issue-task-badge issue-task-badge--${status}`}
          data-testid={`issue-task-status-${task.id}`}
        >
          {TASK_STATUS_LABEL[status] ?? status}
        </span>
      </header>

      {task.spec?.trim() ? (
        <details className="issue-task-disclosure issue-task-spec">
          <summary>
            <span className="issue-task-field">说明</span>
            <span className="issue-task-preview">{previewText(task.spec)}</span>
          </summary>
          <div className="issue-task-disclosure-body">
            <IssueMarkdown text={task.spec} className="issue-task-md" />
          </div>
        </details>
      ) : null}

      {task.deps?.length ? (
        <div className="issue-task-deps">
          <span className="issue-task-field">依赖</span>
          {depsLabel(task.deps, taskLabels)}
        </div>
      ) : null}

      {task.result?.trim() ? (
        <details className="issue-task-disclosure issue-task-result">
          <summary>
            <span className="issue-task-field">结果</span>
            <span className="issue-task-preview">{previewText(task.result)}</span>
          </summary>
          <div className="issue-task-disclosure-body">
            <IssueMarkdown text={task.result} className="issue-task-md" />
          </div>
        </details>
      ) : null}

      {task.reason?.trim() ? (
        <p className="issue-task-reason">
          <span className="issue-task-field">
            {status === "blocked" ? "阻塞原因" : "失败原因"}
          </span>
          {task.reason}
        </p>
      ) : null}

      {showProgress && progress ? (
        <div className="issue-task-progress" data-testid={`issue-task-progress-${task.id}`}>
          <span className="issue-task-progress-time">
            {formatIssueClock(progress.createdAt)}
          </span>
          <span className="issue-task-progress-text">{progress.summary}</span>
        </div>
      ) : null}

      <footer className="issue-task-meta">
        {workerSessionId && onOpenWorker ? (
          <button
            type="button"
            className="issue-worker-link"
            data-testid={`issue-task-worker-${task.id}`}
            title={worker?.session?.title}
            onClick={() =>
              onOpenWorker({
                sessionId: workerSessionId,
                kind: "worker",
                issueId: task.issueId,
                title: workerLabel,
                ...(workerWorkdir ? { workdir: workerWorkdir } : {}),
              })
            }
          >
            工作会话 · {workerLabel} · 查看会话
          </button>
        ) : null}
        {dispatch?.lastActivityAt ? (
          <span className="issue-task-time">
            {formatIssueDateTime(dispatch.lastActivityAt)}
          </span>
        ) : null}
      </footer>
    </article>
  );
}

export default IssueTaskCard;
