import { describe, it, expect, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  loadProvidersConfig,
  saveProvidersConfig,
} from "@muse-work/provider";
import { createAutomationStore } from "../src/services/automationStore.js";
import { createAutomationRuntime } from "../src/services/automationRuntime.js";
import { createIssueStore } from "../src/services/issue/store.js";
import { createWsHub } from "../src/services/wsHub.js";
import { createSessionStore } from "../src/services/sessionStore.js";
import { createAppContext } from "../src/services/appContext.js";
import type { SessionRunner } from "../src/services/sessionRunner/index.js";

describe("automationRuntime", () => {
  const homes: string[] = [];
  const runtimes: Array<{ stop: () => void }> = [];

  afterEach(() => {
    for (const runtime of runtimes) runtime.stop();
    runtimes.length = 0;
    for (const home of homes) {
      fs.rmSync(home, { recursive: true, force: true });
    }
    homes.length = 0;
  });

  function setup(
    now: () => Date,
    extra: Partial<Parameters<typeof createAutomationRuntime>[0]> = {},
  ) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-auto-rt-"));
    homes.push(home);
    const store = createAutomationStore({ home, now: () => now().getTime() });
    const issueStore = createIssueStore({ home });
    const hub = createWsHub({ pingIntervalMs: 0 });
    const sessions = createSessionStore({ home });
    const runtime = createAutomationRuntime({
      store,
      hub,
      sessions,
      runner: {} as SessionRunner,
      home,
      now,
      issueStore,
      startSession: async () => "sess-1",
      ...extra,
    });
    runtimes.push(runtime);
    return { home, store, runtime, hub, issueStore };
  }

  it("remind notifies without starting a session", () => {
    const now = () => new Date(2026, 8, 16, 9, 0, 0);
    const settled: string[] = [];
    const { store, runtime } = setup(now, {
      startSession: async () => {
        throw new Error("remind should not start a session");
      },
      onRunSettled: (_run, automation) => {
        settled.push(automation.assistantHint);
      },
    });
    const automation = store.create({
      name: "站会",
      mode: "remind",
      assistantHint: "提醒用户开站会",
      enabled: true,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    const run = runtime.enqueue(automation.id, {
      type: "cron",
      firedAt: now().getTime(),
    });
    expect(run?.status).toBe("succeeded");
    expect(run?.sessionId).toBeUndefined();
    expect(settled).toEqual(["提醒用户开站会"]);
    const again = runtime.enqueue(automation.id, {
      type: "cron",
      firedAt: now().getTime(),
    });
    expect(again?.status).toBe("succeeded");
  });

  it("second enqueue of the same rule is skipped as rule_running", () => {
    const now = () => new Date(2026, 8, 16, 9, 0, 0);
    const { store, runtime } = setup(now);
    const automation = store.create({
      name: "巡检",
      prompt: "x",
      workdir: "/tmp/p",
      enabled: true,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    const first = runtime.enqueue(automation.id, {
      type: "cron",
      firedAt: now().getTime(),
    });
    const second = runtime.enqueue(automation.id, {
      type: "cron",
      firedAt: now().getTime(),
    });
    expect(first?.status).toBe("running");
    expect(second?.status).toBe("skipped");
    expect(second?.skipReason).toBe("rule_running");
    expect(store.listRuns(automation.id)).toHaveLength(2);
  });

  it("third concurrent rule is skipped as global_concurrency", () => {
    const now = () => new Date(2026, 8, 16, 9, 0, 0);
    const { store, runtime } = setup(now);
    const rules = [1, 2, 3].map((i) =>
      store.create({
        name: `r${i}`,
        prompt: "x",
        workdir: "/tmp/p",
        enabled: true,
        triggers: [{ type: "cron", expr: "0 9 * * *" }],
      }),
    );
    const a = runtime.enqueue(rules[0]!.id, { type: "cron", firedAt: 1 });
    const b = runtime.enqueue(rules[1]!.id, { type: "cron", firedAt: 1 });
    const c = runtime.enqueue(rules[2]!.id, { type: "cron", firedAt: 1 });
    expect(a?.status).toBe("running");
    expect(b?.status).toBe("running");
    expect(c?.status).toBe("skipped");
    expect(c?.skipReason).toBe("global_concurrency");
  });

  it("disabled cron tick writes no run", () => {
    const now = () => new Date(2026, 8, 16, 9, 0, 0);
    const { store, runtime } = setup(now);
    const automation = store.create({
      name: "巡检",
      prompt: "x",
      workdir: "/tmp/p",
      enabled: false,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    runtime.tick();
    expect(store.listRuns(automation.id)).toHaveLength(0);
  });

  it("tick writes running only when now matches the cron minute", () => {
    let current = new Date(2026, 8, 16, 8, 59, 0);
    const { store, runtime } = setup(() => current);
    const automation = store.create({
      name: "巡检",
      prompt: "x",
      workdir: "/tmp/p",
      enabled: true,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    runtime.tick();
    expect(store.listRuns(automation.id)).toHaveLength(0);
    current = new Date(2026, 8, 16, 9, 0, 0);
    runtime.tick();
    const runs = store.listRuns(automation.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe("running");
    expect(runs[0]?.trigger.type).toBe("cron");
  });

  it("does not enqueue twice for the same lastTickMinute", () => {
    let current = new Date(2026, 8, 16, 9, 0, 0);
    const { store, runtime } = setup(() => current);
    const automation = store.create({
      name: "巡检",
      prompt: "x",
      workdir: "/tmp/p",
      enabled: true,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    runtime.tick();
    expect(store.listRuns(automation.id)).toHaveLength(1);
    current = new Date(2026, 8, 16, 9, 1, 0);
    runtime.tick();
    current = new Date(2026, 8, 16, 9, 0, 0);
    runtime.tick();
    expect(store.listRuns(automation.id)).toHaveLength(1);
  });

  it("once tick enqueues and sets firedAt", () => {
    const at = new Date(2026, 8, 16, 9, 0, 0).getTime();
    let current = new Date(at);
    const { store, runtime } = setup(() => current);
    const automation = store.create({
      name: "一次",
      prompt: "x",
      workdir: "/tmp/p",
      enabled: true,
      triggers: [{ type: "once", at }],
    });
    runtime.tick();
    const runs = store.listRuns(automation.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.trigger.type).toBe("once");
    expect(store.get(automation.id)?.triggers[0]).toMatchObject({
      type: "once",
      firedAt: expect.any(Number),
    });
    current = new Date(at + 60_000);
    runtime.tick();
    expect(store.listRuns(automation.id)).toHaveLength(1);
  });

  it("does not backfill a once that predates the rule", () => {
    const at = new Date(2026, 8, 16, 8, 0, 0).getTime();
    const current = new Date(2026, 8, 16, 9, 0, 0);
    const { store, runtime } = setup(() => current);
    const automation = store.create({
      name: "一次",
      prompt: "x",
      workdir: "/tmp/p",
      enabled: true,
      triggers: [{ type: "once", at }],
    });
    runtime.tick();
    expect(store.listRuns(automation.id)).toHaveLength(0);
    expect(store.get(automation.id)?.triggers[0]).toEqual({ type: "once", at });
  });

  it("first tick catches up only the latest missed cron occurrence", () => {
    let current = new Date(2026, 8, 16, 8, 0, 0);
    const { store, runtime } = setup(() => current);
    const automation = store.create({
      name: "巡检",
      prompt: "x",
      workdir: "/tmp/p",
      enabled: true,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    current = new Date(2026, 8, 19, 10, 0, 0);
    runtime.tick();
    const runs = store.listRuns(automation.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.trigger).toMatchObject({
      type: "cron",
      expr: "0 9 * * *",
      firedAt: new Date(2026, 8, 19, 9, 0, 0).getTime(),
    });
    expect(runs[0]?.status).toBe("running");

    current = new Date(2026, 8, 19, 10, 1, 0);
    runtime.tick();
    expect(store.listRuns(automation.id)).toHaveLength(1);
  });

  it("does not catch up a cron occurrence that predates the rule", () => {
    const current = new Date(2026, 8, 16, 10, 0, 0);
    const { store, runtime } = setup(() => current);
    const automation = store.create({
      name: "巡检",
      prompt: "x",
      workdir: "/tmp/p",
      enabled: true,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    runtime.tick();
    expect(store.listRuns(automation.id)).toHaveLength(0);
  });

  it("does not re-fire a caught-up cron occurrence after restart", () => {
    let current = new Date(2026, 8, 16, 8, 0, 0);
    const { home, store, runtime } = setup(() => current);
    const automation = store.create({
      name: "巡检",
      prompt: "x",
      workdir: "/tmp/p",
      enabled: true,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    current = new Date(2026, 8, 18, 10, 0, 0);
    runtime.tick();
    expect(store.listRuns(automation.id)).toHaveLength(1);

    const restarted = createAutomationRuntime({
      store,
      hub: createWsHub({ pingIntervalMs: 0 }),
      sessions: createSessionStore({ home }),
      runner: {} as SessionRunner,
      home,
      now: () => current,
      startSession: async () => "sess-2",
    });
    runtimes.push(restarted);
    restarted.tick();
    expect(store.listRuns(automation.id)).toHaveLength(1);
  });

  it("does not backfill occurrences missed while the rule was disabled", () => {
    let current = new Date(2026, 8, 16, 8, 0, 0);
    const { home, store } = setup(() => current);
    const automation = store.create({
      name: "巡检",
      prompt: "x",
      workdir: "/tmp/p",
      enabled: true,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    store.setEnabled(automation.id, false);
    current = new Date(2026, 8, 17, 10, 0, 0);
    const whileDisabled = createAutomationRuntime({
      store,
      hub: createWsHub({ pingIntervalMs: 0 }),
      sessions: createSessionStore({ home }),
      runner: {} as SessionRunner,
      home,
      now: () => current,
      startSession: async () => "sess-disabled",
    });
    runtimes.push(whileDisabled);
    whileDisabled.tick();
    expect(store.listRuns(automation.id)).toHaveLength(0);

    store.setEnabled(automation.id, true);
    current = new Date(2026, 8, 17, 10, 5, 0);
    const afterReenable = createAutomationRuntime({
      store,
      hub: createWsHub({ pingIntervalMs: 0 }),
      sessions: createSessionStore({ home }),
      runner: {} as SessionRunner,
      home,
      now: () => current,
      startSession: async () => "sess-reenabled",
    });
    runtimes.push(afterReenable);
    afterReenable.tick();
    expect(store.listRuns(automation.id)).toHaveLength(0);

    current = new Date(2026, 8, 18, 10, 0, 0);
    const nextDay = createAutomationRuntime({
      store,
      hub: createWsHub({ pingIntervalMs: 0 }),
      sessions: createSessionStore({ home }),
      runner: {} as SessionRunner,
      home,
      now: () => current,
      startSession: async () => "sess-next-day",
    });
    runtimes.push(nextDay);
    nextDay.tick();
    const runs = store.listRuns(automation.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.trigger).toMatchObject({
      type: "cron",
      expr: "0 9 * * *",
      firedAt: new Date(2026, 8, 18, 9, 0, 0).getTime(),
    });
  });

  it("catches up an overdue once trigger once and marks it fired", () => {
    let current = new Date(2026, 8, 16, 8, 0, 0);
    const { store, runtime } = setup(() => current);
    const at = new Date(2026, 8, 16, 9, 30, 0).getTime();
    const automation = store.create({
      name: "一次",
      prompt: "x",
      workdir: "/tmp/p",
      enabled: true,
      triggers: [{ type: "once", at }],
    });
    current = new Date(2026, 8, 16, 10, 0, 0);
    runtime.tick();
    const runs = store.listRuns(automation.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.trigger.type).toBe("once");
    expect(store.get(automation.id)?.triggers[0]).toMatchObject({
      type: "once",
      at,
      firedAt: current.getTime(),
    });

    current = new Date(2026, 8, 16, 11, 0, 0);
    runtime.tick();
    expect(store.listRuns(automation.id)).toHaveLength(1);
  });

  it("does not catch up an occurrence that already has a run", () => {
    let current = new Date(2026, 8, 16, 8, 0, 0);
    const { store, runtime } = setup(() => current);
    const automation = store.create({
      name: "巡检",
      prompt: "x",
      workdir: "/tmp/p",
      enabled: true,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    const occurrence = new Date(2026, 8, 17, 9, 0, 0).getTime();
    store.addRun({
      id: "prior",
      automationId: automation.id,
      status: "skipped",
      skipReason: "rule_running",
      trigger: { type: "cron", expr: "0 9 * * *", firedAt: occurrence },
      startedAt: occurrence,
      endedAt: occurrence,
    });
    current = new Date(2026, 8, 17, 10, 0, 0);
    runtime.tick();
    expect(store.listRuns(automation.id)).toHaveLength(1);
    expect(store.listRuns(automation.id)[0]?.id).toBe("prior");
  });

  it("enqueues at most one catch-up per rule and picks the latest missed trigger", () => {
    let current = new Date(2026, 8, 16, 7, 0, 0);
    const { store, runtime } = setup(() => current);
    const automation = store.create({
      name: "巡检",
      prompt: "x",
      workdir: "/tmp/p",
      enabled: true,
      triggers: [
        { type: "cron", expr: "0 8 * * *" },
        { type: "cron", expr: "0 9 * * *" },
      ],
    });
    current = new Date(2026, 8, 18, 10, 0, 0);
    runtime.tick();
    const runs = store.listRuns(automation.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.trigger).toMatchObject({
      type: "cron",
      expr: "0 9 * * *",
      firedAt: new Date(2026, 8, 18, 9, 0, 0).getTime(),
    });

    current = new Date(2026, 8, 18, 10, 1, 0);
    runtime.tick();
    expect(store.listRuns(automation.id)).toHaveLength(1);
  });

  it("start ticks immediately then arms the interval", () => {
    const now = () => new Date(2026, 8, 16, 9, 0, 0);
    const { store, runtime } = setup(now);
    const automation = store.create({
      name: "巡检",
      prompt: "x",
      workdir: "/tmp/p",
      enabled: true,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    runtime.start();
    expect(store.listRuns(automation.id)).toHaveLength(1);
    runtime.stop();
  });

  it("does not re-enqueue cron after a same-minute process restart", () => {
    const current = new Date(2026, 8, 16, 9, 0, 30);
    const { home, store } = setup(() => current);
    const automation = store.create({
      name: "巡检",
      prompt: "x",
      workdir: "/tmp/p",
      enabled: true,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    store.addRun({
      id: "prior",
      automationId: automation.id,
      status: "failed",
      error: "进程退出",
      trigger: {
        type: "cron",
        expr: "0 9 * * *",
        firedAt: new Date(2026, 8, 16, 9, 0, 5).getTime(),
      },
      startedAt: new Date(2026, 8, 16, 9, 0, 5).getTime(),
      endedAt: current.getTime(),
    });
    const restarted = createAutomationRuntime({
      store,
      hub: createWsHub({ pingIntervalMs: 0 }),
      sessions: createSessionStore({ home }),
      runner: {} as SessionRunner,
      home,
      now: () => current,
      startSession: async () => "sess-1",
    });
    runtimes.push(restarted);
    restarted.tick();
    const cronRuns = store
      .listRuns(automation.id)
      .filter((run) => run.trigger.type === "cron");
    expect(cronRuns).toHaveLength(1);
    expect(cronRuns[0]?.id).toBe("prior");
  });

  it("tick enqueues each matching cron expr in the same minute and writes skipped if first is running", () => {
    const now = () => new Date(2026, 8, 14, 9, 0, 0);
    const { store, runtime } = setup(now);
    const automation = store.create({
      name: "巡检",
      prompt: "x",
      workdir: "/tmp/p",
      enabled: true,
      triggers: [
        { type: "cron", expr: "0 9 * * *" },
        { type: "cron", expr: "0 9 * * 1-5" },
      ],
    });
    runtime.tick();
    const runs = store.listRuns(automation.id);
    expect(runs).toHaveLength(2);
    const statuses = runs.map((run) => run.status).sort();
    expect(statuses).toEqual(["running", "skipped"]);
    const skipped = runs.find((run) => run.status === "skipped");
    expect(skipped?.skipReason).toBe("rule_running");
    expect(new Set(runs.map((run) => run.trigger.expr))).toEqual(
      new Set(["0 9 * * *", "0 9 * * 1-5"]),
    );
  });

  it("restart same minute does not re-fire the same expr but can fire a second unmatched expr", () => {
    const current = new Date(2026, 8, 14, 9, 0, 30);
    const { home, store } = setup(() => current);
    const automation = store.create({
      name: "巡检",
      prompt: "x",
      workdir: "/tmp/p",
      enabled: true,
      triggers: [
        { type: "cron", expr: "0 9 * * *" },
        { type: "cron", expr: "0 9 * * 1-5" },
      ],
    });
    store.addRun({
      id: "prior",
      automationId: automation.id,
      status: "failed",
      error: "进程退出",
      trigger: {
        type: "cron",
        expr: "0 9 * * *",
        firedAt: new Date(2026, 8, 14, 9, 0, 5).getTime(),
      },
      startedAt: new Date(2026, 8, 14, 9, 0, 5).getTime(),
      endedAt: current.getTime(),
    });
    const restarted = createAutomationRuntime({
      store,
      hub: createWsHub({ pingIntervalMs: 0 }),
      sessions: createSessionStore({ home }),
      runner: {} as SessionRunner,
      home,
      now: () => current,
      startSession: async () => "sess-1",
    });
    runtimes.push(restarted);
    restarted.tick();
    const cronRuns = store
      .listRuns(automation.id)
      .filter((run) => run.trigger.type === "cron");
    expect(cronRuns).toHaveLength(2);
    const prior = cronRuns.find((run) => run.trigger.expr === "0 9 * * *");
    const weekday = cronRuns.find((run) => run.trigger.expr === "0 9 * * 1-5");
    expect(prior?.id).toBe("prior");
    expect(weekday?.status).toBe("running");
  });

  it("create marks leftover running runs as failed 进程退出", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-auto-rt-"));
    homes.push(home);
    const store = createAutomationStore({ home });
    const automation = store.create({
      name: "巡检",
      prompt: "x",
      workdir: "/tmp/p",
      enabled: true,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    store.addRun({
      id: "stale",
      automationId: automation.id,
      status: "running",
      trigger: { type: "cron", firedAt: 1 },
      startedAt: 1,
    });
    const runtime = createAutomationRuntime({
      store,
      hub: createWsHub({ pingIntervalMs: 0 }),
      sessions: createSessionStore({ home }),
      runner: {} as SessionRunner,
      home,
      now: () => new Date(2026, 8, 16, 9, 0, 0),
    });
    runtimes.push(runtime);
    const run = store.getRun("stale");
    expect(run?.status).toBe("failed");
    expect(run?.error).toBe("进程退出");
  });

  it("enqueue of a disabled rule returns undefined and writes no run", () => {
    const now = () => new Date(2026, 8, 16, 9, 0, 0);
    const { store, runtime } = setup(now);
    const automation = store.create({
      name: "巡检",
      prompt: "x",
      workdir: "/tmp/p",
      enabled: false,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    expect(
      runtime.enqueue(automation.id, { type: "manual", firedAt: 1 }),
    ).toBeUndefined();
    expect(store.listRuns(automation.id)).toHaveLength(0);
  });

  it("issue create enqueues and records the issue type", () => {
    const now = () => new Date(2026, 8, 16, 9, 0, 0);
    const { store, issueStore } = setup(now);
    const automation = store.create({
      name: "收口",
      prompt: "x",
      workdir: "/tmp/p",
      enabled: true,
      triggers: [
        { type: "issue", events: ["created"] },
      ],
    });
    const hit = issueStore.createIssue({
      title: "修登录",
      type: "bug",
    });
    const runs = store.listRuns(automation.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe("running");
    expect(runs[0]?.trigger).toMatchObject({
      type: "issue",
      issue: {
        id: hit.id,
        title: "修登录",
        status: "pending",
        type: "bug",
      },
    });
    issueStore.createIssue({ title: "无关" });
    expect(store.listRuns(automation.id)).toHaveLength(2);
  });

  function setupRealStart(now: () => Date) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-auto-rt-"));
    homes.push(home);
    const store = createAutomationStore({ home });
    const issueStore = createIssueStore({ home });
    const hub = createWsHub({ pingIntervalMs: 0 });
    const sessions = createSessionStore({ home });
    const sent: Array<{ sessionId: string; text: string }> = [];
    const policies = new Map<string, { disallowedTools?: string[] }>();
    const runtime = createAutomationRuntime({
      store,
      hub,
      sessions,
      runner: {
        sendMessage: async (sessionId, text) => {
          sent.push({ sessionId, text });
          return { accepted: true as const };
        },
        setSessionPolicy: (sessionId, policy) => {
          policies.set(sessionId, policy);
        },
      } as SessionRunner,
      home,
      now,
      issueStore,
    });
    runtimes.push(runtime);
    return { home, store, runtime, sessions, sent, issueStore, hub, policies };
  }

  it("broadcasts automation:changed when sessionId is patched", async () => {
    const now = () => new Date(2026, 8, 16, 9, 0, 0);
    const { home, store, runtime, hub } = setupRealStart(now);
    const workdir = fs.mkdtempSync(path.join(home, "proj-"));
    const broadcastAll = vi.spyOn(hub, "broadcastAll");
    const automation = store.create({
      name: "巡检",
      prompt: "查 changelog",
      workdir,
      enabled: true,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    const run = runtime.enqueue(automation.id, {
      type: "manual",
      firedAt: now().getTime(),
    });
    await expect.poll(() => store.getRun(run!.id)?.sessionId).toBeTruthy();
    const changed = broadcastAll.mock.calls.filter(
      (call) => call[0]?.type === "automation:changed",
    );
    expect(changed.length).toBeGreaterThanOrEqual(2);
  });

  it("fails the run without a session when workdir is missing", async () => {
    const now = () => new Date(2026, 8, 16, 9, 0, 0);
    const { store, runtime, sessions, sent } = setupRealStart(now);
    const automation = store.create({
      name: "巡检",
      prompt: "查 changelog",
      workdir: path.join(os.tmpdir(), "muse-missing-workdir-xyz"),
      enabled: true,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    const run = runtime.enqueue(automation.id, {
      type: "manual",
      firedAt: now().getTime(),
    });
    await expect.poll(() => store.getRun(run!.id)?.status).toBe("failed");
    expect(store.getRun(run!.id)?.error).toBe("workdir");
    expect(store.getRun(run!.id)?.sessionId).toBeUndefined();
    expect(sessions.list()).toHaveLength(0);
    expect(sent).toEqual([]);
  });

  it("creates a hidden session and prefixes the prompt by trigger", async () => {
    const now = () => new Date(2026, 8, 16, 9, 0, 0);
    const { home, store, runtime, sessions, sent, issueStore, policies } =
      setupRealStart(now);
    const workdir = fs.mkdtempSync(path.join(home, "proj-"));
    const automation = store.create({
      name: "巡检",
      prompt: "查 changelog",
      workdir,
      enabled: true,
      triggers: [{ type: "issue", events: ["created"] }],
    });
    const manual = runtime.enqueue(automation.id, {
      type: "manual",
      firedAt: now().getTime(),
    });
    await expect.poll(() => store.getRun(manual!.id)?.sessionId).toBeTruthy();
    const session = sessions.get(store.getRun(manual!.id)!.sessionId!);
    expect(session?.origin).toBe("automation");
    expect(session?.permissionMode).toBe("bypassPermissions");
    expect(policies.get(session!.id)?.disallowedTools).toEqual([
      "Workflow",
      "AskUserQuestion",
    ]);
    expect(
      (session as unknown as Record<string, unknown>).disallowedTools,
    ).toBeUndefined();
    expect(session?.title).toBe("自动化 · 巡检");
    expect(sent[0]?.text).toContain("触发：手动");
    expect(sent[0]?.text).toContain("查 changelog");

    store.patchRun(manual!.id, {
      status: "succeeded",
      endedAt: now().getTime(),
    });
    const once = runtime.enqueue(automation.id, {
      type: "once",
      firedAt: now().getTime(),
    });
    await expect.poll(() => store.getRun(once!.id)?.sessionId).toBeTruthy();
    expect(sent[1]?.text).toContain("触发：单次");
    store.patchRun(once!.id, { status: "succeeded", endedAt: now().getTime() });

    const cron = runtime.enqueue(automation.id, {
      type: "cron",
      firedAt: Date.UTC(2026, 8, 16, 1, 0, 0),
    });
    await expect.poll(() => store.getRun(cron!.id)?.sessionId).toBeTruthy();
    expect(sent[2]?.text).toContain(
      `触发：定时 ${new Date(Date.UTC(2026, 8, 16, 1, 0, 0)).toISOString()}`,
    );
    store.patchRun(cron!.id, { status: "succeeded", endedAt: now().getTime() });

    const issue = issueStore.createIssue({
      title: "修登录",
      description: "详细描述".repeat(600),
      type: "bug",
    });
    await expect
      .poll(() => store.listRuns(automation.id).some((r) => r.trigger.type === "issue"))
      .toBe(true);
    const issueText = sent[3]?.text ?? "";
    expect(issueText).toContain("触发：Issue");
    expect(issueText).toContain(`ID：${issue.id}`);
    expect(issueText).toContain("标题：修登录");
    expect(issueText).toContain("类型：bug");
    expect(issueText).toContain("查 changelog");
    expect(issueText.length).toBeLessThan("详细描述".repeat(600).length);
  });

  it("createAppContext fake agent settles a run as succeeded", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-auto-rt-"));
    homes.push(home);
    saveProvidersConfig(
      {
        ...loadProvidersConfig(home),
        activeProviderId: "openai-compatible",
        activeModelId: "gpt-4.1",
        providers: {
          ...loadProvidersConfig(home).providers,
          "openai-compatible": {
            ...loadProvidersConfig(home).providers["openai-compatible"],
            apiKey: "sk-test",
          },
        },
      },
      home,
    );
    const workdir = fs.mkdtempSync(path.join(home, "proj-"));
    const pluginPaths: string[] = [];
    const agentPluginPaths: string[][] = [];
    const ctx = createAppContext({
      home,
      createAgent: async (opts) => {
        const thisAgentPluginPaths: string[] = [];
        for (const plugin of opts.plugins ?? []) {
          if ("path" in plugin && typeof plugin.path === "string") {
            pluginPaths.push(plugin.path);
            thisAgentPluginPaths.push(plugin.path);
          }
        }
        agentPluginPaths.push(thisAgentPluginPaths);
        return {
          sendMessage: async () => {
            opts.callbacks?.onLoadingChange?.(true);
            opts.callbacks?.onAssistantContentUpdated?.({
              messageId: "m1",
              chunk: "ok",
              stage: "end",
            });
            opts.callbacks?.onLoadingChange?.(false);
          },
          dispose: async () => {},
          getMessages: () => [],
          sessionId: "wave-auto",
        };
      },
    });
    runtimes.push(ctx.automationRuntime);
    const automation = ctx.automationStore.create({
      name: "巡检",
      prompt: "查 changelog",
      workdir,
      enabled: true,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    const run = ctx.automationRuntime.enqueue(automation.id, {
      type: "manual",
      firedAt: Date.now(),
    });
    await expect
      .poll(() => ctx.automationStore.getRun(run!.id)?.status)
      .toBe("succeeded");
    const sessionId = ctx.automationStore.getRun(run!.id)?.sessionId;
    expect(ctx.store.get(sessionId!)?.origin).toBe("automation");
    // The automation run session is the first agent created: unattended
    // automation never mounts the issue/automation plugins.
    expect(agentPluginPaths[0] ?? []).toEqual([]);
  });

  it("createAppContext marks leftover disk running runs as failed", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-auto-rt-"));
    homes.push(home);
    const store = createAutomationStore({ home });
    const automation = store.create({
      name: "巡检",
      prompt: "x",
      workdir: "/tmp/p",
      enabled: true,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    store.addRun({
      id: "stale-disk",
      automationId: automation.id,
      status: "running",
      trigger: { type: "cron", firedAt: 1 },
      startedAt: 1,
    });
    const ctx = createAppContext({ home });
    runtimes.push(ctx.automationRuntime);
    const run = ctx.automationStore.getRun("stale-disk");
    expect(run?.status).toBe("failed");
    expect(run?.error).toBe("进程退出");
  });

  it("createAppContext settles a run as failed when sendMessage is unauthorized", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-auto-rt-"));
    homes.push(home);
    saveProvidersConfig(
      {
        ...loadProvidersConfig(home),
        activeProviderId: "openai-compatible",
        activeModelId: "gpt-4.1",
        providers: {
          ...loadProvidersConfig(home).providers,
          "openai-compatible": {
            ...loadProvidersConfig(home).providers["openai-compatible"],
            apiKey: "sk-test",
          },
        },
      },
      home,
    );
    const workdir = fs.mkdtempSync(path.join(home, "proj-"));
    const ctx = createAppContext({
      home,
      createAgent: async () => ({
        sendMessage: async () => {
          const err = new Error("Unauthorized") as Error & { status: number };
          err.status = 401;
          throw err;
        },
        appendSystemNote: async () => {},
        dispose: async () => {},
        getMessages: () => [],
        sessionId: "wave-unauth",
      }),
    });
    runtimes.push(ctx.automationRuntime);
    const automation = ctx.automationStore.create({
      name: "巡检",
      prompt: "查 changelog",
      workdir,
      enabled: true,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    const run = ctx.automationRuntime.enqueue(automation.id, {
      type: "manual",
      firedAt: Date.now(),
    });
    await expect
      .poll(() => ctx.automationStore.getRun(run!.id)?.status)
      .toBe("failed");
    expect(ctx.automationStore.getRun(run!.id)?.error).toBe("Unauthorized");
  });

  it("createAppContext settles a run as failed on mid-turn auth error block", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-auto-rt-"));
    homes.push(home);
    saveProvidersConfig(
      {
        ...loadProvidersConfig(home),
        activeProviderId: "openai-compatible",
        activeModelId: "gpt-4.1",
        providers: {
          ...loadProvidersConfig(home).providers,
          "openai-compatible": {
            ...loadProvidersConfig(home).providers["openai-compatible"],
            apiKey: "sk-test",
          },
        },
      },
      home,
    );
    const workdir = fs.mkdtempSync(path.join(home, "proj-"));
    const tokenExpired =
      'HTTP 403 Forbidden: {"msg":"auth failed","extra":{"code":30002,"msg":"request access token is invalid: token error: Token is expired"}}';
    const ctx = createAppContext({
      home,
      createAgent: async (opts) => ({
        sendMessage: async () => {
          opts.callbacks?.onLoadingChange?.(true);
          opts.callbacks?.onErrorBlockAdded?.(tokenExpired);
          // Mid-turn auth failure often leaves sendMessage hanging; the run
          // must still leave "running" via onTurnSettled from handleUnauthorized.
          await new Promise(() => {});
        },
        appendSystemNote: async () => {},
        dispose: async () => {},
        getMessages: () => [],
        sessionId: "wave-unauth-block",
      }),
    });
    runtimes.push(ctx.automationRuntime);
    const automation = ctx.automationStore.create({
      name: "巡检",
      prompt: "查 changelog",
      workdir,
      enabled: true,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    const run = ctx.automationRuntime.enqueue(automation.id, {
      type: "manual",
      firedAt: Date.now(),
    });
    await expect
      .poll(() => ctx.automationStore.getRun(run!.id)?.status)
      .toBe("failed");
    expect(ctx.automationStore.getRun(run!.id)?.error).toBe("Unauthorized");
  });

  it("createAppContext marks an interrupted turn as stopped", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-auto-rt-"));
    homes.push(home);
    saveProvidersConfig(
      {
        ...loadProvidersConfig(home),
        activeProviderId: "openai-compatible",
        activeModelId: "gpt-4.1",
        providers: {
          ...loadProvidersConfig(home).providers,
          "openai-compatible": {
            ...loadProvidersConfig(home).providers["openai-compatible"],
            apiKey: "sk-test",
          },
        },
      },
      home,
    );
    const workdir = fs.mkdtempSync(path.join(home, "proj-"));
    let settle: ((loading: boolean) => void) | undefined;
    const ctx = createAppContext({
      home,
      createAgent: async (opts) => ({
        sendMessage: async () => {
          opts.callbacks?.onLoadingChange?.(true);
          settle = opts.callbacks?.onLoadingChange;
          await new Promise(() => {});
        },
        abortMessage: () => {
          settle?.(false);
        },
        dispose: async () => {},
        getMessages: () => [],
        sessionId: "wave-stop",
      }),
    });
    runtimes.push(ctx.automationRuntime);
    const automation = ctx.automationStore.create({
      name: "巡检",
      prompt: "查 changelog",
      workdir,
      enabled: true,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    const run = ctx.automationRuntime.enqueue(automation.id, {
      type: "manual",
      firedAt: Date.now(),
    });
    await expect
      .poll(() => ctx.automationStore.getRun(run!.id)?.sessionId)
      .toBeTruthy();
    await ctx.runner.abortMessage(
      ctx.automationStore.getRun(run!.id)!.sessionId!,
    );
    await expect
      .poll(() => ctx.automationStore.getRun(run!.id)?.status)
      .toBe("stopped");
  });

  it("stopRun aborts the session and marks the run stopped", async () => {
    const now = () => new Date(2026, 8, 16, 9, 0, 0);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-auto-rt-"));
    homes.push(home);
    const store = createAutomationStore({ home });
    const hub = createWsHub({ pingIntervalMs: 0 });
    const sessions = createSessionStore({ home });
    const aborted: string[] = [];
    const runtime = createAutomationRuntime({
      store,
      hub,
      sessions,
      runner: {
        abortMessage: async (sessionId: string) => {
          aborted.push(sessionId);
        },
      } as SessionRunner,
      home,
      now,
      startSession: async () => "sess-stop",
    });
    runtimes.push(runtime);
    const automation = store.create({
      name: "巡检",
      prompt: "x",
      workdir: "/tmp/p",
      enabled: true,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    const run = runtime.enqueue(automation.id, {
      type: "manual",
      firedAt: now().getTime(),
    });
    await expect.poll(() => store.getRun(run!.id)?.sessionId).toBe("sess-stop");
    const stopped = await runtime.stopRun(run!.id);
    expect(stopped?.status).toBe("stopped");
    expect(stopped?.endedAt).toEqual(expect.any(Number));
    expect(aborted).toEqual(["sess-stop"]);
  });

  it("stopRun aborts in-flight defaultStartSession sendMessage", async () => {
    const now = () => new Date(2026, 8, 16, 9, 0, 0);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-auto-rt-"));
    homes.push(home);
    const store = createAutomationStore({ home });
    const hub = createWsHub({ pingIntervalMs: 0 });
    const sessions = createSessionStore({ home });
    const aborted: string[] = [];
    const runtime = createAutomationRuntime({
      store,
      hub,
      sessions,
      runner: {
        sendMessage: () => new Promise(() => {}),
        abortMessage: async (sessionId: string) => {
          aborted.push(sessionId);
        },
      } as SessionRunner,
      home,
      now,
    });
    runtimes.push(runtime);
    const workdir = fs.mkdtempSync(path.join(home, "proj-"));
    const automation = store.create({
      name: "巡检",
      prompt: "x",
      workdir,
      enabled: true,
      triggers: [{ type: "cron", expr: "0 9 * * *" }],
    });
    const run = runtime.enqueue(automation.id, {
      type: "manual",
      firedAt: now().getTime(),
    });
    const stopped = await runtime.stopRun(run!.id);
    expect(stopped?.status).toBe("stopped");
    expect(aborted).toHaveLength(1);
  });
});
