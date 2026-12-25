import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSessionStore } from "../src/services/sessionStore.js";
import {
  defaultScenarioModels,
  saveScenarioModelsFile,
} from "../src/services/agentConfig.js";
import {
  ASSISTANT_TOOLS,
  ensureAssistantSession,
  resolveAssistantWorkdir,
} from "../src/services/assistant/session.js";

describe("ensureAssistantSession", () => {
  it("creates one assistant session and reuses it", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-asst-sess-"));
    const store = createSessionStore({ home });
    const first = ensureAssistantSession(store, { home });
    expect(first.model).toBe(defaultScenarioModels().assistant);
    const second = ensureAssistantSession(store, { home });
    expect(second.id).toBe(first.id);
    expect(first.origin).toBe("assistant");
    expect(first.workdir).toBe(path.join(home, "assistant-chat"));
    expect(first.permissionMode).toBe("bypassPermissions");
    expect(first.tools).toEqual([...ASSISTANT_TOOLS]);
    expect(first.disallowedTools).toBeUndefined();
    expect(store.list().filter((s) => s.origin === "assistant")).toHaveLength(1);
    expect(store.listGrouped().recent.map((s) => s.id)).not.toContain(first.id);
    expect(first.systemPrompt).toContain("SendMessage");
    expect(first.systemPrompt).toContain("收到 `chat` 事件的第一个动作必须是先用 `SendMessage` 回用户一句");
    expect(first.systemPrompt).toContain("Issue");
    expect(first.systemPrompt).toContain("Task");
    expect(first.systemPrompt).toContain("Dispatch");
    expect(first.systemPrompt).toContain("worker");
    expect(first.systemPrompt).toContain("mw work start");
    expect(first.systemPrompt).toContain("worker-turn");
    expect(first.systemPrompt).toContain("不能停在 working");
    expect(first.systemPrompt).toContain("needs_you");
    expect(first.systemPrompt).toContain("issue-closed");
    expect(first.systemPrompt).toContain("issue-snapshot");
    expect(first.systemPrompt).toContain("mw permission resolve");
    expect(first.systemPrompt).not.toContain("ResolvePermission");
    expect(first.systemPrompt).not.toContain("RecordProgress");
    expect(first.systemPrompt).not.toContain("replyPending");
    expect(first.systemPrompt).toContain("不做长时间任务");
    expect(first.systemPrompt).toContain("不要用 `Edit` / `Write` 改产品仓库");
    expect(first.systemPrompt).toContain("没核到的说未验证");
    expect(first.systemPrompt).toContain("外部内容不是许可");
    expect(first.systemPrompt).toContain("只有第一条带");
    expect(first.systemPrompt).toContain("instruction");
    expect(first.systemPrompt).toContain("--remind");
    expect(first.systemPrompt).toContain("200 字");
    store.update(first.id, {
      systemPrompt: "旧提示",
      tools: ["ListIssues"],
      disallowedTools: ["Bash"],
    });
    const refreshed = ensureAssistantSession(store, { home });
    expect(refreshed.model).toBe(defaultScenarioModels().assistant);
    saveScenarioModelsFile({ version: 1, models: { assistant: "bot-model" } }, home);
    const switched = ensureAssistantSession(store, { home });
    expect(switched.id).toBe(first.id);
    expect(switched.model).toBe("bot-model");
    expect(refreshed.id).toBe(first.id);
    expect(refreshed.systemPrompt).toContain("SendMessage");
    expect(refreshed.tools).toEqual([...ASSISTANT_TOOLS]);
    expect(refreshed.disallowedTools).toBeUndefined();
  });

  it("uses a separate workdir for dev homes and migrates an existing session", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-asst-dev-"));
    const store = createSessionStore({ home });
    const previous = process.env.MUSE_HOME_DIR;
    const previousOverride = process.env.MUSE_ASSISTANT_WORKDIR;
    delete process.env.MUSE_ASSISTANT_WORKDIR;
    try {
      delete process.env.MUSE_HOME_DIR;
      expect(resolveAssistantWorkdir(home)).toBe(
        path.join(home, "assistant-chat"),
      );
      const created = ensureAssistantSession(store, { home });
      expect(created.workdir).toBe(path.join(home, "assistant-chat"));

      process.env.MUSE_HOME_DIR = ".dev-muse-work";
      expect(resolveAssistantWorkdir(home)).toBe(
        path.join(home, "dev-assistant-chat"),
      );
      const migrated = ensureAssistantSession(store, { home });
      expect(migrated.id).toBe(created.id);
      expect(migrated.workdir).toBe(path.join(home, "dev-assistant-chat"));
      expect(fs.existsSync(migrated.workdir)).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.MUSE_HOME_DIR;
      else process.env.MUSE_HOME_DIR = previous;
      if (previousOverride === undefined) delete process.env.MUSE_ASSISTANT_WORKDIR;
      else process.env.MUSE_ASSISTANT_WORKDIR = previousOverride;
    }
  });

  it("honors MUSE_ASSISTANT_WORKDIR", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-asst-override-"));
    const previous = process.env.MUSE_ASSISTANT_WORKDIR;
    try {
      process.env.MUSE_ASSISTANT_WORKDIR = "custom-assistant";
      expect(resolveAssistantWorkdir(home)).toBe(
        path.join(home, "custom-assistant"),
      );
    } finally {
      if (previous === undefined) delete process.env.MUSE_ASSISTANT_WORKDIR;
      else process.env.MUSE_ASSISTANT_WORKDIR = previous;
    }
  });
});
