import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createMemoryIncludeLoad,
  createMemoryIncludeState,
  expandMemoryIncludes,
} from "../../src/utils/memoryIncludes.js";

describe("memory @include expansion", () => {
  let root: string;
  let workdir: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "muse-memory-include-"));
    workdir = path.join(root, "repo");
    fs.mkdirSync(workdir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function write(relativePath: string, content: string): string {
    const target = path.join(root, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    return target;
  }

  function expand(
    content: string,
    filePath: string,
    tier: "project" | "user" | "local" = "project",
  ): Promise<string> {
    return expandMemoryIncludes(
      content,
      filePath,
      createMemoryIncludeState(tier, workdir, createMemoryIncludeLoad()),
    );
  }

  it("appends an included file as its own block, keeping the marker text", async () => {
    const child = write("repo/child.md", "child payload");
    const parent = write("repo/AGENTS.md", "before\n@./child.md\nafter");

    const result = await expand("before\n@./child.md\nafter", parent);

    expect(result).toContain("before");
    expect(result).toContain("@./child.md");
    expect(result).toContain("child payload");
    expect(result).toContain("<!-- @include: child.md -->");
  });

  it("does not expand references inside fenced code or inline code", async () => {
    write("repo/child.md", "must not appear");
    const parent = write(
      "repo/AGENTS.md",
      "```\n@./child.md\n```\nand `@./child.md` inline",
    );

    const result = await expand(
      "```\n@./child.md\n```\nand `@./child.md` inline",
      parent,
    );

    expect(result).not.toContain("must not appear");
  });

  it("refuses a project-tier include outside the workdir", async () => {
    write("private/secret.md", "TOP-SECRET-PAYLOAD");
    const parent = write("repo/AGENTS.md", "@../private/secret.md");

    const result = await expand("@../private/secret.md", parent, "project");

    expect(result).not.toContain("TOP-SECRET-PAYLOAD");
    expect(result).toContain("@include skipped");
  });

  it("allows a user-tier include outside the workdir", async () => {
    write("private/secret.md", "user secret");
    const parent = write("repo/AGENTS.md", "@../private/secret.md");

    const result = await expand("@../private/secret.md", parent, "user");

    expect(result).toContain("user secret");
  });

  it("expands nested includes and stops a cycle", async () => {
    write("repo/grandchild.md", "grandchild");
    write("repo/child.md", "@./grandchild.md");
    const parent = write("repo/AGENTS.md", "@./child.md");

    const result = await expand("@./child.md", parent);

    expect(result).toContain("grandchild");
  });
});
