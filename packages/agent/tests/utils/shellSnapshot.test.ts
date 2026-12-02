import { describe, it, expect } from "vitest";
import {
  getShellSnapshot,
  snapshotShellKind,
} from "../../src/utils/shellSnapshot.js";

describe("shell snapshot", () => {
  it("recognizes bash and zsh by path", () => {
    expect(snapshotShellKind("/bin/bash")).toBe("bash");
    expect(snapshotShellKind("/usr/local/bin/zsh")).toBe("zsh");
    expect(snapshotShellKind("/bin/sh")).toBeUndefined();
  });

  it("returns no snapshot under the test environment", async () => {
    // Guarded so tests never run the developer's rc file.
    expect(await getShellSnapshot("/bin/bash", "/tmp")).toBeUndefined();
  });
});
