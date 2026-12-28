import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createIssueStore } from "../../src/services/issue/store.js";
import type { IssueStoreEvent } from "../../src/services/issue/types.js";

const homes: string[] = [];
const stores: Array<{ close(): void }> = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  homes.push(dir);
  return dir;
}

function openStore(home: string, now?: () => number) {
  const store = createIssueStore({ home, ...(now ? { now } : {}) });
  stores.push(store);
  return store;
}

function tempFile(home: string, name: string): string {
  const file = path.join(home, name);
  fs.writeFileSync(file, "content", "utf8");
  return file;
}

afterEach(() => {
  for (const store of stores.splice(0)) {
    try {
      store.close();
    } catch {
      /* already closed */
    }
  }
  for (const home of homes.splice(0)) {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

describe("issue SQLite store", () => {
  it("creates the schema and persists issues, tasks and progress across reopen", () => {
    const home = tempDir("muse-issue-store-");
    const store = openStore(home);
    const issue = store.createIssue({ title: " 修登录 ", type: "bug", description: "d" });
    expect(issue.title).toBe("修登录");
    expect(issue.status).toBe("pending");
    expect(issue.followMode).toBe("assistant");
    const task = store.createTask({ issueId: issue.id, title: "改代码", spec: "s" });
    expect(task.status).toBe("ready");
    store.addProgress({ issueId: issue.id, kind: "task-created", summary: "新建", taskId: task.id });
    store.close();
    stores.pop();

    const reopened = openStore(home);
    expect(reopened.getIssue(issue.id)?.title).toBe("修登录");
    expect(reopened.getTask(task.id)?.spec).toBe("s");
    expect(reopened.listProgress(issue.id).nodes[0]?.summary).toBe("新建");
  });

  it("clears status-exclusive fields when the issue leaves a status", () => {
    const home = tempDir("muse-issue-store-");
    const store = openStore(home);
    const issue = store.createIssue({ title: "t" });

    store.setIssueState(issue.id, {
      status: "needs_you",
      question: { text: "选哪个", options: ["a", "b"] },
    });
    let current = store.setIssueAnswer(issue.id, "a");
    expect(current?.answer).toBe("a");

    current = store.setIssueState(issue.id, { status: "waiting", waitReason: "等外部" });
    expect(current?.waitReason).toBe("等外部");
    expect(current?.question).toBeUndefined();
    expect(current?.answer).toBeUndefined();

    current = store.setIssueState(issue.id, {
      status: "done",
      conclusion: "完成了",
    });
    expect(current?.conclusion).toBe("完成了");
    expect(current?.waitReason).toBeUndefined();

    const reopened = store.reopenIssue(issue.id);
    expect(reopened?.status).toBe("pending");
    expect(reopened?.conclusion).toBeUndefined();
    expect(reopened?.cancelReason).toBeUndefined();
  });

  it("validates required issue status fields and question options", () => {
    const home = tempDir("muse-issue-store-");
    const store = openStore(home);
    const issue = store.createIssue({ title: "t" });
    expect(() => store.setIssueState(issue.id, { status: "waiting" })).toThrow(/waitReason/);
    expect(() => store.setIssueState(issue.id, { status: "done" })).toThrow(/conclusion/);
    expect(() => store.setIssueState(issue.id, { status: "canceled" })).toThrow(/cancelReason/);
    expect(() =>
      store.setIssueState(issue.id, {
        status: "needs_you",
        question: { text: "q", options: ["only-one"] },
      }),
    ).toThrow(/2-4 options/);
    expect(() =>
      store.setIssueState(issue.id, {
        status: "needs_you",
        question: { text: "q", options: ["a", "a"] },
      }),
    ).toThrow(/unique/);
    expect(() => store.createIssue({ title: "x", type: "nope" as never })).toThrow(/type must/);
  });

  it("enforces a single issue per follow session", () => {
    const home = tempDir("muse-issue-store-");
    const store = openStore(home);
    const a = store.createIssue({ title: "a" });
    const b = store.createIssue({ title: "b" });
    store.updateIssue(a.id, { followMode: "manual", followSessionId: "sess-1" });
    expect(store.getIssueByFollowSession("sess-1")?.id).toBe(a.id);
    expect(() =>
      store.updateIssue(b.id, { followMode: "manual", followSessionId: "sess-1" }),
    ).toThrow(/already bound/);
  });

  it("validates deps and recomputes only pending/ready tasks when deps change", () => {
    const home = tempDir("muse-issue-store-");
    const store = openStore(home);
    const issue = store.createIssue({ title: "t" });
    const other = store.createIssue({ title: "other" });
    const a = store.createTask({ issueId: issue.id, title: "A" });
    const b = store.createTask({ issueId: issue.id, title: "B", deps: [a.id] });
    expect(b.status).toBe("pending");

    expect(() => store.createTask({ issueId: issue.id, title: "x", deps: ["nope"] })).toThrow(
      /unknown dependency/,
    );
    expect(() => store.createTask({ issueId: issue.id, title: "x", deps: [a.id, a.id] })).not.toThrow();
    expect(() => store.updateTask(b.id, { deps: [b.id] })).toThrow(/itself/);
    const foreign = store.createTask({ issueId: other.id, title: "F" });
    expect(() => store.updateTask(b.id, { deps: [foreign.id] })).toThrow(/unknown dependency/);

    // Cycle: A depends on B while B depends on A.
    expect(() => store.updateTask(a.id, { deps: [b.id] })).toThrow(/cycle/);

    // Completing A makes B ready.
    store.setTaskStatus(a.id, { status: "complete", result: "ok" });
    expect(store.getTask(b.id)?.status).toBe("ready");
    store.setTaskStatus(b.id, { status: "complete", result: "ok" });
    const c = store.createTask({ issueId: issue.id, title: "C", deps: [a.id] });
    expect(c.status).toBe("ready");
    // Reverting A does not revert the already complete B, but it puts an
    // unfinished (ready) downstream task back to pending.
    store.setTaskStatus(a.id, { status: "ready" });
    expect(store.getTask(b.id)?.status).toBe("complete");
    expect(store.getTask(c.id)?.status).toBe("pending");
  });

  it("requires result/reason and validates deliverable files", () => {
    const home = tempDir("muse-issue-store-");
    const store = openStore(home);
    const issue = store.createIssue({ title: "t" });
    const task = store.createTask({ issueId: issue.id, title: "A" });
    expect(() => store.setTaskStatus(task.id, { status: "complete" })).toThrow(/result/);
    expect(() => store.setTaskStatus(task.id, { status: "failed" })).toThrow(/reason/);
    expect(() => store.setTaskStatus(task.id, { status: "blocked" })).toThrow(/reason/);
    expect(() =>
      store.setTaskStatus(task.id, { status: "complete", result: "ok", files: ["relative.txt"] }),
    ).toThrow(/absolute/);
    expect(() =>
      store.setTaskStatus(task.id, {
        status: "complete",
        result: "ok",
        files: ["/definitely/missing/file.txt"],
      }),
    ).toThrow(/does not exist/);
    const file = tempFile(home, "deliverable.md");
    const complete = store.setTaskStatus(task.id, {
      status: "complete",
      result: "ok",
      files: [file],
    });
    expect(complete?.files).toEqual([file]);
    // Leaving complete clears result/files.
    const ready = store.setTaskStatus(task.id, { status: "ready" });
    expect(ready?.files).toBeUndefined();
    expect(ready?.result).toBeUndefined();
  });

  it("aggregates deliverables across complete tasks and dedupes by path", () => {
    const home = tempDir("muse-issue-store-");
    const store = openStore(home);
    const issue = store.createIssue({ title: "t" });
    const file = tempFile(home, "report.md");
    const t1 = store.createTask({ issueId: issue.id, title: "一" });
    const t2 = store.createTask({ issueId: issue.id, title: "二" });
    store.setTaskStatus(t1.id, { status: "complete", result: "ok", files: [file] });
    store.setTaskStatus(t2.id, { status: "complete", result: "ok", files: [file] });
    const deliverables = store.listDeliverables(issue.id);
    expect(deliverables).toEqual([
      { path: file, taskId: t2.id, taskTitle: "二", completedAt: expect.any(Number) },
    ]);
    // A pending task's files are not included.
    const t3 = store.createTask({ issueId: issue.id, title: "三" });
    store.setTaskStatus(t3.id, { status: "blocked", reason: "wait" });
    expect(store.listDeliverables(issue.id)).toHaveLength(1);
  });

  it("allows only one active dispatch per task and per worker, with cascade delete", () => {
    const home = tempDir("muse-issue-store-");
    const workdir = tempDir("muse-issue-workdir-");
    const store = openStore(home);
    const issue = store.createIssue({ title: "t" });
    const task = store.createTask({ issueId: issue.id, title: "A" });
    const second = store.createTask({ issueId: issue.id, title: "B" });
    const worker = store.createWorker({ sessionId: "worker-1", issueId: issue.id, workdir });
    const worker2 = store.createWorker({ sessionId: "worker-2", issueId: issue.id, workdir });
    const dispatch = store.createDispatch({
      taskId: task.id,
      workerId: worker.id,
      specSnapshot: task.spec,
    });
    expect(dispatch.status).toBe("pending");
    expect(() =>
      store.createDispatch({ taskId: task.id, workerId: worker2.id, specSnapshot: "" }),
    ).toThrow(/active dispatch/);
    expect(() =>
      store.createDispatch({ taskId: second.id, workerId: worker.id, specSnapshot: "" }),
    ).toThrow(/worker .* active/);

    store.updateDispatch(dispatch.id, { status: "failed", reason: "x" });
    const retry = store.createDispatch({
      taskId: task.id,
      workerId: worker.id,
      specSnapshot: "",
    });
    expect(retry.status).toBe("pending");
    store.addProgress({
      issueId: issue.id,
      kind: "dispatch-started",
      summary: "start",
      taskId: task.id,
      dispatchId: retry.id,
    });
    expect(store.listProgressByDispatch(retry.id).nodes).toHaveLength(1);
    store.deleteTask(task.id);
    expect(store.getDispatch(retry.id)).toBeUndefined();
    expect(store.listProgress(issue.id).nodes.some((node) => node.summary === "start")).toBe(false);
  });

  it("rejects a worker workdir that does not exist", () => {
    const home = tempDir("muse-issue-store-");
    const store = openStore(home);
    const issue = store.createIssue({ title: "t" });
    expect(() =>
      store.createWorker({ sessionId: "s", issueId: issue.id, workdir: "/no/such/dir" }),
    ).toThrow(/workdir not found/);
  });

  it("pages progress with a before cursor, newest first", () => {
    const home = tempDir("muse-issue-store-");
    let tick = 1000;
    const store = openStore(home, () => (tick += 1));
    const issue = store.createIssue({ title: "t" });
    const nodes = Array.from({ length: 5 }, (_, index) =>
      store.addProgress({ issueId: issue.id, kind: "issue-status", summary: `n${index}` }),
    );
    const first = store.listProgress(issue.id, { limit: 2 });
    expect(first.nodes.map((node) => node.summary)).toEqual(["n4", "n3"]);
    expect(first.hasMore).toBe(true);
    const second = store.listProgress(issue.id, { limit: 2, before: first.nodes[1]!.id });
    expect(second.nodes.map((node) => node.summary)).toEqual(["n2", "n1"]);
    const third = store.listProgress(issue.id, { limit: 2, before: second.nodes[1]!.id });
    expect(third.nodes.map((node) => node.summary)).toEqual(["n0"]);
    expect(third.hasMore).toBe(false);
    expect(nodes).toHaveLength(5);
  });

  it("tracks lastActivityAt and emits created/status/reopened events", () => {
    const home = tempDir("muse-issue-store-");
    let tick = 100;
    const store = openStore(home, () => (tick += 10));
    const events: IssueStoreEvent[] = [];
    store.subscribe((event) => events.push(event));
    const issue = store.createIssue({ title: "t" });
    store.setIssueState(issue.id, { status: "working" });
    store.setIssueState(issue.id, { status: "done", conclusion: "done" });
    store.reopenIssue(issue.id);
    expect(events.map((event) => event.type)).toEqual([
      "created",
      "status",
      "status",
      "reopened",
    ]);
    expect(events[1]).toMatchObject({ from: "pending" });

    const workdir = tempDir("muse-issue-workdir-");
    const task = store.createTask({ issueId: issue.id, title: "A" });
    const worker = store.createWorker({ sessionId: "w", issueId: issue.id, workdir });
    const dispatch = store.createDispatch({ taskId: task.id, workerId: worker.id, specSnapshot: "" });
    const seen: number[] = [];
    store.subscribe((event) => {
      if (event.type === "changed") seen.push(event.issue.updatedAt);
    });
    store.touchDispatch(dispatch.id, 5000);
    expect(store.getDispatch(dispatch.id)?.lastActivityAt).toBe(5000);
  });
});

describe("manual Issue deliverables", () => {
  it("stores, lists, dedupes with task files, and removes manual deliverables", () => {
    const home = tempDir("muse-issue-manual-deliverable-");
    const store = openStore(home);
    const issue = store.createIssue({ title: "方案" });
    const file = tempFile(home, "plan.md");
    const added = store.addDeliverable({
      issueId: issue.id,
      path: file,
      note: "方案文档",
    });
    expect(added).toEqual({
      path: file,
      completedAt: expect.any(Number),
      source: "manual",
      note: "方案文档",
    });
    expect(store.listDeliverables(issue.id)).toEqual([added]);
    expect(store.removeDeliverable(issue.id, "/no/such/file")).toBe(false);
    expect(store.removeDeliverable(issue.id, file)).toBe(true);
    expect(store.listDeliverables(issue.id)).toEqual([]);

    const task = store.createTask({ issueId: issue.id, title: "写方案" });
    store.setTaskStatus(task.id, {
      status: "complete",
      result: "ok",
      files: [file],
    });
    store.addDeliverable({ issueId: issue.id, path: file, note: "重复" });
    const deliverables = store.listDeliverables(issue.id);
    expect(deliverables).toHaveLength(1);
    expect(deliverables[0]).toMatchObject({ path: file, taskId: task.id });
    expect(deliverables[0].source).toBeUndefined();
  });
});
