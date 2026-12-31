import fs from "node:fs";
import path from "node:path";
import { DEFAULT_ACTIVE_MODEL_ID } from "@muse-work/provider";
import type { SessionRunner } from "../sessionRunner/index.js";
import type { SessionStore } from "../sessionStore.js";
import { resolveAgentForScenario } from "../agentConfig.js";
import { getLogger } from "../../utils/logger.js";
import { IssueError, conflict, invalid, invalidState, notFound } from "./errors.js";
import {
  NOOP_ISSUE_NOTIFIER,
  lastAssistantText,
  type IssueActor,
  type IssueActorOrUser,
  type IssueNotifier,
  type PermissionInfo,
  type WorkerTurnOutcome,
} from "./events.js";
import { buildWorkerPreamble } from "./prompts.js";
import type { IssueService } from "./service.js";
import type { IssueStore } from "./store.js";
import {
  createIssueWorktree,
  parseIssueWorktreeSpec,
  type IssueWorktreeSpec,
} from "./worktree.js";
import { removeWorktree } from "../gitWorktree.js";
import { addArtifactProgress } from "./artifactProgress.js";
import type {
  DispatchMessage,
  DispatchQuestion,
  Issue,
  IssueProgressNode,
  IssueTask,
  IssueWorker,
  TaskDispatch,
} from "./types.js";

export const WORKER_STALL_MS = 30 * 60 * 1000;
const STALL_SWEEP_MS = 60 * 1000;
const DEFAULT_READ_LIMIT = 50;

function clip(value: string, max: number): string {
  const chars = [...value];
  return chars.length <= max ? value : chars.slice(0, max).join("");
}

function workerWorkdirExists(worker: IssueWorker): boolean {
  try {
    return fs.statSync(worker.workdir).isDirectory();
  } catch {
    return false;
  }
}

/** Marks an active dispatch's stall reminder for a given lastActivityAt. */
type StallState = Map<string, number>;

export interface CreateIssueDispatcherOptions {
  store: IssueStore;
  service: IssueService;
  sessions: SessionStore;
  runner: Pick<
    SessionRunner,
    | "sendMessage"
    | "abortMessage"
    | "getMessages"
    | "getMessagePage"
    | "respondPermission"
  > &
    Partial<Pick<SessionRunner, "isPermissionPending">>;
  hub: { broadcastAll(event: { type: "issue:changed" }): void };
  home: string;
  notifier?: IssueNotifier;
  now?: () => number;
  newId?: () => string;
}

export interface WorkStartInput {
  actor: IssueActorOrUser;
  taskId: string;
  workerId?: string;
  workdir?: string;
  worktree?: IssueWorktreeSpec | true;
  /** Force a fresh worker even when an idle worker can be reused. */
  newWorker?: boolean;
  retryOf?: string;
}

export interface WorkDoneInput {
  dispatchId: string;
  outcome: "succeeded" | "failed";
  result?: string;
  files?: string[];
  reason?: string;
  /** Present only when a coordinator (assistant / follow session) reported it. */
  actor?: IssueActor;
}

export interface IssueDispatcher {
  workStart(input: WorkStartInput): Promise<{
    task: IssueTask;
    dispatch: TaskDispatch;
    workerReused: boolean;
  }>;
  workRetry(input: {
    actor: IssueActorOrUser;
    dispatchId: string;
    workerId?: string;
    workdir?: string;
    worktree?: IssueWorktreeSpec | true;
    newWorker?: boolean;
  }): Promise<{
    task: IssueTask;
    dispatch: TaskDispatch;
    workerReused: boolean;
  }>;
  workSend(input: {
    actor: IssueActorOrUser;
    dispatchId: string;
    text: string;
  }): Promise<{ dispatch: TaskDispatch; message: DispatchMessage }>;
  workStop(input: {
    actor: IssueActorOrUser;
    dispatchId: string;
    reason: string;
  }): Promise<{ dispatch: TaskDispatch; task: IssueTask }>;
  workDone(input: WorkDoneInput): Promise<{ task: IssueTask; dispatch: TaskDispatch }>;
  workBlock(input: {
    dispatchId: string;
    reason: string;
    actor?: IssueActor;
  }): Promise<{ task: IssueTask; dispatch: TaskDispatch }>;
  workAsk(input: {
    dispatchId: string;
    question: string;
    options?: string[];
  }): Promise<DispatchQuestion>;
  workProgress(input: { dispatchId: string; text: string }): Promise<IssueProgressNode>;
  readDispatch(
    dispatchId: string,
    opts?: { limit?: number },
  ): Promise<{ messages: unknown[]; hasMore: boolean }>;
  handleTurnSettled(
    sessionId: string,
    result: { ok: boolean; error?: string },
  ): Promise<void>;
  handlePermissionRequest(
    sessionId: string,
    request: { permissionId: string; toolName: string; description: string },
  ): void;
  listPermissions(filter?: {
    dispatchId?: string;
    issueId?: string;
  }): PermissionInfo[];
  resolvePermission(input: {
    actor: IssueActorOrUser;
    dispatchId: string;
    permissionId: string;
    behavior: "allow" | "deny";
    message?: string;
  }): Promise<{ ok: true; behavior: "allow" | "deny" }>;
  recoverActiveDispatches(): Promise<void>;
  checkStalled(nowMs?: number): Promise<void>;
  start(): void;
  stop(): void;
}

export function createIssueDispatcher(
  options: CreateIssueDispatcherOptions,
): IssueDispatcher {
  const { store, service, sessions, runner, hub, home } = options;
  const notifier = options.notifier ?? NOOP_ISSUE_NOTIFIER;
  const now = options.now ?? (() => Date.now());
  const permissions = new Map<string, PermissionInfo>();
  const stallState: StallState = new Map();
  let stallTimer: ReturnType<typeof setInterval> | undefined;
  let started = false;

  function broadcast(): void {
    hub.broadcastAll({ type: "issue:changed" });
  }

  function requireDispatch(dispatchId: string): TaskDispatch {
    const dispatch = store.getDispatch(dispatchId);
    if (!dispatch) throw notFound("dispatch");
    return dispatch;
  }

  function requireTask(taskId: string): IssueTask {
    const task = store.getTask(taskId);
    if (!task) throw notFound("task");
    return task;
  }

  function findIdleWorker(
    issueId: string,
    workdir?: string,
  ): IssueWorker | undefined {
    const idle = store
      .listWorkers(issueId)
      .filter(
        (entry) =>
          workerWorkdirExists(entry) &&
          !store.getActiveDispatchByWorker(entry.id),
      );
    if (!workdir) return idle[0];
    const target = path.resolve(workdir);
    return (
      idle.find((entry) => path.resolve(entry.workdir) === target) ?? idle[0]
    );
  }

  function issueForDispatch(dispatch: TaskDispatch): Issue {
    const task = requireTask(dispatch.taskId);
    const issue = store.getIssue(task.issueId);
    if (!issue) throw notFound("issue");
    return issue;
  }

  function assertActive(dispatch: TaskDispatch): void {
    if (dispatch.status !== "pending" && dispatch.status !== "dispatched") {
      throw invalidState(
        `dispatch is ${dispatch.status}`,
        "dispatch_inactive",
      );
    }
  }

  function permissionKey(sessionId: string, permissionId: string): string {
    return `${sessionId}\u0000${permissionId}`;
  }

  function clearPermissionStateForDispatch(dispatchId: string): void {
    for (const [key, info] of permissions) {
      if (info.dispatchId === dispatchId) permissions.delete(key);
    }
    stallState.delete(dispatchId);
  }

  // ---------- worker sessions ----------

  async function createWorkerForIssue(
    issue: Issue,
    workdirInput: string,
    worktreeInput: unknown,
  ): Promise<IssueWorker> {
    const sourceWorkdir = workdirInput.trim();
    if (!sourceWorkdir) throw invalid("workdir required", "workdir_required");
    if (!fs.existsSync(sourceWorkdir) || !fs.statSync(sourceWorkdir).isDirectory()) {
      throw invalid(`workdir not found: ${sourceWorkdir}`, "workdir_not_found");
    }
    const agent = resolveAgentForScenario("issue-exec", home);
    const model = agent.model ?? DEFAULT_ACTIVE_MODEL_ID;
    if (!model) throw invalid("no active model selected", "no_model");
    const spec = parseIssueWorktreeSpec(worktreeInput);
    let workdir = sourceWorkdir;
    let worktree: IssueWorker["worktree"];
    let createdWorktree: Awaited<ReturnType<typeof createIssueWorktree>> | undefined;
    if (spec) {
      createdWorktree = await createIssueWorktree({
        home,
        workdir: sourceWorkdir,
        spec,
      });
      workdir = createdWorktree.path;
      worktree = createdWorktree.worktree;
    }
    let sessionId: string | undefined;
    try {
      const session = sessions.create({
        workdir,
        model,
        permissionMode: "bypassPermissions",
        title: `工作会话 · ${issue.title}`,
        agentName: agent.key,
        fastModel: agent.fastModel,
        ...(worktree
          ? {
              worktreeName: worktree.name,
              worktreeBranch: worktree.branch,
              baseBranch: worktree.baseBranch,
              worktreeRepoRoot: worktree.repoRoot,
            }
          : {}),
      });
      sessionId = session.id;
      return store.createWorker({
        sessionId: session.id,
        issueId: issue.id,
        workdir,
        ...(worktree ? { worktree } : {}),
      });
    } catch (err) {
      if (sessionId) sessions.delete(sessionId);
      if (createdWorktree?.isNew) {
        await removeWorktree({
          path: createdWorktree.path,
          branch: createdWorktree.worktree.branch,
          repoRoot: createdWorktree.worktree.repoRoot,
        }).catch((cleanupErr: unknown) => {
          getLogger().warn("issue worker worktree rollback failed", {
            issueId: issue.id,
            error: cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr),
          });
        });
      }
      throw err;
    }
  }

  async function abortWorker(sessionId: string): Promise<void> {
    try {
      await runner.abortMessage(sessionId);
    } catch (err: unknown) {
      getLogger().warn("worker abort failed", {
        sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // ---------- work start / retry ----------

  async function workStart(
    input: WorkStartInput,
  ): Promise<{
    task: IssueTask;
    dispatch: TaskDispatch;
    workerReused: boolean;
  }> {
    const task = requireTask(input.taskId);
    const issue = service.assertFollower(task.issueId, input.actor);
    if (issue.status !== "pending" && issue.status !== "working") {
      throw invalidState(
        `issue must be pending or working before dispatch (is ${issue.status})`,
        "issue_not_startable",
      );
    }
    if (
      task.status !== "ready" &&
      task.status !== "failed" &&
      task.status !== "blocked"
    ) {
      throw invalidState(
        `task must be ready, failed or blocked before dispatch (is ${task.status})`,
        "task_not_startable",
      );
    }
    const tasks = store.listTasks(task.issueId);
    const incompleteDep = task.deps.find((dep) => {
      const found = tasks.find((entry) => entry.id === dep);
      return !found || found.status !== "complete";
    });
    if (incompleteDep) {
      throw invalidState(
        `dependency ${incompleteDep} is not complete`,
        "dependency_blocked",
      );
    }

    let retryWorkerId: string | undefined;
    if (input.retryOf) {
      const previous = store.getDispatch(input.retryOf);
      if (!previous) throw notFound("dispatch");
      if (previous.taskId !== task.id) {
        throw invalid("retryOf belongs to another task", "invalid_retry");
      }
      if (previous.status !== "failed") {
        throw invalidState(
          "only a failed dispatch can be retried",
          "dispatch_not_failed",
        );
      }
      retryWorkerId = previous.workerId;
    }

    if (
      input.workerId !== undefined &&
      (input.workdir !== undefined ||
        input.worktree !== undefined ||
        input.newWorker === true)
    ) {
      throw invalid(
        "--worker cannot be combined with --workdir, --worktree or --new-worker (a reused worker keeps its own workdir)",
        "worker_workdir_conflict",
      );
    }
    if (input.newWorker === true && input.workdir === undefined) {
      throw invalid(
        "--new-worker requires --workdir (a new worker needs a starting directory)",
        "workdir_required",
      );
    }
    if (input.worktree !== undefined && input.workdir === undefined) {
      throw invalid(
        "--worktree requires --workdir (a new worker must start from a repository)",
        "workdir_required",
      );
    }

    let worker: IssueWorker;
    let workerReused = false;
    if (input.workerId !== undefined) {
      const found = store.getWorker(input.workerId);
      if (!found) throw notFound("worker");
      if (found.issueId !== issue.id) {
        throw invalid("worker belongs to another issue", "worker_issue_mismatch");
      }
      if (store.getActiveDispatchByWorker(found.id)) {
        throw conflict(`worker ${found.id} is busy`, "worker_busy");
      }
      if (!workerWorkdirExists(found)) {
        throw invalid(
          "worker workdir no longer exists (its worktree may have been removed); pass --workdir to create a new worker",
          "worker_workdir_missing",
        );
      }
      worker = found;
      workerReused = true;
    } else if (input.newWorker === true || input.worktree !== undefined) {
      if (input.workdir === undefined) {
        throw invalid(
          "a new worker requires --workdir",
          "workdir_required",
        );
      }
      worker = await createWorkerForIssue(issue, input.workdir, input.worktree);
    } else if (retryWorkerId !== undefined) {
      const found = store.getWorker(retryWorkerId);
      if (!found) throw notFound("worker");
      if (store.getActiveDispatchByWorker(found.id)) {
        throw conflict(`worker ${found.id} is busy`, "worker_busy");
      }
      if (workerWorkdirExists(found)) {
        worker = found;
        workerReused = true;
      } else {
        const idle = findIdleWorker(issue.id, input.workdir);
        if (idle) {
          worker = idle;
          workerReused = true;
        } else if (input.workdir !== undefined) {
          worker = await createWorkerForIssue(issue, input.workdir, undefined);
        } else {
          throw invalid(
            "previous worker workdir no longer exists; pass --workdir to create a new worker",
            "workdir_required",
          );
        }
      }
    } else {
      const idle = findIdleWorker(issue.id, input.workdir);
      if (idle) {
        worker = idle;
        workerReused = true;
      } else if (input.workdir !== undefined) {
        worker = await createWorkerForIssue(issue, input.workdir, undefined);
      } else {
        throw invalid(
          "new worker requires --workdir",
          "workdir_required",
        );
      }
    }

    const preStatus = task.status;
    const dispatch = store.createDispatch({
      taskId: task.id,
      workerId: worker.id,
      specSnapshot: task.spec,
    });

    if (!sessions.get(worker.id)) {
      store.updateDispatch(dispatch.id, {
        status: "failed",
        reason: "worker_lost",
      });
      throw new IssueError(
        409,
        "worker_unavailable",
        `worker session ${worker.id} is not available`,
      );
    }

    try {
      await runner.sendMessage(
        worker.id,
        buildWorkerPreamble({ issue, task, dispatch, workerId: worker.id }),
        undefined,
        "system-inject",
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      try {
        store.updateDispatch(dispatch.id, {
          status: "failed",
          reason: message,
        });
      } catch {
        /* best effort rollback */
      }
      throw new IssueError(502, "dispatch_send_failed", message);
    }

    // State may have changed while the message was in flight.
    const latestIssue = store.getIssue(issue.id);
    const latestTask = store.getTask(task.id);
    if (
      !latestIssue ||
      !latestTask ||
      latestIssue.status === "done" ||
      latestIssue.status === "canceled" ||
      latestTask.status !== preStatus
    ) {
      store.updateDispatch(dispatch.id, {
        status: "failed",
        reason: "state_changed",
      });
      throw invalidState(
        "issue or task changed while dispatching",
        "dispatch_conflict",
      );
    }

    store.transaction(() => {
      store.updateDispatch(dispatch.id, {
        status: "dispatched",
        dispatchedAt: now(),
        lastActivityAt: now(),
      });
      store.setTaskStatus(task.id, { status: "dispatched" });
      if (latestIssue.status === "pending") {
        store.setIssueState(issue.id, { status: "working" });
      }
      store.addProgress({
        issueId: issue.id,
        kind: "dispatch-started",
        summary: `开始执行：${task.title}`,
        detail: `dispatch ${dispatch.id} · worker ${worker.id}`,
        taskId: task.id,
        dispatchId: dispatch.id,
      });
    });
    broadcast();
    return {
      task: store.getTask(task.id)!,
      dispatch: store.getDispatch(dispatch.id)!,
      workerReused,
    };
  }

  async function workRetry(input: {
    actor: IssueActorOrUser;
    dispatchId: string;
    workerId?: string;
    workdir?: string;
    worktree?: IssueWorktreeSpec | true;
    newWorker?: boolean;
  }): Promise<{
    task: IssueTask;
    dispatch: TaskDispatch;
    workerReused: boolean;
  }> {
    const previous = requireDispatch(input.dispatchId);
    if (previous.status !== "failed") {
      throw invalidState(
        "only a failed dispatch can be retried",
        "dispatch_not_failed",
      );
    }
    return workStart({
      actor: input.actor,
      taskId: previous.taskId,
      retryOf: previous.id,
      ...(input.workerId !== undefined ? { workerId: input.workerId } : {}),
      ...(input.workdir !== undefined ? { workdir: input.workdir } : {}),
      ...(input.worktree !== undefined ? { worktree: input.worktree } : {}),
      ...(input.newWorker === true ? { newWorker: true } : {}),
    });
  }

  // ---------- send / stop ----------

  async function workSend(input: {
    actor: IssueActorOrUser;
    dispatchId: string;
    text: string;
  }): Promise<{ dispatch: TaskDispatch; message: DispatchMessage }> {
    const dispatch = requireDispatch(input.dispatchId);
    const issue = issueForDispatch(dispatch);
    service.assertFollower(issue, input.actor);
    if (dispatch.status !== "pending" && dispatch.status !== "dispatched") {
      throw invalidState(`dispatch is ${dispatch.status}`, "dispatch_inactive");
    }
    const text = input.text.trim();
    if (!text) throw invalid("text required", "text_required");
    if (!sessions.get(dispatch.workerId)) {
      throw new IssueError(
        409,
        "worker_unavailable",
        `worker session ${dispatch.workerId} is not available`,
      );
    }
    try {
      await runner.sendMessage(
        dispatch.workerId,
        text,
        undefined,
        "system-inject",
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      throw new IssueError(502, "dispatch_send_failed", message);
    }
    const task = requireTask(dispatch.taskId);
    let message: DispatchMessage;
    store.transaction(() => {
      message = store.addMessage({ dispatchId: dispatch.id, text });
      store.touchDispatch(dispatch.id, now());
      store.addProgress({
        issueId: issue.id,
        kind: "dispatch-message",
        summary: `补充给工作会话：${clip(text, 80)}`,
        taskId: task.id,
        dispatchId: dispatch.id,
      });
      const pendingQuestion = store.latestPendingQuestion(dispatch.id);
      if (pendingQuestion) {
        store.answerQuestion(pendingQuestion.id, text);
        store.addProgress({
          issueId: issue.id,
          kind: "question-answered",
          summary: `已回答工作会话提问：${clip(text, 80)}`,
          taskId: task.id,
          dispatchId: dispatch.id,
        });
      }
    });
    broadcast();
    return {
      dispatch: store.getDispatch(dispatch.id)!,
      message: message!,
    };
  }

  async function workStop(input: {
    actor: IssueActorOrUser;
    dispatchId: string;
    reason: string;
  }): Promise<{ dispatch: TaskDispatch; task: IssueTask }> {
    const dispatch = requireDispatch(input.dispatchId);
    const issue = issueForDispatch(dispatch);
    service.assertFollower(issue, input.actor);
    assertActive(dispatch);
    const reason = input.reason.trim();
    if (!reason) throw invalid("reason required", "reason_required");
    const task = requireTask(dispatch.taskId);
    store.transaction(() => {
      store.updateDispatch(dispatch.id, { status: "failed", reason });
      store.setTaskStatus(task.id, { status: "failed", reason });
      store.addProgress({
        issueId: issue.id,
        kind: "task-status",
        summary: `已停止：${task.title}`,
        taskId: task.id,
        dispatchId: dispatch.id,
      });
      store.addProgress({
        issueId: issue.id,
        kind: "dispatch-finished",
        summary: `派发中止：${task.title}`,
        detail: reason,
        taskId: task.id,
        dispatchId: dispatch.id,
      });
    });
    clearPermissionStateForDispatch(dispatch.id);
    await abortWorker(dispatch.workerId);
    broadcast();
    return {
      dispatch: store.getDispatch(dispatch.id)!,
      task: store.getTask(task.id)!,
    };
  }

  // ---------- worker reports ----------

  function actorAllowedForReport(
    issue: Issue,
    dispatch: TaskDispatch,
    actor: IssueActor | undefined,
  ): void {
    if (actor === undefined) return;
    const isWorker =
      typeof actor === "object" && actor.sessionId === dispatch.workerId;
    if (isWorker) return;
    if (!service.isFollower(issue, actor)) {
      throw new IssueError(
        409,
        "not_follower",
        "only the worker or the current follower may report this dispatch",
      );
    }
  }

  async function workDone(
    input: WorkDoneInput,
  ): Promise<{ task: IssueTask; dispatch: TaskDispatch }> {
    const dispatch = requireDispatch(input.dispatchId);
    const task = requireTask(dispatch.taskId);
    const issue = store.getIssue(task.issueId);
    if (!issue) throw notFound("issue");
    actorAllowedForReport(issue, dispatch, input.actor);

    if (input.outcome !== "succeeded" && input.outcome !== "failed") {
      throw invalid("outcome must be succeeded or failed", "invalid_outcome");
    }

    if (dispatch.status === "completed") {
      if (
        input.outcome === "succeeded" &&
        (input.result ?? "").trim() === (dispatch.result ?? "")
      ) {
        return { task, dispatch };
      }
      throw invalidState(
        "dispatch already completed with a different result",
        "dispatch_result_conflict",
      );
    }
    if (dispatch.status === "failed") {
      const sameFailed =
        input.outcome === "failed" &&
        (input.reason ?? "").trim().length > 0 &&
        task.status === "failed" &&
        task.reason === (input.reason ?? "").trim() &&
        dispatch.reason === (input.reason ?? "").trim();
      if (sameFailed) return { task, dispatch };
      throw invalidState(
        dispatch.status === "failed" ? "dispatch already failed" : "dispatch inactive",
        "dispatch_inactive",
      );
    }
    if (dispatch.status !== "dispatched") {
      throw invalidState(`dispatch is ${dispatch.status}`, "dispatch_inactive");
    }

    let updatedTask: IssueTask;
    let updatedDispatch: TaskDispatch;
    if (input.outcome === "succeeded") {
      const result = (input.result ?? "").trim();
      if (!result) throw invalid("succeeded requires result", "result_required");
      const files = input.files === undefined ? undefined : input.files;
      store.transaction(() => {
        updatedDispatch = store.updateDispatch(dispatch.id, {
          status: "completed",
          result,
        })!;
        updatedTask = store.setTaskStatus(task.id, {
          status: "complete",
          result,
          ...(files !== undefined ? { files } : {}),
        })!;
        store.addProgress({
          issueId: issue.id,
          kind: "task-status",
          summary: `完成：${task.title}`,
          taskId: task.id,
          dispatchId: dispatch.id,
        });
        store.addProgress({
          issueId: issue.id,
          kind: "dispatch-finished",
          summary: `执行完成：${task.title}`,
          taskId: task.id,
          dispatchId: dispatch.id,
        });
        addArtifactProgress(store, {
          issueId: issue.id,
          taskId: updatedTask.id,
          dispatchId: dispatch.id,
          files: updatedTask.files ?? [],
        });
      });
      clearPermissionStateForDispatch(dispatch.id);
      notifier.workerTurn({
        issueId: issue.id,
        taskId: task.id,
        dispatchId: dispatch.id,
        outcome: "succeeded",
        result,
        ...(updatedTask!.files ? { files: updatedTask!.files } : {}),
        summary: clip(result, 500),
      });
    } else {
      const reason = (input.reason ?? "").trim();
      if (!reason) throw invalid("failed requires reason", "reason_required");
      store.transaction(() => {
        updatedDispatch = store.updateDispatch(dispatch.id, {
          status: "failed",
          reason,
        })!;
        updatedTask = store.setTaskStatus(task.id, { status: "failed", reason })!;
        store.addProgress({
          issueId: issue.id,
          kind: "task-status",
          summary: `失败：${task.title}`,
          taskId: task.id,
          dispatchId: dispatch.id,
        });
        store.addProgress({
          issueId: issue.id,
          kind: "dispatch-finished",
          summary: `执行失败：${task.title}`,
          taskId: task.id,
          dispatchId: dispatch.id,
        });
      });
      clearPermissionStateForDispatch(dispatch.id);
      notifier.workerTurn({
        issueId: issue.id,
        taskId: task.id,
        dispatchId: dispatch.id,
        outcome: "failed",
        reason,
        summary: clip(reason, 500),
      });
    }
    broadcast();
    return { task: updatedTask!, dispatch: updatedDispatch! };
  }

  async function workBlock(input: {
    dispatchId: string;
    reason: string;
    actor?: IssueActor;
  }): Promise<{ task: IssueTask; dispatch: TaskDispatch }> {
    const dispatch = requireDispatch(input.dispatchId);
    const task = requireTask(dispatch.taskId);
    const issue = store.getIssue(task.issueId);
    if (!issue) throw notFound("issue");
    actorAllowedForReport(issue, dispatch, input.actor);
    const reason = input.reason.trim();
    if (!reason) throw invalid("reason required", "reason_required");
    if (dispatch.status === "failed") {
      if (task.status === "blocked" && task.reason === reason) {
        return { task, dispatch };
      }
      throw invalidState("dispatch already failed", "dispatch_result_conflict");
    }
    if (dispatch.status === "completed") {
      throw invalidState("dispatch already completed", "dispatch_result_conflict");
    }
    if (dispatch.status !== "dispatched") {
      throw invalidState(`dispatch is ${dispatch.status}`, "dispatch_inactive");
    }
    let updatedTask: IssueTask;
    let updatedDispatch: TaskDispatch;
    store.transaction(() => {
      updatedDispatch = store.updateDispatch(dispatch.id, {
        status: "failed",
        reason,
      })!;
      updatedTask = store.setTaskStatus(task.id, { status: "blocked", reason })!;
      store.addProgress({
        issueId: issue.id,
        kind: "task-status",
        summary: `阻塞：${task.title}`,
        taskId: task.id,
        dispatchId: dispatch.id,
      });
      store.addProgress({
        issueId: issue.id,
        kind: "dispatch-finished",
        summary: `执行阻塞：${task.title}`,
        taskId: task.id,
        dispatchId: dispatch.id,
      });
    });
    clearPermissionStateForDispatch(dispatch.id);
    notifier.workerTurn({
      issueId: issue.id,
      taskId: task.id,
      dispatchId: dispatch.id,
      outcome: "blocked",
      reason,
      summary: clip(reason, 500),
    });
    broadcast();
    return { task: updatedTask!, dispatch: updatedDispatch! };
  }

  async function workAsk(input: {
    dispatchId: string;
    question: string;
    options?: string[];
  }): Promise<DispatchQuestion> {
    const dispatch = requireDispatch(input.dispatchId);
    if (dispatch.status !== "dispatched" && dispatch.status !== "pending") {
      throw invalidState(`dispatch is ${dispatch.status}`, "dispatch_inactive");
    }
    const task = requireTask(dispatch.taskId);
    const issue = store.getIssue(task.issueId);
    if (!issue) throw notFound("issue");
    const questionText = input.question.trim();
    if (!questionText) throw invalid("question required", "question_required");
    let question: DispatchQuestion;
    store.transaction(() => {
      question = store.addQuestion({
        dispatchId: dispatch.id,
        text: questionText,
        ...(input.options !== undefined ? { options: input.options } : {}),
      });
      store.touchDispatch(dispatch.id, now());
      store.addProgress({
        issueId: issue.id,
        kind: "question-asked",
        summary: `工作会话提问：${clip(questionText, 80)}`,
        ...(question.options?.length
          ? { detail: `选项：${question.options.join(" | ")}` }
          : {}),
        taskId: task.id,
        dispatchId: dispatch.id,
      });
    });
    notifier.workerQuestion({ issueId: issue.id, taskId: task.id, question: question! });
    broadcast();
    return question!;
  }

  async function workProgress(input: {
    dispatchId: string;
    text: string;
  }): Promise<IssueProgressNode> {
    const dispatch = requireDispatch(input.dispatchId);
    if (dispatch.status !== "dispatched" && dispatch.status !== "pending") {
      throw invalidState(`dispatch is ${dispatch.status}`, "dispatch_inactive");
    }
    const task = requireTask(dispatch.taskId);
    const issue = store.getIssue(task.issueId);
    if (!issue) throw notFound("issue");
    const text = input.text.trim();
    if (!text) throw invalid("text required", "text_required");
    let node: IssueProgressNode;
    store.transaction(() => {
      node = store.addProgress({
        issueId: issue.id,
        kind: "worker-progress",
        summary: text,
        taskId: task.id,
        dispatchId: dispatch.id,
      });
      store.touchDispatch(dispatch.id, now());
    });
    broadcast();
    return node!;
  }

  async function readDispatch(
    dispatchId: string,
    opts: { limit?: number } = {},
  ): Promise<{ messages: unknown[]; hasMore: boolean }> {
    const dispatch = requireDispatch(dispatchId);
    if (!sessions.get(dispatch.workerId)) {
      throw new IssueError(
        409,
        "worker_unavailable",
        `worker session ${dispatch.workerId} is not available`,
      );
    }
    const limit =
      opts.limit !== undefined && Number.isFinite(opts.limit)
        ? Math.min(200, Math.max(1, Math.floor(opts.limit)))
        : DEFAULT_READ_LIMIT;
    const page = await runner.getMessagePage(dispatch.workerId, { limit });
    return { messages: page.messages, hasMore: page.hasMore };
  }

  // ---------- turn settlement ----------

  async function handleTurnSettled(
    sessionId: string,
    result: { ok: boolean; error?: string },
  ): Promise<void> {
    const dispatch = store.getActiveDispatchByWorker(sessionId);
    if (!dispatch || dispatch.status !== "dispatched") return;
    store.touchDispatch(dispatch.id, now());
    const pendingQuestions = store.countPendingQuestions(dispatch.id);
    const pendingPermissions = listPermissions({ dispatchId: dispatch.id }).length;
    if (pendingQuestions > 0 || pendingPermissions > 0) {
      broadcast();
      return;
    }
    const task = store.getTask(dispatch.taskId);
    if (!task) return;
    let summary: string | undefined;
    if (result.ok) {
      try {
        const messages = await runner.getMessages(sessionId);
        const text = lastAssistantText(messages, 2000);
        summary = text || undefined;
      } catch {
        summary = undefined;
      }
    } else {
      summary = result.error ?? "worker turn error";
    }
    const latest = store.getDispatch(dispatch.id);
    if (!latest || latest.status !== "dispatched") return;
    const outcome: WorkerTurnOutcome = result.ok ? "idle" : "error";
    notifier.workerTurn({
      issueId: task.issueId,
      taskId: task.id,
      dispatchId: dispatch.id,
      outcome,
      ...(result.ok
        ? summary
          ? { summary }
          : {}
        : { reason: result.error ?? "worker_turn_error", summary }),
    });
    broadcast();
  }

  // ---------- permissions ----------

  function handlePermissionRequest(
    sessionId: string,
    request: { permissionId: string; toolName: string; description: string },
  ): void {
    const dispatch = store.getActiveDispatchByWorker(sessionId);
    if (!dispatch) return;
    const task = store.getTask(dispatch.taskId);
    if (!task) return;
    const issue = store.getIssue(task.issueId);
    if (!issue) return;
    const info: PermissionInfo = {
      permissionId: request.permissionId,
      dispatchId: dispatch.id,
      issueId: issue.id,
      taskId: task.id,
      sessionId,
      toolName: request.toolName,
      description: request.description,
      createdAt: now(),
    };
    permissions.set(permissionKey(sessionId, request.permissionId), info);
    store.touchDispatch(dispatch.id, now());
    notifier.permission({ issue, info });
    broadcast();
  }

  function listPermissions(filter: {
    dispatchId?: string;
    issueId?: string;
  } = {}): PermissionInfo[] {
    const out: PermissionInfo[] = [];
    for (const [key, info] of permissions) {
      const dispatch = store.getDispatch(info.dispatchId);
      if (
        !dispatch ||
        (dispatch.status !== "pending" && dispatch.status !== "dispatched")
      ) {
        permissions.delete(key);
        continue;
      }
      if (
        typeof runner.isPermissionPending === "function" &&
        !runner.isPermissionPending(info.sessionId, info.permissionId)
      ) {
        permissions.delete(key);
        continue;
      }
      if (filter.dispatchId && info.dispatchId !== filter.dispatchId) continue;
      if (filter.issueId && info.issueId !== filter.issueId) continue;
      out.push(info);
    }
    return out.sort((a, b) => a.createdAt - b.createdAt);
  }

  async function resolvePermission(input: {
    actor: IssueActorOrUser;
    dispatchId: string;
    permissionId: string;
    behavior: "allow" | "deny";
    message?: string;
  }): Promise<{ ok: true; behavior: "allow" | "deny" }> {
    const dispatch = requireDispatch(input.dispatchId);
    const issue = issueForDispatch(dispatch);
    service.assertFollower(issue, input.actor);
    if (input.behavior !== "allow" && input.behavior !== "deny") {
      throw invalid("behavior must be allow or deny", "invalid_behavior");
    }
    const info = permissions.get(
      permissionKey(dispatch.workerId, input.permissionId),
    );
    if (info && info.dispatchId !== dispatch.id) {
      throw invalid(
        "permission does not belong to this dispatch",
        "permission_dispatch_mismatch",
      );
    }
    if (
      typeof runner.isPermissionPending === "function" &&
      !runner.isPermissionPending(dispatch.workerId, input.permissionId)
    ) {
      throw invalidState("permission is no longer pending", "permission_inactive");
    }
    await runner.respondPermission(dispatch.workerId, input.permissionId, {
      behavior: input.behavior,
      ...(input.message
        ? { message: input.message }
        : input.behavior === "deny"
          ? { message: "Denied" }
          : {}),
    });
    permissions.delete(permissionKey(dispatch.workerId, input.permissionId));
    store.touchDispatch(dispatch.id, now());
    broadcast();
    return { ok: true, behavior: input.behavior };
  }

  // ---------- startup / stall ----------

  async function recoverActiveDispatches(): Promise<void> {
    let changed = false;
    for (const dispatch of store.listDispatches({ active: true })) {
      const task = store.getTask(dispatch.taskId);
      if (!task) continue;
      const issue = store.getIssue(task.issueId);
      if (!issue) continue;
      if (dispatch.status === "pending") {
        store.transaction(() => {
          store.updateDispatch(dispatch.id, {
            status: "failed",
            reason: "dispatch_interrupted",
          });
          if (task.status === "dispatched") {
            store.setTaskStatus(task.id, { status: "ready" });
          }
          store.addProgress({
            issueId: issue.id,
            kind: "dispatch-finished",
            summary: `派发中断：${task.title}`,
            detail: "dispatch_interrupted",
            taskId: task.id,
            dispatchId: dispatch.id,
          });
        });
        clearPermissionStateForDispatch(dispatch.id);
        notifier.workerTurn({
          issueId: issue.id,
          taskId: task.id,
          dispatchId: dispatch.id,
          outcome: "error",
          reason: "dispatch_interrupted",
          summary: "启动扫描发现未发出的派发；Task 保持派发前状态，可重新 work start。",
        });
        changed = true;
        continue;
      }
      if (sessions.get(dispatch.workerId)) continue; // still recoverable → keep
      store.transaction(() => {
        store.updateDispatch(dispatch.id, {
          status: "failed",
          reason: "worker_lost",
        });
        if (task.status === "dispatched") {
          store.setTaskStatus(task.id, { status: "ready" });
        }
        store.addProgress({
          issueId: issue.id,
          kind: "dispatch-finished",
          summary: `worker 丢失：${task.title}`,
          detail: "worker_lost",
          taskId: task.id,
          dispatchId: dispatch.id,
        });
      });
      clearPermissionStateForDispatch(dispatch.id);
      notifier.workerTurn({
        issueId: issue.id,
        taskId: task.id,
        dispatchId: dispatch.id,
        outcome: "error",
        reason: "worker_lost",
        summary: "worker 会话不可用，Task 已回到 ready。",
      });
      changed = true;
    }
    if (changed) broadcast();
  }

  async function checkStalled(nowMs: number = now()): Promise<void> {
    const active = store.listDispatches({ active: true });
    const activeIds = new Set(active.map((dispatch) => dispatch.id));
    for (const id of [...stallState.keys()]) {
      if (!activeIds.has(id)) stallState.delete(id);
    }
    for (const dispatch of active) {
      if (dispatch.status !== "dispatched") continue;
      if (stallState.get(dispatch.id) === dispatch.lastActivityAt) continue;
      if (nowMs - dispatch.lastActivityAt < WORKER_STALL_MS) continue;
      const task = store.getTask(dispatch.taskId);
      if (!task) continue;
      const issue = store.getIssue(task.issueId);
      if (!issue) continue;
      stallState.set(dispatch.id, dispatch.lastActivityAt);
      notifier.workerStalled({
        issueId: issue.id,
        taskId: task.id,
        dispatchId: dispatch.id,
        lastActivityAt: dispatch.lastActivityAt,
      });
    }
  }

  function start(): void {
    if (started) return;
    started = true;
    void recoverActiveDispatches().catch((err: unknown) => {
      getLogger().warn("issue startup scan failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    });
    stallTimer = setInterval(() => {
      void checkStalled().catch((err: unknown) => {
        getLogger().warn("issue stall scan failed", {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }, STALL_SWEEP_MS);
    stallTimer.unref?.();
  }

  function stop(): void {
    started = false;
    if (stallTimer) clearInterval(stallTimer);
    stallTimer = undefined;
  }

  return {
    workStart,
    workRetry,
    workSend,
    workStop,
    workDone,
    workBlock,
    workAsk,
    workProgress,
    readDispatch,
    handleTurnSettled,
    handlePermissionRequest,
    listPermissions,
    resolvePermission,
    recoverActiveDispatches,
    checkStalled,
    start,
    stop,
  };
}
