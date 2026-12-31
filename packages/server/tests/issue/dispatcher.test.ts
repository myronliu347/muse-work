import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createDispatcherEnv,
  makeSession,
  tempDir,
  type DispatcherEnv,
} from "./helpers.js";
import { isIssueError } from "../../src/services/issue/errors.js";
import { saveScenarioModelsFile } from "../../src/services/agentConfig.js";
import { WORKER_STALL_MS } from "../../src/services/issue/dispatcher.js";

const envs: DispatcherEnv[] = [];

function env(opts: { now?: () => number } = {}): DispatcherEnv {
  const created = createDispatcherEnv(opts);
  envs.push(created);
  return created;
}

afterEach(() => {
  for (const current of envs.splice(0)) current.close();
});

function initGitRepo(dir: string): void {
  execFileSync("git", ["init", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "t"], { cwd: dir });
  fs.writeFileSync(path.join(dir, "README.md"), "hi\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir });
}

function expectIssueError(fn: () => unknown, code: string) {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(isIssueError(caught)).toBe(true);
  expect((caught as { code: string }).code).toBe(code);
}

async function expectAsyncIssueError(fn: () => Promise<unknown>, code: string) {
  let caught: unknown;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  expect(isIssueError(caught)).toBe(true);
  expect((caught as { code: string }).code).toBe(code);
}

function makeTask(current: DispatcherEnv, title = "改代码") {
  const issue = current.service.createIssue({ title: "做一件事", description: "背景" });
  const task = current.service.createTask({
    actor: "assistant",
    issueId: issue.id,
    title,
    spec: "目标：改代码\n验收：测试通过",
  });
  return { issue, task };
}

async function startTask(current: DispatcherEnv, title = "改代码") {
  const { issue, task } = makeTask(current, title);
  const result = await current.dispatcher.workStart({
    actor: "assistant",
    taskId: task.id,
    workdir: current.workdir,
  });
  return { issue, task, ...result };
}

describe("issue dispatcher", () => {
  it("work start creates a worker session and moves pending → dispatched", async () => {
    const current = env();
    const { issue, task } = makeTask(current);
    const result = await current.dispatcher.workStart({
      actor: "assistant",
      taskId: task.id,
      workdir: current.workdir,
    });
    expect(result.dispatch.status).toBe("dispatched");
    expect(result.task.status).toBe("dispatched");
    expect(current.store.getIssue(issue.id)?.status).toBe("working");
    const workers = current.store.listWorkers(issue.id);
    expect(workers).toHaveLength(1);
    expect(current.sessions.get(workers[0]!.id)?.workdir).toBe(current.workdir);
    expect(current.fake.sent).toHaveLength(1);
    const sent = current.fake.sent[0]!;
    expect(sent.sessionId).toBe(workers[0]!.id);
    expect(sent.content).toContain(result.dispatch.id);
    expect(sent.content).toContain(task.id);
    expect(sent.content).toContain(issue.id);
    expect(sent.content).toContain("测试通过");
    expect(
      current.store.listProgress(issue.id).nodes.some(
        (node) => node.kind === "dispatch-started" && node.dispatchId === result.dispatch.id,
      ),
    ).toBe(true);
  });

  it("reuses an idle worker and requires a workdir for a new one", async () => {
    const current = env();
    const { issue, task } = makeTask(current, "一");
    await expectAsyncIssueError(
      () => current.dispatcher.workStart({ actor: "assistant", taskId: task.id }),
      "workdir_required",
    );
    const first = await current.dispatcher.workStart({
      actor: "assistant",
      taskId: task.id,
      workdir: current.workdir,
    });
    expect(first.workerReused).toBe(false);
    await current.dispatcher.workDone({
      dispatchId: first.dispatch.id,
      outcome: "succeeded",
      result: "ok",
    });
    const second = await current.service.createTask({
      actor: "assistant",
      issueId: issue.id,
      title: "二",
    });
    const reused = await current.dispatcher.workStart({
      actor: "assistant",
      taskId: second.id,
    });
    expect(reused.workerReused).toBe(true);
    expect(reused.dispatch.workerId).toBe(first.dispatch.workerId);
    expect(current.store.listWorkers(issue.id)).toHaveLength(1);
  });

  it("reuses an idle worker even when workdir is repeated, unless newWorker is explicit", async () => {
    const current = env();
    const { issue, task } = makeTask(current, "一");
    const first = await current.dispatcher.workStart({
      actor: "assistant",
      taskId: task.id,
      workdir: current.workdir,
    });
    await current.dispatcher.workDone({
      dispatchId: first.dispatch.id,
      outcome: "succeeded",
      result: "ok",
    });

    const second = await current.service.createTask({
      actor: "assistant",
      issueId: issue.id,
      title: "二",
    });
    const reused = await current.dispatcher.workStart({
      actor: "assistant",
      taskId: second.id,
      workdir: current.workdir,
    });
    expect(reused.dispatch.workerId).toBe(first.dispatch.workerId);
    expect(current.store.listWorkers(issue.id)).toHaveLength(1);
    await current.dispatcher.workDone({
      dispatchId: reused.dispatch.id,
      outcome: "succeeded",
      result: "ok",
    });

    const third = await current.service.createTask({
      actor: "assistant",
      issueId: issue.id,
      title: "三",
    });
    await expectAsyncIssueError(
      () =>
        current.dispatcher.workStart({
          actor: "assistant",
          taskId: third.id,
          newWorker: true,
        }),
      "workdir_required",
    );
    const fresh = await current.dispatcher.workStart({
      actor: "assistant",
      taskId: third.id,
      workdir: current.workdir,
      newWorker: true,
    });
    expect(fresh.workerReused).toBe(false);
    expect(fresh.dispatch.workerId).not.toBe(first.dispatch.workerId);
    expect(current.store.listWorkers(issue.id)).toHaveLength(2);
  });

  it("refuses tasks whose deps are incomplete and non-follower actors", async () => {
    const current = env();
    const { issue, task } = makeTask(current);
    const dep = await current.service.createTask({
      actor: "assistant",
      issueId: issue.id,
      title: "dep",
      deps: [task.id],
    });
    await expectAsyncIssueError(
      () =>
        current.dispatcher.workStart({
          actor: "assistant",
          taskId: dep.id,
          workdir: current.workdir,
        }),
      "task_not_startable",
    );
    await expectAsyncIssueError(
      () =>
        current.dispatcher.workStart({
          actor: { sessionId: "not-a-follower" },
          taskId: task.id,
          workdir: current.workdir,
        }),
      "not_follower",
    );
    await current.dispatcher.workStart({
      actor: "assistant",
      taskId: task.id,
      workdir: current.workdir,
    });
    const second = await current.service.createTask({
      actor: "assistant",
      issueId: issue.id,
      title: "x",
    });
    await current.service.setStatus({
      actor: "assistant",
      issueId: issue.id,
      status: "done",
      conclusion: "done",
    });
    await expectAsyncIssueError(
      () =>
        current.dispatcher.workStart({
          actor: "assistant",
          taskId: second.id,
          workdir: current.workdir,
        }),
      "issue_not_startable",
    );
  });

  it("rolls back the pending dispatch when sending to the worker fails", async () => {
    const current = env();
    const { issue, task } = makeTask(current);
    current.fake.failSend = "worker unavailable";
    let caught: unknown;
    try {
      await current.dispatcher.workStart({
        actor: "assistant",
        taskId: task.id,
        workdir: current.workdir,
      });
    } catch (err) {
      caught = err;
    }
    expect(isIssueError(caught)).toBe(true);
    expect((caught as { code: string }).code).toBe("dispatch_send_failed");
    const dispatches = current.store.listDispatches({ taskId: task.id });
    expect(dispatches).toHaveLength(1);
    expect(dispatches[0]?.status).toBe("failed");
    expect(dispatches[0]?.reason).toContain("worker unavailable");
    expect(current.store.getTask(task.id)?.status).toBe("ready");
    expect(current.store.getIssue(issue.id)?.status).toBe("pending");
  });

  it("worker done succeeded completes task + dispatch, validates files, is idempotent", async () => {
    const current = env();
    const { issue, task, dispatch } = await startTask(current);
    const file = path.join(tempDir("muse-result-"), "out.md");
    fs.writeFileSync(file, "result", "utf8");
    expectAsyncIssueError(
      () =>
        current.dispatcher.workDone({
          dispatchId: dispatch.id,
          outcome: "succeeded",
          result: "ok",
          files: ["relative.md"],
        }),
      "invalid_files",
    );
    const done = await current.dispatcher.workDone({
      dispatchId: dispatch.id,
      outcome: "succeeded",
      result: "做完了",
      files: [file],
    });
    expect(done.task).toMatchObject({ status: "complete", result: "做完了", files: [file] });
    expect(done.dispatch.status).toBe("completed");
    expect(done.dispatch.result).toBe("做完了");
    const notices = current.notices.filter((notice) => notice.kind === "workerTurn");
    expect(notices).toHaveLength(1);
    expect((notices[0]!.payload as { outcome: string }).outcome).toBe("succeeded");
    expect(
      current.store
        .listProgress(issue.id)
        .nodes.some((node) => node.kind === "artifact-added" && node.detail === file),
    ).toBe(true);

    // Same result again is idempotent (no new notice).
    const again = await current.dispatcher.workDone({
      dispatchId: dispatch.id,
      outcome: "succeeded",
      result: "做完了",
    });
    expect(again.dispatch.status).toBe("completed");
    expect(current.notices.filter((notice) => notice.kind === "workerTurn")).toHaveLength(1);
    await expectAsyncIssueError(
      () =>
        current.dispatcher.workDone({
          dispatchId: dispatch.id,
          outcome: "succeeded",
          result: "另一个结果",
        }),
      "dispatch_result_conflict",
    );
    // A conflicting outcome on the completed dispatch is rejected and does not touch the task.
    await expectAsyncIssueError(
      () =>
        current.dispatcher.workDone({
          dispatchId: dispatch.id,
          outcome: "failed",
          reason: "late",
        }),
      "dispatch_result_conflict",
    );
    expect(current.store.getTask(task.id)?.status).toBe("complete");
  });

  it("records one artifact progress for a multi-file work done", async () => {
    const current = env();
    const { issue, task, dispatch } = await startTask(current);
    const dir = tempDir("muse-results-");
    const first = path.join(dir, "a.md");
    const second = path.join(dir, "b.md");
    fs.writeFileSync(first, "a", "utf8");
    fs.writeFileSync(second, "b", "utf8");

    const done = await current.dispatcher.workDone({
      dispatchId: dispatch.id,
      outcome: "succeeded",
      result: "ok",
      files: [first, second],
    });
    expect(done.task.files).toEqual([first, second]);
    const artifacts = current.store
      .listProgress(issue.id)
      .nodes.filter((node) => node.kind === "artifact-added");
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]).toMatchObject({
      taskId: task.id,
      dispatchId: dispatch.id,
      summary: "交付 2 个文件：a.md、b.md",
      detail: `${first}\n${second}`,
    });
  });

  it("worker done failed / block settle dispatch and task", async () => {
    const current = env();
    const first = await startTask(current, "一");
    const failed = await current.dispatcher.workDone({
      dispatchId: first.dispatch.id,
      outcome: "failed",
      reason: "编译失败",
    });
    expect(failed.task).toMatchObject({ status: "failed", reason: "编译失败" });
    expect(failed.dispatch).toMatchObject({ status: "failed", reason: "编译失败" });
    // Repeat the same failure is idempotent.
    await current.dispatcher.workDone({
      dispatchId: first.dispatch.id,
      outcome: "failed",
      reason: "编译失败",
    });
    await expectAsyncIssueError(
      () =>
        current.dispatcher.workDone({
          dispatchId: first.dispatch.id,
          outcome: "failed",
          reason: "别的原因",
        }),
      "dispatch_inactive",
    );

    const second = await current.service.createTask({
      actor: "assistant",
      issueId: first.issue.id,
      title: "二",
    });
    const started = await current.dispatcher.workStart({
      actor: "assistant",
      taskId: second.id,
      workerId: first.dispatch.workerId,
    });
    const blocked = await current.dispatcher.workBlock({
      dispatchId: started.dispatch.id,
      reason: "等外部",
    });
    expect(blocked.task).toMatchObject({ status: "blocked", reason: "等外部" });
    expect(blocked.dispatch).toMatchObject({ status: "failed", reason: "等外部" });
    const outcome = current.notices
      .filter((notice) => notice.kind === "workerTurn")
      .map((notice) => (notice.payload as { outcome: string }).outcome);
    expect(outcome).toEqual(["failed", "blocked"]);
  });

  it("work send records a message, touches activity, and answers a pending question", async () => {
    const current = env();
    const { issue, dispatch } = await startTask(current);
    const question = await current.dispatcher.workAsk({
      dispatchId: dispatch.id,
      question: "用哪个库？",
      options: ["A", "B"],
    });
    expect(question.answer).toBeUndefined();
    expect(current.notices.some((notice) => notice.kind === "workerQuestion")).toBe(true);
    const before = current.store.getDispatch(dispatch.id)!;
    const sent = await current.dispatcher.workSend({
      actor: "assistant",
      dispatchId: dispatch.id,
      text: "用 A",
    });
    expect(sent.message.text).toBe("用 A");
    expect(current.store.listMessages(dispatch.id)).toHaveLength(1);
    expect(current.store.getQuestion(question.id)?.answer).toBe("用 A");
    expect(current.store.getQuestion(question.id)?.answeredAt).toBeTypeOf("number");
    expect(current.store.getDispatch(dispatch.id)?.lastActivityAt).toBeGreaterThanOrEqual(
      before.lastActivityAt,
    );
    const kinds = current.store.listProgress(issue.id).nodes.map((node) => node.kind);
    expect(kinds).toContain("dispatch-message");
    expect(kinds).toContain("question-answered");
    expect(current.fake.sent.at(-1)?.content).toBe("用 A");
  });

  it("turns ending with idle/error leave state alone; pending ask and permission suppress idle", async () => {
    const current = env();
    const { task, dispatch } = await startTask(current);
    await current.dispatcher.workAsk({ dispatchId: dispatch.id, question: "q" });
    const beforeAsk = current.notices.filter((notice) => notice.kind === "workerTurn").length;
    await current.dispatcher.handleTurnSettled(dispatch.workerId, { ok: true });
    expect(current.notices.filter((notice) => notice.kind === "workerTurn")).toHaveLength(beforeAsk);
    expect(current.store.getTask(task.id)?.status).toBe("dispatched");

    current.fake.pending.add(`${dispatch.workerId}:perm-1`);
    current.dispatcher.handlePermissionRequest(dispatch.workerId, {
      permissionId: "perm-1",
      toolName: "Bash",
      description: "rm -rf",
    });
    // answer the question through the send path
    await current.dispatcher.workSend({
      actor: "assistant",
      dispatchId: dispatch.id,
      text: "answer",
    });
    await current.dispatcher.handleTurnSettled(dispatch.workerId, { ok: true });
    // permission is still pending → no worker-turn yet
    expect(current.notices.filter((notice) => notice.kind === "workerTurn")).toHaveLength(beforeAsk);

    const info = current.dispatcher.listPermissions({ dispatchId: dispatch.id });
    expect(info).toHaveLength(1);
    expect(info[0]).toMatchObject({
      permissionId: "perm-1",
      dispatchId: dispatch.id,
      taskId: task.id,
      toolName: "Bash",
    });
    expect(current.notices.some((notice) => notice.kind === "permission")).toBe(true);

    await current.dispatcher.resolvePermission({
      actor: "assistant",
      dispatchId: dispatch.id,
      permissionId: "perm-1",
      behavior: "deny",
      message: "不行",
    });
    expect(current.fake.respondCalls.at(-1)).toMatchObject({
      permissionId: "perm-1",
      behavior: "deny",
    });
    expect(current.dispatcher.listPermissions({ dispatchId: dispatch.id })).toHaveLength(0);

    current.fake.messages = [
      { role: "assistant", blocks: [{ type: "text", content: "这一轮做了一半" }] },
    ];
    await current.dispatcher.handleTurnSettled(dispatch.workerId, { ok: true });
    const turns = current.notices
      .filter((notice) => notice.kind === "workerTurn")
      .map((notice) => notice.payload as { outcome: string; summary?: string });
    expect(turns.at(-1)).toMatchObject({ outcome: "idle" });
    expect(turns.at(-1)?.summary).toContain("做了一半");
    expect(current.store.getTask(task.id)?.status).toBe("dispatched");
    expect(current.store.getDispatch(dispatch.id)?.status).toBe("dispatched");

    await current.dispatcher.handleTurnSettled(dispatch.workerId, { ok: false, error: "boom" });
    const errorTurn = current.notices
      .filter((notice) => notice.kind === "workerTurn")
      .at(-1)!.payload as { outcome: string; reason?: string };
    expect(errorTurn).toMatchObject({ outcome: "error", reason: "boom" });
    expect(current.store.getTask(task.id)?.status).toBe("dispatched");
  });

  it("rejects permission resolution from a non-follower and inactive permissions", async () => {
    const current = env();
    const { dispatch } = await startTask(current);
    current.fake.pending.add(`${dispatch.workerId}:perm-x`);
    current.dispatcher.handlePermissionRequest(dispatch.workerId, {
      permissionId: "perm-x",
      toolName: "Bash",
      description: "ls",
    });
    await expectAsyncIssueError(
      () =>
        current.dispatcher.resolvePermission({
          actor: { sessionId: "stranger" },
          dispatchId: dispatch.id,
          permissionId: "perm-x",
          behavior: "allow",
        }),
      "not_follower",
    );
    await current.dispatcher.resolvePermission({
      actor: "assistant",
      dispatchId: dispatch.id,
      permissionId: "perm-x",
      behavior: "allow",
    });
    await expectAsyncIssueError(
      () =>
        current.dispatcher.resolvePermission({
          actor: "assistant",
          dispatchId: dispatch.id,
          permissionId: "perm-x",
          behavior: "allow",
        }),
      "permission_inactive",
    );
  });

  it("work stop fails dispatch + task and aborts the worker", async () => {
    const current = env();
    const { task, dispatch } = await startTask(current);
    await expectAsyncIssueError(
      () =>
        current.dispatcher.workStop({
          actor: "assistant",
          dispatchId: dispatch.id,
          reason: " ",
        }),
      "reason_required",
    );
    const stopped = await current.dispatcher.workStop({
      actor: "assistant",
      dispatchId: dispatch.id,
      reason: "不做了",
    });
    expect(stopped.task).toMatchObject({ status: "failed", reason: "不做了" });
    expect(stopped.dispatch).toMatchObject({ status: "failed", reason: "不做了" });
    expect(current.fake.aborts).toContain(dispatch.workerId);
    await expectAsyncIssueError(
      () =>
        current.dispatcher.workSend({
          actor: "assistant",
          dispatchId: dispatch.id,
          text: "hi",
        }),
      "dispatch_inactive",
    );
    // stopping again reports inactive
    await expectAsyncIssueError(
      () =>
        current.dispatcher.workStop({
          actor: "assistant",
          dispatchId: dispatch.id,
          reason: "x",
        }),
      "dispatch_inactive",
    );
  });

  it("work retry starts a new attempt on the failed dispatch's worker", async () => {
    const current = env();
    const { task, dispatch } = await startTask(current);
    await current.dispatcher.workDone({
      dispatchId: dispatch.id,
      outcome: "failed",
      reason: "失败",
    });
    const retried = await current.dispatcher.workRetry({
      actor: "assistant",
      dispatchId: dispatch.id,
    });
    expect(retried.dispatch.id).not.toBe(dispatch.id);
    expect(retried.dispatch.workerId).toBe(dispatch.workerId);
    expect(retried.workerReused).toBe(true);
    expect(retried.dispatch.status).toBe("dispatched");
    expect(retried.task.status).toBe("dispatched");
    expect(current.store.listDispatches({ taskId: task.id })).toHaveLength(2);
    // A completed/active dispatch cannot be retried.
    await expectAsyncIssueError(
      () =>
        current.dispatcher.workRetry({
          actor: "assistant",
          dispatchId: retried.dispatch.id,
        }),
      "dispatch_not_failed",
    );
  });

  it("work progress records a worker-progress node without waking the follower", async () => {
    const current = env();
    const { issue, dispatch } = await startTask(current);
    const node = await current.dispatcher.workProgress({
      dispatchId: dispatch.id,
      text: "第一阶段完成",
    });
    expect(node).toMatchObject({
      kind: "worker-progress",
      dispatchId: dispatch.id,
      summary: "第一阶段完成",
    });
    expect(current.notices.some((notice) => notice.kind === "workerTurn")).toBe(false);
    const byDispatch = current.store.listProgressByDispatch(dispatch.id).nodes;
    expect(byDispatch.map((entry) => entry.id)).toContain(node.id);
    expect(current.store.listProgressByTask(dispatch.taskId).nodes.length).toBeGreaterThan(0);
    expect(issue.id).toBeTruthy();
  });

  it("work read returns the worker transcript page and errors when the worker is gone", async () => {
    const current = env();
    const { dispatch } = await startTask(current);
    current.fake.messages = Array.from({ length: 5 }, (_, index) => ({
      role: "assistant",
      blocks: [{ type: "text", content: `m${index}` }],
    }));
    const page = await current.dispatcher.readDispatch(dispatch.id, { limit: 2 });
    expect(page.messages).toHaveLength(2);
    expect(page.hasMore).toBe(true);
    current.sessions.delete(dispatch.workerId);
    await expectAsyncIssueError(
      () => current.dispatcher.readDispatch(dispatch.id),
      "worker_unavailable",
    );
  });

  it("reminds the follower once per silence window after 30 minutes", async () => {
    let clock = 1_000_000;
    const current = env({ now: () => clock });
    const { dispatch } = await startTask(current);
    clock += WORKER_STALL_MS - 1;
    await current.dispatcher.checkStalled();
    expect(current.notices.some((notice) => notice.kind === "workerStalled")).toBe(false);
    clock += 1;
    await current.dispatcher.checkStalled();
    expect(current.notices.filter((notice) => notice.kind === "workerStalled")).toHaveLength(1);
    await current.dispatcher.checkStalled();
    expect(current.notices.filter((notice) => notice.kind === "workerStalled")).toHaveLength(1);
    // New activity resets the window.
    await current.dispatcher.workProgress({ dispatchId: dispatch.id, text: "still here" });
    clock += WORKER_STALL_MS;
    await current.dispatcher.checkStalled();
    expect(current.notices.filter((notice) => notice.kind === "workerStalled")).toHaveLength(2);
    // Stalled does not change any state.
    expect(current.store.getDispatch(dispatch.id)?.status).toBe("dispatched");
  });

  it("startup scan keeps recoverable dispatches, fails lost workers, and clears pending ones", async () => {
    const current = env();
    const { issue, task, dispatch } = await startTask(current);
    // Worker session still exists → keep it.
    await current.dispatcher.recoverActiveDispatches();
    expect(current.store.getDispatch(dispatch.id)?.status).toBe("dispatched");

    // A second active dispatch whose worker session disappeared.
    const secondTask = await current.service.createTask({
      actor: "assistant",
      issueId: issue.id,
      title: "二",
    });
    const worker2 = makeSession(current, { title: "worker2" });
    current.store.createWorker({
      sessionId: worker2.id,
      issueId: issue.id,
      workdir: current.workdir,
    });
    const lost = current.store.createDispatch({
      taskId: secondTask.id,
      workerId: worker2.id,
      specSnapshot: "",
    });
    current.store.updateDispatch(lost.id, { status: "dispatched" });
    current.store.setTaskStatus(secondTask.id, { status: "dispatched" });
    current.sessions.delete(worker2.id);
    await current.dispatcher.recoverActiveDispatches();
    expect(current.store.getDispatch(lost.id)).toMatchObject({
      status: "failed",
      reason: "worker_lost",
    });
    expect(current.store.getTask(secondTask.id)?.status).toBe("ready");
    const lostTurn = current.notices
      .filter((notice) => notice.kind === "workerTurn")
      .at(-1)!.payload as { outcome: string; reason?: string; dispatchId: string };
    expect(lostTurn).toMatchObject({
      outcome: "error",
      reason: "worker_lost",
      dispatchId: lost.id,
    });

    // A pending dispatch left over from a crash is failed, task untouched.
    const thirdTask = await current.service.createTask({
      actor: "assistant",
      issueId: issue.id,
      title: "三",
    });
    current.store.updateDispatch(dispatch.id, { status: "failed", reason: "done" });
    current.store.setTaskStatus(task.id, { status: "failed", reason: "done" });
    const worker3 = makeSession(current, { title: "worker3" });
    current.store.createWorker({
      sessionId: worker3.id,
      issueId: issue.id,
      workdir: current.workdir,
    });
    const pending = current.store.createDispatch({
      taskId: thirdTask.id,
      workerId: worker3.id,
      specSnapshot: "",
    });
    await current.dispatcher.recoverActiveDispatches();
    expect(current.store.getDispatch(pending.id)).toMatchObject({
      status: "failed",
      reason: "dispatch_interrupted",
    });
    expect(current.store.getTask(thirdTask.id)?.status).toBe("ready");
  });

  it("worker reports on an expired dispatch are rejected after a retry", async () => {
    const current = env();
    const { task, dispatch } = await startTask(current);
    await current.dispatcher.workStop({
      actor: "assistant",
      dispatchId: dispatch.id,
      reason: "停",
    });
    const retried = await current.dispatcher.workRetry({
      actor: "assistant",
      dispatchId: dispatch.id,
    });
    await expectAsyncIssueError(
      () =>
        current.dispatcher.workDone({
          dispatchId: dispatch.id,
          outcome: "succeeded",
          result: "late",
        }),
      "dispatch_inactive",
    );
    expect(current.store.getTask(task.id)?.status).toBe("dispatched");
    const done = await current.dispatcher.workDone({
      dispatchId: retried.dispatch.id,
      outcome: "succeeded",
      result: "ok",
    });
    expect(done.task.status).toBe("complete");
  });

  it("uses the issue-exec scenario for new worker sessions", async () => {
    const current = env();
    saveScenarioModelsFile(
      { version: 1, models: { "issue-exec": "worker-scenario-model" } },
      current.home,
    );
    const { issue } = await startTask(current);
    const worker = current.store.listWorkers(issue.id)[0]!;
    expect(current.sessions.get(worker.id)?.model).toBe("worker-scenario-model");
  });

  it("creates a worktree and starts the new worker in its path", async () => {
    const current = env();
    const repo = tempDir("muse-issue-worktree-repo-");
    try {
      initGitRepo(repo);
      const issue = current.service.createIssue({ title: "用 worktree" });
      const task = current.service.createTask({
        actor: "assistant",
        issueId: issue.id,
        title: "改代码",
      });
      const result = await current.dispatcher.workStart({
        actor: "assistant",
        taskId: task.id,
        workdir: repo,
        worktree: { name: "issue-wt", branch: "issue-branch", baseBranch: "main" },
      });
      const worker = current.store.getWorker(result.dispatch.workerId)!;
      expect(worker.worktree).toMatchObject({
        name: "issue-wt",
        branch: "issue-branch",
        baseBranch: "main",
      });
      expect(worker.workdir).not.toBe(repo);
      expect(fs.existsSync(worker.workdir)).toBe(true);
      expect(current.sessions.get(worker.id)?.workdir).toBe(worker.workdir);
      expect(current.sessions.get(worker.id)?.worktreeName).toBe("issue-wt");
      expect(
        execFileSync("git", ["-C", worker.workdir, "rev-parse", "--abbrev-ref", "HEAD"], {
          encoding: "utf8",
        }).trim(),
      ).toBe("issue-branch");
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it("does not reuse a worker whose workdir disappeared after closing and reopening", async () => {
    const current = env();
    const repo = tempDir("muse-issue-worktree-reopen-");
    try {
      initGitRepo(repo);
      const issue = current.service.createIssue({ title: "重开" });
      const firstTask = current.service.createTask({
        actor: "assistant",
        issueId: issue.id,
        title: "一",
      });
      const first = await current.dispatcher.workStart({
        actor: "assistant",
        taskId: firstTask.id,
        workdir: repo,
        worktree: {},
      });
      const worker = current.store.getWorker(first.dispatch.workerId)!;
      current.service.complete({ actor: "assistant", issueId: issue.id, conclusion: "完成" });
      // The real server removes the Issue worktree on close; emulate its result.
      fs.rmSync(worker.workdir, { recursive: true, force: true });
      current.service.reopen({ actor: "assistant", issueId: issue.id });

      const retry = await expectAsyncIssueError(
        () => current.dispatcher.workRetry({ actor: "assistant", dispatchId: first.dispatch.id }),
        "workdir_required",
      );
      expect(retry).toBeUndefined();

      const secondTask = current.service.createTask({
        actor: "assistant",
        issueId: issue.id,
        title: "二",
      });
      await expectAsyncIssueError(
        () =>
          current.dispatcher.workStart({
            actor: "assistant",
            taskId: secondTask.id,
          }),
        "workdir_required",
      );
      const second = await current.dispatcher.workStart({
        actor: "assistant",
        taskId: secondTask.id,
        workdir: repo,
        worktree: {},
      });
      expect(second.dispatch.workerId).not.toBe(worker.id);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});
