import { describe, it, expect, vi } from "vitest";
import { ToolManager } from "../../src/managers/toolManager.js";
import { Container } from "../../src/utils/container.js";
import type { ToolContext, ToolPlugin } from "../../src/tools/types.js";

vi.mock("../../src/utils/globalLogger.js", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

function tool(name: string): ToolPlugin {
  return {
    name,
    config: {
      type: "function",
      function: {
        name,
        description: name,
        parameters: { type: "object", properties: {} },
      },
    },
    prompt: () => `${name} description`,
    execute: async () => ({ success: true, content: `${name} ran` }),
  } as unknown as ToolPlugin;
}

function harness(options: {
  repl: boolean;
  denied?: string[];
  mcpTools?: string[];
}) {
  const container = new Container();
  container.register("PermissionManager", {
    isToolDenied: (name: string) => options.denied?.includes(name) ?? false,
    getCurrentEffectiveMode: (mode: string | undefined) => mode ?? "default",
  });
  const mcpPlugins = (options.mcpTools ?? []).map((name) => tool(name));
  container.register("McpManager", {
    getMcpToolsConfig: () => mcpPlugins.map((plugin) => plugin.config),
    getMcpToolPlugins: () => mcpPlugins,
    isMcpTool: (name: string) =>
      mcpPlugins.some((plugin) => plugin.name === name),
  });
  container.register("ConfigurationService", {
    resolveEnableRepl: () => options.repl,
    resolveEnableReplCoreTools: () => options.repl,
  });

  const manager = new ToolManager({ container });
  const names = ["Read", "Bash", "WebFetch"];
  // A real session only has the Repl when the switch is on; the denied case
  // keeps it registered so the gate itself is what is exercised.
  if (options.repl) names.push("Repl");
  for (const name of names) {
    manager.register(tool(name));
  }
  return manager;
}

function toolNames(manager: ToolManager): string[] {
  return manager
    .getToolsConfig({ workdir: "/repo" })
    .map((entry) => entry.function.name)
    .sort();
}

describe("ToolManager Code Mode", () => {
  it("pools the core file/shell tools when enabled", () => {
    const manager = harness({ repl: true });

    expect(toolNames(manager)).toEqual(["Repl", "WebFetch"]);
    expect(manager.isReplCoreToolsEnabled()).toBe(true);
  });

  it("does not pool without Repl — the tools would be unreachable", () => {
    const manager = harness({ repl: false });

    expect(toolNames(manager)).toEqual(["Bash", "Read", "WebFetch"]);
  });

  it("does not pool when Repl is denied", () => {
    const manager = harness({ repl: true, denied: ["Repl"] });

    expect(toolNames(manager)).toEqual(["Bash", "Read", "WebFetch"]);
  });

  it("keeps the flat declarations when a fork asks for them", () => {
    const manager = harness({ repl: true, mcpTools: ["mcp__srv__search"] });

    const names = manager
      .getToolsConfig({ workdir: "/repo", includePooledTools: true })
      .map((entry) => entry.function.name);

    expect(names).toEqual(
      expect.arrayContaining(["Read", "Bash", "mcp__srv__search"]),
    );
  });

  it("still lets the Repl runtime reach pooled tools through list()", () => {
    const manager = harness({ repl: true });

    expect(manager.list().map((entry) => entry.name)).toEqual(
      expect.arrayContaining(["Read", "Bash", "Repl"]),
    );
  });

  it("puts connected MCP tools into the pool under Code Mode", () => {
    const manager = harness({
      repl: true,
      mcpTools: ["mcp__srv__search"],
    });

    expect(toolNames(manager)).toEqual(["Repl", "WebFetch"]);
    expect(manager.getReplPool().map((entry) => entry.name)).toEqual(
      expect.arrayContaining(["Read", "mcp__srv__search"]),
    );
  });

  it("keeps MCP tools flat when Repl is off", () => {
    const manager = harness({
      repl: false,
      mcpTools: ["mcp__srv__search"],
    });

    expect(toolNames(manager)).toEqual([
      "Bash",
      "Read",
      "WebFetch",
      "mcp__srv__search",
    ]);
    expect(manager.getReplPool()).toEqual([]);
  });

  it("rejects a flat call to a pooled tool the request never declared", async () => {
    const manager = harness({ repl: true });

    const result = await manager.execute("Bash", { command: "pwd" }, {
      workdir: "/repo",
      // A Code Mode request declares Repl (plus its flat tools), not Bash.
      declaredToolNames: new Set(["Repl", "WebFetch"]),
    } as unknown as ToolContext);

    expect(result.success).toBe(false);
    expect(result.error).toContain("No such tool available: Bash");
    expect(result.error).toContain("Repl pool");
  });

  it("rejects an unregistered name even when the declared set is present", async () => {
    const manager = harness({ repl: true });

    const result = await manager.execute("NoSuchTool", {}, {
      workdir: "/repo",
      declaredToolNames: new Set(["Repl", "WebFetch"]),
    } as unknown as ToolContext);

    expect(result.success).toBe(false);
    expect(result.error).toContain("No such tool available: NoSuchTool");
    expect(result.error).not.toContain("Repl pool");
  });

  it("runs a declared tool and a nested call without a declared set", async () => {
    const manager = harness({ repl: true });

    const declared = await manager.execute(
      "WebFetch",
      { url: "https://example.com" },
      {
        workdir: "/repo",
        declaredToolNames: new Set(["Repl", "WebFetch"]),
      } as unknown as ToolContext,
    );
    // Repl's nested hop drops the set, so the pooled tool stays reachable.
    const nested = await manager.execute("Bash", { command: "pwd" }, {
      workdir: "/repo",
    } as unknown as ToolContext);

    expect(declared.success).toBe(true);
    expect(nested.success).toBe(true);
  });
})
