import type {
  MuseDispatch,
  MuseIssueTask,
  MuseIssueWorkerView,
} from "../../muse/apiClient";
import type { ConversationTab } from "../desktop/botWorkspace";
import { getHostCapabilities } from "../../muse/hostCapabilities";
import { displayHomePath } from "../../utils/filePathDisplay";
import { shortId } from "../../utils/issueFormat";

export interface IssueWorkersProps {
  workers: MuseIssueWorkerView[];
  tasks: MuseIssueTask[];
  dispatches: MuseDispatch[];
  onOpenWorker?: (tab: ConversationTab) => void;
  onOpenWorkerWorkspace?: (
    tab: ConversationTab,
    target: "file" | "diff" | "terminal",
  ) => void;
}

function workerLabel(worker: MuseIssueWorkerView): string {
  return `工作会话 ${shortId(worker.id, 6)}`;
}

/** Hand-drawn filled worker glyph: cleaner than the outline robot at 14px. */
function WorkerGlyph() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M7.25 1.4h1.5v2.6h-1.5zM5.5 4.6h5a3 3 0 0 1 3 3v2.8a2.6 2.6 0 0 1-2.6 2.6H5.1a2.6 2.6 0 0 1-2.6-2.6V7.6a3 3 0 0 1 3-3Zm.55 3.2a1.05 1.05 0 1 0 0 2.1 1.05 1.05 0 0 0 0-2.1Zm3.9 0a1.05 1.05 0 1 0 0 2.1 1.05 1.05 0 0 0 0-2.1Z"
      />
    </svg>
  );
}

function newestDispatch(
  dispatches: MuseDispatch[],
  workerId: string,
): MuseDispatch | undefined {
  let newest: MuseDispatch | undefined;
  for (const dispatch of dispatches) {
    if (dispatch.workerId !== workerId) continue;
    if (!newest || dispatch.createdAt >= newest.createdAt) newest = dispatch;
  }
  return newest;
}

function isActive(dispatch: MuseDispatch | undefined): boolean {
  return dispatch?.status === "pending" || dispatch?.status === "dispatched";
}

export function IssueWorkers({
  workers,
  tasks,
  dispatches,
  onOpenWorker,
  onOpenWorkerWorkspace,
}: IssueWorkersProps) {
  if (workers.length === 0) return null;
  const terminalAvailable = getHostCapabilities().terminal;
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const activeWorkerIds = new Set(
    dispatches
      .filter((dispatch) => isActive(dispatch))
      .map((dispatch) => dispatch.workerId),
  );
  const ordered = [...workers].sort((a, b) => {
    const activeDelta =
      Number(activeWorkerIds.has(b.id)) - Number(activeWorkerIds.has(a.id));
    return activeDelta !== 0 ? activeDelta : b.updatedAt - a.updatedAt;
  });

  return (
    <section className="issue-section" data-testid="issue-workers">
      <div className="issue-section-head">
        <h3>工作会话</h3>
        <span className="issue-section-count">{workers.length}</span>
      </div>
      <div className="issue-worker-list">
        {ordered.map((worker) => {
          const label = workerLabel(worker);
          const latest = newestDispatch(dispatches, worker.id);
          const active = isActive(latest);
          const task = latest ? taskById.get(latest.taskId) : undefined;
          const tab: ConversationTab = {
            sessionId: worker.id,
            kind: "worker",
            issueId: worker.issueId,
            title: label,
            ...(worker.workdir ? { workdir: worker.workdir } : {}),
          };
          const branch = worker.worktree?.branch?.trim();
          const baseBranch = worker.worktree?.baseBranch?.trim();
          const workspaceAvailable =
            Boolean(worker.workdir) && worker.workdirExists !== false;
          return (
            <div
              className={`issue-worker-card${active ? " is-active" : ""}`}
              data-testid={`issue-worker-card-${worker.id}`}
              key={worker.id}
            >
              <button
                type="button"
                className="issue-worker-main"
                data-testid={`issue-worker-${worker.id}`}
                title={worker.workdir}
                onClick={() => onOpenWorker?.(tab)}
              >
                <span className="issue-worker-icon" aria-hidden="true">
                  <WorkerGlyph />
                </span>
                <span className="issue-worker-text">
                  <span className="issue-worker-name">{label}</span>
                  <span className="issue-worker-path">
                    {displayHomePath(worker.workdir)}
                  </span>
                  <span className="issue-worker-meta">
                    {active ? "执行中" : "空闲"}
                    {task ? ` · ${task.title}` : ""}
                    {branch ? ` · ${branch}` : ""}
                  </span>
                  {baseBranch ? (
                    <span
                      className="issue-worker-base"
                      title={`基于 ${baseBranch}`}
                      data-testid={`issue-worker-base-${worker.id}`}
                    >
                      {`基于 ${baseBranch}`}
                    </span>
                  ) : null}
                </span>
              </button>
              {onOpenWorkerWorkspace && workspaceAvailable ? (
                <div className="issue-worker-actions">
                  <button
                    type="button"
                    className="issue-worker-action"
                    data-testid={`issue-worker-files-${worker.id}`}
                    title="在右侧文件面板查看这个工作区"
                    onClick={() => onOpenWorkerWorkspace(tab, "file")}
                  >
                    <i className="codicon codicon-folder-opened" aria-hidden="true" />
                    文件
                  </button>
                  <button
                    type="button"
                    className="issue-worker-action"
                    data-testid={`issue-worker-diff-${worker.id}`}
                    title="查看这个工作区的变更"
                    onClick={() => onOpenWorkerWorkspace(tab, "diff")}
                  >
                    <i className="codicon codicon-diff" aria-hidden="true" />
                    变更
                  </button>
                  {terminalAvailable ? (
                    <button
                      type="button"
                      className="issue-worker-action"
                      data-testid={`issue-worker-terminal-${worker.id}`}
                      title="在这个工作区启动终端"
                      onClick={() => onOpenWorkerWorkspace(tab, "terminal")}
                    >
                      <i className="codicon codicon-terminal" aria-hidden="true" />
                      终端
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export default IssueWorkers;
