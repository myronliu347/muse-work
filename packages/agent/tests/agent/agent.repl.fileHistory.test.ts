import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Agent } from "@/agent.js";
import * as aiService from "@/services/aiService.js";

vi.mock("@/services/aiService");

describe("Agent + Repl file history", () => {
  let agent: Agent;
  let tempDir: string;
  let filePath: string;

  beforeEach(async () => {
    process.env.MUSE_ENABLE_REPL = "1";
    process.env.MUSE_DISABLE_AUTO_MEMORY = "true";
    vi.mocked(aiService.callAgent).mockReset();

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "muse-repl-fh-"));
    filePath = path.join(tempDir, "note.txt");
    fs.writeFileSync(filePath, "before\n");

    agent = await Agent.create({
      callbacks: {},
      permissionMode: "bypassPermissions",
    });
  });

  afterEach(async () => {
    delete process.env.MUSE_ENABLE_REPL;
    delete process.env.MUSE_DISABLE_AUTO_MEMORY;
    await agent?.destroy();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("records a file-history snapshot for a Write inside a Repl script", async () => {
    vi.mocked(aiService.callAgent).mockImplementation(async (options) => {
      const hasToolResult = options.messages.some(
        (message) => message.role === "tool",
      );
      if (!hasToolResult) {
        return {
          content: "",
          finish_reason: "tool_calls",
          tool_calls: [
            {
              id: "repl-write-1",
              type: "function" as const,
              function: {
                name: "Repl",
                arguments: JSON.stringify({
                  code: `return await tools.Write({ file_path: ${JSON.stringify(
                    filePath,
                  )}, content: "after\\n" });`,
                }),
              },
            },
          ],
        };
      }
      return { content: "done", finish_reason: "stop" };
    });

    await agent.sendMessage("write it through the repl");

    const fileHistory = agent.messages
      .flatMap((message) => message.blocks)
      .filter((block) => block.type === "file_history");
    expect(fileHistory.length).toBeGreaterThan(0);
    const paths = fileHistory.flatMap((block) =>
      block.type === "file_history"
        ? block.snapshots.map((snapshot) => snapshot.filePath)
        : [],
    );
    expect(paths).toContain(filePath);
    expect(fs.readFileSync(filePath, "utf8")).toBe("after\n");
  });
});
