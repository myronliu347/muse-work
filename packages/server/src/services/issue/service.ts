import fs from "node:fs";
import path from "node:path";
import type { Session } from "../sessionStore.js";
import {
  IssueError,
  invalid,
  invalidState,
  notFound,
} from "./errors.js";
import {
  normalizeFiles,
  validateIssueStatusFields,
  type Deliverable,
  type IssueStore,
  type ProgressPage,
  type IssueMetadataPatch,
} from "./store.js";
import type { IssueFollowManager, FollowWorktree } from "./follow.js";
import {
  NOOP_ISSUE_NOTIFIER,
  type IssueActor,
  type IssueActorOrUser,
  type IssueNotifier,
  type IssueSnapshot,
  type PermissionInfo,
} from "./events.js";
import {
  isIssueTerminal,
  type DispatchQuestion,
  type FollowMode,
  type Issue,
  type IssueProgressNode,
  type IssueStatus,
  type IssueTask,
  type IssueTaskStatus,
  type IssueWorker,
  type TaskDispatch,
} from "./types.js";
import type { AssistantChatEvent } from "../assistant/messages.js";
import { getLogger } from "../../utils/logger.js";
import { addArtifactProgress } from "./artifactProgress.js";

export interface SessionSummary {
  id: string;
  title: string;
  status: string;
  workdir: string;
  lastActiveAt: number;
}

export type IssueWorkerView = IssueWorker & {
  session?: SessionSummary | null;
  workdirExists: boolean;
};

export interface IssueDetail {
  issue: Issue;
  tasks: IssueTask[];
  workers: IssueWorkerView[];
  dispatches: TaskDispatch[];
  progress: IssueProgressNode[];
  progressHasMore: boolean;
  deliverables: Deliverable[];
  questions: DispatchQuestion[];
}

export interface TaskDetail {
  task: IssueTask;
  issue: Issue;
  dispatches: TaskDispatch[];
  progress: IssueProgressNode[];
}

export interface IssueService {
  isFollower(issue: Issue, actor: IssueActorOrUser): boolean;
  assertFollower(issue: Issue | string, actor: IssueActorOrUser): Issue;
  listIssues(opts?: {
    status?: IssueStatus | IssueStatus[];
    all?: boolean;
  }): Issue[];
  getIssue(issueId: string): Issue;
  getTask(taskId: string): IssueTask;
  getIssueDetail(issueId: string): IssueDetail;
  getTaskDetail(taskId: string): TaskDetail;
  getSnapshot(issueId: string): IssueSnapshot;
  listProgress(issueId: string, opts?: { limit?: number; before?: string }): ProgressPage;
  listWorkers(issueId: string, opts?: { active?: boolean }): IssueWorkerView[];

  addDeliverable(input: {
    actor: IssueActorOrUser;
    issueId: string;
    path: string;
    note?: string;
  }): Deliverable;
  removeDeliverable(input: {
    actor: IssueActorOrUser;
    issueId: string;
    path: string;
  }): boolean;

  createIssue(input: {
    actor?: IssueActorOrUser;
    title: string;
    description?: string;
    type?: Issue["type"];
  }): Issue;
  updateIssue(input: {
    actor: IssueActorOrUser;
    issueId: string;
    title?: string;
    description?: string;
    type?: Issue["type"];
  }): Issue;
  setStatus(input: {
    actor: IssueActorOrUser;
    issueId: string;
    status: IssueStatus;
    waitReason?: string;
    question?: Issue["question"];
    conclusion?: string;
    cancelReason?: string;
    /** Manual follow sessions must confirm a close against a user instruction. */
    confirmed?: boolean;
  }): Issue;
  answer(input: {
    actor: IssueActorOrUser;
    issueId: string;
    text: string;
  }): Issue;
  complete(input: {
    actor: IssueActorOrUser;
    issueId: string;
    conclusion: string;
    confirmed?: boolean;
  }): Issue;
  cancel(input: {
    actor: IssueActorOrUser;
    issueId: string;
    cancelReason: string;
    confirmed?: boolean;
  }): Issue;
  reopen(input: { actor: IssueActorOrUser; issueId: string }): Issue;
  followMode(input: {
    actor: IssueActorOrUser;
    issueId: string;
    mode: FollowMode;
    sessionId?: string;
    workdir?: string;
    worktree?: FollowWorktree;
  }): { issue: Issue; session?: SessionSummary };
  bindFollowSession(input: {
    actor: IssueActorOrUser;
    issueId: string;
    sessionId?: string;
    workdir?: string;
    worktree?: FollowWorktree;
  }): { issue: Issue; session?: SessionSummary };

  createTask(input: {
    actor: IssueActorOrUser;
    issueId: string;
    title: string;
    spec?: string;
    deps?: string[];
  }): IssueTask;
  updateTask(input: {
    actor: IssueActorOrUser;
    taskId: string;
    title?: string;
    spec?: string;
    deps?: string[];
  }): IssueTask;
  deleteTask(input: { actor: IssueActorOrUser; taskId: string }): void;
  setTaskStatus(input: {
    actor: IssueActorOrUser;
    taskId: string;
    status: IssueTaskStatus;
    result?: string;
    files?: string[];
    reason?: string;
  }): IssueTask;
}

export interface IssueServiceOptions {
  store: IssueStore;
  notifier?: IssueNotifier;
  follow?: IssueFollowManager;
  onChange?: () => void;
  sessionSummary?: (sessionId: string) => SessionSummary | null | undefined;
  /** Abort the live worker turn (runner.abortMessage). Best effort. */
  abortWorker?: (sessionId: string) => void | Promise<unknown>;
  /** Remove the worktrees owned by a just-closed Issue's sessions. */
  cleanupWorktrees?: (issue: Issue) => void | Promise<unknown>;
  /** Append an event card to the assistant transcript (Issue created / closed). */
  onChatEvent?: (event: AssistantChatEvent) => void;
}

export const ISSUE_STATUS_LABEL: Record<IssueStatus, string> = {
  pending: "待处理",
  working: "进行中",
  waiting: "等待外部",
  needs_you: "等你回答",
  done: "已完成",
  canceled: "已取消",
};

export const TASK_STATUS_LABEL: Record<IssueTaskStatus, string> = {
  pending: "待依赖",
  ready: "可派发",
  dispatched: "执行中",
  failed: "失败",
  complete: "已完成",
  blocked: "阻塞",
};

/** Parse the `x-muse-actor` header (or `--actor`) value. */
export function parseIssueActor(raw: string | undefined): IssueActor {
  const value = (raw ?? "").trim();
  if (!value) {
    throw new IssueError(409, "not_follower", "actor required");
  }
  return value === "assistant" ? "assistant" : { sessionId: value };
}

function clip(value: string, max: number): string {
  const chars = [...value];
  return chars.length <= max ? value : chars.slice(0, max).join("");
}

function summarize(session: Session): SessionSummary {
  return {
    id: session.id,
    title: session.title,
    status: session.status,
    workdir: session.workdir,
    lastActiveAt: session.lastActiveAt,
  };
}

export function createIssueService(options: IssueServiceOptions): IssueService {
  const { store } = options;
  const notifier = options.notifier ?? NOOP_ISSUE_NOTIFIER;
  const follow = options.follow;

  function changed(): void {
    options.onChange?.();
  }

  function sessionSummaryOf(sessionId: string): SessionSummary | null {
    const summary = options.sessionSummary?.(sessionId);
    return summary ?? null;
  }

  function abortWorkers(sessionIds: string[]): Promise<unknown>[] {
    const abort = options.abortWorker;
    if (!abort) return [];
    const pending: Promise<unknown>[] = [];
    for (const sessionId of new Set(sessionIds)) {
      try {
        const result = abort(sessionId);
        if (result && typeof (result as Promise<unknown>).catch === "function") {
          pending.push(
            (result as Promise<unknown>).catch((err: unknown) => {
              getLogger().warn("issue worker abort failed", {
                sessionId,
                error: err instanceof Error ? err.message : String(err),
              });
            }),
          );
        }
      } catch (err: unknown) {
        getLogger().warn("issue worker abort failed", {
          sessionId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return pending;
  }

  function requireIssue(issueId: string): Issue {
    const issue = store.getIssue(issueId);
    if (!issue) throw notFound("issue");
    return issue;
  }

  function requireTask(taskId: string): IssueTask {
    const task = store.getTask(taskId);
    if (!task) throw notFound("task");
    return task;
  }

  function isFollower(issue: Issue, actor: IssueActorOrUser): boolean {
    if (actor === "user") return true;
    if (actor === "assistant") return issue.followMode === "assistant";
    return issue.followMode === "manual" && issue.followSessionId === actor.sessionId;
  }

  function assertFollower(issueOrId: Issue | string, actor: IssueActorOrUser): Issue {
    const issue =
      typeof issueOrId === "string" ? requireIssue(issueOrId) : issueOrId;
    if (!isFollower(issue, actor)) {
      throw new IssueError(
        409,
        "not_follower",
        issue.followMode === "assistant"
          ? "issue is followed by the assistant"
          : `issue is followed by session ${issue.followSessionId ?? "(none)"}`,
      );
    }
    return issue;
  }

  function assertNotClosed(issue: Issue): void {
    if (isIssueTerminal(issue.status)) {
      throw invalidState(`issue is ${issue.status}`, "issue_closed");
    }
  }

  function assertEditableTask(issue: Issue): void {
    if (isIssueTerminal(issue.status)) {
      throw invalidState(`issue is ${issue.status}`, "issue_closed");
    }
  }

  function workerView(worker: IssueWorker): IssueWorkerView {
    const session = sessionSummaryOf(worker.id);
    let workdirExists = false;
    try {
      workdirExists = fs.statSync(worker.workdir).isDirectory();
    } catch {
      workdirExists = false;
    }
    return {
      ...worker,
      ...(session ? { session } : {}),
      workdirExists,
    };
  }

  function listWorkers(issueId: string, opts: { active?: boolean } = {}): IssueWorkerView[] {
    return store
      .listWorkers(issueId)
      .filter((worker) => !opts.active || !store.getActiveDispatchByWorker(worker.id))
      .map(workerView);
  }

  function getIssueDetail(issueId: string): IssueDetail {
    const issue = requireIssue(issueId);
    const progress = store.listProgress(issueId, { limit: 30 });
    return {
      issue,
      tasks: store.listTasks(issueId),
      workers: store.listWorkers(issueId).map(workerView),
      dispatches: store.listDispatches({ issueId }),
      progress: progress.nodes,
      progressHasMore: progress.hasMore,
      deliverables: store.listDeliverables(issueId),
      questions: store.listQuestionsForIssue(issueId),
    };
  }

  function getTaskDetail(taskId: string): TaskDetail {
    const task = requireTask(taskId);
    return {
      task,
      issue: requireIssue(task.issueId),
      dispatches: store.listDispatches({ taskId }),
      progress: store.listProgressByTask(taskId, { limit: 100 }).nodes,
    };
  }

  function getSnapshot(issueId: string): IssueSnapshot {
    const issue = requireIssue(issueId);
    const activeDispatches = store.listDispatches({ issueId, active: true });
    return {
      issue,
      tasks: store.listTasks(issueId),
      workers: store.listWorkers(issueId),
      activeDispatches,
      pendingQuestions: activeDispatches.flatMap((dispatch) =>
        store.listPendingQuestions(dispatch.id),
      ),
      progress: store.listProgress(issueId, { limit: 20 }).nodes,
      deliverables: store.listDeliverables(issueId),
    };
  }

  // ---------- deliverables ----------

  function addDeliverable(input: {
    actor: IssueActorOrUser;
    issueId: string;
    path: string;
    note?: string;
  }): Deliverable {
    const issue = assertFollower(input.issueId, input.actor);
    assertNotClosed(issue);
    const filePath = normalizeFiles([input.path], true)?.[0];
    if (!filePath) throw invalid("file path required", "invalid_files");
    if (store.listDeliverables(issue.id).some((item) => item.path === filePath)) {
      throw invalidState("deliverable already exists", "deliverable_exists");
    }
    const note = input.note?.trim();
    const deliverable = store.addDeliverable({
      issueId: issue.id,
      path: filePath,
      ...(note ? { note } : {}),
    });
    store.addProgress({
      issueId: issue.id,
      kind: "artifact-added",
      summary: `交付：${path.basename(filePath)}`,
      detail: filePath,
    });
    changed();
    return deliverable;
  }

  function removeDeliverable(input: {
    actor: IssueActorOrUser;
    issueId: string;
    path: string;
  }): boolean {
    const issue = assertFollower(input.issueId, input.actor);
    assertNotClosed(issue);
    const filePath = input.path.trim();
    if (!filePath) throw invalid("file path required", "invalid_files");
    const removed = store.removeDeliverable(issue.id, filePath);
    if (!removed) throw notFound("deliverable");
    changed();
    return removed;
  }

  // ---------- issue writes ----------

  function createIssue(input: {
    actor?: IssueActorOrUser;
    title: string;
    description?: string;
    type?: Issue["type"];
  }): Issue {
    let created: Issue;
    store.transaction(() => {
      created = store.createIssue({
        title: input.title,
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.type !== undefined ? { type: input.type } : {}),
      });
      store.addProgress({
        issueId: created.id,
        kind: "issue-created",
        summary: created.title,
      });
    });
    options.onChatEvent?.({
      kind: "issue-created",
      issueId: created!.id,
      title: created!.title,
      type: created!.type,
    });
    changed();
    return created!;
  }

  function updateIssue(input: {
    actor: IssueActorOrUser;
    issueId: string;
    title?: string;
    description?: string;
    type?: Issue["type"];
  }): Issue {
    const issue = assertFollower(input.issueId, input.actor);
    assertNotClosed(issue);
    const patch: IssueMetadataPatch = {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.type !== undefined ? { type: input.type } : {}),
    };
    const updated = store.updateIssue(issue.id, patch);
    if (!updated) throw notFound("issue");
    changed();
    return updated;
  }

  function closeIssue(
    issue: Issue,
    status: "done" | "canceled",
    fields: {
      waitReason?: string;
      question?: Issue["question"];
      conclusion?: string;
      cancelReason?: string;
    },
    actor: IssueActorOrUser,
  ): Issue {
    validateIssueStatusFields({ status, ...fields });
    const disposition = status === "done" ? "Issue 已完成" : "Issue 已取消";
    const reason = (status === "done" ? fields.conclusion : fields.cancelReason)!.trim();
    const activeDispatches = store.listDispatches({ issueId: issue.id, active: true });
    let updated: Issue;
    store.transaction(() => {
      for (const dispatch of activeDispatches) {
        store.updateDispatch(dispatch.id, { status: "failed", reason: disposition });
        store.addProgress({
          issueId: issue.id,
          kind: "dispatch-finished",
          summary: `派发中止：${disposition}`,
          taskId: dispatch.taskId,
          dispatchId: dispatch.id,
        });
      }
      const tasks = store.listTasks(issue.id);
      if (status === "canceled") {
        for (const task of tasks) {
          if (task.status === "complete") continue;
          const dispatch = activeDispatches.find((entry) => entry.taskId === task.id);
          store.setTaskStatus(task.id, { status: "failed", reason });
          store.addProgress({
            issueId: issue.id,
            kind: "task-status",
            summary: `已取消：${task.title}`,
            taskId: task.id,
            ...(dispatch ? { dispatchId: dispatch.id } : {}),
          });
        }
      } else {
        for (const task of tasks) {
          if (task.status !== "dispatched") continue;
          const dispatch = activeDispatches.find((entry) => entry.taskId === task.id);
          store.setTaskStatus(task.id, { status: "failed", reason: disposition });
          store.addProgress({
            issueId: issue.id,
            kind: "task-status",
            summary: `失败：${task.title}`,
            taskId: task.id,
            ...(dispatch ? { dispatchId: dispatch.id } : {}),
          });
        }
      }
      updated = store.setIssueState(issue.id, { status, ...fields })!;
      store.addProgress({
        issueId: issue.id,
        kind: "issue-status",
        summary: `Issue 状态：${ISSUE_STATUS_LABEL[issue.status]} → ${ISSUE_STATUS_LABEL[status]}`,
      });
    });
    const aborting = abortWorkers(activeDispatches.map((dispatch) => dispatch.workerId));
    if (options.cleanupWorktrees) {
      const cleanup = options.cleanupWorktrees;
      void Promise.allSettled(aborting)
        .then(() => cleanup(updated!))
        .catch((err: unknown) => {
          getLogger().warn("issue worktree cleanup failed", {
            issueId: updated!.id,
            error: err instanceof Error ? err.message : String(err),
          });
        })
        // The detail page can render between close and worktree removal. Ask
        // it to refetch so the now-missing workspace actions disappear.
        .finally(() => changed());
    }
    notifier.issueClosed({ issue: updated!, actor });
    options.onChatEvent?.({
      kind: "issue-closed",
      issueId: updated!.id,
      title: updated!.title,
      status: updated!.status === "canceled" ? "cancelled" : "completed",
      ...(updated!.status === "canceled" && updated!.cancelReason
        ? { note: updated!.cancelReason }
        : {}),
      type: updated!.type,
    });
    changed();
    return updated!;
  }

  function setStatus(input: {
    actor: IssueActorOrUser;
    issueId: string;
    status: IssueStatus;
    waitReason?: string;
    question?: Issue["question"];
    conclusion?: string;
    cancelReason?: string;
    confirmed?: boolean;
  }): Issue {
    const issue = assertFollower(input.issueId, input.actor);
    const status = input.status;
    if (isIssueTerminal(issue.status)) {
      const sameDone =
        status === "done" &&
        issue.status === "done" &&
        (input.conclusion ?? "").trim() === (issue.conclusion ?? "");
      const sameCanceled =
        status === "canceled" &&
        issue.status === "canceled" &&
        (input.cancelReason ?? "").trim() === (issue.cancelReason ?? "");
      if (sameDone || sameCanceled) return issue;
      throw invalidState(`issue is ${issue.status}`, "issue_closed");
    }
    if (status === "done" || status === "canceled") {
      if (typeof input.actor === "object" && input.confirmed !== true) {
        throw new IssueError(
          409,
          "user_confirmation_required",
          "manual follow sessions may close an issue only after the user explicitly confirms; pass --user-confirmed",
        );
      }
      return closeIssue(issue, status, input, input.actor);
    }
    validateIssueStatusFields({
      status,
      waitReason: input.waitReason,
      question: input.question,
      conclusion: input.conclusion,
      cancelReason: input.cancelReason,
    });
    let updated: Issue;
    store.transaction(() => {
      updated = store.setIssueState(issue.id, {
        status,
        waitReason: input.waitReason,
        question: input.question,
        conclusion: input.conclusion,
        cancelReason: input.cancelReason,
      })!;
      store.addProgress({
        issueId: issue.id,
        kind: "issue-status",
        summary: `Issue 状态：${ISSUE_STATUS_LABEL[issue.status]} → ${ISSUE_STATUS_LABEL[status]}`,
        ...(input.waitReason ? { detail: input.waitReason.trim() } : {}),
      });
    });
    changed();
    return updated!;
  }

  function answer(input: {
    actor: IssueActorOrUser;
    issueId: string;
    text: string;
  }): Issue {
    const issue = assertFollower(input.issueId, input.actor);
    if (issue.status !== "needs_you" || !issue.question) {
      throw invalidState("issue is not waiting for an answer", "not_needs_you");
    }
    const text = input.text.trim();
    if (!text) throw invalid("answer required", "answer_required");
    const question = issue.question;
    let updated: Issue;
    store.transaction(() => {
      updated = store.setIssueAnswer(issue.id, text)!;
      store.addProgress({
        issueId: issue.id,
        kind: "question-answered",
        summary: `已提交回答：${clip(text, 80)}`,
      });
    });
    notifier.issueAnswer({ issue: updated!, question, answer: text, actor: input.actor });
    changed();
    return updated!;
  }

  function complete(input: {
    actor: IssueActorOrUser;
    issueId: string;
    conclusion: string;
    confirmed?: boolean;
  }): Issue {
    return setStatus({
      actor: input.actor,
      issueId: input.issueId,
      status: "done",
      conclusion: input.conclusion,
      ...(input.confirmed !== undefined ? { confirmed: input.confirmed } : {}),
    });
  }

  function cancel(input: {
    actor: IssueActorOrUser;
    issueId: string;
    cancelReason: string;
    confirmed?: boolean;
  }): Issue {
    return setStatus({
      actor: input.actor,
      issueId: input.issueId,
      status: "canceled",
      cancelReason: input.cancelReason,
      ...(input.confirmed !== undefined ? { confirmed: input.confirmed } : {}),
    });
  }

  function reopen(input: { actor: IssueActorOrUser; issueId: string }): Issue {
    const issue = assertFollower(input.issueId, input.actor);
    let updated: Issue;
    store.transaction(() => {
      updated = store.reopenIssue(issue.id)!;
      store.addProgress({
        issueId: issue.id,
        kind: "issue-status",
        summary: "重新打开 Issue（→ 待处理）",
      });
    });
    notifier.issueChanged({ issue: updated!, actor: input.actor });
    changed();
    return updated!;
  }

  function requireFollow(): IssueFollowManager {
    if (!follow) {
      throw invalidState("follow session manager unavailable", "follow_unavailable");
    }
    return follow;
  }

  function followMode(input: {
    actor: IssueActorOrUser;
    issueId: string;
    mode: FollowMode;
    sessionId?: string;
    workdir?: string;
    worktree?: FollowWorktree;
  }): { issue: Issue; session?: SessionSummary } {
    const issue = assertFollower(input.issueId, input.actor);
    assertNotClosed(issue);
    if (input.mode !== "assistant" && input.mode !== "manual") {
      throw invalid("mode must be assistant or manual", "invalid_follow_mode");
    }
    let session: Session | undefined;
    if (input.mode === "manual") {
      session = requireFollow().ensureFollowSession(issue, {
        ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
        ...(input.workdir !== undefined ? { workdir: input.workdir } : {}),
        ...(input.worktree !== undefined ? { worktree: input.worktree } : {}),
      });
    }
    const updated = store.updateIssue(issue.id, { followMode: input.mode })!;
    if (updated.followMode !== issue.followMode || (session && session.id !== issue.followSessionId)) {
      store.addProgress({
        issueId: issue.id,
        kind: "follow-mode",
        summary:
          input.mode === "assistant"
            ? "跟进方式切换：助手跟进"
            : `跟进方式切换：人工跟进（${updated.followSessionId ?? ""}）`,
      });
      notifier.issueSnapshot({ issue: updated, snapshot: getSnapshot(issue.id) });
    }
    changed();
    if (input.mode === "manual" && session) {
      return { issue: updated, session: summarize(session) };
    }
    return { issue: updated };
  }

  function bindFollowSession(input: {
    actor: IssueActorOrUser;
    issueId: string;
    sessionId?: string;
    workdir?: string;
    worktree?: FollowWorktree;
  }): { issue: Issue; session?: SessionSummary } {
    const issue = assertFollower(input.issueId, input.actor);
    assertNotClosed(issue);
    const session = requireFollow().ensureFollowSession(issue, {
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      ...(input.workdir !== undefined ? { workdir: input.workdir } : {}),
      ...(input.worktree !== undefined ? { worktree: input.worktree } : {}),
    });
    const updated = requireIssue(issue.id);
    const bound = updated.followSessionId !== issue.followSessionId;
    if (bound) {
      store.addProgress({
        issueId: issue.id,
        kind: "follow-mode",
        summary: `绑定人工跟进会话：${session.id}`,
      });
      if (updated.followMode === "manual") {
        notifier.issueSnapshot({ issue: updated, snapshot: getSnapshot(issue.id) });
      }
    }
    changed();
    return { issue: updated, session: summarize(session) };
  }

  // ---------- task writes ----------

  function createTask(input: {
    actor: IssueActorOrUser;
    issueId: string;
    title: string;
    spec?: string;
    deps?: string[];
  }): IssueTask {
    const issue = assertFollower(input.issueId, input.actor);
    assertEditableTask(issue);
    let task: IssueTask;
    store.transaction(() => {
      task = store.createTask({
        issueId: issue.id,
        title: input.title,
        ...(input.spec !== undefined ? { spec: input.spec } : {}),
        ...(input.deps !== undefined ? { deps: input.deps } : {}),
      });
      store.addProgress({
        issueId: issue.id,
        kind: "task-created",
        summary: `《${task.title}》`,
        taskId: task.id,
      });
    });
    changed();
    return task!;
  }

  function updateTask(input: {
    actor: IssueActorOrUser;
    taskId: string;
    title?: string;
    spec?: string;
    deps?: string[];
  }): IssueTask {
    const task = requireTask(input.taskId);
    const issue = assertFollower(task.issueId, input.actor);
    assertEditableTask(issue);
    if (task.status === "dispatched") {
      if (input.spec !== undefined || input.deps !== undefined) {
        throw invalidState(
          "task spec and deps are frozen while dispatched",
          "task_frozen",
        );
      }
    }
    const updated = store.updateTask(task.id, {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.spec !== undefined ? { spec: input.spec } : {}),
      ...(input.deps !== undefined ? { deps: input.deps } : {}),
    });
    if (!updated) throw notFound("task");
    changed();
    return updated;
  }

  function deleteTask(input: { actor: IssueActorOrUser; taskId: string }): void {
    const task = requireTask(input.taskId);
    const issue = assertFollower(task.issueId, input.actor);
    assertEditableTask(issue);
    if (task.status === "dispatched") {
      throw invalidState("dispatched task must be stopped or failed first", "task_dispatched");
    }
    if (task.status === "complete") {
      throw invalidState("completed task cannot be deleted", "task_complete");
    }
    const dependent = store
      .listTasks(task.issueId)
      .find((entry) => entry.deps.includes(task.id));
    if (dependent) {
      throw invalidState(
        `task is a dependency of ${dependent.id}`,
        "task_has_dependents",
      );
    }
    store.deleteTask(task.id);
    changed();
  }

  function setTaskStatus(input: {
    actor: IssueActorOrUser;
    taskId: string;
    status: IssueTaskStatus;
    result?: string;
    files?: string[];
    reason?: string;
  }): IssueTask {
    const task = requireTask(input.taskId);
    const issue = assertFollower(task.issueId, input.actor);
    assertEditableTask(issue);
    if (input.status === "dispatched") {
      throw invalidState(
        "use work start to dispatch a task",
        "use_work_start",
      );
    }
    const wasDispatched = task.status === "dispatched";
    const dispatch = wasDispatched
      ? store.getActiveDispatchByTask(task.id)
      : undefined;
    let updated: IssueTask | undefined;
    store.transaction(() => {
      if (wasDispatched && dispatch) {
        const reason =
          input.reason?.trim() || `跟进方将 Task 标记为 ${input.status}`;
        store.updateDispatch(dispatch.id, { status: "failed", reason });
        store.addProgress({
          issueId: task.issueId,
          kind: "dispatch-finished",
          summary: `派发中止：${task.title}`,
          detail: reason,
          taskId: task.id,
          dispatchId: dispatch.id,
        });
      }
      updated = store.setTaskStatus(task.id, {
        status: input.status,
        ...(input.result !== undefined ? { result: input.result } : {}),
        ...(input.files !== undefined ? { files: input.files } : {}),
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
      });
      if (!updated) throw notFound("task");
      store.addProgress({
        issueId: task.issueId,
        kind: "task-status",
        summary: `${TASK_STATUS_LABEL[updated.status]}：${updated.title}`,
        taskId: task.id,
        ...(dispatch ? { dispatchId: dispatch.id } : {}),
      });
      if (updated.status === "complete") {
        addArtifactProgress(store, {
          issueId: updated.issueId,
          taskId: updated.id,
          files: updated.files ?? [],
        });
      }
    });
    if (wasDispatched && dispatch) abortWorkers([dispatch.workerId]);
    changed();
    return updated!;
  }

  return {
    isFollower,
    assertFollower,
    listIssues: (opts) => store.listIssues(opts),
    getIssue: requireIssue,
    getTask: requireTask,
    getIssueDetail,
    getTaskDetail,
    getSnapshot,
    listProgress: (issueId, opts) => {
      requireIssue(issueId);
      return store.listProgress(issueId, opts);
    },
    listWorkers,
    addDeliverable,
    removeDeliverable,
    createIssue,
    updateIssue,
    setStatus,
    answer,
    complete,
    cancel,
    reopen,
    followMode,
    bindFollowSession,
    createTask,
    updateTask,
    deleteTask,
    setTaskStatus,
  };
}

export type { IssueActor, Deliverable, PermissionInfo };
