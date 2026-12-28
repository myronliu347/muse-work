import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getMuseHomeDir } from "@muse-work/provider";
import { IssueError, conflict, invalid, invalidState, notFound } from "./errors.js";
import { createIssueSchema } from "./schema.js";
import {
  normalizeIssueType,
  type DispatchMessage,
  type DispatchQuestion,
  type DispatchStatus,
  type FollowMode,
  type Issue,
  type IssueProgressKind,
  type IssueProgressNode,
  type IssueQuestion,
  type IssueStatus,
  type IssueStoreEvent,
  type IssueTask,
  type IssueTaskStatus,
  type IssueType,
  type IssueWorker,
  type TaskDispatch,
} from "./types.js";

export function issueDbPath(home: string = os.homedir()): string {
  return path.join(getMuseHomeDir(home), "db", "issues.sqlite");
}

export interface IssueMetadataPatch {
  title?: string;
  description?: string;
  type?: IssueType;
  followMode?: FollowMode;
  /** `null` clears the binding. */
  followSessionId?: string | null;
}

export interface IssueStateInput {
  status: IssueStatus;
  waitReason?: string;
  question?: IssueQuestion;
  answer?: string;
  conclusion?: string;
  cancelReason?: string;
}

export interface CreateTaskInput {
  issueId: string;
  title: string;
  spec?: string;
  deps?: string[];
}

export interface TaskPatch {
  title?: string;
  spec?: string;
  deps?: string[];
}

export interface TaskStatusInput {
  status: IssueTaskStatus;
  result?: string;
  files?: string[];
  reason?: string;
}

export interface DispatchPatch {
  status?: DispatchStatus;
  dispatchedAt?: number;
  endedAt?: number;
  lastActivityAt?: number;
  result?: string;
  reason?: string;
}

export interface DispatchFilter {
  issueId?: string;
  taskId?: string;
  workerId?: string;
  active?: boolean;
}

export interface ProgressPageOptions {
  limit?: number;
  before?: string;
}

export interface ProgressPage {
  nodes: IssueProgressNode[];
  hasMore: boolean;
}

export interface AddProgressInput {
  issueId: string;
  kind: IssueProgressKind;
  summary: string;
  detail?: string;
  taskId?: string;
  dispatchId?: string;
}

export interface Deliverable {
  path: string;
  /** Task provenance; absent for a manual-follow deliverable. */
  taskId?: string;
  taskTitle?: string;
  completedAt: number;
  /** Set when the file was registered directly on the Issue (not via a Task). */
  source?: "manual";
  note?: string;
}

export interface IssueStore {
  readonly dbPath: string;
  close(): void;

  createIssue(input: {
    title: string;
    description?: string;
    type?: IssueType;
  }): Issue;
  getIssue(id: string): Issue | undefined;
  listIssues(opts?: {
    status?: IssueStatus | IssueStatus[];
    all?: boolean;
  }): Issue[];
  listActiveIssues(): Issue[];
  listClosedIssues(): Issue[];
  updateIssue(id: string, patch: IssueMetadataPatch): Issue | undefined;
  setIssueState(id: string, input: IssueStateInput): Issue | undefined;
  setIssueAnswer(id: string, answer: string): Issue | undefined;
  reopenIssue(id: string): Issue | undefined;
  touchIssue(id: string, at?: number): void;

  createTask(input: CreateTaskInput): IssueTask;
  getTask(id: string): IssueTask | undefined;
  listTasks(issueId: string): IssueTask[];
  updateTask(id: string, patch: TaskPatch): IssueTask | undefined;
  setTaskStatus(id: string, input: TaskStatusInput): IssueTask | undefined;
  deleteTask(id: string): boolean;

  createWorker(input: {
    sessionId: string;
    issueId: string;
    workdir: string;
    worktree?: IssueWorker["worktree"];
  }): IssueWorker;
  getWorker(sessionId: string): IssueWorker | undefined;
  listWorkers(issueId: string): IssueWorker[];
  listAllWorkers(): IssueWorker[];
  listWorkerSessionIds(): string[];
  getIssueByWorkerSession(sessionId: string): Issue | undefined;
  getIssueByFollowSession(sessionId: string): Issue | undefined;
  listFollowSessionIds(): string[];

  createDispatch(input: {
    taskId: string;
    workerId: string;
    specSnapshot: string;
  }): TaskDispatch;
  getDispatch(id: string): TaskDispatch | undefined;
  listDispatches(filter?: DispatchFilter): TaskDispatch[];
  getActiveDispatchByTask(taskId: string): TaskDispatch | undefined;
  getActiveDispatchByWorker(workerId: string): TaskDispatch | undefined;
  updateDispatch(id: string, patch: DispatchPatch): TaskDispatch | undefined;
  touchDispatch(id: string, at?: number): void;

  addProgress(input: AddProgressInput): IssueProgressNode;
  listProgress(issueId: string, opts?: ProgressPageOptions): ProgressPage;
  listProgressByTask(taskId: string, opts?: ProgressPageOptions): ProgressPage;
  listProgressByDispatch(dispatchId: string, opts?: ProgressPageOptions): ProgressPage;
  latestProgress(issueId: string): IssueProgressNode | undefined;
  countProgressSince(since: number): number;
  countProgress(issueId: string): number;

  addMessage(input: { dispatchId: string; text: string }): DispatchMessage;
  listMessages(dispatchId: string): DispatchMessage[];

  addQuestion(input: {
    dispatchId: string;
    text: string;
    options?: string[];
  }): DispatchQuestion;
  getQuestion(id: string): DispatchQuestion | undefined;
  listQuestions(dispatchId: string): DispatchQuestion[];
  listPendingQuestions(dispatchId: string): DispatchQuestion[];
  latestPendingQuestion(dispatchId: string): DispatchQuestion | undefined;
  answerQuestion(id: string, answer: string): DispatchQuestion | undefined;
  listQuestionsForIssue(issueId: string): DispatchQuestion[];
  countPendingQuestions(dispatchId: string): number;

  listDeliverables(issueId: string): Deliverable[];
  addDeliverable(input: { issueId: string; path: string; note?: string }): Deliverable;
  removeDeliverable(issueId: string, path: string): boolean;

  subscribe(listener: (event: IssueStoreEvent) => void): () => void;
  transaction<T>(fn: () => T): T;
}

export interface CreateIssueStoreOptions {
  home?: string;
  dbPath?: string;
  now?: () => number;
  newId?: () => string;
}

const ISSUE_STATUSES: IssueStatus[] = [
  "pending",
  "working",
  "waiting",
  "needs_you",
  "done",
  "canceled",
];
const TASK_STATUSES: IssueTaskStatus[] = [
  "pending",
  "ready",
  "dispatched",
  "failed",
  "complete",
  "blocked",
];
const DISPATCH_STATUSES: DispatchStatus[] = [
  "pending",
  "dispatched",
  "completed",
  "failed",
];

type Row = Record<string, unknown>;

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function num(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

function parseJson<T>(value: unknown): T | undefined {
  if (typeof value !== "string" || !value) return undefined;
  try {
    return JSON.parse(value) as T;
  } catch {
    return undefined;
  }
}

function clip(value: string, max: number): string {
  const chars = [...value];
  return chars.length <= max ? value : chars.slice(0, max).join("");
}

export function normalizeIssueQuestion(input: unknown): IssueQuestion {
  if (!input || typeof input !== "object") {
    throw invalid("question required", "question_required");
  }
  const raw = input as { text?: unknown; options?: unknown };
  const questionText = text(raw.text)?.trim() ?? "";
  if (!questionText) throw invalid("question.text required", "question_required");
  if (!Array.isArray(raw.options)) {
    throw invalid("question requires 2-4 options", "question_options");
  }
  const options: string[] = [];
  for (const option of raw.options) {
    const value = text(option)?.trim() ?? "";
    if (!value) throw invalid("option must be a non-empty string", "question_options");
    options.push(value);
  }
  if (options.length < 2 || options.length > 4) {
    throw invalid("question requires 2-4 options", "question_options");
  }
  if (new Set(options).size !== options.length) {
    throw invalid("question options must be unique", "question_options");
  }
  return { text: questionText, options };
}

/** Target-status required fields (and their normalized shape). */
export function validateIssueStatusFields(input: IssueStateInput): {
  question?: IssueQuestion;
  waitReason?: string;
  conclusion?: string;
  cancelReason?: string;
} {
  if (!ISSUE_STATUSES.includes(input.status)) {
    throw invalid(`unknown issue status: ${String(input.status)}`, "invalid_status");
  }
  const result: {
    question?: IssueQuestion;
    waitReason?: string;
    conclusion?: string;
    cancelReason?: string;
  } = {};
  if (input.status === "waiting") {
    const reason = text(input.waitReason)?.trim() ?? "";
    if (!reason) throw invalid("waiting requires waitReason", "wait_reason_required");
    result.waitReason = reason;
  } else if (input.status === "needs_you") {
    result.question = normalizeIssueQuestion(input.question);
  } else if (input.status === "done") {
    const conclusion = text(input.conclusion)?.trim() ?? "";
    if (!conclusion) throw invalid("done requires conclusion", "conclusion_required");
    result.conclusion = conclusion;
  } else if (input.status === "canceled") {
    const reason = text(input.cancelReason)?.trim() ?? "";
    if (!reason) throw invalid("canceled requires cancelReason", "cancel_reason_required");
    result.cancelReason = reason;
  }
  return result;
}

function validateWorktree(value: unknown): IssueWorker["worktree"] | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object") throw invalid("worktree must be an object");
  const raw = value as Record<string, unknown>;
  const name = text(raw.name)?.trim();
  const branch = text(raw.branch)?.trim();
  const repoRoot = text(raw.repoRoot)?.trim();
  if (!name || !branch || !repoRoot) {
    throw invalid("worktree requires name, branch and repoRoot");
  }
  const baseBranch = text(raw.baseBranch)?.trim();
  return { name, branch, repoRoot, ...(baseBranch ? { baseBranch } : {}) };
}

export function normalizeFiles(files: unknown, requireExists: boolean): string[] | undefined {
  if (files === undefined || files === null) return undefined;
  if (!Array.isArray(files)) throw invalid("files must be an array", "invalid_files");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of files) {
    const filePath = typeof raw === "string" ? raw.trim() : "";
    if (!filePath) throw invalid("file path required", "invalid_files");
    if (!path.isAbsolute(filePath)) {
      throw invalid(`file must be an absolute path: ${filePath}`, "invalid_files");
    }
    if (requireExists) {
      let stat: fs.Stats;
      try {
        stat = fs.statSync(filePath);
      } catch {
        throw invalid(`file does not exist: ${filePath}`, "invalid_files");
      }
      if (!stat.isFile()) {
        throw invalid(`not a file: ${filePath}`, "invalid_files");
      }
    }
    if (seen.has(filePath)) continue;
    seen.add(filePath);
    out.push(filePath);
  }
  return out.length > 0 ? out : undefined;
}

export function createIssueStore(options: CreateIssueStoreOptions = {}): IssueStore {
  const home = options.home ?? process.env.MUSE_HOME ?? os.homedir();
  const dbPath = options.dbPath ?? issueDbPath(home);
  const now = options.now ?? (() => Date.now());
  const newId = options.newId ?? (() => crypto.randomUUID());

  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  createIssueSchema(db);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");

  const listeners = new Set<(event: IssueStoreEvent) => void>();
  let txDepth = 0;
  let pendingEvents: IssueStoreEvent[] = [];
  let closed = false;

  function dispatchEvent(event: IssueStoreEvent): void {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (err) {
        // A broken automation listener must not break a write.
        console.warn(
          "issue store listener failed:",
          err instanceof Error ? err.message : String(err),
        );
      }
    }
  }

  function emit(event: IssueStoreEvent): void {
    if (txDepth > 0) {
      pendingEvents.push(event);
      return;
    }
    dispatchEvent(event);
  }

  function transaction<T>(fn: () => T): T {
    if (txDepth > 0) return fn();
    txDepth = 1;
    db.exec("BEGIN IMMEDIATE");
    let result: T;
    try {
      result = fn();
      db.exec("COMMIT");
    } catch (err) {
      txDepth = 0;
      pendingEvents = [];
      try {
        db.exec("ROLLBACK");
      } catch {
        /* already rolled back */
      }
      throw err;
    }
    txDepth = 0;
    const events = pendingEvents;
    pendingEvents = [];
    for (const event of events) dispatchEvent(event);
    return result;
  }

  // ---------- issues ----------

  function rowToIssue(row: Row): Issue {
    const issue: Issue = {
      id: String(row.id),
      title: String(row.title),
      description: String(row.description ?? ""),
      type: (text(row.type) ?? "work") as IssueType,
      status: (text(row.status) ?? "pending") as IssueStatus,
      followMode: (text(row.follow_mode) ?? "assistant") as FollowMode,
      createdAt: num(row.created_at),
      updatedAt: num(row.updated_at),
    };
    const followSessionId = text(row.follow_session_id);
    if (followSessionId) issue.followSessionId = followSessionId;
    const question = parseJson<IssueQuestion>(row.question_json);
    if (question) issue.question = question;
    const answer = text(row.answer);
    if (answer !== undefined) issue.answer = answer;
    const waitReason = text(row.wait_reason);
    if (waitReason !== undefined) issue.waitReason = waitReason;
    const conclusion = text(row.conclusion);
    if (conclusion !== undefined) issue.conclusion = conclusion;
    const cancelReason = text(row.cancel_reason);
    if (cancelReason !== undefined) issue.cancelReason = cancelReason;
    return issue;
  }

  function getIssueRow(id: string): Row | undefined {
    return db.prepare("SELECT * FROM issues WHERE id = ?").get(id) as Row | undefined;
  }

  function getIssue(id: string): Issue | undefined {
    const row = getIssueRow(id);
    return row ? rowToIssue(row) : undefined;
  }

  function requireIssueRow(id: string): Row {
    const row = getIssueRow(id);
    if (!row) throw notFound("issue");
    return row;
  }

  function touchIssue(id: string, at = now()): void {
    db.prepare("UPDATE issues SET updated_at = ? WHERE id = ?").run(at, id);
  }

  function createIssue(input: {
    title: string;
    description?: string;
    type?: IssueType;
  }): Issue {
    const title = (input.title ?? "").trim();
    if (!title) throw invalid("title required", "title_required");
    const id = newId();
    const at = now();
    const type = normalizeIssueType(input.type);
    if (input.type !== undefined && type !== input.type) {
      throw invalid(
        "type must be bug, feature, research, analysis, review, or work",
        "invalid_type",
      );
    }
    db.prepare(
      `INSERT INTO issues (id, title, description, type, status, follow_mode, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'pending', 'assistant', ?, ?)`,
    ).run(id, title, input.description ?? "", type, at, at);
    const issue = getIssue(id)!;
    emit({ type: "created", issue });
    return issue;
  }

  function listIssues(opts: {
    status?: IssueStatus | IssueStatus[];
    all?: boolean;
  } = {}): Issue[] {
    let sql = "SELECT * FROM issues";
    const where: string[] = [];
    const values: Array<string | number> = [];
    if (opts.status !== undefined) {
      const statuses = Array.isArray(opts.status) ? opts.status : [opts.status];
      for (const status of statuses) {
        if (!ISSUE_STATUSES.includes(status)) {
          throw invalid(`unknown issue status: ${String(status)}`, "invalid_status");
        }
      }
      if (statuses.length > 0) {
        where.push(`status IN (${statuses.map(() => "?").join(",")})`);
        values.push(...statuses);
      }
    } else if (!opts.all) {
      where.push("status NOT IN ('done','canceled')");
    }
    if (where.length > 0) sql += ` WHERE ${where.join(" AND ")}`;
    sql += " ORDER BY updated_at DESC, rowid DESC";
    const rows = db.prepare(sql).all(...values) as Row[];
    return rows.map(rowToIssue);
  }

  function listActiveIssues(): Issue[] {
    return listIssues();
  }

  function listClosedIssues(): Issue[] {
    return listIssues({ status: ["done", "canceled"] });
  }

  function updateIssue(id: string, patch: IssueMetadataPatch): Issue | undefined {
    const current = getIssue(id);
    if (!current) return undefined;
    const columns: Record<string, string | number | null> = {};
    const changed: string[] = [];
    if (patch.title !== undefined) {
      const title = patch.title.trim();
      if (!title) throw invalid("title required", "title_required");
      columns.title = title;
      changed.push("title");
    }
    if (patch.description !== undefined) {
      columns.description = patch.description;
      changed.push("description");
    }
    if (patch.type !== undefined) {
      const type = normalizeIssueType(patch.type);
      if (type !== patch.type) {
        throw invalid(
          "type must be bug, feature, research, analysis, review, or work",
          "invalid_type",
        );
      }
      columns.type = type;
      changed.push("type");
    }
    if (patch.followMode !== undefined) {
      if (patch.followMode !== "assistant" && patch.followMode !== "manual") {
        throw invalid("followMode must be assistant or manual", "invalid_follow_mode");
      }
      columns.follow_mode = patch.followMode;
      changed.push("followMode");
    }
    if (patch.followSessionId !== undefined) {
      if (patch.followSessionId === null) {
        columns.follow_session_id = null;
      } else {
        const sessionId = patch.followSessionId.trim();
        if (!sessionId) {
          columns.follow_session_id = null;
        } else {
          const owner = getIssueByFollowSession(sessionId);
          if (owner && owner.id !== id) {
            throw conflict(
              `session ${sessionId} is already bound to issue ${owner.id}`,
              "follow_session_taken",
            );
          }
          columns.follow_session_id = sessionId;
        }
      }
      changed.push("followSessionId");
    }
    if (changed.length === 0) return current;
    columns.updated_at = now();
    const keys = Object.keys(columns);
    try {
      db.prepare(
        `UPDATE issues SET ${keys.map((key) => `${key} = ?`).join(", ")} WHERE id = ?`,
      ).run(...keys.map((key) => columns[key]!), id);
    } catch (err) {
      if (err instanceof Error && /UNIQUE constraint failed/i.test(err.message)) {
        throw conflict("follow session already bound", "follow_session_taken");
      }
      throw err;
    }
    const issue = getIssue(id)!;
    emit({ type: "changed", issue });
    return issue;
  }

  function setIssueState(id: string, input: IssueStateInput): Issue | undefined {
    const current = getIssue(id);
    if (!current) return undefined;
    const normalized = validateIssueStatusFields(input);
    const status = input.status;
    const question =
      status === "needs_you"
        ? normalized.question ?? current.question
        : undefined;
    if (status === "needs_you" && !question) {
      throw invalid("question required", "question_required");
    }
    // Changing the question invalidates an earlier answer.
    const questionChanged =
      Boolean(normalized.question) &&
      JSON.stringify(normalized.question) !== JSON.stringify(current.question);
    let answer: string | undefined;
    if (status === "needs_you") {
      if (input.answer !== undefined) answer = input.answer;
      else if (!questionChanged) answer = current.answer;
    }
    const waitReason =
      status === "waiting" ? normalized.waitReason ?? current.waitReason : undefined;
    const conclusion =
      status === "done" ? normalized.conclusion ?? current.conclusion : undefined;
    const cancelReason =
      status === "canceled" ? normalized.cancelReason ?? current.cancelReason : undefined;
    if (
      status === "waiting" &&
      (!waitReason ||
        (input.waitReason !== undefined && waitReason !== input.waitReason.trim()))
    ) {
      throw invalid("waiting requires waitReason", "wait_reason_required");
    }
    if (status === "done" && !conclusion) {
      throw invalid("done requires conclusion", "conclusion_required");
    }
    if (status === "canceled" && !cancelReason) {
      throw invalid("canceled requires cancelReason", "cancel_reason_required");
    }
    db.prepare(
      `UPDATE issues SET status = ?, question_json = ?, answer = ?, wait_reason = ?,
         conclusion = ?, cancel_reason = ?, updated_at = ? WHERE id = ?`,
    ).run(
      status,
      question ? JSON.stringify(question) : null,
      answer ?? null,
      waitReason ?? null,
      conclusion ?? null,
      cancelReason ?? null,
      now(),
      id,
    );
    const issue = getIssue(id)!;
    if (current.status !== status) {
      emit({ type: "status", issue, from: current.status });
    } else {
      emit({ type: "changed", issue });
    }
    return issue;
  }

  function setIssueAnswer(id: string, answer: string): Issue | undefined {
    const current = getIssue(id);
    if (!current) return undefined;
    if (current.status !== "needs_you") {
      throw invalidState("issue is not waiting for an answer", "not_needs_you");
    }
    const value = answer.trim();
    if (!value) throw invalid("answer required", "answer_required");
    db.prepare("UPDATE issues SET answer = ?, updated_at = ? WHERE id = ?").run(
      value,
      now(),
      id,
    );
    const issue = getIssue(id)!;
    emit({ type: "changed", issue });
    return issue;
  }

  function reopenIssue(id: string): Issue | undefined {
    const current = getIssue(id);
    if (!current) return undefined;
    if (current.status !== "done" && current.status !== "canceled") {
      throw invalidState("issue is not closed", "not_closed");
    }
    db.prepare(
      `UPDATE issues SET status = 'pending', question_json = NULL, answer = NULL,
         wait_reason = NULL, conclusion = NULL, cancel_reason = NULL, updated_at = ?
       WHERE id = ?`,
    ).run(now(), id);
    const issue = getIssue(id)!;
    emit({ type: "reopened", issue });
    return issue;
  }

  // ---------- tasks ----------

  function rowToTask(row: Row): IssueTask {
    const task: IssueTask = {
      id: String(row.id),
      issueId: String(row.issue_id),
      title: String(row.title),
      spec: String(row.spec ?? ""),
      deps: parseJson<string[]>(row.deps_json) ?? [],
      status: (text(row.status) ?? "pending") as IssueTaskStatus,
      createdAt: num(row.created_at),
      updatedAt: num(row.updated_at),
    };
    const result = text(row.result);
    if (result !== undefined) task.result = result;
    const files = parseJson<string[]>(row.files_json);
    if (files && files.length > 0) task.files = files;
    const reason = text(row.reason);
    if (reason !== undefined) task.reason = reason;
    return task;
  }

  function getTaskRow(id: string): Row | undefined {
    return db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as Row | undefined;
  }

  function getTask(id: string): IssueTask | undefined {
    const row = getTaskRow(id);
    return row ? rowToTask(row) : undefined;
  }

  function taskRows(issueId: string): Row[] {
    return db
      .prepare("SELECT * FROM tasks WHERE issue_id = ? ORDER BY created_at ASC, rowid ASC")
      .all(issueId) as Row[];
  }

  function listTasks(issueId: string): IssueTask[] {
    return taskRows(issueId).map(rowToTask);
  }

  function normalizeDeps(issueId: string, taskId: string, deps: unknown): string[] {
    if (deps === undefined) return [];
    if (!Array.isArray(deps)) throw invalid("deps must be an array", "invalid_deps");
    const normalized: string[] = [];
    for (const raw of deps) {
      const dep = typeof raw === "string" ? raw.trim() : "";
      if (!dep) throw invalid("dependency id required", "invalid_deps");
      if (dep === taskId) throw invalid("a task cannot depend on itself", "self_dependency");
      if (normalized.includes(dep)) continue;
      normalized.push(dep);
    }
    if (normalized.length === 0) return [];
    const rows = taskRows(issueId);
    const byId = new Map<string, string[]>();
    for (const row of rows) {
      byId.set(
        String(row.id),
        parseJson<string[]>(row.deps_json) ?? [],
      );
    }
    for (const dep of normalized) {
      if (!byId.has(dep)) {
        throw invalid(`unknown dependency: ${dep}`, "unknown_dependency");
      }
    }
    // Override this task's deps and look for a cycle back to itself.
    byId.set(taskId, normalized);
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (id: string): void => {
      if (visiting.has(id)) throw invalid("task dependencies form a cycle", "dependency_cycle");
      if (visited.has(id)) return;
      visiting.add(id);
      for (const dep of byId.get(id) ?? []) {
        if (dep === taskId) {
          throw invalid("task dependencies form a cycle", "dependency_cycle");
        }
        visit(dep);
      }
      visiting.delete(id);
      visited.add(id);
    };
    for (const dep of normalized) visit(dep);
    return normalized;
  }

  function depsSatisfied(deps: string[]): boolean {
    if (deps.length === 0) return true;
    for (const dep of deps) {
      const task = getTask(dep);
      if (!task || task.status !== "complete") return false;
    }
    return true;
  }

  function recomputeDependencies(issueId: string): void {
    const tasks = listTasks(issueId);
    for (const task of tasks) {
      if (task.status !== "pending" && task.status !== "ready") continue;
      const next: IssueTaskStatus = depsSatisfied(task.deps) ? "ready" : "pending";
      if (next === task.status) continue;
      db.prepare("UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?").run(
        next,
        now(),
        task.id,
      );
      addProgress({
        issueId,
        kind: "task-status",
        summary: next === "ready" ? `Task 就绪：${task.title}` : `Task 待依赖：${task.title}`,
        taskId: task.id,
      });
    }
  }

  function createTask(input: CreateTaskInput): IssueTask {
    const issue = getIssue(input.issueId);
    if (!issue) throw notFound("issue");
    const title = (input.title ?? "").trim();
    if (!title) throw invalid("title required", "title_required");
    const id = newId();
    const deps = normalizeDeps(input.issueId, id, input.deps ?? []);
    const status: IssueTaskStatus = depsSatisfied(deps) ? "ready" : "pending";
    const at = now();
    db.prepare(
      `INSERT INTO tasks (id, issue_id, title, spec, deps_json, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, input.issueId, title, input.spec ?? "", JSON.stringify(deps), status, at, at);
    touchIssue(input.issueId, at);
    return getTask(id)!;
  }

  function updateTask(id: string, patch: TaskPatch): IssueTask | undefined {
    const current = getTask(id);
    if (!current) return undefined;
    const columns: Record<string, string | number | null> = {};
    if (patch.title !== undefined) {
      const title = patch.title.trim();
      if (!title) throw invalid("title required", "title_required");
      columns.title = title;
    }
    if (patch.spec !== undefined) columns.spec = patch.spec;
    let depsChanged = false;
    if (patch.deps !== undefined) {
      const deps = normalizeDeps(current.issueId, id, patch.deps);
      columns.deps_json = JSON.stringify(deps);
      depsChanged = JSON.stringify(deps) !== JSON.stringify(current.deps);
    }
    if (Object.keys(columns).length === 0) return current;
    columns.updated_at = now();
    const keys = Object.keys(columns);
    db.prepare(
      `UPDATE tasks SET ${keys.map((key) => `${key} = ?`).join(", ")} WHERE id = ?`,
    ).run(...keys.map((key) => columns[key]!), id);
    touchIssue(current.issueId);
    if (depsChanged) recomputeDependencies(current.issueId);
    return getTask(id);
  }

  function setTaskStatus(id: string, input: TaskStatusInput): IssueTask | undefined {
    const current = getTask(id);
    if (!current) return undefined;
    if (!TASK_STATUSES.includes(input.status)) {
      throw invalid(`unknown task status: ${String(input.status)}`, "invalid_status");
    }
    const status = input.status;
    let result: string | undefined;
    let files: string[] | undefined;
    let reason: string | undefined;
    if (status === "complete") {
      result = (input.result ?? current.result ?? "").trim();
      if (!result) throw invalid("complete requires result", "result_required");
      const rawFiles = input.files !== undefined ? input.files : current.files;
      files = normalizeFiles(rawFiles ?? [], true);
    } else if (status === "failed" || status === "blocked") {
      reason = (input.reason ?? current.reason ?? "").trim();
      if (!reason) throw invalid(`${status} requires reason`, "reason_required");
    }
    const at = now();
    db.prepare(
      `UPDATE tasks SET status = ?, result = ?, files_json = ?, reason = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      status,
      result ?? null,
      files ? JSON.stringify(files) : null,
      reason ?? null,
      at,
      id,
    );
    touchIssue(current.issueId, at);
    if (current.status !== status) recomputeDependencies(current.issueId);
    return getTask(id);
  }

  function deleteTask(id: string): boolean {
    const current = getTask(id);
    if (!current) return false;
    const result = db.prepare("DELETE FROM tasks WHERE id = ?").run(id);
    touchIssue(current.issueId);
    return Number(result.changes) > 0;
  }

  // ---------- workers ----------

  function rowToWorker(row: Row): IssueWorker {
    const worker: IssueWorker = {
      id: String(row.session_id),
      issueId: String(row.issue_id),
      workdir: String(row.workdir),
      createdAt: num(row.created_at),
      updatedAt: num(row.updated_at),
    };
    const worktree = parseJson<IssueWorker["worktree"]>(row.worktree_json);
    if (worktree) worker.worktree = worktree;
    return worker;
  }

  function getWorker(sessionId: string): IssueWorker | undefined {
    const row = db
      .prepare("SELECT * FROM issue_workers WHERE session_id = ?")
      .get(sessionId) as Row | undefined;
    return row ? rowToWorker(row) : undefined;
  }

  function listWorkers(issueId: string): IssueWorker[] {
    const rows = db
      .prepare(
        "SELECT * FROM issue_workers WHERE issue_id = ? ORDER BY created_at ASC, rowid ASC",
      )
      .all(issueId) as Row[];
    return rows.map(rowToWorker);
  }

  function listAllWorkers(): IssueWorker[] {
    const rows = db
      .prepare("SELECT * FROM issue_workers ORDER BY created_at ASC, rowid ASC")
      .all() as Row[];
    return rows.map(rowToWorker);
  }

  function listWorkerSessionIds(): string[] {
    const rows = db
      .prepare("SELECT session_id FROM issue_workers")
      .all() as Row[];
    return rows.map((row) => String(row.session_id));
  }

  function createWorker(input: {
    sessionId: string;
    issueId: string;
    workdir: string;
    worktree?: IssueWorker["worktree"];
  }): IssueWorker {
    const issue = getIssue(input.issueId);
    if (!issue) throw notFound("issue");
    const sessionId = input.sessionId.trim();
    if (!sessionId) throw invalid("sessionId required");
    const workdir = input.workdir.trim();
    if (!workdir) throw invalid("workdir required", "workdir_required");
    if (!fs.existsSync(workdir) || !fs.statSync(workdir).isDirectory()) {
      throw invalid(`workdir not found: ${workdir}`, "workdir_not_found");
    }
    const existing = getWorker(sessionId);
    if (existing) {
      throw conflict(
        `session ${sessionId} is already a worker of issue ${existing.issueId}`,
        "worker_exists",
      );
    }
    const worktree = validateWorktree(input.worktree);
    const at = now();
    db.prepare(
      `INSERT INTO issue_workers (session_id, issue_id, workdir, worktree_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      sessionId,
      input.issueId,
      workdir,
      worktree ? JSON.stringify(worktree) : null,
      at,
      at,
    );
    touchIssue(input.issueId, at);
    return getWorker(sessionId)!;
  }

  function getIssueByWorkerSession(sessionId: string): Issue | undefined {
    const worker = getWorker(sessionId);
    return worker ? getIssue(worker.issueId) : undefined;
  }

  function getIssueByFollowSession(sessionId: string): Issue | undefined {
    const row = db
      .prepare("SELECT * FROM issues WHERE follow_session_id = ?")
      .get(sessionId) as Row | undefined;
    return row ? rowToIssue(row) : undefined;
  }

  function listFollowSessionIds(): string[] {
    const rows = db
      .prepare(
        "SELECT follow_session_id FROM issues WHERE follow_session_id IS NOT NULL",
      )
      .all() as Row[];
    return rows.map((row) => String(row.follow_session_id));
  }

  // ---------- dispatches ----------

  function rowToDispatch(row: Row): TaskDispatch {
    const dispatch: TaskDispatch = {
      id: String(row.id),
      taskId: String(row.task_id),
      workerId: String(row.worker_id),
      status: (text(row.status) ?? "pending") as DispatchStatus,
      specSnapshot: String(row.spec_snapshot ?? ""),
      createdAt: num(row.created_at),
      lastActivityAt: num(row.last_activity_at),
    };
    if (row.dispatched_at != null) dispatch.dispatchedAt = num(row.dispatched_at);
    if (row.ended_at != null) dispatch.endedAt = num(row.ended_at);
    const result = text(row.result);
    if (result !== undefined) dispatch.result = result;
    const reason = text(row.reason);
    if (reason !== undefined) dispatch.reason = reason;
    return dispatch;
  }

  function getDispatchRow(id: string): Row | undefined {
    return db.prepare("SELECT * FROM dispatches WHERE id = ?").get(id) as Row | undefined;
  }

  function getDispatch(id: string): TaskDispatch | undefined {
    const row = getDispatchRow(id);
    return row ? rowToDispatch(row) : undefined;
  }

  function getActiveDispatchByTask(taskId: string): TaskDispatch | undefined {
    const row = db
      .prepare(
        "SELECT * FROM dispatches WHERE task_id = ? AND status IN ('pending','dispatched') LIMIT 1",
      )
      .get(taskId) as Row | undefined;
    return row ? rowToDispatch(row) : undefined;
  }

  function getActiveDispatchByWorker(workerId: string): TaskDispatch | undefined {
    const row = db
      .prepare(
        "SELECT * FROM dispatches WHERE worker_id = ? AND status IN ('pending','dispatched') LIMIT 1",
      )
      .get(workerId) as Row | undefined;
    return row ? rowToDispatch(row) : undefined;
  }

  function listDispatches(filter: DispatchFilter = {}): TaskDispatch[] {
    const where: string[] = [];
    const values: Array<string | number> = [];
    if (filter.taskId !== undefined) {
      where.push("d.task_id = ?");
      values.push(filter.taskId);
    }
    if (filter.workerId !== undefined) {
      where.push("d.worker_id = ?");
      values.push(filter.workerId);
    }
    if (filter.issueId !== undefined) {
      where.push("t.issue_id = ?");
      values.push(filter.issueId);
    }
    if (filter.active) where.push("d.status IN ('pending','dispatched')");
    const sql = `SELECT d.* FROM dispatches d
      JOIN tasks t ON t.id = d.task_id
      ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY d.created_at DESC, d.rowid DESC`;
    const rows = db.prepare(sql).all(...values) as Row[];
    return rows.map(rowToDispatch);
  }

  function createDispatch(input: {
    taskId: string;
    workerId: string;
    specSnapshot: string;
  }): TaskDispatch {
    const task = getTask(input.taskId);
    if (!task) throw notFound("task");
    const worker = getWorker(input.workerId);
    if (!worker) throw notFound("worker");
    if (worker.issueId !== task.issueId) {
      throw conflict("worker belongs to another issue", "worker_issue_mismatch");
    }
    if (getActiveDispatchByTask(task.id)) {
      throw conflict(
        `task ${task.id} already has an active dispatch`,
        "dispatch_conflict",
      );
    }
    if (getActiveDispatchByWorker(worker.id)) {
      throw conflict(
        `worker ${worker.id} already has an active dispatch`,
        "worker_busy",
      );
    }
    const id = newId();
    const at = now();
    try {
      db.prepare(
        `INSERT INTO dispatches (id, task_id, worker_id, status, spec_snapshot,
           created_at, last_activity_at)
         VALUES (?, ?, ?, 'pending', ?, ?, ?)`,
      ).run(id, input.taskId, input.workerId, input.specSnapshot, at, at);
    } catch (err) {
      if (err instanceof Error && /UNIQUE constraint failed/i.test(err.message)) {
        throw conflict("dispatch conflict", "dispatch_conflict");
      }
      throw err;
    }
    touchIssue(task.issueId, at);
    return getDispatch(id)!;
  }

  function updateDispatch(id: string, patch: DispatchPatch): TaskDispatch | undefined {
    const current = getDispatch(id);
    if (!current) return undefined;
    const columns: Record<string, string | number | null> = {};
    if (patch.status !== undefined) {
      if (!DISPATCH_STATUSES.includes(patch.status)) {
        throw invalid(`unknown dispatch status: ${String(patch.status)}`, "invalid_status");
      }
      columns.status = patch.status;
      if (
        patch.status === "dispatched" &&
        patch.dispatchedAt === undefined &&
        current.dispatchedAt === undefined
      ) {
        columns.dispatched_at = now();
      }
      if (
        (patch.status === "completed" || patch.status === "failed") &&
        patch.endedAt === undefined &&
        current.endedAt === undefined
      ) {
        columns.ended_at = now();
      }
      if (patch.lastActivityAt === undefined) columns.last_activity_at = now();
    }
    if (patch.dispatchedAt !== undefined) columns.dispatched_at = patch.dispatchedAt;
    if (patch.endedAt !== undefined) columns.ended_at = patch.endedAt;
    if (patch.lastActivityAt !== undefined) columns.last_activity_at = patch.lastActivityAt;
    if (patch.result !== undefined) columns.result = patch.result;
    if (patch.reason !== undefined) columns.reason = patch.reason;
    if (Object.keys(columns).length === 0) return current;
    const keys = Object.keys(columns);
    try {
      db.prepare(
        `UPDATE dispatches SET ${keys.map((key) => `${key} = ?`).join(", ")} WHERE id = ?`,
      ).run(...keys.map((key) => columns[key]!), id);
    } catch (err) {
      if (err instanceof Error && /UNIQUE constraint failed/i.test(err.message)) {
        throw conflict("dispatch conflict", "dispatch_conflict");
      }
      throw err;
    }
    return getDispatch(id);
  }

  function touchDispatch(id: string, at = now()): void {
    db.prepare("UPDATE dispatches SET last_activity_at = ? WHERE id = ?").run(at, id);
  }

  // ---------- progress ----------

  function rowToProgress(row: Row): IssueProgressNode {
    const node: IssueProgressNode = {
      id: String(row.id),
      issueId: String(row.issue_id),
      kind: String(row.kind) as IssueProgressKind,
      summary: String(row.summary),
      createdAt: num(row.created_at),
    };
    const detail = text(row.detail);
    if (detail !== undefined) node.detail = detail;
    const taskId = text(row.task_id);
    if (taskId) node.taskId = taskId;
    const dispatchId = text(row.dispatch_id);
    if (dispatchId) node.dispatchId = dispatchId;
    return node;
  }

  function addProgress(input: AddProgressInput): IssueProgressNode {
    const issue = getIssue(input.issueId);
    if (!issue) throw notFound("issue");
    const summary = (input.summary ?? "").trim();
    if (!summary) throw invalid("progress summary required");
    const id = newId();
    const at = now();
    db.prepare(
      `INSERT INTO issue_progress (id, issue_id, kind, summary, detail, task_id, dispatch_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.issueId,
      input.kind,
      clip(summary, 500),
      input.detail !== undefined ? clip(input.detail, 20_000) : null,
      input.taskId ?? null,
      input.dispatchId ?? null,
      at,
    );
    touchIssue(input.issueId, at);
    return rowToProgress(
      db.prepare("SELECT * FROM issue_progress WHERE id = ?").get(id) as Row,
    );
  }

  function progressPage(
    whereSql: string,
    whereValues: Array<string | number>,
    opts: ProgressPageOptions = {},
  ): ProgressPage {
    const rawLimit = Number.isFinite(opts.limit) ? Number(opts.limit) : 50;
    const limit = Math.min(200, Math.max(1, Math.floor(rawLimit)));
    let sql = `SELECT rowid AS _rowid, * FROM issue_progress WHERE ${whereSql}`;
    const values = [...whereValues];
    if (opts.before) {
      const cursor = db
        .prepare(
          "SELECT rowid AS _rowid, issue_id, created_at FROM issue_progress WHERE id = ?",
        )
        .get(opts.before) as Row | undefined;
      if (cursor) {
        sql +=
          " AND (created_at < ? OR (created_at = ? AND rowid < ?))";
        values.push(num(cursor.created_at), num(cursor.created_at), num(cursor._rowid));
      }
    }
    sql += " ORDER BY created_at DESC, rowid DESC LIMIT ?";
    values.push(limit + 1);
    const rows = db.prepare(sql).all(...values) as Row[];
    const hasMore = rows.length > limit;
    return {
      nodes: rows.slice(0, limit).map(rowToProgress),
      hasMore,
    };
  }

  function listProgress(issueId: string, opts?: ProgressPageOptions): ProgressPage {
    return progressPage("issue_id = ?", [issueId], opts);
  }

  function listProgressByTask(taskId: string, opts?: ProgressPageOptions): ProgressPage {
    const task = getTask(taskId);
    if (!task) return { nodes: [], hasMore: false };
    return progressPage("issue_id = ? AND task_id = ?", [task.issueId, taskId], opts);
  }

  function listProgressByDispatch(
    dispatchId: string,
    opts?: ProgressPageOptions,
  ): ProgressPage {
    const dispatch = getDispatch(dispatchId);
    if (!dispatch) return { nodes: [], hasMore: false };
    return progressPage("dispatch_id = ?", [dispatchId], opts);
  }

  function latestProgress(issueId: string): IssueProgressNode | undefined {
    const row = db
      .prepare(
        "SELECT * FROM issue_progress WHERE issue_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .get(issueId) as Row | undefined;
    return row ? rowToProgress(row) : undefined;
  }

  function countProgressSince(since: number): number {
    const row = db
      .prepare("SELECT COUNT(*) AS n FROM issue_progress WHERE created_at >= ?")
      .get(since) as Row | undefined;
    return num(row?.n);
  }

  function countProgress(issueId: string): number {
    const row = db
      .prepare("SELECT COUNT(*) AS n FROM issue_progress WHERE issue_id = ?")
      .get(issueId) as Row | undefined;
    return num(row?.n);
  }

  // ---------- messages / questions ----------

  function rowToMessage(row: Row): DispatchMessage {
    return {
      id: String(row.id),
      dispatchId: String(row.dispatch_id),
      text: String(row.text),
      createdAt: num(row.created_at),
    };
  }

  function addMessage(input: { dispatchId: string; text: string }): DispatchMessage {
    if (!getDispatch(input.dispatchId)) throw notFound("dispatch");
    const messageText = (input.text ?? "").trim();
    if (!messageText) throw invalid("text required", "text_required");
    const id = newId();
    db.prepare(
      "INSERT INTO dispatch_messages (id, dispatch_id, text, created_at) VALUES (?, ?, ?, ?)",
    ).run(id, input.dispatchId, messageText, now());
    return rowToMessage(
      db.prepare("SELECT * FROM dispatch_messages WHERE id = ?").get(id) as Row,
    );
  }

  function listMessages(dispatchId: string): DispatchMessage[] {
    const rows = db
      .prepare(
        "SELECT * FROM dispatch_messages WHERE dispatch_id = ? ORDER BY created_at ASC, rowid ASC",
      )
      .all(dispatchId) as Row[];
    return rows.map(rowToMessage);
  }

  function rowToQuestion(row: Row): DispatchQuestion {
    const question: DispatchQuestion = {
      id: String(row.id),
      dispatchId: String(row.dispatch_id),
      text: String(row.text),
      createdAt: num(row.created_at),
    };
    const options = parseJson<string[]>(row.options_json);
    if (options && options.length > 0) question.options = options;
    const answer = text(row.answer);
    if (answer !== undefined) question.answer = answer;
    if (row.answered_at != null) question.answeredAt = num(row.answered_at);
    return question;
  }

  function addQuestion(input: {
    dispatchId: string;
    text: string;
    options?: string[];
  }): DispatchQuestion {
    if (!getDispatch(input.dispatchId)) throw notFound("dispatch");
    const questionText = (input.text ?? "").trim();
    if (!questionText) throw invalid("question required", "question_required");
    let options: string[] | undefined;
    if (Array.isArray(input.options) && input.options.length > 0) {
      const seen = new Set<string>();
      options = [];
      for (const raw of input.options) {
        const option = typeof raw === "string" ? raw.trim() : "";
        if (!option) throw invalid("option must be a non-empty string");
        if (seen.has(option)) continue;
        seen.add(option);
        options.push(option);
      }
    }
    const id = newId();
    db.prepare(
      `INSERT INTO dispatch_questions (id, dispatch_id, text, options_json, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.dispatchId,
      questionText,
      options ? JSON.stringify(options) : null,
      now(),
    );
    return rowToQuestion(
      db.prepare("SELECT * FROM dispatch_questions WHERE id = ?").get(id) as Row,
    );
  }

  function getQuestion(id: string): DispatchQuestion | undefined {
    const row = db
      .prepare("SELECT * FROM dispatch_questions WHERE id = ?")
      .get(id) as Row | undefined;
    return row ? rowToQuestion(row) : undefined;
  }

  function listQuestions(dispatchId: string): DispatchQuestion[] {
    const rows = db
      .prepare(
        "SELECT * FROM dispatch_questions WHERE dispatch_id = ? ORDER BY created_at ASC, rowid ASC",
      )
      .all(dispatchId) as Row[];
    return rows.map(rowToQuestion);
  }

  function listPendingQuestions(dispatchId: string): DispatchQuestion[] {
    const rows = db
      .prepare(
        "SELECT * FROM dispatch_questions WHERE dispatch_id = ? AND answer IS NULL ORDER BY created_at ASC, rowid ASC",
      )
      .all(dispatchId) as Row[];
    return rows.map(rowToQuestion);
  }

  function latestPendingQuestion(dispatchId: string): DispatchQuestion | undefined {
    const row = db
      .prepare(
        "SELECT * FROM dispatch_questions WHERE dispatch_id = ? AND answer IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .get(dispatchId) as Row | undefined;
    return row ? rowToQuestion(row) : undefined;
  }

  function countPendingQuestions(dispatchId: string): number {
    const row = db
      .prepare(
        "SELECT COUNT(*) AS n FROM dispatch_questions WHERE dispatch_id = ? AND answer IS NULL",
      )
      .get(dispatchId) as Row | undefined;
    return num(row?.n);
  }

  function answerQuestion(id: string, answer: string): DispatchQuestion | undefined {
    const current = getQuestion(id);
    if (!current) return undefined;
    const value = answer.trim();
    if (!value) throw invalid("answer required", "answer_required");
    if (current.answer !== undefined) {
      if (current.answer === value) return current;
      throw invalidState("question already answered", "question_answered");
    }
    db.prepare(
      "UPDATE dispatch_questions SET answer = ?, answered_at = ? WHERE id = ?",
    ).run(value, now(), id);
    return getQuestion(id);
  }

  function listQuestionsForIssue(issueId: string): DispatchQuestion[] {
    const rows = db
      .prepare(
        `SELECT q.* FROM dispatch_questions q
         JOIN dispatches d ON d.id = q.dispatch_id
         JOIN tasks t ON t.id = d.task_id
         WHERE t.issue_id = ?
         ORDER BY q.created_at ASC, q.rowid ASC`,
      )
      .all(issueId) as Row[];
    return rows.map(rowToQuestion);
  }

  // ---------- deliverables ----------

  function listDeliverables(issueId: string): Deliverable[] {
    const rows = db
      .prepare(
        "SELECT * FROM tasks WHERE issue_id = ? AND status = 'complete' AND files_json IS NOT NULL ORDER BY updated_at DESC, rowid DESC",
      )
      .all(issueId) as Row[];
    const seen = new Set<string>();
    const out: Deliverable[] = [];
    for (const row of rows) {
      const task = rowToTask(row);
      for (const filePath of task.files ?? []) {
        if (seen.has(filePath)) continue;
        seen.add(filePath);
        out.push({
          path: filePath,
          taskId: task.id,
          taskTitle: task.title,
          completedAt: task.updatedAt,
        });
      }
    }
    const manualRows = db
      .prepare(
        "SELECT * FROM issue_deliverables WHERE issue_id = ? ORDER BY created_at DESC, rowid DESC",
      )
      .all(issueId) as Row[];
    for (const row of manualRows) {
      const filePath = String(row.path);
      if (seen.has(filePath)) continue;
      seen.add(filePath);
      const note = text(row.note);
      out.push({
        path: filePath,
        completedAt: num(row.created_at),
        source: "manual",
        ...(note ? { note } : {}),
      });
    }
    return out.sort((a, b) => b.completedAt - a.completedAt);
  }

  function addDeliverable(input: {
    issueId: string;
    path: string;
    note?: string;
  }): Deliverable {
    const issue = getIssue(input.issueId);
    if (!issue) throw notFound("issue");
    const at = now();
    const note = input.note?.trim();
    db.prepare(
      `INSERT INTO issue_deliverables (id, issue_id, path, note, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(newId(), input.issueId, input.path, note || null, at);
    touchIssue(input.issueId, at);
    return {
      path: input.path,
      completedAt: at,
      source: "manual",
      ...(note ? { note } : {}),
    };
  }

  function removeDeliverable(issueId: string, filePath: string): boolean {
    const result = db
      .prepare("DELETE FROM issue_deliverables WHERE issue_id = ? AND path = ?")
      .run(issueId, filePath);
    if (Number(result.changes) > 0) touchIssue(issueId);
    return Number(result.changes) > 0;
  }

  // ---------- subscriptions / lifecycle ----------

  function subscribe(listener: (event: IssueStoreEvent) => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function close(): void {
    if (closed) return;
    closed = true;
    listeners.clear();
    db.close();
  }

  return {
    dbPath,
    close,
    createIssue,
    getIssue,
    listIssues,
    listActiveIssues,
    listClosedIssues,
    updateIssue,
    setIssueState,
    setIssueAnswer,
    reopenIssue,
    touchIssue,
    createTask,
    getTask,
    listTasks,
    updateTask,
    setTaskStatus,
    deleteTask,
    createWorker,
    getWorker,
    listWorkers,
    listAllWorkers,
    listWorkerSessionIds,
    getIssueByWorkerSession,
    getIssueByFollowSession,
    listFollowSessionIds,
    createDispatch,
    getDispatch,
    listDispatches,
    getActiveDispatchByTask,
    getActiveDispatchByWorker,
    updateDispatch,
    touchDispatch,
    addProgress,
    listProgress,
    listProgressByTask,
    listProgressByDispatch,
    latestProgress,
    countProgressSince,
    countProgress,
    addMessage,
    listMessages,
    addQuestion,
    getQuestion,
    listQuestions,
    listPendingQuestions,
    latestPendingQuestion,
    answerQuestion,
    listQuestionsForIssue,
    countPendingQuestions,
    listDeliverables,
    addDeliverable,
    removeDeliverable,
    subscribe,
    transaction,
  };
}

export { IssueError };
