import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createCoreEnv,
  makeSession,
  tempDir,
  type CoreEnv,
} from "./helpers.js";
import { isIssueError } from "../../src/services/issue/errors.js";

const envs: CoreEnv[] = [];

function env(): CoreEnv {
  const created = createCoreEnv();
  envs.push(created);
  return created;
}

afterEach(() => {
  for (const current of envs.splice(0)) current.close();
});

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

function dispatchedScenario(current: CoreEnv) {
  const issue = current.service.createIssue({ title: "做一件事", description: "desc" });
  const task = current.service.createTask({
    actor: "assistant",
    issueId: issue.id,
    title: "改代码",
    spec: "spec",
  });
  const workerSession = makeSession(current, { title: "worker" });
  const worker = current.store.createWorker({
    sessionId: workerSession.id,
    issueId: issue.id,
    workdir: current.workdir,
  });
  const dispatch = current.store.createDispatch({
    taskId: task.id,
    workerId: worker.id,
    specSnapshot: task.spec,
  });
  current.store.updateDispatch(dispatch.id, { status: "dispatched" });
  current.store.setTaskStatus(task.id, { status: "dispatched" });
  current.store.setIssueState(issue.id, { status: "working" });
  return { issue, task, worker, dispatch, workerSession };
}

describe("issue service", () => {
  it("creates issues and tasks with progress records", () => {
    const current = env();
    const issue = current.service.createIssue({
      actor: "assistant",
      title: " 标题 ",
      description: "描述",
      type: "bug",
    });
    expect(issue.status).toBe("pending");
    expect(issue.type).toBe("bug");
    const task = current.service.createTask({
      actor: "assistant",
      issueId: issue.id,
      title: "T1",
      spec: "do",
    });
    expect(task.status).toBe("ready");
    const progress = current.store.listProgress(issue.id).nodes.map((node) => node.kind);
    expect(progress).toContain("issue-created");
    expect(progress).toContain("task-created");

    const updated = current.service.updateIssue({
      actor: "assistant",
      issueId: issue.id,
      title: "新标题",
    });
    expect(updated.title).toBe("新标题");
    expect(() =>
      current.service.createIssue({ actor: "assistant", title: "  " }),
    ).toThrow(/title required/);
  });

  it("marks a worker whose workdir has been removed", () => {
    const current = env();
    const issue = current.service.createIssue({ title: "worktree 已删除" });
    const workerSession = makeSession(current, { title: "worker" });
    const workdir = tempDir("muse-issue-worker-gone-");
    const worker = current.store.createWorker({
      sessionId: workerSession.id,
      issueId: issue.id,
      workdir,
    });
    const existing = current.service
      .getIssueDetail(issue.id)
      .workers.find((entry) => entry.id === worker.id);
    expect(existing?.workdirExists).toBe(true);

    fs.rmSync(workdir, { recursive: true, force: true });
    const missing = current.service
      .getIssueDetail(issue.id)
      .workers.find((entry) => entry.id === worker.id);
    expect(missing?.workdirExists).toBe(false);
  });

  it("returns the latest 30 progress nodes and an accurate hasMore flag", () => {
    const current = env();
    const issue = current.service.createIssue({ title: "t" });
    // createIssue already writes one progress node.
    for (let index = 0; index < 34; index += 1) {
      current.store.addProgress({
        issueId: issue.id,
        kind: "issue-status",
        summary: `p${index}`,
      });
    }
    const detail = current.service.getIssueDetail(issue.id);
    expect(detail.progress).toHaveLength(30);
    expect(detail.progress[0]?.summary).toBe("p33");
    expect(detail.progressHasMore).toBe(true);

    const exact = current.service.createIssue({ title: "exact" });
    for (let index = 0; index < 29; index += 1) {
      current.store.addProgress({
        issueId: exact.id,
        kind: "issue-status",
        summary: `q${index}`,
      });
    }
    const exactDetail = current.service.getIssueDetail(exact.id);
    expect(exactDetail.progress).toHaveLength(30);
    expect(exactDetail.progressHasMore).toBe(false);
  });

  it("enforces the current follower on coordinator writes", () => {
    const current = env();
    const issue = current.service.createIssue({ title: "t" });
    const followerSession = makeSession(current, { title: "follow" });

    // assistant mode: a session id is not the follower
    expectIssueError(
      () =>
        current.service.createTask({
          actor: { sessionId: followerSession.id },
          issueId: issue.id,
          title: "x",
        }),
      "not_follower",
    );

    current.service.followMode({
      actor: "assistant",
      issueId: issue.id,
      mode: "manual",
      sessionId: followerSession.id,
    });
    // manual mode: the assistant is no longer the follower
    expectIssueError(
      () => current.service.createTask({ actor: "assistant", issueId: issue.id, title: "x" }),
      "not_follower",
    );
    const task = current.service.createTask({
      actor: { sessionId: followerSession.id },
      issueId: issue.id,
      title: "x",
    });
    expect(task.status).toBe("ready");
    // Reads are not actor-checked, but the task exists.
    expect(current.service.getTask(task.id).title).toBe("x");

    // A session bound to another issue cannot be bound again.
    const other = current.service.createIssue({ title: "other" });
    expectIssueError(
      () =>
        current.service.followMode({
          actor: "assistant",
          issueId: other.id,
          mode: "manual",
          sessionId: followerSession.id,
        }),
      "follow_session_taken",
    );
  });

  it("validates status-specific fields and clears them when leaving", () => {
    const current = env();
    const issue = current.service.createIssue({ title: "t" });
    expectIssueError(
      () => current.service.setStatus({ actor: "assistant", issueId: issue.id, status: "waiting" }),
      "wait_reason_required",
    );
    expectIssueError(
      () =>
        current.service.setStatus({
          actor: "assistant",
          issueId: issue.id,
          status: "needs_you",
          question: { text: "q", options: ["a"] },
        }),
      "question_options",
    );
    expectIssueError(
      () => current.service.setStatus({ actor: "assistant", issueId: issue.id, status: "done" }),
      "conclusion_required",
    );
    expectIssueError(
      () => current.service.setStatus({ actor: "assistant", issueId: issue.id, status: "canceled" }),
      "cancel_reason_required",
    );

    const waiting = current.service.setStatus({
      actor: "assistant",
      issueId: issue.id,
      status: "waiting",
      waitReason: "等外部",
    });
    expect(waiting.waitReason).toBe("等外部");
    const needs = current.service.setStatus({
      actor: "assistant",
      issueId: issue.id,
      status: "needs_you",
      question: { text: "选哪个", options: ["A", "B"] },
    });
    expect(needs.question).toEqual({ text: "选哪个", options: ["A", "B"] });
    expect(needs.waitReason).toBeUndefined();
    // waiting again must pass the reason explicitly
    expectIssueError(
      () => current.service.setStatus({ actor: "assistant", issueId: issue.id, status: "waiting" }),
      "wait_reason_required",
    );
  });

  it("stores a needs_you answer without changing state and notifies the follower", () => {
    const current = env();
    const issue = current.service.createIssue({ title: "t" });
    current.service.setStatus({
      actor: "assistant",
      issueId: issue.id,
      status: "needs_you",
      question: { text: "选哪个", options: ["A", "B"] },
    });
    const answered = current.service.answer({
      actor: "assistant",
      issueId: issue.id,
      text: "B",
    });
    expect(answered.status).toBe("needs_you");
    expect(answered.answer).toBe("B");
    expect(answered.question?.text).toBe("选哪个");
    expect(current.notices.some((notice) => notice.kind === "issueAnswer")).toBe(true);
    expect(
      current.store.listProgress(issue.id).nodes.some((node) => node.kind === "question-answered"),
    ).toBe(true);
    // Leaving needs_you clears question and answer.
    const working = current.service.setStatus({
      actor: "assistant",
      issueId: issue.id,
      status: "working",
    });
    expect(working.question).toBeUndefined();
    expect(working.answer).toBeUndefined();
    expectIssueError(
      () => current.service.answer({ actor: "assistant", issueId: issue.id, text: "x" }),
      "not_needs_you",
    );
  });

  it("done fails only dispatched tasks, aborts workers, and notifies issue-closed", () => {
    const current = env();
    const { issue, task, dispatch, workerSession } = dispatchedScenario(current);
    const pending = current.service.createTask({
      actor: "assistant",
      issueId: issue.id,
      title: "blocked by dep",
      deps: [task.id],
    });
    const blocked = current.service.createTask({ actor: "assistant", issueId: issue.id, title: "B" });
    current.service.setTaskStatus({
      actor: "assistant",
      taskId: blocked.id,
      status: "blocked",
      reason: "等外部",
    });
    const complete = current.service.createTask({ actor: "assistant", issueId: issue.id, title: "C" });
    current.service.setTaskStatus({
      actor: "assistant",
      taskId: complete.id,
      status: "complete",
      result: "ok",
    });

    const done = current.service.complete({
      actor: "assistant",
      issueId: issue.id,
      conclusion: "做完了",
    });
    expect(done.status).toBe("done");
    expect(done.conclusion).toBe("做完了");
    expect(
      current.store
        .listProgress(issue.id)
        .nodes.find((node) => node.kind === "issue-status" && node.summary.includes("已完成"))
        ?.detail,
    ).toBeUndefined();
    expect(current.store.getTask(task.id)).toMatchObject({
      status: "failed",
      reason: "Issue 已完成",
    });
    expect(current.store.getTask(pending.id)?.status).toBe("pending");
    expect(current.store.getTask(blocked.id)?.status).toBe("blocked");
    expect(current.store.getTask(complete.id)?.status).toBe("complete");
    expect(current.store.getDispatch(dispatch.id)?.status).toBe("failed");
    expect(current.aborted).toContain(workerSession.id);
    expect(
      current.notices.some(
        (notice) =>
          notice.kind === "issueClosed" &&
          (notice.payload as { issue: { status: string } }).issue.status === "done",
      ),
    ).toBe(true);

    // Editing a closed issue requires reopen; updating conclusion requires the same text.
    expectIssueError(
      () =>
        current.service.setStatus({
          actor: "assistant",
          issueId: issue.id,
          status: "pending",
        }),
      "issue_closed",
    );
    expect(
      current.service.complete({ actor: "assistant", issueId: issue.id, conclusion: "做完了" }).status,
    ).toBe("done");
    expectIssueError(
      () =>
        current.service.complete({
          actor: "assistant",
          issueId: issue.id,
          conclusion: "另一个结论",
        }),
      "issue_closed",
    );
  });

  it("canceled fails every unfinished task but keeps complete tasks", () => {
    const current = env();
    const { issue, task, dispatch } = dispatchedScenario(current);
    const pending = current.service.createTask({
      actor: "assistant",
      issueId: issue.id,
      title: "pending",
      deps: [task.id],
    });
    const complete = current.service.createTask({
      actor: "assistant",
      issueId: issue.id,
      title: "done",
    });
    current.service.setTaskStatus({
      actor: "assistant",
      taskId: complete.id,
      status: "complete",
      result: "ok",
    });
    const canceled = current.service.cancel({
      actor: "assistant",
      issueId: issue.id,
      cancelReason: "先不做",
    });
    expect(canceled.status).toBe("canceled");
    expect(current.store.getTask(task.id)).toMatchObject({ status: "failed", reason: "先不做" });
    expect(current.store.getTask(pending.id)).toMatchObject({
      status: "failed",
      reason: "先不做",
    });
    expect(current.store.getTask(complete.id)?.status).toBe("complete");
    expect(current.store.getDispatch(dispatch.id)?.status).toBe("failed");
  });

  it("reopens done/canceled issues to pending without touching tasks", () => {
    const current = env();
    const { issue, task } = dispatchedScenario(current);
    current.service.complete({ actor: "assistant", issueId: issue.id, conclusion: "ok" });
    const taskStatus = current.store.getTask(task.id)?.status;
    const reopened = current.service.reopen({ actor: "assistant", issueId: issue.id });
    expect(reopened.status).toBe("pending");
    expect(reopened.conclusion).toBeUndefined();
    expect(current.store.getTask(task.id)?.status).toBe(taskStatus);
    expect(current.notices.some((notice) => notice.kind === "issueChanged")).toBe(true);
    expectIssueError(
      () => current.service.reopen({ actor: "assistant", issueId: issue.id }),
      "not_closed",
    );
  });

  it("validates task complete/files and auto-readies dependents", () => {
    const current = env();
    const issue = current.service.createIssue({ title: "t" });
    const a = current.service.createTask({ actor: "assistant", issueId: issue.id, title: "A" });
    const b = current.service.createTask({
      actor: "assistant",
      issueId: issue.id,
      title: "B",
      deps: [a.id],
    });
    expect(b.status).toBe("pending");
    expectIssueError(
      () =>
        current.service.setTaskStatus({
          actor: "assistant",
          taskId: a.id,
          status: "dispatched",
        }),
      "use_work_start",
    );
    expectIssueError(
      () =>
        current.service.setTaskStatus({
          actor: "assistant",
          taskId: a.id,
          status: "complete",
        }),
      "result_required",
    );
    const file = path.join(tempDir("muse-file-"), "result.md");
    fs.writeFileSync(file, "x", "utf8");
    expectIssueError(
      () =>
        current.service.setTaskStatus({
          actor: "assistant",
          taskId: a.id,
          status: "complete",
          result: "ok",
          files: [file, "/no/such/file"],
        }),
      "invalid_files",
    );
    const completed = current.service.setTaskStatus({
      actor: "assistant",
      taskId: a.id,
      status: "complete",
      result: "ok",
      files: [file],
    });
    expect(completed.files).toEqual([file]);
    expect(current.store.getTask(b.id)?.status).toBe("ready");
    const detail = current.service.getIssueDetail(issue.id);
    expect(detail.progress.some((node) => node.kind === "artifact-added")).toBe(true);
    expect(detail.deliverables.map((item) => item.path)).toContain(file);
  });

  it("records one artifact progress for all files delivered by a task completion", () => {
    const current = env();
    const issue = current.service.createIssue({ title: "t" });
    const task = current.service.createTask({
      actor: "assistant",
      issueId: issue.id,
      title: "交付",
    });
    const dir = tempDir("muse-files-");
    const first = path.join(dir, "one.md");
    const second = path.join(dir, "two.md");
    fs.writeFileSync(first, "1", "utf8");
    fs.writeFileSync(second, "2", "utf8");

    const completed = current.service.setTaskStatus({
      actor: "assistant",
      taskId: task.id,
      status: "complete",
      result: "ok",
      files: [first, second],
    });
    expect(completed.files).toEqual([first, second]);
    const artifacts = current.store
      .listProgress(issue.id)
      .nodes.filter((node) => node.kind === "artifact-added");
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]).toMatchObject({
      taskId: task.id,
      summary: "交付 2 个文件：one.md、two.md",
      detail: `${first}\n${second}`,
    });
  });

  it("freezes spec/deps while dispatched but allows title edits", () => {
    const current = env();
    const { task } = dispatchedScenario(current);
    expectIssueError(
      () =>
        current.service.updateTask({
          actor: "assistant",
          taskId: task.id,
          spec: "new",
        }),
      "task_frozen",
    );
    const titled = current.service.updateTask({
      actor: "assistant",
      taskId: task.id,
      title: "新标题",
    });
    expect(titled.title).toBe("新标题");
  });

  it("guards task deletion (dispatched, complete, dependencies)", () => {
    const current = env();
    const { issue, task } = dispatchedScenario(current);
    expectIssueError(
      () => current.service.deleteTask({ actor: "assistant", taskId: task.id }),
      "task_dispatched",
    );
    current.service.setTaskStatus({
      actor: "assistant",
      taskId: task.id,
      status: "failed",
      reason: "stop",
    });
    const dependent = current.service.createTask({
      actor: "assistant",
      issueId: issue.id,
      title: "depends",
      deps: [task.id],
    });
    expectIssueError(
      () => current.service.deleteTask({ actor: "assistant", taskId: task.id }),
      "task_has_dependents",
    );
    const leaf = current.service.createTask({ actor: "assistant", issueId: issue.id, title: "leaf" });
    current.service.deleteTask({ actor: "assistant", taskId: leaf.id });
    expect(current.store.getTask(leaf.id)).toBeUndefined();
    current.service.setTaskStatus({
      actor: "assistant",
      taskId: dependent.id,
      status: "failed",
      reason: "x",
    });
    const done = current.service.createTask({ actor: "assistant", issueId: issue.id, title: "done" });
    current.service.setTaskStatus({
      actor: "assistant",
      taskId: done.id,
      status: "complete",
      result: "ok",
    });
    expectIssueError(
      () => current.service.deleteTask({ actor: "assistant", taskId: done.id }),
      "task_complete",
    );
  });

  it("aborts the worker when a follower moves a dispatched task off dispatched", () => {
    const current = env();
    const { issue, task, dispatch, workerSession } = dispatchedScenario(current);
    const failed = current.service.setTaskStatus({
      actor: "assistant",
      taskId: task.id,
      status: "failed",
      reason: "不做了",
    });
    expect(failed.status).toBe("failed");
    expect(current.store.getDispatch(dispatch.id)?.status).toBe("failed");
    expect(current.store.getDispatch(dispatch.id)?.reason).toBe("不做了");
    expect(current.aborted).toContain(workerSession.id);
    expect(issue.id).toBeTruthy();
  });

  it("switches follow mode, keeps the binding, and sends snapshots", () => {
    const current = env();
    const issue = current.service.createIssue({ title: "t" });
    const follower = makeSession(current, { title: "人工跟进" });
    const result = current.service.followMode({
      actor: "assistant",
      issueId: issue.id,
      mode: "manual",
      sessionId: follower.id,
    });
    expect(result.issue.followMode).toBe("manual");
    expect(result.issue.followSessionId).toBe(follower.id);
    expect(result.session?.id).toBe(follower.id);
    expect(
      current.notices.filter((notice) => notice.kind === "issueSnapshot"),
    ).toHaveLength(1);

    // worker sessions cannot follow
    const worker = makeSession(current, { title: "worker" });
    current.store.createWorker({
      sessionId: worker.id,
      issueId: issue.id,
      workdir: current.workdir,
    });
    const other = current.service.createIssue({ title: "other" });
    expectIssueError(
      () =>
        current.service.followMode({
          actor: "assistant",
          issueId: other.id,
          mode: "manual",
          sessionId: worker.id,
        }),
      "session_is_worker",
    );

    // manual → assistant keeps followSessionId
    const back = current.service.followMode({
      actor: { sessionId: follower.id },
      issueId: issue.id,
      mode: "assistant",
    });
    expect(back.issue.followMode).toBe("assistant");
    expect(back.issue.followSessionId).toBe(follower.id);
    expect(
      current.notices.filter((notice) => notice.kind === "issueSnapshot").length,
    ).toBeGreaterThanOrEqual(2);
    const detail = current.service.getIssueDetail(issue.id);
    expect(detail.workers.map((entry) => entry.id)).toContain(worker.id);
    const snapshot = current.service.getSnapshot(issue.id);
    expect(snapshot.issue.id).toBe(issue.id);
  });

  it("requires an explicit user confirmation before a manual follower closes an issue", () => {
    const current = env();
    const issue = current.service.createIssue({ title: "t" });
    const follower = makeSession(current, { title: "人工跟进" });
    current.service.followMode({
      actor: "assistant",
      issueId: issue.id,
      mode: "manual",
      sessionId: follower.id,
    });
    const actor = { sessionId: follower.id };

    expectIssueError(
      () =>
        current.service.setStatus({
          actor,
          issueId: issue.id,
          status: "done",
          conclusion: "自己判断做完了",
        }),
      "user_confirmation_required",
    );
    expect(current.store.getIssue(issue.id)?.status).toBe("pending");

    const done = current.service.setStatus({
      actor,
      issueId: issue.id,
      status: "done",
      conclusion: "用户确认完成",
      confirmed: true,
    });
    expect(done.status).toBe("done");

    current.service.reopen({ actor, issueId: issue.id });
    expectIssueError(
      () =>
        current.service.cancel({
          actor,
          issueId: issue.id,
          cancelReason: "自动取消",
        }),
      "user_confirmation_required",
    );
  });

  it("creates a follow session from a workdir and rejects unbound manual", () => {
    const current = env();
    const issue = current.service.createIssue({ title: "t" });
    expectIssueError(
      () =>
        current.service.followMode({
          actor: "assistant",
          issueId: issue.id,
          mode: "manual",
        }),
      "follow_session_required",
    );
    const created = current.service.followMode({
      actor: "assistant",
      issueId: issue.id,
      mode: "manual",
      workdir: current.workdir,
    });
    expect(created.issue.followSessionId).toBeTruthy();
    expect(current.sessions.get(created.issue.followSessionId!)?.workdir).toBe(current.workdir);
    // The new follow session can act as the follower.
    const task = current.service.createTask({
      actor: { sessionId: created.issue.followSessionId! },
      issueId: issue.id,
      title: "from follow",
    });
    expect(task.title).toBe("from follow");
  });
});

describe("issue worktree cleanup", () => {
  it("runs cleanup after closing as done or canceled", async () => {
    const cleaned: string[] = [];
    const current = createCoreEnv({
      cleanupWorktrees: (issue) => {
        cleaned.push(issue.id);
      },
    });
    envs.push(current);

    const done = current.service.createIssue({ title: "done" });
    current.service.setStatus({
      actor: "assistant",
      issueId: done.id,
      status: "done",
      conclusion: "完成",
    });
    await expect.poll(() => cleaned).toEqual([done.id]);

    const canceled = current.service.createIssue({ title: "canceled" });
    current.service.setStatus({
      actor: "assistant",
      issueId: canceled.id,
      status: "canceled",
      cancelReason: "不做了",
    });
    await expect.poll(() => cleaned).toEqual([done.id, canceled.id]);
  });
});

describe("manual Issue deliverables", () => {
  it("lets the manual follower register and remove a real file", () => {
    const current = env();
    const issue = current.service.createIssue({ title: "方案" });
    const follower = makeSession(current, { title: "人工跟进" });
    current.service.followMode({
      actor: "assistant",
      issueId: issue.id,
      mode: "manual",
      sessionId: follower.id,
    });
    const file = path.join(current.workdir, "plan.md");
    fs.writeFileSync(file, "方案正文", "utf8");

    const added = current.service.addDeliverable({
      actor: { sessionId: follower.id },
      issueId: issue.id,
      path: file,
      note: "方案文档",
    });
    expect(added).toMatchObject({ path: file, source: "manual", note: "方案文档" });
    expect(current.service.getIssueDetail(issue.id).deliverables).toContainEqual(added);
    expect(
      current.store
        .listProgress(issue.id)
        .nodes.some((node) => node.kind === "artifact-added" && node.detail === file),
    ).toBe(true);

    expectIssueError(
      () =>
        current.service.addDeliverable({
          actor: { sessionId: follower.id },
          issueId: issue.id,
          path: file,
        }),
      "deliverable_exists",
    );
    expectIssueError(
      () =>
        current.service.addDeliverable({
          actor: "assistant",
          issueId: issue.id,
          path: file,
        }),
      "not_follower",
    );
    expectIssueError(
      () =>
        current.service.addDeliverable({
          actor: { sessionId: follower.id },
          issueId: issue.id,
          path: "/no/such/plan.md",
        }),
      "invalid_files",
    );

    expect(
      current.service.removeDeliverable({
        actor: { sessionId: follower.id },
        issueId: issue.id,
        path: file,
      }),
    ).toBe(true);
    expect(current.service.getIssueDetail(issue.id).deliverables).toEqual([]);
  });
});
