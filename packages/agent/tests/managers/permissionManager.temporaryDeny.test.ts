import { describe, it, expect, vi } from "vitest";
import { PermissionManager } from "../../src/managers/permissionManager.js";
import { Container } from "../../src/utils/container.js";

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

describe("PermissionManager temporary deny rules", () => {
  it("denies before every allow tier and clears with the turn", async () => {
    const manager = new PermissionManager(createContainer(), {
      instanceAllowedRules: ["Read"],
    });
    manager.addTemporaryRules(["Read"]);
    manager.addTemporaryDeniedRules(["Read"]);

    const context = {
      toolName: "Read",
      permissionMode: "default" as const,
      toolInput: { file_path: "/repo/file.txt" },
    };

    expect((await manager.checkPermission(context)).behavior).toBe("deny");

    manager.clearTemporaryRules();
    expect((await manager.checkPermission(context)).behavior).toBe("allow");
  });

  it("does not leak a skill's ban into a later turn", async () => {
    const manager = new PermissionManager(createContainer(), {
      instanceAllowedRules: ["Bash(git status*)"],
    });
    manager.addTemporaryDeniedRules(["Bash"]);

    const context = {
      toolName: "Bash",
      permissionMode: "default" as const,
      toolInput: { command: "git status" },
    };

    expect((await manager.checkPermission(context)).behavior).toBe("deny");

    manager.clearTemporaryRules();
    expect((await manager.checkPermission(context)).behavior).toBe("allow");
  });
});
