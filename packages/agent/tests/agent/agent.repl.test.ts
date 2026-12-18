import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Agent } from "@/agent.js";
import * as aiService from "@/services/aiService.js";

vi.mock("@/services/aiService");

describe("Agent + Repl (phase 1)", () => {
  let agent: Agent;
  let tempDir: string;
  let filePath: string;

  beforeEach(async () => {
    process.env.MUSE_ENABLE_REPL = "1";
    process.env.MUSE_DISABLE_AUTO_MEMORY = "true";
    vi.mocked(aiService.callAgent).mockReset();

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "muse-repl-agent-"));
    filePath = path.join(tempDir, "hello.txt");
    fs.writeFileSync(filePath, "hello repl\n");

    agent = await Agent.create({ callbacks: {} });
  });

  afterEach(async () => {
    delete process.env.MUSE_ENABLE_REPL;
    delete process.env.MUSE_DISABLE_AUTO_MEMORY;
    await agent?.destroy();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("exposes Repl and feeds a nested Read result back to the model", async () => {
    const calls: Array<{
      tools?: Array<{ function?: { name?: string } }>;
      messages: Array<{ role: string; content?: unknown }>;
    }> = [];

    vi.mocked(aiService.callAgent).mockImplementation(async (options) => {
      calls.push(options as never);
      const hasToolResult = options.messages.some(
        (message) => message.role === "tool",
      );
      if (!hasToolResult) {
        return {
          content: "",
          finish_reason: "tool_calls",
          tool_calls: [
            {
              id: "repl-call-1",
              type: "function" as const,
              function: {
                name: "Repl",
                arguments: JSON.stringify({
                  description: "read hello.txt through Repl",
                  code: `return await tools.Read({ file_path: ${JSON.stringify(
                    filePath,
                  )} });`,
                }),
              },
            },
          ],
        };
      }
      return { content: "The file says hello repl.", finish_reason: "stop" };
    });

    await agent.sendMessage("read hello.txt through the repl");

    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(
      calls[0].tools?.some((tool) => tool.function?.name === "Repl"),
    ).toBe(true);

    const toolMessage = calls[1].messages.find(
      (message) => message.role === "tool",
    );
    expect(String(toolMessage?.content)).toContain("hello repl");
  });

  it("removes the core tools from the flat list under Code Mode", async () => {
    // Code Mode is part of the one Repl switch; a second agent sees it.
    const coreAgent = await Agent.create({ callbacks: {} });
    try {
      const calls: Array<{
        tools?: Array<{ function?: { name?: string } }>;
        messages: Array<{ role: string; content?: unknown }>;
      }> = [];
      vi.mocked(aiService.callAgent).mockImplementation(async (options) => {
        calls.push(options as never);
        const hasToolResult = options.messages.some(
          (message) => message.role === "tool",
        );
        if (!hasToolResult) {
          return {
            content: "",
            finish_reason: "tool_calls",
            tool_calls: [
              {
                id: "repl-code-mode-1",
                type: "function" as const,
                function: {
                  name: "Repl",
                  arguments: JSON.stringify({
                    code: `return await tools.Read({ file_path: ${JSON.stringify(
                      filePath,
                    )} });`,
                  }),
                },
              },
            ],
          };
        }
        return { content: "done", finish_reason: "stop" };
      });

      await coreAgent.sendMessage("read through code mode");

      const names = (calls[0].tools ?? []).map((tool) => tool.function?.name);
      expect(names).toContain("Repl");
      expect(names).not.toContain("Read");
      const toolMessage = calls[1].messages.find(
        (message) => message.role === "tool",
      );
      expect(String(toolMessage?.content)).toContain("hello repl");
    } finally {
      await coreAgent.destroy();
    }
  });

  it("rejects a flat core-tool call under Code Mode and points to Repl", async () => {
    const calls: Array<{
      messages: Array<{ role: string; content?: unknown }>;
    }> = [];
    vi.mocked(aiService.callAgent).mockImplementation(async (options) => {
      calls.push(options as never);
      const toolMessage = options.messages.find(
        (message) => message.role === "tool",
      );
      if (!toolMessage) {
        return {
          content: "",
          finish_reason: "tool_calls",
          tool_calls: [
            {
              id: "flat-read-1",
              type: "function" as const,
              function: {
                name: "Read",
                arguments: JSON.stringify({ file_path: filePath }),
              },
            },
          ],
        };
      }
      return { content: "noted", finish_reason: "stop" };
    });

    await agent.sendMessage("read the file");

    const toolMessage = calls[1].messages.find(
      (message) => message.role === "tool",
    );
    expect(String(toolMessage?.content)).toContain(
      "No such tool available: Read",
    );
    expect(String(toolMessage?.content)).toContain("Repl pool");
    expect(String(toolMessage?.content)).not.toContain("hello repl");
  });
})
