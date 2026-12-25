import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getMuseHomeDir } from "@muse-work/provider";
import {
  collectIssueWorktreeRemovals,
  createIssueWorktree,
  parseIssueWorktreeSpec,
} from "../../src/services/issue/worktree.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function initRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muse-issue-worktree-repo-"));
  dirs.push(dir);
  execFileSync("git", ["init", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "t"], { cwd: dir });
  fs.writeFileSync(path.join(dir, "README.md"), "hi\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir });
  return dir;
}

describe("issue worktree creation", () => {
  it("accepts an optional spec and defaults missing fields", () => {
    expect(parseIssueWorktreeSpec(true)).toEqual({});
    expect(parseIssueWorktreeSpec({ baseBranch: "main" })).toEqual({ baseBranch: "main" });
    expect(parseIssueWorktreeSpec(undefined)).toBeUndefined();
    expect(() => parseIssueWorktreeSpec({ name: 42 })).toThrow(/worktree\.name/);
  });

  it("creates a worktree on disk and honors name, branch, and baseBranch", async () => {
    const repo = initRepo();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-issue-worktree-home-"));
    dirs.push(home);
    const created = await createIssueWorktree({
      home,
      workdir: repo,
      spec: { name: "issue-wt", branch: "issue-branch", baseBranch: "main" },
    });
    expect(created.isNew).toBe(true);
    expect(created.worktree).toMatchObject({
      name: "issue-wt",
      branch: "issue-branch",
      baseBranch: "main",
    });
    expect(path.resolve(created.path)).toBe(
      path.resolve(getMuseHomeDir(home), "worktrees", "issue-wt"),
    );
    expect(fs.existsSync(path.join(created.path, "README.md"))).toBe(true);
    expect(
      execFileSync("git", ["-C", created.path, "rev-parse", "--abbrev-ref", "HEAD"], {
        encoding: "utf8",
      }).trim(),
    ).toBe("issue-branch");
  });
});

describe("issue worktree cleanup targets", () => {
  it("collects workers and the follow session, dedupes, and skips the main tree", () => {
    const worktree = { name: "a", branch: "worktree-a", repoRoot: "/repo" };
    const removals = collectIssueWorktreeRemovals({
      workers: [
        { workdir: "/trees/a", worktree },
        { workdir: "/trees/a", worktree },
        { workdir: "/trees/b", worktree: { ...worktree, name: "b", branch: "worktree-b" } },
        { workdir: "/repo", worktree },
      ],
      followSession: {
        workdir: "/trees/a",
        worktreeName: "a",
        worktreeBranch: "worktree-a",
        worktreeRepoRoot: "/repo",
      },
    });
    expect(removals).toEqual([
      { path: "/trees/a", branch: "worktree-a", repoRoot: "/repo" },
      { path: "/trees/b", branch: "worktree-b", repoRoot: "/repo" },
    ]);
  });
});
