import { describe, it, expect, afterEach } from "vitest";
import {
  consoleCodePagePrologue,
  withConsoleCodePage,
} from "../../src/utils/consoleCodePage.js";

const originalEnv = { ...process.env };

afterEach(() => {
  process.env = { ...originalEnv };
});

describe("console code page prologue", () => {
  it("leaves non-Windows commands untouched", () => {
    if (process.platform === "win32") return;
    expect(withConsoleCodePage("echo hi")).toBe("echo hi");
  });

  it("resolves chcp.com from SYSTEMROOT instead of PATH", () => {
    process.env.SystemRoot = "C:\\Windows";
    delete process.env.SYSTEMROOT;
    delete process.env.windir;

    expect(consoleCodePagePrologue()).toBe(
      "C:/Windows/System32/chcp.com 65001 >/dev/null 2>&1",
    );
  });

  it("falls back to the bare name when the root is unsafe", () => {
    process.env.SystemRoot = "C:\\Program Files\\Windows";
    delete process.env.SYSTEMROOT;
    delete process.env.windir;

    expect(consoleCodePagePrologue()).toBe(
      "chcp.com 65001 >/dev/null 2>&1",
    );
  });

  it("prefixes the whole command so the model's bytes stay unchanged", () => {
    process.env.SystemRoot = "C:\\Windows";
    // On win32 the prologue is prepended; on other platforms the same helper is
    // a no-op, so only assert the shape when running there.
    if (process.platform !== "win32") return;
    expect(withConsoleCodePage("echo 'x'")).toBe(
      "C:/Windows/System32/chcp.com 65001 >/dev/null 2>&1; echo 'x'",
    );
  });
});
