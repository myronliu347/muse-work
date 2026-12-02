import { describe, it, expect, vi } from "vitest";
import { PermissionManager } from "../../src/managers/permissionManager.js";
import { Container } from "../../src/utils/container.js";
import type { ToolPermissionContext } from "../../src/types/permissions.js";

vi.mock("../../src/utils/globalLogger.js", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

function createContainer(workdir = "/repo"): Container {
  const container = new Container();
  container.register("Workdir", workdir);
  return container;
}

describe("PermissionManager permissions.ask", () => {
  it("forces the confirmation even in bypassPermissions", async () => {
    const manager = new PermissionManager(createContainer(), {
      askRules: ["Bash"],
      allowedRules: ["Bash"],
    });
    const canUseToolCallback = vi
      .fn()
      .mockResolvedValue({ behavior: "deny", message: "not now" });
    const context: ToolPermissionContext = {
      toolName: "Bash",
      permissionMode: "bypassPermissions",
      toolInput: { command: "git status" },
      canUseToolCallback,
    };

    const decision = await manager.checkPermission(context);

    expect(canUseToolCallback).toHaveBeenCalledTimes(1);
    expect(decision.behavior).toBe("deny");
    // The person asked to be asked: no "don't ask again" option.
    expect(context.hidePersistentOption).toBe(true);
  });

  it("does not ask when the rule does not match", async () => {
    const manager = new PermissionManager(createContainer(), {
      askRules: ["Bash(git push*)"],
    });
    const canUseToolCallback = vi.fn();

    const decision = await manager.checkPermission({
      toolName: "Bash",
      permissionMode: "bypassPermissions" as const,
      toolInput: { command: "ls" },
      canUseToolCallback,
    });

    expect(decision.behavior).toBe("allow");
    expect(canUseToolCallback).not.toHaveBeenCalled();
  });

  it("lets a deny rule win over ask", async () => {
    const manager = new PermissionManager(createContainer(), {
      askRules: ["Bash"],
      deniedRules: ["Bash"],
    });
    const canUseToolCallback = vi.fn();

    const decision = await manager.checkPermission({
      toolName: "Bash",
      permissionMode: "default" as const,
      toolInput: { command: "ls" },
      canUseToolCallback,
    });

    expect(decision.behavior).toBe("deny");
    expect(canUseToolCallback).not.toHaveBeenCalled();
  });

  it("inherits the ask rules through updateAskRules", async () => {
    const manager = new PermissionManager(createContainer());
    manager.updateAskRules(["Read"]);
    const canUseToolCallback = vi
      .fn()
      .mockResolvedValue({ behavior: "allow" });

    const decision = await manager.checkPermission({
      toolName: "Read",
      permissionMode: "acceptEdits" as const,
      toolInput: { file_path: "/repo/a.txt" },
      canUseToolCallback,
    });

    expect(canUseToolCallback).toHaveBeenCalledTimes(1);
    expect(decision.behavior).toBe("allow");
  });
});
