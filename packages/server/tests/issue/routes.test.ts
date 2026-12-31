import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHonoApp } from "../../src/app.js";
import { createAppContext, type AppContext } from "../../src/services/appContext.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function initGitRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muse-issue-http-repo-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  execFileSync("git", ["init", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "t"], { cwd: dir });
  fs.writeFileSync(path.join(dir, "README.md"), "hi\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir });
  return dir;
}

function createTestApp() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-issue-http-"));
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "muse-issue-http-work-"));
  const ctx = createAppContext({
    home,
    createAgent: async (opts: { callbacks?: { onLoadingChange?: (loading: boolean) => void } }) => ({
      sendMessage: async () => {
        opts.callbacks?.onLoadingChange?.(false);
      },
      dispose: async () => {},
      getMessages: () => [],
      sessionId: "fake",
    }) as never,
  });
  const app = createHonoApp(ctx);
  cleanups.push(() => {
    ctx.issueDispatcher.stop();
    ctx.automationRuntime.stop();
    ctx.issueStore.close();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(workdir, { recursive: true, force: true });
  });
  return { home, workdir, ctx, app };
}

async function call(
  app: ReturnType<typeof createHonoApp>,
  method: string,
  url: string,
  body?: unknown,
  actor?: string,
) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (actor !== undefined) headers["x-muse-actor"] = actor;
  const response = await app.request(url, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  let json: any;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  return { status: response.status, json };
}

async function createIssue(
  app: ReturnType<typeof createHonoApp>,
  body: Record<string, unknown> = { title: "测试 Issue" },
  actor = "assistant",
) {
  const result = await call(app, "POST", "/issues", body, actor);
  expect(result.status).toBe(201);
  return result.json.issue as { id: string; title: string; status: string };
}

describe("issues HTTP contract", () => {
  it("creates, lists, gets and updates issues with actor checks", async () => {
    const { app } = createTestApp();
    const missingActor = await call(app, "POST", "/issues", { title: "x" });
    expect(missingActor.status).toBe(409);
    expect(missingActor.json.code).toBe("not_follower");

    const issue = await createIssue(app, { title: "修登录", type: "bug", description: "d" });
    expect(issue.status).toBe("pending");

    const list = await call(app, "GET", "/issues");
    expect(list.json.issues.map((entry: { id: string }) => entry.id)).toEqual([issue.id]);

    const updated = await call(
      app,
      "PATCH",
      `/issues/${issue.id}`,
      { title: "新标题" },
      "assistant",
    );
    expect(updated.status).toBe(200);
    expect(updated.json.issue.title).toBe("新标题");
    const denied = await call(app, "PATCH", `/issues/${issue.id}`, { title: "x" }, "nope");
    expect(denied.status).toBe(409);
    expect(denied.json.code).toBe("not_follower");
    const detail = await call(app, "GET", `/issues/${issue.id}`);
    expect(detail.json.issue.title).toBe("新标题");
    expect(detail.json.tasks).toEqual([]);
    expect(detail.json.progress.length).toBeGreaterThan(0);
    expect(detail.json.permissions).toEqual([]);
  });

  it("validates status fields and keeps actor / user paths separate", async () => {
    const { app } = createTestApp();
    const issue = await createIssue(app);

    const missing = await call(
      app,
      "POST",
      `/issues/${issue.id}/status`,
      { status: "waiting" },
      "assistant",
    );
    expect(missing.status).toBe(400);
    expect(missing.json.code).toBe("wait_reason_required");

    const needs = await call(
      app,
      "POST",
      `/issues/${issue.id}/status`,
      {
        status: "needs_you",
        question: { text: "选哪个", options: ["A", "B"] },
      },
      "assistant",
    );
    expect(needs.status).toBe(200);
    expect(needs.json.issue.question.options).toEqual(["A", "B"]);

    // The UI user path submits the answer without an actor header.
    const answer = await call(app, "POST", `/user/issues/${issue.id}/answer`, { text: "A" });
    expect(answer.status).toBe(200);
    expect(answer.json.issue.status).toBe("needs_you");
    expect(answer.json.issue.answer).toBe("A");

    const complete = await call(app, "POST", `/user/issues/${issue.id}/complete`, {
      conclusion: "完成了",
    });
    expect(complete.status).toBe(200);
    expect(complete.json.issue.status).toBe("done");

    // UI user can reopen; assistant can continue.
    const reopened = await call(app, "POST", `/user/issues/${issue.id}/reopen`);
    expect(reopened.json.issue.status).toBe("pending");
    const canceled = await call(
      app,
      "POST",
      `/issues/${issue.id}/cancel`,
      { cancelReason: "不做了" },
      "assistant",
    );
    expect(canceled.status).toBe(200);
    expect(canceled.json.issue.status).toBe("canceled");
    const closed = await call(
      app,
      "POST",
      `/issues/${issue.id}/complete`,
      { conclusion: "x" },
      "assistant",
    );
    expect(closed.status).toBe(409);
    expect(closed.json.code).toBe("issue_closed");
  });

  it("pages progress with limit and before cursor", async () => {
    const { app } = createTestApp();
    const issue = await createIssue(app);
    for (let index = 0; index < 4; index += 1) {
      const result = await call(
        app,
        "POST",
        `/issues/${issue.id}/status`,
        { status: index % 2 === 0 ? "working" : "pending" },
        "assistant",
      );
      expect(result.status).toBe(200);
    }
    const page = await call(app, "GET", `/issues/${issue.id}/progress?limit=2`);
    expect(page.status).toBe(200);
    expect(page.json.nodes).toHaveLength(2);
    expect(page.json.hasMore).toBe(true);
    const older = await call(
      app,
      "GET",
      `/issues/${issue.id}/progress?limit=10&before=${page.json.nodes[1].id}`,
    );
    expect(older.json.nodes.length).toBeGreaterThan(0);
    expect(older.json.hasMore).toBe(false);
    expect(older.json.nodes.map((node: { id: string }) => node.id)).not.toContain(
      page.json.nodes[0].id,
    );
  });

  it("runs the task / dispatch HTTP flow end to end", async () => {
    const { app, workdir } = createTestApp();
    const issue = await createIssue(app);
    const created = await call(
      app,
      "POST",
      `/issues/${issue.id}/tasks`,
      { title: "改代码", spec: "目标" },
      "assistant",
    );
    expect(created.status).toBe(201);
    const task = created.json.task;
    expect(task.status).toBe("ready");

    const list = await call(app, "GET", `/issues/${issue.id}/tasks`);
    expect(list.json.tasks).toHaveLength(1);
    const patched = await call(
      app,
      "PATCH",
      `/tasks/${task.id}`,
      { spec: "新 spec" },
      "assistant",
    );
    expect(patched.json.task.spec).toBe("新 spec");

    const dispatched = await call(
      app,
      "POST",
      `/tasks/${task.id}/dispatch`,
      { workdir },
      "assistant",
    );
    expect(dispatched.status).toBe(200);
    expect(dispatched.json.dispatch.status).toBe("dispatched");
    expect(dispatched.json.task.status).toBe("dispatched");
    const dispatch = dispatched.json.dispatch;

    const dispatchList = await call(app, "GET", `/dispatches?issueId=${issue.id}&active=1`);
    expect(dispatchList.json.dispatches.map((d: { id: string }) => d.id)).toEqual([dispatch.id]);
    const detail = await call(app, "GET", `/dispatches/${dispatch.id}`);
    expect(detail.json.task.id).toBe(task.id);
    expect(detail.json.issue.id).toBe(issue.id);
    expect(detail.json.workerSession.id).toBe(dispatch.workerId);
    expect(Array.isArray(detail.json.messages)).toBe(true);
    expect(Array.isArray(detail.json.questions)).toBe(true);
    expect(detail.json.permissions).toEqual([]);

    const progress = await call(
      app,
      "POST",
      `/dispatches/${dispatch.id}/progress`,
      { text: "第一阶段" },
    );
    expect(progress.status).toBe(200);
    expect(progress.json.node.kind).toBe("worker-progress");
    const asked = await call(
      app,
      "POST",
      `/dispatches/${dispatch.id}/ask`,
      { question: "继续吗", options: ["是", "否"] },
    );
    expect(asked.status).toBe(200);
    expect(asked.json.question.answer).toBeUndefined();
    const send = await call(
      app,
      "POST",
      `/dispatches/${dispatch.id}/send`,
      { text: "补充" },
      "assistant",
    );
    expect(send.status).toBe(200);
    expect(send.json.message.text).toBe("补充");

    const taskDetail = await call(app, "GET", `/tasks/${task.id}`);
    expect(taskDetail.json.progress.length).toBeGreaterThan(0);
    expect(taskDetail.json.dispatches).toHaveLength(1);

    const issueDetail = await call(app, "GET", `/issues/${issue.id}`);
    expect(issueDetail.json.issue.status).toBe("working");
    expect(issueDetail.json.dispatches).toHaveLength(1);
    expect(issueDetail.json.workers).toHaveLength(1);
    expect(issueDetail.json.workers[0].session.id).toBe(dispatch.workerId);
    expect(issueDetail.json.questions).toHaveLength(1);

    const done = await call(app, "POST", `/dispatches/${dispatch.id}/done`, {
      outcome: "succeeded",
      result: "做完了",
    });
    expect(done.status).toBe(200);
    expect(done.json.task.status).toBe("complete");
    expect(done.json.dispatch.status).toBe("completed");

    const after = await call(app, "GET", `/issues/${issue.id}`);
    expect(after.json.deliverables).toEqual([]);
    expect(after.json.questions[0].answer).toBe("补充");

    const read = await call(app, "GET", `/dispatches/${dispatch.id}/read?limit=10`);
    expect(read.status).toBe(200);
    expect(Array.isArray(read.json.messages)).toBe(true);

    const deleted = await call(app, "DELETE", `/tasks/${task.id}`, undefined, "assistant");
    expect(deleted.status).toBe(409);
    expect(deleted.json.code).toBe("task_complete");
  });

  it("returns dispatch_inactive for send and stop after completion", async () => {
    const { app, workdir } = createTestApp();
    const issue = await createIssue(app);
    const task = (
      await call(app, "POST", `/issues/${issue.id}/tasks`, { title: "t" }, "assistant")
    ).json.task;
    const dispatch = (
      await call(app, "POST", `/tasks/${task.id}/dispatch`, { workdir }, "assistant")
    ).json.dispatch;
    await call(
      app,
      "POST",
      `/dispatches/${dispatch.id}/done`,
      { outcome: "failed", reason: "失败" },
      "assistant",
    );
    const send = await call(
      app,
      "POST",
      `/dispatches/${dispatch.id}/send`,
      { text: "x" },
      "assistant",
    );
    expect(send.status).toBe(409);
    expect(send.json.code).toBe("dispatch_inactive");

    const stopped = await call(
      app,
      "POST",
      `/dispatches/${dispatch.id}/stop`,
      { reason: "x" },
      "assistant",
    );
    expect(stopped.status).toBe(409);
    expect(stopped.json.code).toBe("dispatch_inactive");

    const retried = await call(app, "POST", `/dispatches/${dispatch.id}/retry`, {}, "assistant");
    expect(retried.status).toBe(200);
    expect(retried.json.dispatch.id).not.toBe(dispatch.id);
    expect(retried.json.task.status).toBe("dispatched");
  });

  it("enforces the follower after switching to manual and binds follow sessions", async () => {
    const { app, ctx, workdir } = createTestApp();
    const issue = await createIssue(app);
    const followSession = ctx.store.create({
      workdir,
      model: "test-model",
      title: "人工跟进",
    });

    const switched = await call(
      app,
      "POST",
      `/issues/${issue.id}/follow-mode`,
      { mode: "manual", sessionId: followSession.id },
      "assistant",
    );
    expect(switched.status).toBe(200);
    expect(switched.json.issue.followMode).toBe("manual");
    expect(switched.json.issue.followSessionId).toBe(followSession.id);
    expect(switched.json.session.id).toBe(followSession.id);

    const assistantDenied = await call(
      app,
      "POST",
      `/issues/${issue.id}/tasks`,
      { title: "x" },
      "assistant",
    );
    expect(assistantDenied.status).toBe(409);
    expect(assistantDenied.json.code).toBe("not_follower");
    const followerAllowed = await call(
      app,
      "POST",
      `/issues/${issue.id}/tasks`,
      { title: "x" },
      followSession.id,
    );
    expect(followerAllowed.status).toBe(201);

    // The human UI path can switch back to assistant without the actor check.
    const back = await call(app, "POST", `/user/issues/${issue.id}/follow-mode`, {
      mode: "assistant",
    });
    expect(back.status).toBe(200);
    expect(back.json.issue.followMode).toBe("assistant");
    expect(back.json.issue.followSessionId).toBe(followSession.id);

    // The UI path can also bind a follow session directly.
    const other = await createIssue(app, { title: "另一件" });
    const bound = await call(app, "POST", `/user/issues/${other.id}/follow-session`, {
      sessionId: followSession.id,
    });
    expect(bound.status).toBe(409);
    expect(bound.json.code).toBe("follow_session_taken");
  });

  it("lists pending permissions and resolves them with dispatchId", async () => {
    const { app, ctx, workdir } = createTestApp();
    const issue = await createIssue(app);
    const task = (
      await call(app, "POST", `/issues/${issue.id}/tasks`, { title: "t" }, "assistant")
    ).json.task;
    const dispatch = (
      await call(app, "POST", `/tasks/${task.id}/dispatch`, { workdir }, "assistant")
    ).json.dispatch;
    // Fake the runner's permission state for the live worker session.
    (ctx.runner as unknown as { isPermissionPending: () => boolean }).isPermissionPending = () =>
      true;
    ctx.issueDispatcher.handlePermissionRequest(dispatch.workerId, {
      permissionId: "perm-1",
      toolName: "Bash",
      description: "rm -rf /tmp/x",
    });
    const listed = await call(app, "GET", `/permissions?dispatchId=${dispatch.id}`);
    expect(listed.status).toBe(200);
    expect(listed.json.permissions).toHaveLength(1);
    expect(listed.json.permissions[0]).toMatchObject({
      permissionId: "perm-1",
      dispatchId: dispatch.id,
      issueId: issue.id,
      taskId: task.id,
    });
    const detail = await call(app, "GET", `/dispatches/${dispatch.id}`);
    expect(detail.json.permissions).toHaveLength(1);

    const stranger = await call(
      app,
      "POST",
      `/permissions/perm-1/resolve`,
      { dispatchId: dispatch.id, behavior: "allow" },
      "stranger",
    );
    expect(stranger.status).toBe(409);
    expect(stranger.json.code).toBe("not_follower");

    // respondPermission on the real runner has no pending entry; stub it.
    (ctx.runner as unknown as { respondPermission: () => Promise<{ ok: true }> }).respondPermission =
      async () => ({ ok: true });
    const resolved = await call(
      app,
      "POST",
      `/permissions/perm-1/resolve`,
      { dispatchId: dispatch.id, behavior: "deny", message: "不行" },
      "assistant",
    );
    expect(resolved.status).toBe(200);
    expect(resolved.json.behavior).toBe("deny");
    expect((await call(app, "GET", `/permissions?dispatchId=${dispatch.id}`)).json.permissions).toEqual(
      [],
    );
  });

  it("groups issues with workers/follow sessions and keeps them out of the workspace", async () => {
    const { app, ctx, workdir } = createTestApp();
    const issue = await createIssue(app, { title: "分组的事" });
    const task = (
      await call(app, "POST", `/issues/${issue.id}/tasks`, { title: "t" }, "assistant")
    ).json.task;
    const dispatch = (
      await call(app, "POST", `/tasks/${task.id}/dispatch`, { workdir }, "assistant")
    ).json.dispatch;
    const followSession = ctx.store.create({
      workdir,
      model: "test-model",
      title: "跟进会话",
    });
    await call(
      app,
      "POST",
      `/issues/${issue.id}/follow-mode`,
      { mode: "manual", sessionId: followSession.id },
      "assistant",
    );
    const grouped = await call(app, "GET", "/sessions?grouped=1");
    expect(grouped.status).toBe(200);
    const group = grouped.json.issueGroups.find(
      (entry: { issueId: string }) => entry.issueId === issue.id,
    );
    expect(group).toMatchObject({
      issueId: issue.id,
      title: "分组的事",
      type: "work",
      status: "working",
      followMode: "manual",
      followSessionId: followSession.id,
    });
    expect(group.taskCounts).toMatchObject({ total: 1, dispatched: 1 });
    expect(group.sessions.map((session: { id: string }) => session.id)).toContain(dispatch.workerId);
    expect(group.sessions.map((session: { id: string }) => session.id)).toContain(followSession.id);
    expect(group.priority).toBeUndefined();
    expect(group.items).toBeUndefined();
    expect(group.latestProgress).toBeTruthy();
    const owned = new Set([dispatch.workerId, followSession.id]);
    for (const session of [...grouped.json.recent, ...grouped.json.pinned]) {
      expect(owned.has(session.id)).toBe(false);
    }
    const plain = await call(app, "GET", "/sessions");
    expect(plain.json.sessions.some((session: { id: string }) => owned.has(session.id))).toBe(false);
  });
  it("drafts a completion conclusion via the bound follow session", async () => {
    const { app, ctx, workdir } = createTestApp();
    const issue = await createIssue(app);
    const followSession = ctx.store.create({
      workdir,
      model: "test-model",
      title: "人工跟进",
    });
    await call(
      app,
      "POST",
      `/issues/${issue.id}/follow-mode`,
      { mode: "manual", sessionId: followSession.id },
      "assistant",
    );
    const askBtw = vi.fn(async () => "## 最终结论\n\n已修复并交付。");
    (ctx.runner as unknown as { askBtw?: typeof askBtw }).askBtw = askBtw;
    const result = await call(app, "POST", `/user/issues/${issue.id}/summary`);
    expect(result.status).toBe(200);
    expect(result.json.summary).toContain("已修复并交付");
    expect(askBtw).toHaveBeenCalledTimes(1);
    expect(askBtw.mock.calls[0]?.[0]).toBe(followSession.id);
    expect(String(askBtw.mock.calls[0]?.[1])).toContain("最终结论");
  });


  it("creates manual-follow and worker worktrees and removes them on issue close", async () => {
    const { app, ctx } = createTestApp();

    const followIssue = await createIssue(app, { title: "人工跟进 worktree" });
    const followRepo = initGitRepo();
    const followResult = await call(
      app,
      "POST",
      `/issues/${followIssue.id}/follow-mode`,
      { mode: "manual", workdir: followRepo, worktree: {} },
      "assistant",
    );
    expect(followResult.status).toBe(200);
    const followSession = ctx.store.get(followResult.json.session.id)!;
    expect(followSession.worktreeName).toBeTruthy();
    expect(followSession.workdir).not.toBe(followRepo);
    expect(fs.existsSync(followSession.workdir)).toBe(true);
    await call(
      app,
      "POST",
      `/issues/${followIssue.id}/status`,
      { status: "done", conclusion: "完成", userConfirmed: true },
      followSession.id,
    );
    await expect.poll(() => fs.existsSync(followSession.workdir)).toBe(false);

    const workerIssue = await createIssue(app, { title: "worker worktree" });
    const workerRepo = initGitRepo();
    const taskResult = await call(
      app,
      "POST",
      `/issues/${workerIssue.id}/tasks`,
      { title: "改代码" },
      "assistant",
    );
    const workerResult = await call(
      app,
      "POST",
      `/tasks/${taskResult.json.task.id}/dispatch`,
      { workdir: workerRepo, worktree: {} },
      "assistant",
    );
    expect(workerResult.status).toBe(200);
    const worker = ctx.issueStore.getWorker(workerResult.json.dispatch.workerId)!;
    expect(worker.worktree?.name).toBeTruthy();
    expect(worker.workdir).not.toBe(workerRepo);
    expect(fs.existsSync(worker.workdir)).toBe(true);
    const closed = await call(
      app,
      "POST",
      `/issues/${workerIssue.id}/status`,
      { status: "done", conclusion: "完成" },
      "assistant",
    );
    expect(closed.status).toBe(200);
    await expect.poll(() => fs.existsSync(worker.workdir)).toBe(false);
  });
});
