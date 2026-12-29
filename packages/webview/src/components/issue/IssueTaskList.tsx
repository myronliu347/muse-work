import { useState } from "react";
import type {
  MuseDispatch,
  MuseIssueProgressNode,
  MuseIssueTask,
  MuseIssueWorkerView,
} from "../../muse/apiClient";
import type { ConversationTab } from "../desktop/botWorkspace";
import { IssueTaskCard } from "./IssueTaskCard";

export interface IssueTaskListProps {
  tasks: MuseIssueTask[];
  dispatches: MuseDispatch[];
  workers: MuseIssueWorkerView[];
  progress: MuseIssueProgressNode[];
  workdir?: string;
  onOpenWorker?: (tab: ConversationTab) => void;
}

function newestDispatch(
  dispatches: MuseDispatch[],
  taskId: string,
): MuseDispatch | undefined {
  let latest: MuseDispatch | undefined;
  for (const dispatch of dispatches) {
    if (dispatch.taskId !== taskId) continue;
    if (!latest || dispatch.createdAt >= latest.createdAt) latest = dispatch;
  }
  return latest;
}

const TASK_PREVIEW = 3;

/** Display order: in-progress → blocked/failed → pending/ready → complete. */
const TASK_STATUS_RANK: Record<MuseIssueTask["status"], number> = {
  dispatched: 0,
  blocked: 1,
  failed: 1,
  pending: 2,
  ready: 2,
  complete: 3,
};

export function sortIssueTasks(tasks: readonly MuseIssueTask[]): MuseIssueTask[] {
  return tasks
    .map((task, position) => ({ task, position }))
    .sort((a, b) => {
      const rank =
        TASK_STATUS_RANK[a.task.status] - TASK_STATUS_RANK[b.task.status];
      return rank !== 0 ? rank : a.position - b.position;
    })
    .map(({ task }) => task);
}

export function IssueTaskList({
  tasks,
  dispatches,
  workers,
  progress,
  workdir,
  onOpenWorker,
}: IssueTaskListProps) {
  const [expanded, setExpanded] = useState(false);
  const taskLabels: Record<string, string> = {};
  const originalIndexById = new Map<string, number>();
  tasks.forEach((task, index) => {
    taskLabels[task.id] = `#${index + 1}`;
    originalIndexById.set(task.id, index);
  });
  // Sort the display order but keep each Task's creation-order label stable so
  // dependency labels and progress-timeline task names keep pointing at the
  // same Task as its status changes.
  const indexedTasks = sortIssueTasks(tasks).map((task) => ({
    task,
    index: originalIndexById.get(task.id) ?? 0,
  }));
  const done = tasks.filter((task) => task.status === "complete").length;
  const visibleTasks = expanded ? indexedTasks : indexedTasks.slice(0, TASK_PREVIEW);

  return (
    <section className="issue-section" data-testid="issue-task-list">
      <div className="issue-section-head">
        <h3>任务</h3>
        <span className="issue-section-count">
          {done} / {tasks.length} 完成
        </span>
      </div>
      {tasks.length === 0 ? (
        <div className="issue-empty" data-testid="issue-task-empty">
          还没有任务。由助手或人工跟进会话创建并派发。
        </div>
      ) : (
        <div className="issue-task-list">
          {visibleTasks.map(({ task, index }) => {
            const dispatch = newestDispatch(dispatches, task.id);
            const worker = dispatch
              ? workers.find((item) => item.id === dispatch.workerId)
              : undefined;
            const latestProgress = progress.find(
              (node) =>
                node.taskId === task.id ||
                (dispatch && node.dispatchId === dispatch.id),
            );
            return (
              <IssueTaskCard
                key={task.id}
                task={task}
                index={index}
                taskLabels={taskLabels}
                dispatch={dispatch}
                worker={worker}
                progress={latestProgress}
                workdir={worker?.workdir ?? workdir}
                onOpenWorker={onOpenWorker}
              />
            );
          })}
        </div>
      )}
      {tasks.length > TASK_PREVIEW ? (
        <button
          type="button"
          className="issue-section-toggle"
          data-testid="issue-task-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "收起" : `展开全部（${tasks.length} 个任务）`}
        </button>
      ) : null}
    </section>
  );
}

export default IssueTaskList;
