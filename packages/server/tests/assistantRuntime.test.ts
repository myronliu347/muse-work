import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSessionStore } from "../src/services/sessionStore.js";
import { formatEventTimestamp } from "../src/services/assistant/events.js";
import { createAssistantQueue } from "../src/services/assistant/queue.js";
import { createAssistantRuntime } from "../src/services/assistant/runtime.js";

describe("assistant runtime", () => {
  it("injects one event at a time and retries once", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-asst-rt-"));
    const sessions = createSessionStore({ home });
    const sends: Array<{ sessionId: string; content: string; source?: string }> = [];
    const notes: string[] = [];
    const runner = {
      sendMessage: async (sessionId: string, content: string, _images?: unknown, source?: string) => {
        sends.push({ sessionId, content, source });
        sessions.update(sessionId, {});
        return { accepted: true as const };
      },
      appendSystemNote: async (_sessionId: string, content: string) => {
        notes.push(content);
      },
    };
    const queue = createAssistantQueue({ home });
    const runtime = createAssistantRuntime({
      home,
      sessions,
      runner: runner as never,
      queue,
    });
    runtime.start();
    const assistantId = sessions.list().find((s) => s.origin === "assistant")!.id;
    runtime.enqueue({ type: "chat", from: "muse", message: "一" });
    runtime.enqueue({ type: "chat", from: "desk", user: "a", message: "二" });
    expect(sends).toHaveLength(1);
    expect(sends[0].source).toBe("system-inject");
    expect(sends[0].content).toContain("message: 一");
    runtime.onAssistantTurnSettled(assistantId, { ok: false, error: "boom" });
    expect(sends).toHaveLength(2);
    expect(sends[1].content).toContain("retry: 1");
    expect(sends[1].content).toContain("error: boom");
    runtime.onAssistantTurnSettled(assistantId, { ok: false, error: "boom" });
    expect(notes[0]).toContain("type: failure");
    expect(sends.some((s) => s.content.includes("message: 二"))).toBe(true);
  });

  it("steers a same-source follow-up into the active turn and queues other sources", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-asst-rt2-"));
    const sessions = createSessionStore({ home });
    const sends: Array<{ content: string; images?: Array<{ data: string }> }> = [];
    const runner = {
      sendMessage: async (
        _sessionId: string,
        content: string,
        images?: Array<{ data: string }>,
      ) => {
        sends.push({ content, images });
        return { accepted: true as const };
      },
      appendSystemNote: async () => {},
    };
    const queue = createAssistantQueue({ home });
    const runtime = createAssistantRuntime({
      home,
      sessions,
      runner: runner as never,
      queue,
    });
    runtime.start();
    const assistantId = sessions.list().find((s) => s.origin === "assistant")!.id;
    runtime.enqueue({ type: "chat", from: "muse", message: "一" });
    runtime.enqueue({ type: "chat", from: "desk", user: "a", message: "那边" });
    runtime.enqueue({
      type: "chat",
      from: "muse",
      message: "二",
      images: [{ data: "bbb", mediaType: "image/png" }],
    });
    runtime.enqueue({ type: "chat", from: "muse", message: "三" });
    runtime.enqueue({ type: "chat", from: "room", user: "a", groupId: "g1", message: "群1" });
    runtime.enqueue({ type: "chat", from: "room", user: "a", groupId: "g1", message: "群1补" });
    runtime.enqueue({ type: "chat", from: "room", user: "a", groupId: "g2", message: "群2" });
    expect(sends).toHaveLength(3);
    expect(sends[1].content).toContain("from: muse");
    expect(sends[1].content).toContain("message: 二");
    expect(sends[1].content).not.toContain("那边");
    expect(sends[1].images?.map((image) => image.data)).toEqual(["bbb"]);
    expect(sends[2].content).toContain("message: 三");
    expect(queue.list().map((item) => item.title)).toEqual([
      "Muse：一",
      "desk：那边",
      "room：群1 群1补",
      "room：群2",
    ]);
    expect(queue.list().map((item) => item.active ?? false)).toEqual([true, false, false, false]);
    runtime.onAssistantTurnSettled(assistantId, { ok: true });
    expect(sends).toHaveLength(4);
    expect(sends[3].content).not.toContain("message: 二");
    expect(sends[3].content).toContain("message: 那边");
    expect(sends[3].content.indexOf("message: 那边")).toBeLessThan(sends[3].content.indexOf("message: 群1"));
    expect(sends[3].content).toContain("message: 群1\n群1补");
    expect(sends[3].content).toContain("groupId: g1");
    expect(sends[3].content).toContain("message: 群2");
    expect(sends[3].content).toContain("groupId: g2");
    expect(sends[3].content.indexOf("message: 群1")).toBeLessThan(sends[3].content.indexOf("message: 群2"));
  });

  it("injects every event already waiting, and retries that batch without later arrivals", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-asst-rt3-"));
    const sessions = createSessionStore({ home });
    const sends: Array<{ content: string; images?: Array<{ data: string }> }> = [];
    const notes: string[] = [];
    const runner = {
      sendMessage: async (
        _sessionId: string,
        content: string,
        images?: Array<{ data: string }>,
      ) => {
        sends.push({ content, images });
        return { accepted: true as const };
      },
      appendSystemNote: async (_sessionId: string, content: string) => {
        notes.push(content);
      },
    };
    const queue = createAssistantQueue({ home });
    const runtime = createAssistantRuntime({
      home,
      sessions,
      runner: runner as never,
      queue,
    });
    runtime.enqueue({
      type: "chat",
      from: "muse",
      message: "一",
      images: [{ data: "aaa", mediaType: "image/png" }],
    });
    runtime.enqueue({ type: "worker-turn", issueId: "i1", taskId: "t1", dispatchId: "d1", outcome: "idle", summary: "s" });
    runtime.enqueue({
      type: "chat",
      from: "desk",
      user: "a",
      message: "二",
      images: [{ data: "bbb", mediaType: "image/png" }],
    });
    expect(sends).toHaveLength(0);
    runtime.start();
    const assistantId = sessions.list().find((s) => s.origin === "assistant")!.id;
    expect(sends).toHaveLength(1);
    expect(sends[0].content).toContain("message: 一");
    expect(sends[0].content).toContain("type: worker-turn");
    expect(sends[0].content).toContain("message: 二");
    expect(sends[0].content.indexOf("message: 一")).toBeLessThan(sends[0].content.indexOf("type: worker-turn"));
    expect(sends[0].content.indexOf("type: worker-turn")).toBeLessThan(sends[0].content.indexOf("message: 二"));
    expect(sends[0].images?.map((image) => image.data)).toEqual(["aaa", "bbb"]);
    runtime.enqueue({ type: "chat", from: "muse", message: "三" });
    runtime.enqueue({ type: "worker-turn", issueId: "i2", taskId: "t1", dispatchId: "d1", outcome: "idle", summary: "later" });
    expect(sends).toHaveLength(2);
    expect(sends[1].content).toContain("message: 三");
    expect(sends[1].content).not.toContain("retry: 1");
    expect(queue.list().map((item) => item.title)).toEqual(["Muse：一", "worker-turn · idle · s", "desk：二", "worker-turn · idle · later"]);
    expect(queue.list().map((item) => item.active ?? false)).toEqual([true, true, true, false]);
    runtime.onAssistantTurnSettled(assistantId, { ok: false, error: "boom" });
    expect(sends).toHaveLength(3);
    expect(sends[2].content).toContain("message: 一");
    expect(sends[2].content).toContain("summary: s");
    expect(sends[2].content).toContain("retry: 1");
    expect(sends[2].content).not.toContain("message: 三");
    expect(sends[2].content).not.toContain("issueId: i2");
    expect(sends[2].content.split("retry: 1").length - 1).toBe(3);
    runtime.onAssistantTurnSettled(assistantId, { ok: false, error: "boom" });
    expect(notes[0]).toContain("type: failure");
    expect(sends).toHaveLength(4);
    expect(sends[3].content).toContain("issueId: i2");
    expect(sends[3].content).not.toContain("message: 一");
    expect(sends[3].content).not.toContain("message: 三");
  });

  it("aborts after 90s only when someone is waiting, then injects the hint and the first waiter", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-asst-rt4-"));
    const sessions = createSessionStore({ home });
    const sends: string[] = [];
    const aborts: string[] = [];
    let now = 0;
    const timers: Array<{ at: number; fn: () => void }> = [];
    let runtime: ReturnType<typeof createAssistantRuntime> | undefined;
    const runner = {
      sendMessage: async (_sessionId: string, content: string) => {
        sends.push(content);
        return { accepted: true as const };
      },
      appendSystemNote: async () => {},
      abortMessage: async (sessionId: string) => {
        aborts.push(sessionId);
        runtime!.onAssistantTurnSettled(sessionId, { ok: false, error: "interrupted" });
        runtime!.onAssistantTurnSettled(sessionId, { ok: false, error: "interrupted" });
        return { ok: true as const };
      },
    };
    runtime = createAssistantRuntime({
      home,
      sessions,
      runner: runner as never,
      queue: createAssistantQueue({ home }),
      clock: () => now,
      schedule: (fn, ms) => {
        const timer = { at: now + ms, fn };
        timers.push(timer);
        return () => {
          const index = timers.indexOf(timer);
          if (index >= 0) timers.splice(index, 1);
        };
      },
    });
    const advance = (ms: number) => {
      now += ms;
      let pending = true;
      while (pending) {
        pending = false;
        const due = timers.filter((timer) => timer.at <= now);
        for (const timer of due) {
          const index = timers.indexOf(timer);
          if (index >= 0) timers.splice(index, 1);
          timer.fn();
          pending = true;
        }
      }
    };
    runtime.start();
    const assistantId = sessions.list().find((session) => session.origin === "assistant")!.id;
    runtime.enqueue({ type: "chat", from: "muse", message: "正在做" });
    runtime.enqueue({ type: "worker-turn", issueId: "i1", taskId: "t1", dispatchId: "d1", outcome: "idle", summary: "先等" });
    expect(sends[0]).toContain(`timestamp: ${formatEventTimestamp(0)}`);
    runtime.enqueue({ type: "worker-turn", issueId: "i2", taskId: "t1", dispatchId: "d1", outcome: "idle", summary: "后等" });
    expect(sends).toHaveLength(1);
    advance(89_000);
    expect(aborts).toEqual([]);
    expect(sends).toHaveLength(1);
    advance(1_000);
    expect(aborts).toEqual([assistantId]);
    expect(sends).toHaveLength(2);
    expect(sends[1]).toContain("不要停在这里");
    expect(sends[1]).not.toContain("不要自己继续做");
    expect(sends[1]).toContain("issueId: i1");
    expect(sends[1]).not.toContain("message: 正在做");
    expect(sends[1]).not.toContain("issueId: i2");
    expect(runtime.queueItems().map((item) => item.title)).toEqual(["worker-turn · idle · 先等", "worker-turn · idle · 后等"]);
    expect(runtime.queueItems().map((item) => item.active ?? false)).toEqual([true, false]);
  });

  it("keeps running past 90s when the queue is empty, and preempts once someone arrives", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-asst-rt5-"));
    const sessions = createSessionStore({ home });
    const sends: string[] = [];
    let now = 0;
    const timers: Array<{ at: number; fn: () => void }> = [];
    let runtime: ReturnType<typeof createAssistantRuntime> | undefined;
    const runner = {
      sendMessage: async (_sessionId: string, content: string) => {
        sends.push(content);
        return { accepted: true as const };
      },
      appendSystemNote: async () => {},
      abortMessage: async (sessionId: string) => {
        runtime!.onAssistantTurnSettled(sessionId, { ok: false, error: "interrupted" });
        return { ok: true as const };
      },
    };
    runtime = createAssistantRuntime({
      home,
      sessions,
      runner: runner as never,
      queue: createAssistantQueue({ home }),
      clock: () => now,
      schedule: (fn, ms) => {
        const timer = { at: now + ms, fn };
        timers.push(timer);
        return () => {
          const index = timers.indexOf(timer);
          if (index >= 0) timers.splice(index, 1);
        };
      },
    });
    const advance = (ms: number) => {
      now += ms;
      let pending = true;
      while (pending) {
        pending = false;
        const due = timers.filter((timer) => timer.at <= now);
        for (const timer of due) {
          const index = timers.indexOf(timer);
          if (index >= 0) timers.splice(index, 1);
          timer.fn();
          pending = true;
        }
      }
    };
    runtime.start();
    runtime.enqueue({ type: "chat", from: "muse", message: "正在做" });
    advance(90_000);
    expect(sends).toHaveLength(1);
    runtime.enqueue({ type: "chat", from: "desk", user: "a", message: "后来" });
    advance(0);
    expect(sends).toHaveLength(2);
    expect(sends[1]).toContain("不要停在这里");
    expect(sends[1]).not.toContain("不要自己继续做");
    expect(sends[1]).toContain("message: 后来");
    expect(sends[1]).not.toContain("message: 正在做");
  });

  it("waits out compaction, then gives the turn another 90s before preempting", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-asst-rt6-"));
    const sessions = createSessionStore({ home });
    const sends: string[] = [];
    const aborts: string[] = [];
    let now = 0;
    let compacting = true;
    const timers: Array<{ at: number; fn: () => void }> = [];
    let runtime: ReturnType<typeof createAssistantRuntime> | undefined;
    const runner = {
      sendMessage: async (_sessionId: string, content: string) => {
        sends.push(content);
        return { accepted: true as const };
      },
      appendSystemNote: async () => {},
      isCompacting: () => compacting,
      abortMessage: async (sessionId: string) => {
        aborts.push(sessionId);
        runtime!.onAssistantTurnSettled(sessionId, { ok: false, error: "interrupted" });
        return { ok: true as const };
      },
    };
    runtime = createAssistantRuntime({
      home,
      sessions,
      runner: runner as never,
      queue: createAssistantQueue({ home }),
      clock: () => now,
      schedule: (fn, ms) => {
        const timer = { at: now + ms, fn };
        timers.push(timer);
        return () => {
          const index = timers.indexOf(timer);
          if (index >= 0) timers.splice(index, 1);
        };
      },
    });
    const advance = (ms: number) => {
      now += ms;
      let pending = true;
      while (pending) {
        pending = false;
        const due = timers.filter((timer) => timer.at <= now);
        for (const timer of due) {
          const index = timers.indexOf(timer);
          if (index >= 0) timers.splice(index, 1);
          timer.fn();
          pending = true;
        }
      }
    };
    runtime.start();
    const assistantId = sessions.list().find((session) => session.origin === "assistant")!.id;
    runtime.enqueue({ type: "chat", from: "muse", message: "正在做" });
    runtime.enqueue({ type: "worker-turn", issueId: "i1", taskId: "t1", dispatchId: "d1", outcome: "idle", summary: "等" });
    advance(90_000);
    expect(aborts).toEqual([]);
    expect(sends).toHaveLength(1);
    compacting = false;
    runtime.onCompactionSettled(assistantId);
    expect(aborts).toEqual([]);
    expect(sends).toHaveLength(1);
    advance(89_000);
    expect(aborts).toEqual([]);
    advance(1_000);
    expect(aborts).toEqual([assistantId]);
    expect(sends).toHaveLength(2);
    expect(sends[1]).toContain("不要停在这里");
    expect(sends[1]).not.toContain("不要自己继续做");
    expect(sends[1]).toContain("issueId: i1");
    expect(sends[1]).not.toContain("message: 正在做");
  });
  it("re-injects a chat turn that ended without a reply, exactly once", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-asst-rt7-"));
    const sessions = createSessionStore({ home });
    const sends: string[] = [];
    const runner = {
      sendMessage: async (_sessionId: string, content: string) => {
        sends.push(content);
        return { accepted: true as const };
      },
      appendSystemNote: async () => {},
    };
    const runtime = createAssistantRuntime({
      home,
      sessions,
      runner: runner as never,
      queue: createAssistantQueue({ home }),
      wasReplied: () => false,
    });
    runtime.start();
    const assistantId = sessions.list().find((session) => session.origin === "assistant")!.id;
    runtime.enqueue({ type: "chat", from: "muse", message: "在吗" });
    expect(sends).toHaveLength(1);
    runtime.onAssistantTurnSettled(assistantId, { ok: true });
    expect(sends).toHaveLength(2);
    expect(sends[1]).toContain("没有调用 SendMessage");
    expect(sends[1]).toContain("retry: 1");
    expect(sends[1]).toContain("message: 在吗");
    runtime.onAssistantTurnSettled(assistantId, { ok: true });
    expect(sends).toHaveLength(2);
  });

  it("does not re-inject when the turn replied or carried no chat", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-asst-rt8-"));
    const sessions = createSessionStore({ home });
    const sends: string[] = [];
    const runner = {
      sendMessage: async (_sessionId: string, content: string) => {
        sends.push(content);
        return { accepted: true as const };
      },
      appendSystemNote: async () => {},
    };
    const replied = createAssistantRuntime({
      home,
      sessions,
      runner: runner as never,
      queue: createAssistantQueue({ home }),
      wasReplied: () => true,
    });
    replied.start();
    const assistantId = sessions.list().find((session) => session.origin === "assistant")!.id;
    replied.enqueue({ type: "chat", from: "muse", message: "回过了" });
    expect(sends).toHaveLength(1);
    replied.onAssistantTurnSettled(assistantId, { ok: true });
    expect(sends).toHaveLength(1);

    const noChat = createAssistantRuntime({
      home,
      sessions,
      runner: runner as never,
      queue: createAssistantQueue({ home }),
      wasReplied: () => false,
    });
    noChat.start();
    noChat.enqueue({
      type: "worker-turn",
      issueId: "i1",
      taskId: "t1",
      dispatchId: "d1",
      outcome: "idle",
      summary: "做到一半",
    });
    expect(sends).toHaveLength(2);
    noChat.onAssistantTurnSettled(assistantId, { ok: true });
    expect(sends).toHaveLength(2);
  });

  it("exposes a turn context for a single issue event", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-asst-ctx-"));
    const sessions = createSessionStore({ home });
    const runner = {
      sendMessage: async () => ({ accepted: true as const }),
      appendSystemNote: async () => {},
    };
    const queue = createAssistantQueue({ home });
    const starts: unknown[] = [];
    const ends: string[] = [];
    const runtime = createAssistantRuntime({
      home,
      sessions,
      runner: runner as never,
      queue,
      onTurnStart: (context) => starts.push(context),
      onTurnEnd: (turnId) => ends.push(turnId),
    });
    runtime.start();
    const assistantId = sessions.list().find((s) => s.origin === "assistant")!.id;
    runtime.enqueue({
      type: "worker-turn",
      issueId: "issue-1",
      taskId: "t1",
      dispatchId: "d1",
      outcome: "idle",
      summary: "done",
    });
    expect(starts).toEqual([
      {
        turnId: expect.any(String),
        eventCount: 1,
        issueIds: ["issue-1"],
        singleIssueId: "issue-1",
      },
    ]);
    const turnId = (starts[0] as { turnId: string }).turnId;
    runtime.onAssistantTurnSettled(assistantId, { ok: true });
    expect(ends).toEqual([turnId]);
  });

});
