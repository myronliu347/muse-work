import { Hono, type Context } from "hono";
import type { HonoEnv } from "../honoEnv.js";
import { getLogger } from "../utils/logger.js";
import { isIssueError } from "../services/issue/errors.js";
import {
  parseIssueActor,
  type IssueActor,
  type IssueActorOrUser,
} from "../services/issue/index.js";
import type {
  IssueQuestion,
  IssueStatus,
  IssueTaskStatus,
  IssueType,
} from "../services/issue/types.js";
import {
  createIssueWorktree,
  parseIssueWorktreeSpec,
} from "../services/issue/worktree.js";

export const issuesRoutes = new Hono<HonoEnv>();

type Ctx = Context<HonoEnv>;

function failed(c: Ctx, err: unknown) {
  if (isIssueError(err)) {
    return c.json(
      { error: err.message, code: err.code },
      err.statusCode as 400,
    );
  }
  const message = err instanceof Error ? err.message : String(err);
  getLogger().warn("issues route failed", { error: message });
  return c.json({ error: message, code: "internal" }, 500);
}

async function readBody(c: Ctx): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await c.req.json();
  } catch {
    return {};
  }
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function optionalStringArray(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return undefined;
  return value.filter((entry): entry is string => typeof entry === "string");
}

function optionalQuestion(value: unknown): IssueQuestion | undefined {
  if (value === undefined) return undefined;
  return value as IssueQuestion;
}

function optionalLimit(c: Ctx): number | undefined {
  const raw = c.req.query("limit");
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Manual follow creation accepts a worktree spec, not metadata for an
 * already-existing tree. Create it first so the follow session gets the
 * worktree path as its real workdir.
 */
async function materializeFollowWorktree(
  c: Ctx,
  input: {
    mode?: unknown;
    sessionId?: string;
    workdir?: string;
    worktree?: unknown;
  },
): Promise<{ workdir?: string; worktree?: unknown }> {
  const { sessionId, workdir, worktree } = input;
  if (input.mode !== undefined && input.mode !== "manual") {
    return { workdir, worktree };
  }
  if (
    sessionId !== undefined ||
    worktree === undefined ||
    workdir === undefined ||
    !workdir.trim()
  ) {
    return { workdir, worktree };
  }
  const spec = parseIssueWorktreeSpec(worktree);
  if (!spec) return { workdir };
  const created = await createIssueWorktree({
    home: c.get("ctx").home,
    workdir,
    spec,
  });
  return { workdir: created.path, worktree: created.worktree };
}

/**
 * Coordinator write actor from `x-muse-actor: assistant | <sessionId>`.
 * `user` marks a human/UI write so the same route can serve the human path;
 * the dedicated `/user/...` endpoints do the same without the header.
 */
function actorOf(c: Ctx): IssueActorOrUser {
  const raw = c.req.header("x-muse-actor");
  if (raw && raw.trim() === "user") return "user";
  return parseIssueActor(raw);
}

function optionalActorOf(c: Ctx): IssueActor | undefined {
  const raw = c.req.header("x-muse-actor");
  if (!raw || !raw.trim()) return undefined;
  return parseIssueActor(raw);
}

function sessionSummary(
  ctx: HonoEnv["Variables"]["ctx"],
  sessionId: string,
): Record<string, unknown> | null {
  const session = ctx.store.get(sessionId);
  if (!session) return null;
  return {
    id: session.id,
    title: session.title,
    status: session.status,
    workdir: session.workdir,
    lastActiveAt: session.lastActiveAt,
  };
}

// ---------- issue reads ----------

issuesRoutes.get("/issues", (c) => {
  const ctx = c.get("ctx");
  try {
    const status = c.req.query("status");
    const all = c.req.query("all") === "1" || c.req.query("all") === "true";
    const issues = ctx.issueService.listIssues({
      ...(status ? { status: status as IssueStatus } : {}),
      ...(all ? { all: true } : {}),
    });
    return c.json({ issues });
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.get("/issues/:id", (c) => {
  const ctx = c.get("ctx");
  try {
    const detail = ctx.issueService.getIssueDetail(c.req.param("id"));
    return c.json({
      ...detail,
      permissions: ctx.issueDispatcher.listPermissions({ issueId: detail.issue.id }),
    });
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.get("/issues/:id/progress", (c) => {
  const ctx = c.get("ctx");
  try {
    const limit = optionalLimit(c);
    const before = c.req.query("before");
    return c.json(
      ctx.issueService.listProgress(c.req.param("id"), {
        ...(limit !== undefined ? { limit } : {}),
        ...(before ? { before } : {}),
      }),
    );
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/issues/:id/deliverables", async (c) => {
  const ctx = c.get("ctx");
  try {
    const actor = actorOf(c);
    const body = await readBody(c);
    const deliverable = ctx.issueService.addDeliverable({
      actor,
      issueId: c.req.param("id"),
      path: optionalString(body.path) ?? "",
      ...(body.note !== undefined
        ? { note: optionalString(body.note) ?? "" }
        : {}),
    });
    return c.json({ deliverable }, 201);
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.delete("/issues/:id/deliverables", async (c) => {
  const ctx = c.get("ctx");
  try {
    const actor = actorOf(c);
    const body = await readBody(c);
    ctx.issueService.removeDeliverable({
      actor,
      issueId: c.req.param("id"),
      path: optionalString(body.path) ?? "",
    });
    return c.json({ ok: true });
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.get("/issues/:id/workers", (c) => {
  const ctx = c.get("ctx");
  try {
    ctx.issueService.getIssue(c.req.param("id"));
    const active = c.req.query("active") === "1" || c.req.query("active") === "true";
    return c.json({
      workers: ctx.issueService.listWorkers(c.req.param("id"), { active }),
    });
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.get("/issues/:id/tasks", (c) => {
  const ctx = c.get("ctx");
  try {
    ctx.issueService.getIssue(c.req.param("id"));
    return c.json({ tasks: ctx.issueStore.listTasks(c.req.param("id")) });
  } catch (err) {
    return failed(c, err);
  }
});

// ---------- issue writes (actor-checked) ----------

issuesRoutes.post("/issues", async (c) => {
  const ctx = c.get("ctx");
  try {
    const actor = actorOf(c);
    const body = await readBody(c);
    const issue = ctx.issueService.createIssue({
      actor,
      title: optionalString(body.title) ?? "",
      ...(body.description !== undefined
        ? { description: optionalString(body.description) ?? "" }
        : {}),
      ...(body.type !== undefined ? { type: body.type as IssueType } : {}),
    });
    return c.json({ issue }, 201);
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.patch("/issues/:id", async (c) => {
  const ctx = c.get("ctx");
  try {
    const actor = actorOf(c);
    const body = await readBody(c);
    const issue = ctx.issueService.updateIssue({
      actor,
      issueId: c.req.param("id"),
      ...(body.title !== undefined ? { title: optionalString(body.title) ?? "" } : {}),
      ...(body.description !== undefined
        ? { description: optionalString(body.description) ?? "" }
        : {}),
      ...(body.type !== undefined ? { type: body.type as IssueType } : {}),
    });
    return c.json({ issue });
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/issues/:id/status", async (c) => {
  const ctx = c.get("ctx");
  try {
    const actor = actorOf(c);
    const body = await readBody(c);
    const issue = ctx.issueService.setStatus({
      actor,
      issueId: c.req.param("id"),
      status: body.status as IssueStatus,
      ...(body.waitReason !== undefined
        ? { waitReason: optionalString(body.waitReason) ?? "" }
        : {}),
      ...(body.question !== undefined
        ? { question: optionalQuestion(body.question) }
        : {}),
      ...(body.conclusion !== undefined
        ? { conclusion: optionalString(body.conclusion) ?? "" }
        : {}),
      ...(body.cancelReason !== undefined
        ? { cancelReason: optionalString(body.cancelReason) ?? "" }
        : {}),
      ...(body.userConfirmed === true ? { confirmed: true } : {}),
    });
    return c.json({ issue });
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/issues/:id/answer", async (c) => {
  const ctx = c.get("ctx");
  try {
    const actor = actorOf(c);
    const body = await readBody(c);
    const issue = ctx.issueService.answer({
      actor,
      issueId: c.req.param("id"),
      text: optionalString(body.text) ?? "",
    });
    return c.json({ issue });
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/issues/:id/complete", async (c) => {
  const ctx = c.get("ctx");
  try {
    const actor = actorOf(c);
    const body = await readBody(c);
    const issue = ctx.issueService.complete({
      actor,
      issueId: c.req.param("id"),
      conclusion: optionalString(body.conclusion) ?? "",
      ...(body.userConfirmed === true ? { confirmed: true } : {}),
    });
    return c.json({ issue });
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/issues/:id/cancel", async (c) => {
  const ctx = c.get("ctx");
  try {
    const actor = actorOf(c);
    const body = await readBody(c);
    const issue = ctx.issueService.cancel({
      actor,
      issueId: c.req.param("id"),
      cancelReason: optionalString(body.cancelReason) ?? "",
      ...(body.userConfirmed === true ? { confirmed: true } : {}),
    });
    return c.json({ issue });
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/issues/:id/reopen", async (c) => {
  const ctx = c.get("ctx");
  try {
    const actor = actorOf(c);
    const issue = ctx.issueService.reopen({
      actor,
      issueId: c.req.param("id"),
    });
    return c.json({ issue });
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/issues/:id/follow-mode", async (c) => {
  const ctx = c.get("ctx");
  try {
    const actor = actorOf(c);
    const body = await readBody(c);
    const sessionId =
      body.sessionId !== undefined
        ? optionalString(body.sessionId) ?? ""
        : undefined;
    const workdir =
      body.workdir !== undefined
        ? optionalString(body.workdir) ?? ""
        : undefined;
    const prepared = await materializeFollowWorktree(c, {
      mode: body.mode,
      sessionId,
      workdir,
      worktree: body.worktree,
    });
    const result = ctx.issueService.followMode({
      actor,
      issueId: c.req.param("id"),
      mode: body.mode as "assistant" | "manual",
      ...(sessionId !== undefined ? { sessionId } : {}),
      ...(prepared.workdir !== undefined ? { workdir: prepared.workdir } : {}),
      ...(prepared.worktree !== undefined
        ? { worktree: prepared.worktree as never }
        : {}),
    });
    return c.json(result);
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/issues/:id/follow-session", async (c) => {
  const ctx = c.get("ctx");
  try {
    const actor = actorOf(c);
    const body = await readBody(c);
    const sessionId =
      body.sessionId !== undefined
        ? optionalString(body.sessionId) ?? ""
        : undefined;
    const workdir =
      body.workdir !== undefined
        ? optionalString(body.workdir) ?? ""
        : undefined;
    const prepared = await materializeFollowWorktree(c, {
      sessionId,
      workdir,
      worktree: body.worktree,
    });
    const result = ctx.issueService.bindFollowSession({
      actor,
      issueId: c.req.param("id"),
      ...(sessionId !== undefined ? { sessionId } : {}),
      ...(prepared.workdir !== undefined ? { workdir: prepared.workdir } : {}),
      ...(prepared.worktree !== undefined
        ? { worktree: prepared.worktree as never }
        : {}),
    });
    return c.json(result);
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/issues/:id/tasks", async (c) => {
  const ctx = c.get("ctx");
  try {
    const actor = actorOf(c);
    const body = await readBody(c);
    const task = ctx.issueService.createTask({
      actor,
      issueId: c.req.param("id"),
      title: optionalString(body.title) ?? "",
      ...(body.spec !== undefined ? { spec: optionalString(body.spec) ?? "" } : {}),
      ...(body.deps !== undefined
        ? { deps: optionalStringArray(body.deps) ?? [] }
        : {}),
    });
    return c.json({ task }, 201);
  } catch (err) {
    return failed(c, err);
  }
});

// ---------- task routes ----------

issuesRoutes.get("/tasks/:taskId", (c) => {
  const ctx = c.get("ctx");
  try {
    return c.json(ctx.issueService.getTaskDetail(c.req.param("taskId")));
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.patch("/tasks/:taskId", async (c) => {
  const ctx = c.get("ctx");
  try {
    const actor = actorOf(c);
    const body = await readBody(c);
    const task = ctx.issueService.updateTask({
      actor,
      taskId: c.req.param("taskId"),
      ...(body.title !== undefined ? { title: optionalString(body.title) ?? "" } : {}),
      ...(body.spec !== undefined ? { spec: optionalString(body.spec) ?? "" } : {}),
      ...(body.deps !== undefined
        ? { deps: optionalStringArray(body.deps) ?? [] }
        : {}),
    });
    return c.json({ task });
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.delete("/tasks/:taskId", (c) => {
  const ctx = c.get("ctx");
  try {
    const actor = actorOf(c);
    ctx.issueService.deleteTask({ actor, taskId: c.req.param("taskId") });
    return c.json({ ok: true });
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/tasks/:taskId/status", async (c) => {
  const ctx = c.get("ctx");
  try {
    const actor = actorOf(c);
    const body = await readBody(c);
    const task = ctx.issueService.setTaskStatus({
      actor,
      taskId: c.req.param("taskId"),
      status: body.status as IssueTaskStatus,
      ...(body.result !== undefined
        ? { result: optionalString(body.result) ?? "" }
        : {}),
      ...(body.files !== undefined
        ? { files: optionalStringArray(body.files) ?? [] }
        : {}),
      ...(body.reason !== undefined
        ? { reason: optionalString(body.reason) ?? "" }
        : {}),
    });
    return c.json({ task });
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/tasks/:taskId/dispatch", async (c) => {
  const ctx = c.get("ctx");
  try {
    const actor = actorOf(c);
    const body = await readBody(c);
    const result = await ctx.issueDispatcher.workStart({
      actor,
      taskId: c.req.param("taskId"),
      ...(body.workerId !== undefined
        ? { workerId: optionalString(body.workerId) ?? "" }
        : {}),
      ...(body.workdir !== undefined
        ? { workdir: optionalString(body.workdir) ?? "" }
        : {}),
      ...(body.worktree !== undefined ? { worktree: body.worktree as never } : {}),
      ...(body.newWorker === true ? { newWorker: true } : {}),
      ...(body.retryOf !== undefined
        ? { retryOf: optionalString(body.retryOf) ?? "" }
        : {}),
    });
    return c.json(result);
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.get("/tasks/:taskId/progress", (c) => {
  const ctx = c.get("ctx");
  try {
    ctx.issueService.getTask(c.req.param("taskId"));
    const limit = optionalLimit(c);
    const before = c.req.query("before");
    return c.json(
      ctx.issueStore.listProgressByTask(c.req.param("taskId"), {
        ...(limit !== undefined ? { limit } : {}),
        ...(before ? { before } : {}),
      }),
    );
  } catch (err) {
    return failed(c, err);
  }
});

// ---------- dispatch / work routes ----------

issuesRoutes.get("/dispatches", (c) => {
  const ctx = c.get("ctx");
  try {
    const active =
      c.req.query("active") === "1" || c.req.query("active") === "true";
    return c.json({
      dispatches: ctx.issueStore.listDispatches({
        ...(c.req.query("issueId") ? { issueId: c.req.query("issueId")! } : {}),
        ...(c.req.query("taskId") ? { taskId: c.req.query("taskId")! } : {}),
        ...(c.req.query("workerId")
          ? { workerId: c.req.query("workerId")! }
          : {}),
        ...(active ? { active: true } : {}),
      }),
    });
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.get("/dispatches/:dispatchId", (c) => {
  const ctx = c.get("ctx");
  try {
    const dispatch = ctx.issueStore.getDispatch(c.req.param("dispatchId"));
    if (!dispatch) {
      return c.json({ error: "dispatch not found", code: "not_found" }, 404);
    }
    const task = ctx.issueStore.getTask(dispatch.taskId)!;
    const issue = ctx.issueStore.getIssue(task.issueId)!;
    return c.json({
      dispatch,
      task,
      issue,
      progress: ctx.issueStore.listProgressByDispatch(dispatch.id, {
        limit: 200,
      }).nodes,
      messages: ctx.issueStore.listMessages(dispatch.id),
      questions: ctx.issueStore.listQuestions(dispatch.id),
      permissions: ctx.issueDispatcher.listPermissions({
        dispatchId: dispatch.id,
      }),
      workerSession: sessionSummary(ctx, dispatch.workerId),
    });
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.get("/dispatches/:dispatchId/read", async (c) => {
  const ctx = c.get("ctx");
  try {
    const limit = optionalLimit(c);
    return c.json(
      await ctx.issueDispatcher.readDispatch(c.req.param("dispatchId"), {
        ...(limit !== undefined ? { limit } : {}),
      }),
    );
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/dispatches/:dispatchId/send", async (c) => {
  const ctx = c.get("ctx");
  try {
    const actor = actorOf(c);
    const body = await readBody(c);
    const result = await ctx.issueDispatcher.workSend({
      actor,
      dispatchId: c.req.param("dispatchId"),
      text: optionalString(body.text) ?? "",
    });
    return c.json(result);
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/dispatches/:dispatchId/stop", async (c) => {
  const ctx = c.get("ctx");
  try {
    const actor = actorOf(c);
    const body = await readBody(c);
    const result = await ctx.issueDispatcher.workStop({
      actor,
      dispatchId: c.req.param("dispatchId"),
      reason: optionalString(body.reason) ?? "",
    });
    return c.json(result);
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/dispatches/:dispatchId/retry", async (c) => {
  const ctx = c.get("ctx");
  try {
    const actor = actorOf(c);
    const body = await readBody(c);
    const result = await ctx.issueDispatcher.workRetry({
      actor,
      dispatchId: c.req.param("dispatchId"),
      ...(body.workerId !== undefined
        ? { workerId: optionalString(body.workerId) ?? "" }
        : {}),
      ...(body.workdir !== undefined
        ? { workdir: optionalString(body.workdir) ?? "" }
        : {}),
      ...(body.worktree !== undefined ? { worktree: body.worktree as never } : {}),
      ...(body.newWorker === true ? { newWorker: true } : {}),
    });
    return c.json(result);
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/dispatches/:dispatchId/progress", async (c) => {
  const ctx = c.get("ctx");
  try {
    const body = await readBody(c);
    const node = await ctx.issueDispatcher.workProgress({
      dispatchId: c.req.param("dispatchId"),
      text: optionalString(body.text) ?? "",
    });
    return c.json({ node });
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/dispatches/:dispatchId/done", async (c) => {
  const ctx = c.get("ctx");
  try {
    const actor = optionalActorOf(c);
    const body = await readBody(c);
    const result = await ctx.issueDispatcher.workDone({
      dispatchId: c.req.param("dispatchId"),
      outcome: body.outcome as "succeeded" | "failed",
      ...(body.result !== undefined
        ? { result: optionalString(body.result) ?? "" }
        : {}),
      ...(body.files !== undefined
        ? { files: optionalStringArray(body.files) ?? [] }
        : {}),
      ...(body.reason !== undefined
        ? { reason: optionalString(body.reason) ?? "" }
        : {}),
      ...(actor ? { actor } : {}),
    });
    return c.json(result);
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/dispatches/:dispatchId/block", async (c) => {
  const ctx = c.get("ctx");
  try {
    const actor = optionalActorOf(c);
    const body = await readBody(c);
    const result = await ctx.issueDispatcher.workBlock({
      dispatchId: c.req.param("dispatchId"),
      reason: optionalString(body.reason) ?? "",
      ...(actor ? { actor } : {}),
    });
    return c.json(result);
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/dispatches/:dispatchId/ask", async (c) => {
  const ctx = c.get("ctx");
  try {
    const body = await readBody(c);
    const question = await ctx.issueDispatcher.workAsk({
      dispatchId: c.req.param("dispatchId"),
      question: optionalString(body.question) ?? "",
      ...(body.options !== undefined
        ? { options: optionalStringArray(body.options) ?? [] }
        : {}),
    });
    return c.json({ question });
  } catch (err) {
    return failed(c, err);
  }
});

// ---------- permissions ----------

issuesRoutes.get("/permissions", (c) => {
  const ctx = c.get("ctx");
  try {
    return c.json({
      permissions: ctx.issueDispatcher.listPermissions({
        ...(c.req.query("dispatchId")
          ? { dispatchId: c.req.query("dispatchId")! }
          : {}),
        ...(c.req.query("issueId") ? { issueId: c.req.query("issueId")! } : {}),
      }),
    });
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/permissions/:permissionId/resolve", async (c) => {
  const ctx = c.get("ctx");
  try {
    const actor = actorOf(c);
    const body = await readBody(c);
    const dispatchId = optionalString(body.dispatchId) ?? "";
    if (!dispatchId) {
      return c.json(
        { error: "dispatchId required", code: "dispatch_required" },
        400,
      );
    }
    const result = await ctx.issueDispatcher.resolvePermission({
      actor,
      dispatchId,
      permissionId: c.req.param("permissionId"),
      behavior: (body.behavior ?? (body.allow === true ? "allow" : body.deny === true ? "deny" : "")) as
        | "allow"
        | "deny",
      ...(body.message !== undefined
        ? { message: optionalString(body.message) ?? "" }
        : {}),
    });
    return c.json(result);
  } catch (err) {
    return failed(c, err);
  }
});

// ---------- UI / human-only endpoints (no actor check) ----------
//
// The UI confirmation for assistant → manual is a webview concern; the server
// deliberately does not enforce it (see design doc).

const UI_ACTOR = "user" as IssueActorOrUser;

issuesRoutes.post("/user/issues/:id/answer", async (c) => {
  const ctx = c.get("ctx");
  try {
    const body = await readBody(c);
    return c.json({
      issue: ctx.issueService.answer({
        actor: UI_ACTOR,
        issueId: c.req.param("id"),
        text: optionalString(body.text) ?? "",
      }),
    });
  } catch (err) {
    return failed(c, err);
  }
});

/** Let the issue's AI session write a completion conclusion (old close dialog flow). */
issuesRoutes.post("/user/issues/:id/summary", async (c) => {
  const ctx = c.get("ctx");
  try {
    const detail = ctx.issueService.getIssueDetail(c.req.param("id"));
    if (detail.issue.status === "done" || detail.issue.status === "canceled") {
      return c.json({ error: "issue closed", code: "issue_closed" }, 409);
    }
    const askBtw = ctx.runner.askBtw;
    if (!askBtw) {
      return c.json({ error: "askBtw unavailable", code: "summary_unavailable" }, 501);
    }
    const active = detail.dispatches
      .filter((dispatch) => dispatch.status === "pending" || dispatch.status === "dispatched")
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    const workers = [...detail.workers].sort(
      (a, b) =>
        (b.session?.lastActiveAt ?? b.updatedAt) - (a.session?.lastActiveAt ?? a.updatedAt),
    );
    const sessionId = [active?.workerId, ...workers.map((worker) => worker.id), detail.issue.followSessionId]
      .find((id) => Boolean(id && ctx.store.get(id)));
    if (!sessionId) {
      return c.json({ error: "session not open", code: "session_not_open" }, 409);
    }
    const clip = (text: string, max: number) => {
      const chars = [...text];
      return chars.length > max ? `${chars.slice(0, max).join("")}…` : text;
    };
    const description = clip(detail.issue.description.trim(), 2000);
    const tasks = detail.tasks
      .slice(0, 20)
      .map((task) => `- [${task.status}] ${task.title}${task.result ? `：${clip(task.result, 600)}` : ""}`)
      .join("\n");
    const progress = detail.progress
      .slice(0, 15)
      .map((node) => `- ${clip(node.summary, 300)}`)
      .join("\n");
    const prompt = [
      `这条事项的标题是：「${detail.issue.title}」。`,
      description ? `事项描述：\n${description}` : "这条事项没有补充描述。",
      tasks ? `任务情况：\n${tasks}` : "",
      progress ? `最近进展：\n${progress}` : "",
      "用户正在点「完成」关单，这段文字会成为完成结论。",
      "请只给这条事项的最终结论：这件事的答案/结果是什么。",
      "不要复述过程、不要写「我先/我在/我做了」、不要列文件路径或命令；",
      "不要写分支、提交、push、MR、合并状态（如「未 push」「未建 MR」「已 rebase」「待关单」）；用户点完成就代表已经合入，不要再让他确认合并或关单。",
      "用 Markdown 写给人看的最终结论；可以用短列表或表格组织，但不要铺过程。",
    ]
      .filter(Boolean)
      .join("\n");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25_000);
    try {
      const summary = (await askBtw(sessionId, prompt, controller.signal)).trim();
      if (!summary) return c.json({ error: "empty summary", code: "empty_summary" }, 502);
      return c.json({ summary });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err), code: "summary_failed" },
        502,
      );
    } finally {
      clearTimeout(timeout);
    }
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/user/issues/:id/complete", async (c) => {
  const ctx = c.get("ctx");
  try {
    const body = await readBody(c);
    return c.json({
      issue: ctx.issueService.complete({
        actor: UI_ACTOR,
        issueId: c.req.param("id"),
        conclusion: optionalString(body.conclusion) ?? "",
      }),
    });
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/user/issues/:id/cancel", async (c) => {
  const ctx = c.get("ctx");
  try {
    const body = await readBody(c);
    return c.json({
      issue: ctx.issueService.cancel({
        actor: UI_ACTOR,
        issueId: c.req.param("id"),
        cancelReason: optionalString(body.cancelReason) ?? "",
      }),
    });
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/user/issues/:id/reopen", (c) => {
  const ctx = c.get("ctx");
  try {
    return c.json({
      issue: ctx.issueService.reopen({
        actor: UI_ACTOR,
        issueId: c.req.param("id"),
      }),
    });
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/user/issues/:id/follow-mode", async (c) => {
  const ctx = c.get("ctx");
  try {
    const body = await readBody(c);
    const sessionId =
      body.sessionId !== undefined
        ? optionalString(body.sessionId) ?? ""
        : undefined;
    const workdir =
      body.workdir !== undefined
        ? optionalString(body.workdir) ?? ""
        : undefined;
    const prepared = await materializeFollowWorktree(c, {
      mode: body.mode,
      sessionId,
      workdir,
      worktree: body.worktree,
    });
    return c.json(
      ctx.issueService.followMode({
        actor: UI_ACTOR,
        issueId: c.req.param("id"),
        mode: body.mode as "assistant" | "manual",
        ...(sessionId !== undefined ? { sessionId } : {}),
        ...(prepared.workdir !== undefined ? { workdir: prepared.workdir } : {}),
        ...(prepared.worktree !== undefined
          ? { worktree: prepared.worktree as never }
          : {}),
      }),
    );
  } catch (err) {
    return failed(c, err);
  }
});

issuesRoutes.post("/user/issues/:id/follow-session", async (c) => {
  const ctx = c.get("ctx");
  try {
    const body = await readBody(c);
    const sessionId =
      body.sessionId !== undefined
        ? optionalString(body.sessionId) ?? ""
        : undefined;
    const workdir =
      body.workdir !== undefined
        ? optionalString(body.workdir) ?? ""
        : undefined;
    const prepared = await materializeFollowWorktree(c, {
      sessionId,
      workdir,
      worktree: body.worktree,
    });
    return c.json(
      ctx.issueService.bindFollowSession({
        actor: UI_ACTOR,
        issueId: c.req.param("id"),
        ...(sessionId !== undefined ? { sessionId } : {}),
        ...(prepared.workdir !== undefined ? { workdir: prepared.workdir } : {}),
        ...(prepared.worktree !== undefined
          ? { worktree: prepared.worktree as never }
          : {}),
      }),
    );
  } catch (err) {
    return failed(c, err);
  }
});
