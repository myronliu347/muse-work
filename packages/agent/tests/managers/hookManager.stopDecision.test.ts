import { describe, it, expect, vi } from "vitest";
import { HookManager } from "../../src/managers/hookManager.js";
import { Container } from "../../src/utils/container.js";
import type { HookExecutionResult } from "../../src/types/hooks.js";
import type { MessageManager } from "../../src/managers/messageManager.js";

vi.mock("../../src/utils/globalLogger.js", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

function hookResult(overrides: Partial<HookExecutionResult> = {}): HookExecutionResult {
  return {
    success: true,
    exitCode: 0,
    stdout: "",
    stderr: "",
    duration: 5,
    timedOut: false,
    ...overrides,
  };
}

function messageManagerDouble() {
  return {
    addUserMessage: vi.fn(),
    addErrorBlock: vi.fn(),
  } as unknown as MessageManager;
}

describe("Stop hook decision:block", () => {
  const manager = new HookManager(new Container(), "/test/workdir");

  it("blocks a Stop hook that prints decision:block with a reason", () => {
    const messageManager = messageManagerDouble();

    const result = manager.processHookResults(
      "Stop",
      [
        hookResult({
          stdout: '{"decision":"block","reason":"Continue with the next item"}',
        }),
      ],
      messageManager,
    );

    expect(result.shouldBlock).toBe(true);
    expect(messageManager.addUserMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        content: "Continue with the next item",
        isMeta: true,
      }),
    );
  });

  it("applies to SubagentStop as well", () => {
    const messageManager = messageManagerDouble();

    const result = manager.processHookResults(
      "SubagentStop",
      [hookResult({ stdout: '{"decision":"block","reason":"keep going"}' })],
      messageManager,
    );

    expect(result.shouldBlock).toBe(true);
  });

  it("does not block without a non-empty reason", () => {
    const messageManager = messageManagerDouble();

    const result = manager.processHookResults(
      "Stop",
      [
        hookResult({ stdout: '{"decision":"block","reason":"   "}' }),
        hookResult({ stdout: '{"decision":"approve","reason":"done"}' }),
      ],
      messageManager,
    );

    expect(result.shouldBlock).toBe(false);
    expect(messageManager.addUserMessage).not.toHaveBeenCalled();
  });

  it("keeps exit 2 as the higher-priority blocking channel", () => {
    const messageManager = messageManagerDouble();

    const result = manager.processHookResults(
      "Stop",
      [
        hookResult({ stdout: '{"decision":"block","reason":"stdout reason"}' }),
        hookResult({
          success: false,
          exitCode: 2,
          stderr: "exit reason",
        }),
      ],
      messageManager,
    );

    expect(result.shouldBlock).toBe(true);
    // Exit 2 is handled first and wins; the stdout channel is not reached.
    expect(messageManager.addUserMessage).toHaveBeenCalledWith(
      expect.objectContaining({ content: "exit reason" }),
    );
  });

  it("ignores decision:block on events other than the stop pair", () => {
    const messageManager = messageManagerDouble();

    const result = manager.processHookResults(
      "PreToolUse",
      [hookResult({ stdout: '{"decision":"block","reason":"nope"}' })],
      messageManager,
    );

    expect(result.shouldBlock).toBe(false);
  });
});
