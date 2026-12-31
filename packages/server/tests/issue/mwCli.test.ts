import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createAppContext } from "../../src/services/appContext.js";
import { closeTestApp, listenTestApp } from "../helpers.js";
import type { Server } from "node:http";

const CLI = fileURLToPath(
  new URL(
    "../../plugins/issue/skills/issue-management/scripts/mw.mjs",
    import.meta.url,
  ),
);

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runCli(
  baseUrl: string,
  args: string[],
  extraEnv: Record<string, string> = {},
): Promise<CliResult> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [CLI, ...args],
      {
        env: { ...process.env, MUSE_SERVER_URL: baseUrl, ...extraEnv },
        timeout: 20_000,
      },
      (error, stdout, stderr) => {
        resolve({
          code: error && typeof (error as { code?: unknown }).code === "number"
            ? ((error as { code: number }).code)
            : error
              ? 1
              : 0,
          stdout,
          stderr,
        });
      },
    );
  });
}

function parse(stdout: string): any {
  return JSON.parse(stdout);
}

const servers: Array<{ server: Server; home: string }> = [];

async function startServer() {
  const home = `muse-mw-cli-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const ctx = createAppContext({
    home: `/tmp/${home}`,
    createAgent: async (opts: { callbacks?: { onLoadingChange?: (loading: boolean) => void } }) => ({
      sendMessage: async () => {
        opts.callbacks?.onLoadingChange?.(false);
      },
      dispose: async () => {},
      getMessages: () => [],
      sessionId: "fake",
    }) as never,
  });
  const app = await listenTestApp({ ctx });
  servers.push({ server: app.server, home: app.home });
  return app;
}

afterEach(async () => {
  for (const entry of servers.splice(0)) {
    await closeTestApp(entry.server, entry.home);
  }
});

describe("mw CLI", () => {
  it("accepts multiline description and spec from files", async () => {
    const app = await startServer();
    const descriptionPath = path.join(app.home, "description.md");
    fs.writeFileSync(descriptionPath, "第一行\n\n- 第二行\n", "utf8");
    const created = await runCli(app.baseUrl, [
      "issue",
      "create",
      "--title",
      "多行描述",
      "--description-file",
      descriptionPath,
      "--json",
    ]);
    expect(created.code, created.stderr).toBe(0);
    const issue = parse(created.stdout).result.issue;
    expect(issue.description).toBe("第一行\n\n- 第二行\n");

    const updatedDescription = path.join(app.home, "description-updated.md");
    fs.writeFileSync(updatedDescription, "更新后的\n描述", "utf8");
    const updated = await runCli(app.baseUrl, [
      "issue",
      "update",
      issue.id,
      "--description-file",
      updatedDescription,
      "--json",
    ]);
    expect(updated.code, updated.stderr).toBe(0);
    expect(parse(updated.stdout).result.issue.description).toBe(
      "更新后的\n描述",
    );

    const specPath = path.join(app.home, "spec.md");
    fs.writeFileSync(specPath, "## 目标\n\n验收：\n- a\n", "utf8");
    const taskResult = await runCli(app.baseUrl, [
      "task",
      "create",
      issue.id,
      "--title",
      "改代码",
      "--spec-file",
      specPath,
      "--json",
    ]);
    expect(taskResult.code, taskResult.stderr).toBe(0);
    expect(parse(taskResult.stdout).result.task.spec).toBe(
      "## 目标\n\n验收：\n- a\n",
    );
  });

  it("decodes literal newline escapes in inline description and spec", async () => {
    const app = await startServer();
    const created = await runCli(app.baseUrl, [
      "issue",
      "create",
      "--title",
      "inline 多行描述",
      "--description",
      "第一行\\n\\n- 第二行",
      "--json",
    ]);
    expect(created.code, created.stderr).toBe(0);
    const issue = parse(created.stdout).result.issue;
    expect(issue.description).toBe("第一行\n\n- 第二行");

    const taskResult = await runCli(app.baseUrl, [
      "task",
      "create",
      issue.id,
      "--title",
      "改代码",
      "--spec",
      "## 目标\\n- 验收\\t通过",
      "--json",
    ]);
    expect(taskResult.code, taskResult.stderr).toBe(0);
    const task = parse(taskResult.stdout).result.task;
    expect(task.spec).toBe("## 目标\n- 验收\t通过");

    const completed = await runCli(app.baseUrl, [
      "task",
      "status",
      task.id,
      "complete",
      "--result",
      "完成\\n\\n- 已验证",
      "--json",
    ]);
    expect(completed.code, completed.stderr).toBe(0);
    expect(parse(completed.stdout).result.task.result).toBe("完成\n\n- 已验证");
  });

  it("creates an issue and task, dispatches, sends, and reports done via HTTP", async () => {
    const app = await startServer();
    const created = await runCli(app.baseUrl, [
      "issue",
      "create",
      "--title",
      "修登录",
      "--description",
      "背景",
      "--type",
      "bug",
      "--json",
    ]);
    expect(created.code, created.stderr).toBe(0);
    const issue = parse(created.stdout).result.issue;
    expect(issue.status).toBe("pending");

    const taskResult = await runCli(app.baseUrl, [
      "task",
      "create",
      issue.id,
      "--title",
      "改代码",
      "--spec",
      "验收标准",
      "--json",
    ]);
    expect(taskResult.code, taskResult.stderr).toBe(0);
    const task = parse(taskResult.stdout).result.task;
    expect(task.status).toBe("ready");

    const started = await runCli(app.baseUrl, [
      "work",
      "start",
      task.id,
      "--workdir",
      app.home,
      "--json",
    ]);
    expect(started.code, started.stderr).toBe(0);
    const { dispatch } = parse(started.stdout).result;
    expect(dispatch.status).toBe("dispatched");

    const progressed = await runCli(app.baseUrl, [
      "work",
      "progress",
      "--dispatch",
      dispatch.id,
      "--text",
      "第一阶段",
      "--json",
    ]);
    expect(progressed.code, progressed.stderr).toBe(0);
    expect(parse(progressed.stdout).result.node.kind).toBe("worker-progress");

    const asked = await runCli(app.baseUrl, [
      "work",
      "ask",
      "--dispatch",
      dispatch.id,
      "--question",
      "继续吗",
      "--option",
      "是",
      "--option",
      "否",
      "--json",
    ]);
    expect(asked.code, asked.stderr).toBe(0);

    const sent = await runCli(app.baseUrl, [
      "work",
      "send",
      dispatch.id,
      "--text",
      "继续",
      "--json",
    ]);
    expect(sent.code, sent.stderr).toBe(0);
    expect(parse(sent.stdout).result.message.text).toBe("继续");

    const done = await runCli(app.baseUrl, [
      "work",
      "done",
      "--dispatch",
      dispatch.id,
      "--outcome",
      "succeeded",
      "--result",
      "做完了",
      "--json",
    ]);
    expect(done.code, done.stderr).toBe(0);
    const finished = parse(done.stdout).result;
    expect(finished.task.status).toBe("complete");
    expect(finished.dispatch.status).toBe("completed");

    const get = await runCli(app.baseUrl, ["issue", "get", issue.id, "--json"]);
    expect(get.code).toBe(0);
    const detail = parse(get.stdout).result;
    expect(detail.issue.status).toBe("working");
    expect(detail.tasks[0].status).toBe("complete");
    expect(detail.dispatches.length).toBe(1);
    expect(detail.questions[0].answer).toBe("继续");
    expect(detail.progress.length).toBeGreaterThan(0);

    const list = await runCli(app.baseUrl, ["issue", "list"]);
    expect(list.code).toBe(0);
    expect(list.stdout).toContain(issue.id);

    const show = await runCli(app.baseUrl, ["work", "show", dispatch.id, "--full"]);
    expect(show.code).toBe(0);
    expect(parse(show.stdout).dispatch.id).toBe(dispatch.id);

    const read = await runCli(app.baseUrl, ["work", "read", dispatch.id, "--json"]);
    expect(read.code).toBe(0);
    expect(Array.isArray(parse(read.stdout).result.messages)).toBe(true);

    const workers = await runCli(app.baseUrl, ["worker", "list", issue.id, "--json"]);
    expect(workers.code).toBe(0);
    expect(parse(workers.stdout).result.workers.length).toBe(1);
  });

  it("surfaces error: <code>: <message> and a non-zero exit on failure", async () => {
    const app = await startServer();
    const created = await runCli(app.baseUrl, ["issue", "create", "--title", "t", "--json"]);
    const issue = parse(created.stdout).result.issue;
    const task = parse(
      (await runCli(app.baseUrl, ["task", "create", issue.id, "--title", "T", "--json"])).stdout,
    ).result.task;
    const dispatch = parse(
      (await runCli(app.baseUrl, ["work", "start", task.id, "--workdir", app.home, "--json"]))
        .stdout,
    ).result.dispatch;
    await runCli(app.baseUrl, [
      "work",
      "stop",
      dispatch.id,
      "--reason",
      "停",
      "--json",
    ]);
    const failed = await runCli(app.baseUrl, [
      "work",
      "send",
      dispatch.id,
      "--text",
      "x",
      "--json",
    ]);
    expect(failed.code).not.toBe(0);
    expect(failed.stderr).toContain("error: dispatch_inactive:");
    const envelope = parse(failed.stdout);
    expect(envelope.ok).toBe(false);
    expect(envelope.error.code).toBe("dispatch_inactive");
  });

  it("validates status arguments and prints brief receipts", async () => {
    const app = await startServer();
    const issue = parse(
      (await runCli(app.baseUrl, ["issue", "create", "--title", "状态事", "--json"])).stdout,
    ).result.issue;
    const bad = await runCli(app.baseUrl, [
      "issue",
      "status",
      issue.id,
      "waiting",
      "--json",
    ]);
    expect(bad.code).not.toBe(0);
    expect(bad.stderr).toContain("wait_reason_required");

    const waiting = await runCli(app.baseUrl, [
      "issue",
      "status",
      issue.id,
      "waiting",
      "--wait-reason",
      "等外部",
    ]);
    expect(waiting.code, waiting.stderr).toBe(0);
    expect(waiting.stdout).toContain(issue.id);
    expect(waiting.stdout).toContain("waiting");

    const needs = await runCli(app.baseUrl, [
      "issue",
      "status",
      issue.id,
      "needs_you",
      "--question",
      "选哪个",
      "--option",
      "A",
      "--option",
      "B",
      "--json",
    ]);
    expect(needs.code, needs.stderr).toBe(0);
    expect(parse(needs.stdout).result.issue.question.options).toEqual(["A", "B"]);
    const progress = await runCli(app.baseUrl, ["issue", "progress", issue.id, "--limit", "2"]);
    expect(progress.code).toBe(0);
    expect(progress.stdout.split("\n").length).toBeGreaterThan(1);
  });

  it("enforces the follower actor for manual follow sessions", async () => {
    const app = await startServer();
    const issue = parse(
      (await runCli(app.baseUrl, ["issue", "create", "--title", "人工", "--json"])).stdout,
    ).result.issue;
    const followSession = app.ctx.store.create({
      workdir: app.home,
      model: "test-model",
      title: "跟进",
    });
    const followed = await runCli(app.baseUrl, [
      "issue",
      "follow",
      issue.id,
      "manual",
      "--session",
      followSession.id,
      "--json",
    ]);
    expect(followed.code, followed.stderr).toBe(0);
    expect(parse(followed.stdout).result.issue.followMode).toBe("manual");

    const denied = await runCli(app.baseUrl, [
      "task",
      "create",
      issue.id,
      "--title",
      "x",
      "--json",
    ]);
    expect(denied.code).not.toBe(0);
    expect(denied.stderr).toContain("not_follower");

    const allowed = await runCli(app.baseUrl, [
      "task",
      "create",
      issue.id,
      "--title",
      "x",
      "--actor",
      followSession.id,
      "--json",
    ]);
    expect(allowed.code, allowed.stderr).toBe(0);
    expect(parse(allowed.stdout).result.task.status).toBe("ready");

    const back = await runCli(app.baseUrl, [
      "issue",
      "follow",
      issue.id,
      "assistant",
      "--actor",
      followSession.id,
      "--json",
    ]);
    expect(back.code, back.stderr).toBe(0);
    expect(parse(back.stdout).result.issue.followMode).toBe("assistant");
  });

  it("requires --user-confirmed for a manual follower to close an issue", async () => {
    const app = await startServer();
    const issue = parse(
      (await runCli(app.baseUrl, ["issue", "create", "--title", "确认关单", "--json"])).stdout,
    ).result.issue;
    const followSession = app.ctx.store.create({
      workdir: app.home,
      model: "test-model",
      title: "跟进",
    });
    const followed = await runCli(app.baseUrl, [
      "issue",
      "follow",
      issue.id,
      "manual",
      "--session",
      followSession.id,
      "--json",
    ]);
    expect(followed.code, followed.stderr).toBe(0);

    const denied = await runCli(app.baseUrl, [
      "issue",
      "status",
      issue.id,
      "done",
      "--conclusion",
      "自己判断完成",
      "--actor",
      followSession.id,
      "--json",
    ]);
    expect(denied.code).not.toBe(0);
    expect(denied.stderr).toContain("user_confirmation_required");

    const closed = await runCli(app.baseUrl, [
      "issue",
      "status",
      issue.id,
      "done",
      "--conclusion",
      "用户确认完成",
      "--actor",
      followSession.id,
      "--user-confirmed",
      "--json",
    ]);
    expect(closed.code, closed.stderr).toBe(0);
    expect(parse(closed.stdout).result.issue.status).toBe("done");
  });

  it("reuses an idle worker by default and honours --new-worker", async () => {
    const app = await startServer();
    const issue = parse(
      (await runCli(app.baseUrl, ["issue", "create", "--title", "复用 worker", "--json"])).stdout,
    ).result.issue;
    const createTask = async (title: string) => {
      const result = await runCli(app.baseUrl, [
        "task",
        "create",
        issue.id,
        "--title",
        title,
        "--json",
      ]);
      expect(result.code, result.stderr).toBe(0);
      return parse(result.stdout).result.task;
    };
    const start = async (taskId: string, extra: string[] = []) => {
      const result = await runCli(app.baseUrl, [
        "work",
        "start",
        taskId,
        "--workdir",
        app.home,
        ...extra,
        "--json",
      ]);
      expect(result.code, result.stderr).toBe(0);
      return parse(result.stdout).result;
    };
    const done = async (dispatchId: string) => {
      const result = await runCli(app.baseUrl, [
        "work",
        "done",
        "--dispatch",
        dispatchId,
        "--outcome",
        "succeeded",
        "--result",
        "ok",
        "--json",
      ]);
      expect(result.code, result.stderr).toBe(0);
    };

    const firstTask = await createTask("一");
    const first = await start(firstTask.id);
    expect(first.workerReused).toBe(false);
    await done(first.dispatch.id);

    const secondTask = await createTask("二");
    const reused = await start(secondTask.id);
    expect(reused.dispatch.workerId).toBe(first.dispatch.workerId);
    expect(reused.workerReused).toBe(true);
    await done(reused.dispatch.id);

    const thirdTask = await createTask("三");
    const fresh = await start(thirdTask.id, ["--new-worker"]);
    expect(fresh.dispatch.workerId).not.toBe(first.dispatch.workerId);
    expect(fresh.workerReused).toBe(false);

    // Human-readable receipt also states the reuse decision.
    const fourthTask = await createTask("四");
    const human = await runCli(app.baseUrl, [
      "work",
      "start",
      fourthTask.id,
      "--workdir",
      app.home,
    ]);
    expect(human.code, human.stderr).toBe(0);
    expect(human.stdout).toContain("worker: 复用");
  });

  it("supports the work-start and send aliases plus task list/update/delete", async () => {
    const app = await startServer();
    const issue = parse(
      (await runCli(app.baseUrl, ["issue", "create", "--title", "别名", "--json"])).stdout,
    ).result.issue;
    const task = parse(
      (await runCli(app.baseUrl, ["task", "create", issue.id, "--title", "T", "--json"])).stdout,
    ).result.task;
    const started = await runCli(app.baseUrl, [
      "work-start",
      task.id,
      "--workdir",
      app.home,
      "--json",
    ]);
    expect(started.code, started.stderr).toBe(0);
    const dispatch = parse(started.stdout).result.dispatch;
    const sent = await runCli(app.baseUrl, [
      "send",
      dispatch.id,
      "--text",
      "alias send",
      "--json",
    ]);
    expect(sent.code, sent.stderr).toBe(0);
    const listed = await runCli(app.baseUrl, ["task", "list", issue.id, "--json"]);
    expect(parse(listed.stdout).result.tasks).toHaveLength(1);
    const updated = await runCli(app.baseUrl, [
      "task",
      "update",
      task.id,
      "--title",
      "T2",
      "--json",
    ]);
    expect(parse(updated.stdout).result.task.title).toBe("T2");
  });

  it("registers, lists, and removes a manual deliverable through mw", async () => {
    const app = await startServer();
    const created = await runCli(app.baseUrl, [
      "issue",
      "create",
      "--title",
      "做方案",
      "--json",
    ]);
    expect(created.code, created.stderr).toBe(0);
    const issue = parse(created.stdout).result.issue;
    const file = path.join(app.home, "plan.md");
    fs.writeFileSync(file, "方案正文", "utf8");

    const added = await runCli(app.baseUrl, [
      "issue",
      "deliverable",
      "add",
      issue.id,
      "--file",
      file,
      "--note",
      "方案文档",
      "--json",
    ]);
    expect(added.code, added.stderr).toBe(0);
    expect(parse(added.stdout).result.deliverable).toMatchObject({
      path: file,
      source: "manual",
      note: "方案文档",
    });

    const listed = await runCli(app.baseUrl, [
      "issue",
      "deliverable",
      "list",
      issue.id,
      "--json",
    ]);
    expect(listed.code, listed.stderr).toBe(0);
    expect(parse(listed.stdout).result.deliverables).toHaveLength(1);

    const removed = await runCli(app.baseUrl, [
      "issue",
      "deliverable",
      "remove",
      issue.id,
      "--file",
      file,
      "--json",
    ]);
    expect(removed.code, removed.stderr).toBe(0);
    const after = await runCli(app.baseUrl, ["issue", "get", issue.id, "--json"]);
    expect(parse(after.stdout).result.deliverables).toEqual([]);
  });
});
