import { describe, it, expect, afterEach } from "vitest";
import type { Server } from "node:http";
import fs from "node:fs";
import path from "node:path";
import { closeTestApp, listenTestApp } from "./helpers.js";
import { scenarioModelsConfigPath } from "../src/services/agentConfig.js";

describe("sessions HTTP routes", () => {
  let server: Server | undefined;
  let home: string | undefined;

  afterEach(async () => {
    if (server) {
      await closeTestApp(server, home);
      server = undefined;
      home = undefined;
    }
  });

  it("POST create, PATCH pin, POST select, GET grouped", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;

    const created = await fetch(`${app.baseUrl}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({ workdir: "/tmp/a", model: "m1" }),
    }).then((r) => r.json());
    expect(created.model).toBe("m1");

    await fetch(`${app.baseUrl}/sessions/${created.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({ pinned: true, title: "t1" }),
    });

    await fetch(`${app.baseUrl}/sessions/${created.id}/select`, { method: "POST" });

    const grouped = await fetch(`${app.baseUrl}/sessions?grouped=1`).then((r) =>
      r.json(),
    );
    expect(grouped.activeSessionId).toBe(created.id);
    expect(grouped.pinned[0].title).toBe("t1");
    expect(grouped.recent).toEqual([]);
  });

  it("GET /sessions omits automation origin while GET by id returns it", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;

    const hidden = app.ctx.store.create({
      workdir: app.home,
      model: "m1",
      origin: "automation",
      title: "自动化 · 巡检",
    });
    const user = app.ctx.store.create({
      workdir: app.home,
      model: "m1",
      title: "日常",
    });

    const listed = await fetch(`${app.baseUrl}/sessions`).then((r) => r.json());
    expect(listed.sessions.map((s: { id: string }) => s.id)).toEqual([user.id]);

    const byId = await fetch(`${app.baseUrl}/sessions/${hidden.id}`).then((r) =>
      r.json(),
    );
    expect(byId.id).toBe(hidden.id);
    expect(byId.origin).toBe("automation");
  });

  it("grouped exposes issueGroups and strips those sessions from recent", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;

    const { issue } = await fetch(`${app.baseUrl}/issues`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({ title: "修登录" }),
    }).then((r) => r.json());

    const follow = app.ctx.store.create({
      workdir: app.home,
      model: "m1",
      title: "人工跟进",
    });
    app.ctx.issueStore.updateIssue(issue.id, {
      followMode: "manual",
      followSessionId: follow.id,
    });

    // Normal session that appears in recent (title ≠ 新对话 → isStartedSession).
    const normal = await fetch(`${app.baseUrl}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({ workdir: "/tmp/a", model: "m1" }),
    }).then((r) => r.json());
    await fetch(`${app.baseUrl}/sessions/${normal.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({ title: "普通会话" }),
    });

    const grouped = await fetch(`${app.baseUrl}/sessions?grouped=1`).then((r) =>
      r.json(),
    );
    expect(grouped.issueGroups).toHaveLength(1);
    expect(grouped.issueGroups[0]).toMatchObject({
      issueId: issue.id,
      title: "修登录",
      status: "pending",
      followMode: "manual",
      followSessionId: follow.id,
    });
    expect(grouped.issueGroups[0].sessions.map((s: { id: string }) => s.id)).toEqual([
      follow.id,
    ]);
    expect(grouped.issueGroups[0].priority).toBeUndefined();
    expect(grouped.issueGroups[0].items).toBeUndefined();
    expect(grouped.recent.map((s: { id: string }) => s.id)).not.toContain(follow.id);
    expect(grouped.recent.map((s: { id: string }) => s.id)).toContain(normal.id);

    app.ctx.issueStore.setIssueState(issue.id, {
      status: "done",
      conclusion: "做完了",
    });
    const afterClose = await fetch(`${app.baseUrl}/sessions?grouped=1`).then(
      (r) => r.json(),
    );
    expect(afterClose.issueGroups).toEqual([]);
    expect(afterClose.closedIssueGroups).toHaveLength(1);
    expect(afterClose.closedIssueGroups[0]).toMatchObject({
      issueId: issue.id,
      status: "done",
    });
    // Sessions are kept after close in the new model (viewable, not deleted).
    expect(afterClose.closedIssueGroups[0].sessions.map((s: { id: string }) => s.id)).toEqual([
      follow.id,
    ]);
    expect(app.ctx.store.get(follow.id)).toBeTruthy();
    expect(afterClose.recent.map((s: { id: string }) => s.id)).not.toContain(follow.id);
    expect(afterClose.recent.map((s: { id: string }) => s.id)).toContain(normal.id);
  });

  it("grouped exposes the latest issue progress", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;

    const { issue } = await fetch(`${app.baseUrl}/issues`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({ title: "有进展" }),
    }).then((r) => r.json());

    app.ctx.issueStore.addProgress({
      issueId: issue.id,
      kind: "issue-status",
      summary: "做了一半",
    });
    app.ctx.issueStore.addProgress({
      issueId: issue.id,
      kind: "issue-status",
      summary: "做完了",
    });

    const grouped = await fetch(`${app.baseUrl}/sessions?grouped=1`).then((r) =>
      r.json(),
    );
    expect(grouped.issueGroups[0].latestProgress.summary).toBe("做完了");
    expect(grouped.issueGroups[0].taskCounts).toMatchObject({ total: 0 });

    const history = await fetch(`${app.baseUrl}/issues/${issue.id}/progress`).then(
      (r) => r.json(),
    );
    expect(history.nodes[0].summary).toBe("做完了");
    expect(history.hasMore).toBe(false);
  });

  it("grouped caps recent after removing issue sessions", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;

    const { issue } = await fetch(`${app.baseUrl}/issues`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({ title: "修登录" }),
    }).then((r) => r.json());
    const follow = app.ctx.store.create({
      workdir: app.home,
      model: "m1",
      title: "跟进",
    });
    app.ctx.issueStore.updateIssue(issue.id, {
      followMode: "manual",
      followSessionId: follow.id,
    });
    // The issue session is the most recent one, so it would take a slot in a
    // cap-then-filter list and leave only 49 ordinary sessions.
    app.ctx.store.update(follow.id, { lastActiveAt: Date.now() + 10_000 });
    for (let i = 0; i < 55; i += 1) {
      const normal = app.ctx.store.create({
        workdir: "/tmp/proj",
        model: "m1",
        title: `普通 ${i}`,
      });
      app.ctx.store.update(normal.id, { lastActiveAt: Date.now() + i });
    }

    const grouped = await fetch(`${app.baseUrl}/sessions?grouped=1`).then((r) =>
      r.json(),
    );
    expect(grouped.recent).toHaveLength(50);
    expect(grouped.recent.map((s: { id: string }) => s.id)).not.toContain(follow.id);
  });

  it("grouped keeps closed-issue sessions out of recent beyond the archive page", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;

    const total = 21;
    const sessionIds: string[] = [];
    for (let i = 0; i < total; i += 1) {
      const issue = app.ctx.issueStore.createIssue({ title: `旧事项 ${i}` });
      const session = app.ctx.store.create({
        workdir: app.home,
        model: "m1",
        title: `旧事项 ${i}`,
      });
      app.ctx.issueStore.createWorker({
        sessionId: session.id,
        issueId: issue.id,
        workdir: app.home,
      });
      app.ctx.issueStore.setIssueState(issue.id, {
        status: "canceled",
        cancelReason: "关掉了",
      });
      sessionIds.push(session.id);
    }

    const grouped = await fetch(`${app.baseUrl}/sessions?grouped=1`).then((r) =>
      r.json(),
    );
    expect(grouped.closedIssueGroups).toHaveLength(20);
    expect(grouped.closedIssueHasMore).toBe(true);
    expect(grouped.closedIssueCounts).toEqual({ done: 0, canceled: 21 });
    const nextPage = await fetch(
      `${app.baseUrl}/sessions?grouped=1&closedOffset=20`,
    ).then((r) => r.json());
    expect(nextPage.closedIssueGroups).toHaveLength(1);
    expect(nextPage.closedIssueHasMore).toBe(false);
    const inTree = new Set(
      grouped.closedIssueGroups.flatMap((group: {
        sessions: Array<{ id: string }>;
      }) => group.sessions.map((session) => session.id)),
    );
    const beyondArchive = sessionIds.filter((id) => !inTree.has(id));
    expect(beyondArchive).toHaveLength(1);
    // All worker sessions (not only the first archive page) stay out of recent.
    expect(grouped.recent).toEqual([]);
  });

  it("grouped includes pending issues with empty sessions", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;

    const { issue } = await fetch(`${app.baseUrl}/issues`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({ title: "待规划" }),
    }).then((r) => r.json());

    const grouped = await fetch(`${app.baseUrl}/sessions?grouped=1`).then((r) =>
      r.json(),
    );
    expect(grouped.issueGroups).toEqual([
      expect.objectContaining({
        issueId: issue.id,
        title: "待规划",
        status: "pending",
        sessions: [],
      }),
    ]);
  });

  it("two sessions keep independent models after PATCH", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;

    const a = await fetch(`${app.baseUrl}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({ workdir: "/tmp/a", model: "m1" }),
    }).then((r) => r.json());
    const b = await fetch(`${app.baseUrl}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({ workdir: "/tmp/b", model: "m2" }),
    }).then((r) => r.json());

    expect(a.model).toBe("m1");
    expect(b.model).toBe("m2");

    await fetch(`${app.baseUrl}/sessions/${a.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({ model: "m1-updated" }),
    });

    const aGet = await fetch(`${app.baseUrl}/sessions/${a.id}`).then((r) =>
      r.json(),
    );
    const bGet = await fetch(`${app.baseUrl}/sessions/${b.id}`).then((r) =>
      r.json(),
    );
    expect(aGet.model).toBe("m1-updated");
    expect(bGet.model).toBe("m2");
  });

  it("POST /sessions without model uses deepseek-flash not the global active", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;

    await fetch(`${app.baseUrl}/providers/active`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({
        providerId: "openai-compatible",
        modelId: "gpt-4.1",
      }),
    });

    const created = await fetch(`${app.baseUrl}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({ workdir: "/tmp/a" }),
    }).then((r) => r.json());
    expect(created.model).toBe("deepseek-flash");
  });

  it("POST /sessions honors permissionMode", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;

    const created = await fetch(`${app.baseUrl}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({
        workdir: "/tmp/a",
        model: "m1",
        permissionMode: "bypassPermissions",
      }),
    }).then((r) => r.json());
    expect(created.permissionMode).toBe("bypassPermissions");

    const loaded = await fetch(`${app.baseUrl}/sessions/${created.id}`).then(
      (r) => r.json(),
    );
    expect(loaded.permissionMode).toBe("bypassPermissions");
  });

  it("keeps worker transcripts read-only while follow sessions accept messages", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;

    const { issue } = await fetch(`${app.baseUrl}/issues`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({ title: "修登录" }),
    }).then((r) => r.json());
    const { task } = await fetch(`${app.baseUrl}/issues/${issue.id}/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({ title: "改代码" }),
    }).then((r) => r.json());
    const { dispatch } = await fetch(
      `${app.baseUrl}/tasks/${task.id}/dispatch`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
        body: JSON.stringify({ workdir: app.home }),
      },
    ).then((r) => r.json());

    const workerSend = await fetch(
      `${app.baseUrl}/sessions/${dispatch.workerId}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
        body: JSON.stringify({ content: "往 worker 里发" }),
      },
    );
    expect(workerSend.status).toBe(409);
    expect(await workerSend.json()).toMatchObject({
      code: "worker_session_readonly",
    });

    const follow = app.ctx.store.create({
      workdir: app.home,
      model: "m1",
      title: "人工跟进",
    });
    app.ctx.issueStore.updateIssue(issue.id, {
      followMode: "manual",
      followSessionId: follow.id,
    });
    const followSend = await fetch(
      `${app.baseUrl}/sessions/${follow.id}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
        body: JSON.stringify({ content: "跟进会话可以聊" }),
      },
    );
    expect(followSend.status).toBe(200);

    // system-inject is still allowed on worker sessions (follower work send).
    const injected = await fetch(
      `${app.baseUrl}/sessions/${dispatch.workerId}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
        body: JSON.stringify({ content: "来源：更新", source: "system-inject" }),
      },
    );
    expect(injected.status).toBe(200);
  });

  it("POST /sessions/:id/abort returns ok", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;

    const created = await fetch(`${app.baseUrl}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({ workdir: "/tmp/a", model: "m1" }),
    }).then((r) => r.json());

    const res = await fetch(`${app.baseUrl}/sessions/${created.id}/abort`, {
      method: "POST",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("DELETE /sessions/:id/queued-messages/:messageId returns ok (no agent yet)", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;

    const created = await fetch(`${app.baseUrl}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({ workdir: "/tmp/a", model: "m1" }),
    }).then((r) => r.json());

    const res = await fetch(
      `${app.baseUrl}/sessions/${created.id}/queued-messages/mq-1`,
      { method: "DELETE" },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false });

    const missing = await fetch(
      `${app.baseUrl}/sessions/does-not-exist/queued-messages/mq-1`,
      { method: "DELETE" },
    );
    expect(missing.status).toBe(404);
  });

  it("GET /sessions/:id/runtime returns loading and queuedMessages", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;

    const created = await fetch(`${app.baseUrl}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({ workdir: "/tmp/a", model: "m1" }),
    }).then((r) => r.json());

    const res = await fetch(`${app.baseUrl}/sessions/${created.id}/runtime`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ loading: false, queuedMessages: [] });
  });

  it("PATCH /sessions/:id/queued-messages/:messageId returns ok", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;

    const created = await fetch(`${app.baseUrl}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({ workdir: "/tmp/a", model: "m1" }),
    }).then((r) => r.json());

    const res = await fetch(
      `${app.baseUrl}/sessions/${created.id}/queued-messages/mq-1`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
        body: JSON.stringify({ text: "updated" }),
      },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false });

    const missing = await fetch(
      `${app.baseUrl}/sessions/does-not-exist/queued-messages/mq-1`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
        body: JSON.stringify({ text: "updated" }),
      },
    );
    expect(missing.status).toBe(404);
  });
});

describe("sessions scenario defaults", () => {
  let server: Server | undefined;
  let home: string | undefined;

  afterEach(async () => {
    if (server) {
      await closeTestApp(server, home);
      server = undefined;
      home = undefined;
    }
  });

  it("POST /sessions 使用 session 场景默认 model，且不把 prompt/tools 写进会话", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;

    const created = await fetch(`${app.baseUrl}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({ workdir: "/tmp/a" }),
    }).then((r) => r.json());
    expect(created.agentName).toBe("default");
    expect(created.model).toBe("deepseek-flash");
    expect(created.systemPrompt).toBeUndefined();
    expect(created.tools).toBeUndefined();
    expect(created.disallowedTools).toBeUndefined();
  });

  it("POST /sessions 不再接受 systemPrompt 覆盖", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;

    const created = await fetch(`${app.baseUrl}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({ workdir: "/tmp/a", systemPrompt: "完全接管" }),
    }).then((r) => r.json());
    expect(created.systemPrompt).toBeUndefined();
  });

  it("scenario-models.json 覆盖普通会话默认 model", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;

    const modelsPath = scenarioModelsConfigPath(home);
    fs.mkdirSync(path.dirname(modelsPath), { recursive: true });
    fs.writeFileSync(
      modelsPath,
      JSON.stringify({
        version: 1,
        models: {
          session: "m-from-scenario",
          "issue-plan": "deepseek-flash",
          "issue-exec": "deepseek-flash",
        },
      }),
    );

    const created = await fetch(`${app.baseUrl}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-muse-actor": "assistant" },
      body: JSON.stringify({ workdir: "/tmp/a" }),
    }).then((r) => r.json());
    expect(created.model).toBe("m-from-scenario");
  });
});
