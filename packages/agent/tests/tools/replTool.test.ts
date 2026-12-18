import { describe, it, expect, vi } from "vitest";
import { replTool } from "../../src/tools/replTool.js";
import { pollTool } from "../../src/tools/pollTool.js";
import type { ToolContext } from "../../src/tools/types.js";

function makeContext(options?: {
  tools?: string[];
  execute?: (name: string, args: Record<string, unknown>) => Promise<unknown>;
}): ToolContext {
  const names = options?.tools ?? ["Read", "Grep"];
  const toolManager = {
    list: () => names.map((name) => ({ name })),
    execute: vi.fn(async (name: string, args: Record<string, unknown>) =>
      options?.execute
        ? options.execute(name, args)
        : { success: true, content: `${name} ok`, error: undefined },
    ),
  };
  return {
    workdir: "/repo",
    toolManager,
  } as unknown as ToolContext;
}

async function run(
  code: string,
  context: ToolContext = makeContext(),
) {
  return replTool.execute({ code }, context);
}

describe("Repl tool (phase 1 prototype)", () => {
  it("returns the script's value", async () => {
    const result = await run("return 1 + 1;");
    expect(result.success).toBe(true);
    expect(result.content).toBe("2");
  });

  it("includes self.log lines and the return value", async () => {
    const result = await run('self.log("hello", { a: 1 }); return "done";');
    expect(result.content).toContain("hello");
    expect(result.content).toContain('"a": 1');
    expect(result.content).toContain("done");
  });

  it("calls session tools through the normal tool manager", async () => {
    const execute = vi.fn(async () => ({ success: true, content: "file body" }));
    const context = makeContext({ execute });

    const result = await run(
      'return await tools.Read({ file_path: "/repo/a.ts" });',
      context,
    );

    expect(result.success).toBe(true);
    expect(result.content).toBe("file body");
    // The custom double is called by the ToolManager bridge with the tool's
    // own name/args; the real `ToolManager.execute` adds the session context.
    expect(execute).toHaveBeenCalledWith("Read", {
      file_path: "/repo/a.ts",
    });
  });

  it("drops the request's declared set for nested tool calls", async () => {
    const execute = vi.fn(
      async (
        _name: string,
        _args: Record<string, unknown>,
        _context?: ToolContext,
      ) => ({ success: true, content: "ok" }),
    );
    const context = {
      workdir: "/repo",
      declaredToolNames: new Set(["Repl"]),
      toolManager: {
        list: () => [{ name: "Read" }],
        execute,
      },
    } as unknown as ToolContext;
    // The model called Repl, so that is all the request declared. A nested
    // Read must not be rejected by the Code Mode declaration gate.

    const result = await run("return await tools.Read({});", context);

    expect(result.success).toBe(true);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][2]).toMatchObject({
      workdir: "/repo",
    });
    expect(
      (execute.mock.calls[0][2] as ToolContext).declaredToolNames,
    ).toBeUndefined();
  });

  it("surfaces a denied nested call as a failed script", async () => {
    const context = makeContext({
      execute: async () => ({
        success: false,
        content: "",
        error: "denied by rule",
      }),
    });

    const result = await run('return await tools.Grep({ pattern: "x" });', context);

    expect(result.success).toBe(false);
    expect(result.error).toContain("denied by rule");
  });

  it("does not expose process, require, Repl or Agent", async () => {
    const context = makeContext({ tools: ["Read", "Repl", "Agent"] });

    const result = await run(
      "return [typeof process, typeof require, typeof Repl, typeof Agent].join(',');",
      context,
    );

    expect(result.content).toBe("undefined,undefined,undefined,undefined");
  });

  it("short-circuits on a return inside a top-level block", async () => {
    const result = await run(
      'if (true) { return "early"; } return "late";',
    );

    expect(result.success).toBe(true);
    expect(result.content).toBe("early");
  });

  it("keeps top-level declarations across calls in one session", async () => {
    const context = makeContext();

    await run("const counter = 41; function bump(n) { return n + 1; }", context);
    const result = await run("return bump(counter);", context);

    expect(result.success).toBe(true);
    expect(result.content).toBe("42");
  });

  it("fails fast when the call was already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const context = makeContext();
    (context as { abortSignal?: AbortSignal }).abortSignal =
      controller.signal;

    const result = await run("return 1;", context);

    expect(result.success).toBe(false);
    expect(result.error).toContain("aborted");
  });

  it("runs `$` through the Bash tool and returns text/exitCode", async () => {
    const execute = vi.fn(async () => ({
      success: true,
      content: "hi from shell",
      metadata: { exitCode: 0 },
    }));
    const context = makeContext({ tools: ["Bash"], execute });

    const result = await run("return (await $`echo hi`).text();", context);

    expect(result.content).toBe("hi from shell");
    expect(execute).toHaveBeenCalledWith(
      "Bash",
      expect.objectContaining({ command: "echo hi" }),
    );
  });

  it("lets `.nothrow()` read a failed command's exit code", async () => {
    const context = makeContext({
      tools: ["Bash"],
      execute: async () => ({
        success: false,
        content: "",
        error: "boom",
        metadata: { exitCode: 1 },
      }),
    });

    const result = await run(
      "return (await $`false`.nothrow()).exitCode;",
      context,
    );

    expect(result.success).toBe(true);
    expect(result.content).toBe("1");
  });

  it("exposes preview() and tools.list()", async () => {
    const context = makeContext({ tools: ["Read", "Bash"] });

    const result = await run(
      'return preview("x".repeat(3000), 10) + "|" + tools.list().join(",");',
      context,
    );

    expect(result.content.startsWith("xxxxxxxxxx…")).toBe(true);
    expect(result.content).toContain("Read");
    expect(result.content).toContain("Bash");
  });

  it("provides sandbox timers", async () => {
    const result = await run(
      'await new Promise((resolve) => setTimeout(resolve, 10)); return "timer done";',
    );

    expect(result.success).toBe(true);
    expect(result.content).toBe("timer done");
  });

  it("returns a dispatch receipt and Poll reads the background result", async () => {
    process.env.MUSE_REPL_WAIT_MS = "50";
    try {
      const context = makeContext({
        execute: async () => {
          await new Promise((resolve) => setTimeout(resolve, 200));
          return { success: true, content: "late result" };
        },
      });
      const result = await run("return await tools.Read({});", context);

      expect(result.success).toBe(true);
      const match = String(result.content).match(/#(repl-\d+)/);
      expect(match).not.toBeNull();
      const id = match![1];

      await new Promise((r) => setTimeout(r, 300));
      const polled = await pollTool.execute({ id }, makeContext());
      expect(polled.success).toBe(true);
      expect(polled.content).toBe("late result");
    } finally {
      delete process.env.MUSE_REPL_WAIT_MS;
    }
  });

  it("passes nested tool images through to the Repl result", async () => {
    const context = makeContext({
      execute: async () => ({
        success: true,
        content: "image attached",
        images: [{ data: "base64", mediaType: "image/png" }],
      }),
    });

    const result = await run("return await tools.Read({});", context);

    expect(result.images).toEqual([
      { data: "base64", mediaType: "image/png" },
    ]);
  });

  it("blocks the obvious constructor escapes from the sandbox", async () => {
    const viaTool = await run(
      'try { return typeof tools.Read.constructor("return process")(); } catch { return "blocked"; }',
    );
    expect(viaTool.content).toBe("blocked");

    const viaLog = await run(
      'try { return typeof self.log.constructor("return process")(); } catch { return "blocked"; }',
    );
    expect(viaLog.content).toBe("blocked");

    const globalCtor = await run("return typeof globalThis.constructor;");
    expect(globalCtor.content).toBe("undefined");
  });

  it("persists output past the cap and returns a preview with the file path", async () => {
    const result = await run('return "a".repeat(40000);');

    expect(result.content).toContain("<persisted-output>");
    expect(result.content).toContain("Full output saved to:");
  });

  it("rejects an empty script", async () => {
    const result = await replTool.execute({ code: "   " }, makeContext());

    expect(result.success).toBe(false);
    expect(result.error).toContain("missing required parameter");
  });
});
