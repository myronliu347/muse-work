import { describe, it, expect, afterEach } from "vitest";
import type { Server } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createProviderRegistry,
  loadProvidersConfig,
  saveProvidersConfig,
  type AiProvider,
  type AuthStatus,
  type ModelInfo,
} from "@muse-work/provider";
import { createApp } from "../src/app.js";
import { closeTestApp } from "./helpers.js";
import {
  createSessionServices,
  type AppContext,
  type CreateAgent,
  type SessionAgent,
} from "../src/services/appContext.js";
import { createIssueStore } from "../src/services/issue/store.js";
import { createAutomationStore } from "../src/services/automationStore.js";
import { createAutomationRuntime } from "../src/services/automationRuntime.js";

function stubAgent(overrides: Partial<SessionAgent> = {}): SessionAgent {
  return {
    sendMessage: async () => {},
    dispose: async () => {},
    getMessages: () => [],
    ...overrides,
  };
}

describe("session control routes", () => {
  let server: Server | undefined;
  let home: string | undefined;

  afterEach(async () => {
    if (server) {
      await closeTestApp(server, home);
      server = undefined;
      home = undefined;
    }
  });

  async function listen(createAgent: CreateAgent) {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-ctrl-routes-"));
    saveProvidersConfig(
      {
        ...loadProvidersConfig(home),
        activeProviderId: "openai-compatible",
        activeModelId: "gpt-4.1",
      },
      home,
    );
    const provider: AiProvider = {
      id: "openai-compatible",
      displayName: "OpenAI Compatible",
      async getAuthStatus(): Promise<AuthStatus> {
        return {
          state: "authenticated",
          providerId: "openai-compatible",
          user: "t",
        };
      },
      async beginLogin() {
        return { reused: true };
      },
      async completeLogin() {
        return { state: "authenticated", providerId: "openai-compatible" };
      },
      async logout() {},
      async listModels(): Promise<ModelInfo[]> {
        return [{ id: "gpt-4.1", label: "GPT-4.1" }];
      },
      async resolveGateway(modelId: string) {
        return {
          baseURL: "https://api.example.com/v1",
          apiKey: "sk-test",
          model: modelId,
        };
      },
    };
    const registry = createProviderRegistry([provider], home);
    const sessions = createSessionServices({ home, registry, createAgent });
    const issues = createIssueStore({ home });
    const automations = createAutomationStore({ home });
    const automationRuntime = createAutomationRuntime({
      store: automations,
      hub: sessions.hub,
      sessions: sessions.store,
      runner: sessions.runner,
      home,
    });
    const dispatcher = {
      handleTurnSettled: async () => undefined,
      handlePermissionRequest: () => undefined,
      stop: () => undefined,
      listPermissions: () => [],
      recoverActiveDispatches: async () => undefined,
      checkStalled: async () => undefined,
    } as never;
    sessions.runner.setOnTurnSettled((sessionId, result) => {
      dispatcher.handleTurnSettled(sessionId, result);
    });
    const ctx: AppContext = {
      home,
      registry,
      ...sessions,
      issueStore: issues,
      automationStore: automations,
      automationRuntime,
      issueDispatcher: dispatcher,
    };
    const httpServer = createApp(ctx);
    await new Promise<void>((resolve, reject) => {
      httpServer.listen(0, "127.0.0.1", () => resolve());
      httpServer.on("error", reject);
    });
    const addr = httpServer.address();
    if (!addr || typeof addr === "string") throw new Error("expected TCP");
    server = httpServer;
    return {
      baseUrl: `http://127.0.0.1:${addr.port}`,
      ctx,
      home,
    };
  }

  it("POST compact and clear, GET checkpoints, POST rewind", async () => {
    const messages = [
      {
        id: "u1",
        role: "user",
        blocks: [{ type: "text", content: "first" }],
      },
      {
        id: "a1",
        role: "assistant",
        blocks: [{ type: "text", content: "ok" }],
      },
    ];
    let compactCalls = 0;
    let clearCalls = 0;
    let truncatedTo: number | undefined;
    const app = await listen(async () =>
      stubAgent({
        getMessages: () => messages,
        compact: async () => {
          compactCalls += 1;
        },
        clearMessages: async () => {
          clearCalls += 1;
        },
        truncateHistory: async (index) => {
          truncatedTo = index;
        },
      }),
    );

    const created = await fetch(`${app.baseUrl}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workdir: app.home }),
    });
    expect(created.status).toBe(200);
    const session = (await created.json()) as { id: string };

    const compactRes = await fetch(
      `${app.baseUrl}/sessions/${session.id}/compact`,
      { method: "POST" },
    );
    expect(compactRes.status).toBe(200);
    expect(compactCalls).toBe(1);

    const clearRes = await fetch(
      `${app.baseUrl}/sessions/${session.id}/clear`,
      { method: "POST" },
    );
    expect(clearRes.status).toBe(200);
    expect(clearCalls).toBe(1);

    const checkpointsRes = await fetch(
      `${app.baseUrl}/sessions/${session.id}/rewind-checkpoints`,
    );
    expect(checkpointsRes.status).toBe(200);
    expect(await checkpointsRes.json()).toEqual({
      checkpoints: [{ id: "u1", content: "first" }],
    });

    const rewindRes = await fetch(
      `${app.baseUrl}/sessions/${session.id}/rewind`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messageId: "u1" }),
      },
    );
    expect(rewindRes.status).toBe(200);
    expect(await rewindRes.json()).toEqual({
      ok: true,
      inputContent: "first",
    });
    expect(truncatedTo).toBe(0);
  });

  it("GET /skills?workdir= returns serializable skills without a session", async () => {
    const app = await listen(async () => stubAgent());
    const skillDir = path.join(
      app.home,
      ".muse-work",
      "skills",
      "route-preview-skill",
    );
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      `---
name: route-preview-skill
description: Grill the user
user-invocable: true
---
`,
      "utf8",
    );
    const res = await fetch(
      `${app.baseUrl}/skills?workdir=${encodeURIComponent(app.home)}`,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      skills: Array<{ name: string; description?: string }>;
    };
    expect(
      body.skills.some((s) => s.name === "route-preview-skill"),
    ).toBe(true);
  });

  it("GET /skills exposes workflow skills only for assistant/follow sessions", async () => {
    const app = await listen(async () => stubAgent());
    const normal = app.ctx.store.create({
      workdir: app.home,
      model: "gpt-4.1",
    });
    const assistant = app.ctx.store.create({
      workdir: app.home,
      model: "gpt-4.1",
      origin: "assistant",
    });
    const namesFor = async (sessionId?: string) => {
      const query = new URLSearchParams({ workdir: app.home });
      if (sessionId) query.set("sessionId", sessionId);
      const res = await fetch(`${app.baseUrl}/skills?${query.toString()}`);
      return ((await res.json()) as { skills: Array<{ name: string }> }).skills.map(
        (skill) => skill.name,
      );
    };

    expect(await namesFor()).not.toContain("issue:issue-management");
    expect(await namesFor(normal.id)).not.toContain("issue:automation-management");
    expect(await namesFor(assistant.id)).toContain("issue:issue-management");
    expect(await namesFor(assistant.id)).toContain("issue:automation-management");
  });

  it("GET slash-commands returns the agent's slash commands (handler stripped)", async () => {
    // 斜杠指令来自 agent.getSlashCommands（SDK 内置 /subtask + userInvocable
    // 技能），不返回硬编码系统指令；handler 函数不下发。
    const app = await listen(async () =>
      stubAgent({
        getSlashCommands: () => [
          {
            id: "subtask",
            name: "subtask",
            description: "Start a fork subagent in the background",
            handler: async () => {},
            immediate: false,
          },
          {
            id: "grilling",
            name: "grilling",
            description: "Grill the user about a plan",
            handler: async () => {},
          },
        ],
      }),
    );
    const created = await fetch(`${app.baseUrl}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workdir: app.home }),
    });
    const session = (await created.json()) as { id: string };
    const res = await fetch(
      `${app.baseUrl}/sessions/${session.id}/slash-commands`,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      commands: Array<{ id: string; name: string; description: string }>;
    };
    expect(body.commands).toEqual([
      {
        id: "subtask",
        name: "subtask",
        description: "Start a fork subagent in the background",
      },
      {
        id: "grilling",
        name: "grilling",
        description: "Grill the user about a plan",
      },
    ]);
    // handler 函数不下发
    expect(JSON.stringify(body.commands)).not.toContain("handler");
  });

  it("GET tasks returns the task list for the session", async () => {
    const app = await listen(async () => stubAgent());
    const created = await fetch(`${app.baseUrl}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workdir: app.home }),
    });
    const session = (await created.json()) as { id: string };
    const res = await fetch(`${app.baseUrl}/sessions/${session.id}/tasks`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ tasks: [] });

    const missing = await fetch(`${app.baseUrl}/sessions/missing/tasks`);
    expect(missing.status).toBe(404);
  });

  it("POST revert-file-history restores snapshots and reports the count", async () => {
    const targetFile = path.join(home ?? os.tmpdir(), "revert-target.txt");
    const snapshotPath = path.join(home ?? os.tmpdir(), "revert-snap.txt");
    fs.writeFileSync(snapshotPath, "old content\n");
    fs.writeFileSync(targetFile, "new content\n");
    const messages = [
      {
        id: "u1",
        role: "user",
        blocks: [{ type: "text", content: "first" }],
      },
      {
        id: "a1",
        role: "assistant",
        blocks: [
          {
            type: "file_history",
            snapshots: [
              {
                filePath: targetFile,
                snapshotPath,
                operation: "modify",
                timestamp: 2,
              },
            ],
          },
        ],
      },
    ];
    const app = await listen(async () =>
      stubAgent({ getMessages: () => messages }),
    );
    const created = await fetch(`${app.baseUrl}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workdir: app.home }),
    });
    const session = (await created.json()) as { id: string };

    const res = await fetch(
      `${app.baseUrl}/sessions/${session.id}/revert-file-history`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messageId: "a1" }),
      },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, revertedCount: 1 });
    expect(fs.readFileSync(targetFile, "utf-8")).toBe("old content\n");
  });

  it("POST revert-file-history deletes files for create operations", async () => {
    const targetFile = path.join(home ?? os.tmpdir(), "revert-create.txt");
    fs.writeFileSync(targetFile, "exists");
    const messages = [
      {
        id: "a1",
        role: "assistant",
        blocks: [
          {
            type: "file_history",
            snapshots: [
              {
                filePath: targetFile,
                operation: "create",
                timestamp: 1,
              },
            ],
          },
        ],
      },
    ];
    const app = await listen(async () =>
      stubAgent({ getMessages: () => messages }),
    );
    const created = await fetch(`${app.baseUrl}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workdir: app.home }),
    });
    const session = (await created.json()) as { id: string };

    const res = await fetch(
      `${app.baseUrl}/sessions/${session.id}/revert-file-history`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messageId: "a1" }),
      },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, revertedCount: 1 });
    expect(fs.existsSync(targetFile)).toBe(false);
  });

  it("POST revert-file-history 404s for unknown message", async () => {
    const app = await listen(async () => stubAgent());
    const created = await fetch(`${app.baseUrl}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workdir: app.home }),
    });
    const session = (await created.json()) as { id: string };
    const res = await fetch(
      `${app.baseUrl}/sessions/${session.id}/revert-file-history`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messageId: "nope" }),
      },
    );
    expect(res.status).toBe(404);
  });
});
