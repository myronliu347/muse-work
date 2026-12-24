import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createIssueStore } from "../src/services/issueStore.js";
import { createSessionStore } from "../src/services/sessionStore.js";
import {
  createIssueDispatcher,
  formatDutyNudge,
  formatExecTurnProcess,
  formatExecTurnReport,
  lastTurnChangedFiles,
} from "../src/services/issueDispatch.js";

describe("formatExecTurnReport", () => {
  it("tells planning to review then accept before dispatching the next item", () => {
    const report = formatExecTurnReport({
      itemId: "i1",
      itemContent: "改登录",
      ok: true,
      remaining: [
        { id: "i1", content: "改登录", status: "pending" },
        { id: "i2", content: "补测试", status: "pending" },
      ],
      issueStatus: "executing",
    });
    expect(report).toContain("来源：执行会话");
    expect(report).toContain("未将该项标为 done");
    expect(report).toContain("itemId：i1");
    expect(report).toContain("items --done");
    expect(report).toContain("禁止未 --done");
  });

  it("forbids skipping to the next item when the turn was interrupted", () => {
    const report = formatExecTurnReport({
      itemId: "i1",
      itemContent: "调研架构",
      ok: false,
      error: "interrupted",
      remaining: [
        { id: "i1", content: "调研架构", status: "pending" },
        { id: "i2", content: "改登录", status: "pending" },
      ],
      issueStatus: "executing",
    });
    expect(report).toContain("中断");
    expect(report).toContain("itemId：i1");
    expect(report).toContain("不要 dispatch 下一项");
    expect(report).toContain("同一");
  });

  it("embeds the execution conclusion but not the process", () => {
    const report = formatExecTurnReport({
      itemId: "i1",
      issueId: "iss-1",
      itemContent: "改登录",
      ok: true,
      summary: "校验已加上。",
      files: ["docs/compare.md"],
      remaining: [{ id: "i2", content: "补测试", status: "pending" }],
      issueStatus: "executing",
    });
    expect(report).toContain("执行结论：");
    expect(report).toContain("校验已加上。");
    expect(report).toContain("docs/compare.md");
    expect(report).toContain("审核产物");
    expect(report).toContain("不一定");
    expect(report).toContain("exec-turn --id iss-1");
    expect(report).not.toContain("Edit src/login.ts");
  });
});

describe("formatDutyNudge", () => {
  it("tells planning to dispatch the same item after interrupt, not the next one", () => {
    const text = formatDutyNudge({
      remaining: [
        { id: "i1", content: "调研", status: "pending" },
        { id: "i2", content: "改代码", status: "pending" },
      ],
      lastItemId: "i1",
      lastOk: false,
    });
    expect(text).toContain("来源：系统");
    expect(text).toContain("i1");
    expect(text).toContain("禁止派下一项");
    expect(text).not.toContain("dispatch 下一个 pending");
  });
});

describe("lastTurnChangedFiles", () => {
  const history = (filePath: string) => ({
    type: "file_history",
    snapshots: [{ filePath }],
  });

  it("keeps files when a meta reminder lands after the edits", () => {
    const files = lastTurnChangedFiles([
      {
        id: "u1",
        role: "user",
        blocks: [{ type: "text", content: "改登录" }],
      },
      {
        id: "a1",
        role: "assistant",
        blocks: [history("/repo/src/login.ts")],
      },
      {
        // Background task finished mid-turn: the SDK injects this as a user
        // message, but it does not start a new turn.
        id: "u2",
        role: "user",
        isMeta: true,
        blocks: [{ type: "task_notification" }],
      },
      {
        id: "a2",
        role: "assistant",
        blocks: [{ type: "text", content: "改好了" }],
      },
    ]);
    expect(files).toEqual(["/repo/src/login.ts"]);
  });

  it("does not carry an earlier turn's files into a new turn", () => {
    const files = lastTurnChangedFiles([
      { id: "u1", role: "user", blocks: [{ type: "text", content: "改登录" }] },
      { id: "a1", role: "assistant", blocks: [history("/repo/src/login.ts")] },
      { id: "u2", role: "user", blocks: [{ type: "text", content: "再补测试" }] },
      { id: "a2", role: "assistant", blocks: [{ type: "text", content: "补了" }] },
    ]);
    expect(files).toEqual([]);
  });
});

describe("formatExecTurnProcess", () => {
  it("summarizes last-turn tools, nested agent text, and file edits", () => {
    const process = formatExecTurnProcess([
      {
        role: "user",
        blocks: [{ type: "text", content: "请执行清单项「调研」" }],
      },
      {
        role: "assistant",
        blocks: [
          {
            type: "tool",
            name: "Agent",
            compactParams: "Explore: 结构",
            success: true,
            nestedMessages: [
              {
                role: "assistant",
                blocks: [{ type: "text", content: "路由层在 packages/server" }],
              },
            ],
          },
          {
            type: "tool",
            name: "Edit",
            compactParams: "src/login.ts",
            success: false,
          },
          {
            type: "file_history",
            snapshots: [{ path: "src/login.ts" }],
          },
          { type: "text", content: "改到一半被打断。" },
        ],
      },
    ]);
    expect(process).not.toContain("请执行清单项");
    expect(process).toContain("Agent Explore: 结构");
    expect(process).toContain("路由层在 packages/server");
    expect(process).toContain("Edit src/login.ts（失败）");
    expect(process).toContain("src/login.ts");
    expect(process).toContain("改到一半被打断。");
  });
});

describe("issueDispatch", () => {
  it("creates exec session; all done enters review; second dispatch keeps review", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-dispatch-"));
    const issues = createIssueStore({ home });
    const sessions = createSessionStore({ home });
    const sends: Array<{ id: string; content: string; source?: string }> = [];
    const runner = {
      sendMessage: async (
        id: string,
        content: string,
        _images?: unknown,
        source?: "user" | "system-inject",
      ) => {
        sends.push({ id, content, source });
        return { accepted: true as const };
      },
    };
    const hub = { broadcastAll: () => {} };
    const dispatcher = createIssueDispatcher({
      issues,
      sessions,
      runner: runner as never,
      hub: hub as never,
    });
    const issue = issues.create({ title: "修登录" });
    const planning = sessions.create({
      workdir: "/tmp/proj",
      model: "m",
      title: "修登录",
      agentName: "plan",
    });
    issues.setPlanning(issue.id, {
      planningSessionId: planning.id,
      workdir: "/tmp/proj",
      worktreeEnabled: false,
    });
    issues.setItems(issue.id, [{ id: "i1", content: "改登录", status: "pending" }]);

    const first = await dispatcher.dispatch(issue.id, "i1");
    expect(issues.get(issue.id)?.status).toBe("executing");
    expect(sends[0]?.id).toBe(first.executionSessionId);
    expect(sends[0]?.source).toBe("system-inject");
    expect(sends[0]?.content).toContain("改登录");
    expect(sends[0]?.content).not.toContain("只会收到这段文字");

    dispatcher.handleTurnSettled(first.executionSessionId, { ok: true });
    expect(issues.get(issue.id)?.status).toBe("executing");
    expect(issues.get(issue.id)?.items.find((i) => i.id === "i1")?.status).toBe(
      "pending",
    );
    await vi.waitFor(() => {
      const report = sends.find((s) => s.id === planning.id);
      expect(report?.source).toBe("system-inject");
      expect(report?.content).toContain("来源：执行会话");
      expect(report?.content).toContain("改登录");
      expect(report?.content).toContain("未将该项标为 done");
    });
    issues.acceptItem(issue.id, "i1");
    expect(issues.get(issue.id)?.status).toBe("review");

    issues.patchItem(issue.id, "i1", { status: "pending" });
    await dispatcher.dispatch(issue.id, "i1", "再改一下");
    dispatcher.handleTurnSettled(first.executionSessionId, { ok: true });
    expect(issues.get(issue.id)?.status).toBe("review");
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("injects a short envelope; process is available via getExecTurn", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-dispatch-summary-"));
    const issues = createIssueStore({ home });
    const sessions = createSessionStore({ home });
    const sends: Array<{ id: string; content: string; source?: string }> = [];
    let execId = "";
    const runner = {
      sendMessage: async (
        id: string,
        content: string,
        _images?: unknown,
        source?: "user" | "system-inject",
      ) => {
        sends.push({ id, content, source });
        return { accepted: true as const };
      },
      getMessages: async (id: string) => {
        if (id !== execId) return [];
        return [
          {
            role: "user",
            blocks: [{ type: "text", content: "请执行清单项" }],
          },
          {
            role: "assistant",
            blocks: [
              {
                type: "tool",
                name: "Agent",
                nestedMessages: [
                  {
                    role: "assistant",
                    blocks: [
                      {
                        type: "text",
                        content: "核心是 Express 路由 + sessionRunner 串行回合。",
                      },
                    ],
                  },
                ],
              },
              {
                type: "text",
                content: "调研已完成。",
              },
              {
                type: "file_history",
                snapshots: [{ path: "docs/compare.md" }],
              },
            ],
          },
        ];
      },
    };
    const hub = { broadcastAll: () => {} };
    const dispatcher = createIssueDispatcher({
      issues,
      sessions,
      runner: runner as never,
      hub: hub as never,
    });
    const issue = issues.create({ title: "调研" });
    const planning = sessions.create({
      workdir: "/tmp/proj",
      model: "m",
      title: "调研",
      agentName: "plan",
    });
    issues.setPlanning(issue.id, {
      planningSessionId: planning.id,
      workdir: "/tmp/proj",
      worktreeEnabled: false,
    });
    issues.setItems(issue.id, [
      { id: "i1", content: "调研架构", status: "pending" },
    ]);

    const first = await dispatcher.dispatch(issue.id, "i1");
    execId = first.executionSessionId;
    dispatcher.handleTurnSettled(execId, { ok: true });
    await vi.waitFor(() => {
      const report = sends.find((s) => s.id === planning.id);
      expect(report?.content).toContain("来源：执行会话");
      expect(report?.content).toContain("调研架构");
      expect(report?.content).toContain(`exec-turn --id ${issue.id}`);
      expect(report?.content).toContain("执行结论：");
      expect(report?.content).toContain("调研已完成。");
      expect(report?.content).toContain("产物不一定是文件");
      expect(report?.content).toContain("docs/compare.md");
      expect(report?.content).toContain("不要只看「本回合结束」");
      expect(report?.content).not.toContain(
        "核心是 Express 路由 + sessionRunner 串行回合。",
      );
    });
    const turn = await dispatcher.getExecTurn(issue.id);
    expect(turn.executionSessionId).toBe(execId);
    expect(turn.itemId).toBe("i1");
    expect(turn.process).toContain("核心是 Express 路由 + sessionRunner 串行回合。");
    expect(turn.summary).toContain("调研已完成。");
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("dispatch while inflight rejects with 409 and does not change mapped item", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-dispatch-inflight-"));
    const issues = createIssueStore({ home });
    const sessions = createSessionStore({ home });
    const runner = {
      sendMessage: async () => ({ accepted: true as const }),
    };
    const hub = { broadcastAll: () => {} };
    const dispatcher = createIssueDispatcher({
      issues,
      sessions,
      runner: runner as never,
      hub: hub as never,
    });
    const issue = issues.create({ title: "并发" });
    const planning = sessions.create({
      workdir: "/tmp/proj",
      model: "m",
      title: "并发",
      agentName: "plan",
    });
    issues.setPlanning(issue.id, {
      planningSessionId: planning.id,
      workdir: "/tmp/proj",
      worktreeEnabled: false,
    });
    issues.setItems(issue.id, [
      { id: "i1", content: "第一项", status: "pending" },
      { id: "i2", content: "第二项", status: "pending" },
    ]);

    const first = await dispatcher.dispatch(issue.id, "i1");
    expect(issues.get(issue.id)?.items.find((i) => i.id === "i1")?.status).toBe(
      "running",
    );

    let err: unknown;
    try {
      await dispatcher.dispatch(issue.id, "i2");
    } catch (e) {
      err = e;
    }
    expect(err).toMatchObject({ statusCode: 409 });
    expect(issues.get(issue.id)?.items.find((i) => i.id === "i2")?.status).toBe(
      "pending",
    );

    dispatcher.handleTurnSettled(first.executionSessionId, { ok: true });
    expect(issues.get(issue.id)?.items.find((i) => i.id === "i1")?.status).toBe(
      "pending",
    );
    expect(issues.get(issue.id)?.items.find((i) => i.id === "i2")?.status).toBe(
      "pending",
    );
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("rolls item back to pending when sendMessage throws after inflight", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-dispatch-throw-"));
    const issues = createIssueStore({ home });
    const sessions = createSessionStore({ home });
    let fail = true;
    const runner = {
      sendMessage: async () => {
        if (fail) throw new Error("send failed");
        return { accepted: true as const };
      },
    };
    const hub = { broadcastAll: () => {} };
    const dispatcher = createIssueDispatcher({
      issues,
      sessions,
      runner: runner as never,
      hub: hub as never,
    });
    const issue = issues.create({ title: "回滚" });
    const planning = sessions.create({
      workdir: "/tmp/proj",
      model: "m",
      title: "回滚",
      agentName: "plan",
    });
    issues.setPlanning(issue.id, {
      planningSessionId: planning.id,
      workdir: "/tmp/proj",
      worktreeEnabled: false,
    });
    issues.setItems(issue.id, [
      { id: "i1", content: "第一项", status: "pending" },
    ]);

    await expect(dispatcher.dispatch(issue.id, "i1")).rejects.toThrow(
      "send failed",
    );
    expect(issues.get(issue.id)?.items.find((i) => i.id === "i1")?.status).toBe(
      "pending",
    );

    fail = false;
    const second = await dispatcher.dispatch(issue.id, "i1");
    expect(second.executionSessionId).toBeTruthy();
    expect(issues.get(issue.id)?.items.find((i) => i.id === "i1")?.status).toBe(
      "running",
    );
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("cancelItem drops a running checklist item and aborts exec without redispatched it", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-dispatch-cancel-"));
    const issues = createIssueStore({ home });
    const sessions = createSessionStore({ home });
    const sends: Array<{ id: string; content: string }> = [];
    const aborted: string[] = [];
    const dispatcher = createIssueDispatcher({
      issues,
      sessions,
      runner: {
        sendMessage: async (id: string, content: string) => {
          sends.push({ id, content });
          return { accepted: true as const };
        },
        getMessages: async () => [],
        abortMessage: async (id: string) => {
          aborted.push(id);
          dispatcher.handleTurnSettled(id, {
            ok: false,
            error: "interrupted",
          });
          return { ok: true as const };
        },
      } as never,
      hub: { broadcastAll: () => {} } as never,
    });
    const issue = issues.create({ title: "双项" });
    const planning = sessions.create({
      workdir: "/tmp/proj",
      model: "m",
      title: "双项",
      agentName: "plan",
    });
    issues.setPlanning(issue.id, {
      planningSessionId: planning.id,
      workdir: "/tmp/proj",
      worktreeEnabled: false,
    });
    issues.setItems(issue.id, [
      { id: "i1", content: "调研", status: "pending" },
      { id: "i2", content: "改代码", status: "pending" },
    ]);
    const first = await dispatcher.dispatch(issue.id, "i1");
    expect(issues.get(issue.id)?.items.find((i) => i.id === "i1")?.status).toBe(
      "running",
    );
    const cancelled = await dispatcher.cancelItem(issue.id, "i1");
    expect(cancelled.items.map((i) => i.id)).toEqual(["i2"]);
    expect(aborted).toEqual([first.executionSessionId]);
    expect(issues.get(issue.id)?.items.find((i) => i.id === "i1")).toBeUndefined();
    expect(issues.get(issue.id)?.items.find((i) => i.id === "i2")?.status).toBe(
      "pending",
    );
    const execSends = sends.filter((s) => s.id === first.executionSessionId);
    expect(execSends).toHaveLength(1);
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("interrupted exec turn rolls item pending and asks planning to continue the same item", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-dispatch-abort-"));
    const issues = createIssueStore({ home });
    const sessions = createSessionStore({ home });
    const sends: Array<{ id: string; content: string }> = [];
    const dispatcher = createIssueDispatcher({
      issues,
      sessions,
      runner: {
        sendMessage: async (id: string, content: string) => {
          sends.push({ id, content });
          return { accepted: true as const };
        },
        getMessages: async () => [],
      } as never,
      hub: { broadcastAll: () => {} } as never,
    });
    const issue = issues.create({ title: "双项" });
    const planning = sessions.create({
      workdir: "/tmp/proj",
      model: "m",
      title: "双项",
      agentName: "plan",
    });
    issues.setPlanning(issue.id, {
      planningSessionId: planning.id,
      workdir: "/tmp/proj",
      worktreeEnabled: false,
    });
    issues.setItems(issue.id, [
      { id: "i1", content: "调研", status: "pending" },
      { id: "i2", content: "改代码", status: "pending" },
    ]);
    const first = await dispatcher.dispatch(issue.id, "i1");
    dispatcher.handleTurnSettled(first.executionSessionId, {
      ok: false,
      error: "interrupted",
    });
    expect(issues.get(issue.id)?.items.find((i) => i.id === "i1")?.status).toBe(
      "pending",
    );
    expect(issues.get(issue.id)?.items.find((i) => i.id === "i2")?.status).toBe(
      "pending",
    );
    expect(issues.get(issue.id)?.status).toBe("executing");
    await vi.waitFor(() => {
      const report = sends.find((s) => s.id === planning.id);
      expect(report?.content).toContain("中断");
      expect(report?.content).toContain("itemId：i1");
      expect(report?.content).toContain("不要 dispatch 下一项");
    });
    dispatcher.handleTurnSettled(planning.id, { ok: true });
    await vi.waitFor(() => {
      const execSends = sends.filter((s) => s.id === first.executionSessionId);
      expect(execSends.length).toBeGreaterThanOrEqual(2);
      expect(execSends[1]?.content).toContain("调研");
      expect(execSends[1]?.content).toContain("继续");
      expect(execSends[1]?.content).not.toContain("改代码");
    });
    expect(issues.get(issue.id)?.items.find((i) => i.id === "i1")?.status).toBe(
      "running",
    );
    expect(issues.get(issue.id)?.items.find((i) => i.id === "i2")?.status).toBe(
      "pending",
    );
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("does not auto-redispatch after a hard failure such as an expired login", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-dispatch-auth-"));
    const issues = createIssueStore({ home });
    const sessions = createSessionStore({ home });
    const sends: Array<{ id: string; content: string }> = [];
    const dispatcher = createIssueDispatcher({
      issues,
      sessions,
      runner: {
        sendMessage: async (id: string, content: string) => {
          sends.push({ id, content });
          return { accepted: true as const };
        },
        getMessages: async () => [],
      } as never,
      hub: { broadcastAll: () => {} } as never,
    });
    const issue = issues.create({ title: "改登录" });
    const planning = sessions.create({
      workdir: "/tmp/proj",
      model: "m",
      title: "改登录",
      agentName: "plan",
    });
    issues.setPlanning(issue.id, {
      planningSessionId: planning.id,
      workdir: "/tmp/proj",
      worktreeEnabled: false,
    });
    issues.setItems(issue.id, [
      { id: "i1", content: "改登录", status: "pending" },
      { id: "i2", content: "补测试", status: "pending" },
    ]);
    const first = await dispatcher.dispatch(issue.id, "i1");
    const execSends = () =>
      sends.filter((s) => s.id === first.executionSessionId);
    expect(execSends()).toHaveLength(1);

    // 登录态过期时一轮会立刻失败；这种失败不能被当成「被中断」而自动重派，
    // 否则规划/执行回合会双双失败并互相再触发，无限刷 issue-turn 事件。
    dispatcher.handleTurnSettled(first.executionSessionId, {
      ok: false,
      error: "Unauthorized",
    });
    await vi.waitFor(() => {
      expect(sends.some((s) => s.id === planning.id)).toBe(true);
    });
    for (let i = 0; i < 10; i++) {
      dispatcher.handleTurnSettled(planning.id, { ok: true });
    }
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(execSends()).toHaveLength(1);
    expect(issues.get(issue.id)?.items.find((i) => i.id === "i1")?.status).toBe(
      "pending",
    );
    // 交给规划处理的催办有上限，不会每失败一次就再开一轮。
    expect(sends.filter((s) => s.id === planning.id).length).toBeLessThanOrEqual(4);
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("nudges planning to dispatch after a successful item, and does not auto-pick the next item", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-dispatch-nudge-"));
    const issues = createIssueStore({ home });
    const sessions = createSessionStore({ home });
    const sends: Array<{ id: string; content: string }> = [];
    const dispatcher = createIssueDispatcher({
      issues,
      sessions,
      runner: {
        sendMessage: async (id: string, content: string) => {
          sends.push({ id, content });
          return { accepted: true as const };
        },
        getMessages: async () => [],
      } as never,
      hub: { broadcastAll: () => {} } as never,
    });
    const issue = issues.create({ title: "双项" });
    const planning = sessions.create({
      workdir: "/tmp/proj",
      model: "m",
      title: "双项",
      agentName: "plan",
    });
    issues.setPlanning(issue.id, {
      planningSessionId: planning.id,
      workdir: "/tmp/proj",
      worktreeEnabled: false,
    });
    issues.setItems(issue.id, [
      { id: "i1", content: "调研", status: "pending" },
      { id: "i2", content: "改代码", status: "pending" },
    ]);
    const first = await dispatcher.dispatch(issue.id, "i1");
    dispatcher.handleTurnSettled(first.executionSessionId, { ok: true });
    await vi.waitFor(() => {
      expect(sends.some((s) => s.id === planning.id)).toBe(true);
    });
    const execCountAfterReport = sends.filter(
      (s) => s.id === first.executionSessionId,
    ).length;
    dispatcher.handleTurnSettled(planning.id, { ok: true });
    await vi.waitFor(() => {
      const nudge = sends.find(
        (s) => s.id === planning.id && s.content.includes("来源：系统"),
      );
      expect(nudge?.content).toContain("不要把控制权交还用户");
      expect(nudge?.content).toContain("审核产物");
      expect(nudge?.content).toContain("items --done");
      expect(nudge?.content).toContain("禁止未 --done 就派下一项");
    });
    expect(
      sends.filter((s) => s.id === first.executionSessionId).length,
    ).toBe(execCountAfterReport);
    expect(issues.get(issue.id)?.items.find((i) => i.id === "i2")?.status).toBe(
      "pending",
    );
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("does not auto-dispatch the interrupted item if planning already dispatched it", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-dispatch-skip-"));
    const issues = createIssueStore({ home });
    const sessions = createSessionStore({ home });
    const sends: Array<{ id: string; content: string }> = [];
    const dispatcher = createIssueDispatcher({
      issues,
      sessions,
      runner: {
        sendMessage: async (id: string, content: string) => {
          sends.push({ id, content });
          return { accepted: true as const };
        },
        getMessages: async () => [],
      } as never,
      hub: { broadcastAll: () => {} } as never,
    });
    const issue = issues.create({ title: "双项" });
    const planning = sessions.create({
      workdir: "/tmp/proj",
      model: "m",
      title: "双项",
      agentName: "plan",
    });
    issues.setPlanning(issue.id, {
      planningSessionId: planning.id,
      workdir: "/tmp/proj",
      worktreeEnabled: false,
    });
    issues.setItems(issue.id, [
      { id: "i1", content: "调研", status: "pending" },
      { id: "i2", content: "改代码", status: "pending" },
    ]);
    const first = await dispatcher.dispatch(issue.id, "i1");
    dispatcher.handleTurnSettled(first.executionSessionId, {
      ok: false,
      error: "interrupted",
    });
    await vi.waitFor(() => {
      expect(sends.some((s) => s.id === planning.id)).toBe(true);
    });
    await dispatcher.dispatch(issue.id, "i1");
    const execCount = sends.filter((s) => s.id === first.executionSessionId)
      .length;
    dispatcher.handleTurnSettled(planning.id, { ok: true });
    await Promise.resolve();
    expect(
      sends.filter((s) => s.id === first.executionSessionId).length,
    ).toBe(execCount);
    expect(issues.get(issue.id)?.items.find((i) => i.id === "i2")?.status).toBe(
      "pending",
    );
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("rejects dispatching the next item until planning accepts the last turn", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-dispatch-accept-"));
    const issues = createIssueStore({ home });
    const sessions = createSessionStore({ home });
    const dispatcher = createIssueDispatcher({
      issues,
      sessions,
      runner: {
        sendMessage: async () => ({ accepted: true as const }),
        getMessages: async () => [],
      } as never,
      hub: { broadcastAll: () => {} } as never,
    });
    const issue = issues.create({ title: "双项" });
    const planning = sessions.create({
      workdir: "/tmp/proj",
      model: "m",
      title: "双项",
      agentName: "plan",
    });
    issues.setPlanning(issue.id, {
      planningSessionId: planning.id,
      workdir: "/tmp/proj",
      worktreeEnabled: false,
    });
    issues.setItems(issue.id, [
      { id: "i1", content: "调研", status: "pending" },
      { id: "i2", content: "改代码", status: "pending" },
    ]);
    const first = await dispatcher.dispatch(issue.id, "i1");
    dispatcher.handleTurnSettled(first.executionSessionId, { ok: true });
    await expect(dispatcher.dispatch(issue.id, "i2")).rejects.toThrow(
      /尚未复核/,
    );
    issues.acceptItem(issue.id, "i1");
    const second = await dispatcher.dispatch(issue.id, "i2");
    expect(second.executionSessionId).toBe(first.executionSessionId);
    expect(issues.get(issue.id)?.items.find((i) => i.id === "i1")?.status).toBe(
      "done",
    );
    expect(issues.get(issue.id)?.items.find((i) => i.id === "i2")?.status).toBe(
      "running",
    );
    fs.rmSync(home, { recursive: true, force: true });
  });
});
