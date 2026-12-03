import { describe, it, expect, vi } from "vitest";
import { replTool } from "../../src/tools/replTool.js";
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

  it("keeps explicit globals across calls in one session", async () => {
    const context = makeContext();

    await run(
      "globalThis.counter = 41; globalThis.bump = (n) => n + 1;",
      context,
    );
    const result = await run("return globalThis.bump(globalThis.counter);", context);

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

  it("caps long output and keeps the tail", async () => {
    const result = await run('return "a".repeat(40000);');

    expect(result.content.length).toBeLessThan(31_000);
    expect(result.content).toContain("chars elided");
  });

  it("rejects an empty script", async () => {
    const result = await replTool.execute({ code: "   " }, makeContext());

    expect(result.success).toBe(false);
    expect(result.error).toContain("missing required parameter");
  });
});
