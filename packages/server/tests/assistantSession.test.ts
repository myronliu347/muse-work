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
    // Prompt and tool policy live at runtime; the session record carries
    // identity/history only.
    const record = first as unknown as Record<string, unknown>;
    expect(record.tools).toBeUndefined();
    expect(record.disallowedTools).toBeUndefined();
    expect(record.systemPrompt).toBeUndefined();
    expect(store.list().filter((s) => s.origin === "assistant")).toHaveLength(1);
    expect(store.listGrouped().recent.map((s) => s.id)).not.toContain(first.id);

    saveScenarioModelsFile({ version: 1, models: { assistant: "bot-model" } }, home);
    const switched = ensureAssistantSession(store, { home });
    expect(switched.id).toBe(first.id);
    expect(switched.model).toBe("bot-model");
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
