import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createWorktree,
  getMuseWorktreesRoot,
  removeWorktree,
  resolveWorktreePath,
} from "../src/services/gitWorktree.js";

function initRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muse-wt-"));
  execFileSync("git", ["init", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "t"], { cwd: dir });
  fs.writeFileSync(path.join(dir, "README.md"), "hi\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir });
  return dir;
}

describe("createWorktree / removeWorktree", () => {
  const repos: string[] = [];
  const extraPaths: string[] = [];
  const homes: string[] = [];
  afterEach(() => {
    for (const p of extraPaths.splice(0)) {
      fs.rmSync(p, { recursive: true, force: true });
    }
    for (const dir of repos.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    for (const home of homes.splice(0)) {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("creates a worktree under <home>/.muse-work/worktrees and a worktree-* branch", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-wt-home-"));
    homes.push(home);
    const repo = initRepo();
    repos.push(repo);
    const session = await createWorktree("gentle-pike-147", repo, {
      baseBranch: "main",
      home,
    });
    extraPaths.push(session.path);
    expect(session.isNew).toBe(true);
    const expected = path.join(
      getMuseWorktreesRoot(home),
      "gentle-pike-147",
    );
    expect(fs.realpathSync(session.path)).toBe(fs.realpathSync(expected));
    expect(session.branch).toBe("worktree-gentle-pike-147");
    expect(fs.existsSync(session.path)).toBe(true);
    expect(
      execFileSync("git", ["-C", session.path, "rev-parse", "--abbrev-ref", "HEAD"], {
        encoding: "utf8",
      }).trim(),
    ).toBe("worktree-gentle-pike-147");

    await removeWorktree(session);
    expect(fs.existsSync(session.path)).toBe(false);
  });

  it("starts the new worktree from the selected base branch, not HEAD", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-wt-home-"));
    homes.push(home);
    const repo = initRepo();
    repos.push(repo);
    fs.writeFileSync(path.join(repo, "README.md"), "on-main\n");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "main-tip"], { cwd: repo });
    const mainSha = execFileSync("git", ["rev-parse", "main"], {
      cwd: repo,
      encoding: "utf8",
    }).trim();

    execFileSync("git", ["checkout", "-b", "test"], { cwd: repo });
    fs.writeFileSync(path.join(repo, "README.md"), "on-test\n");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "test-tip"], { cwd: repo });
    const testSha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repo,
      encoding: "utf8",
    }).trim();
    expect(testSha).not.toBe(mainSha);

    const session = await createWorktree("from-main", repo, {
      baseBranch: "main",
      home,
    });
    extraPaths.push(session.path);
    expect(session.baseBranch).toBe("main");
    const worktreeSha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: session.path,
      encoding: "utf8",
    }).trim();
    expect(worktreeSha).toBe(mainSha);
    expect(fs.readFileSync(path.join(session.path, "README.md"), "utf8")).toBe(
      "on-main\n",
    );
  });

  it("does not silently start from HEAD when the selected base branch is missing", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-wt-home-"));
    homes.push(home);
    const repo = initRepo();
    repos.push(repo);
    execFileSync("git", ["checkout", "-b", "test"], { cwd: repo });
    fs.writeFileSync(path.join(repo, "README.md"), "on-test\n");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "test-tip"], { cwd: repo });

    await expect(
      createWorktree("from-missing", repo, {
        baseBranch: "does-not-exist",
        home,
      }),
    ).rejects.toThrow(/does-not-exist|not a valid object|unknown revision/i);
  });
});

describe("resolveWorktreePath", () => {
  it("reuses leftover in-repo .wave/worktrees before minting a home path", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-wt-home-"));
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "muse-wt-legacy-"));
    const legacy = path.join(repo, ".wave", "worktrees", "old-slug");
    fs.mkdirSync(legacy, { recursive: true });
    expect(resolveWorktreePath("old-slug", repo, home)).toBe(legacy);
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("defaults new trees to <home>/.muse-work/worktrees/<name>", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-wt-home-"));
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "muse-wt-fresh-"));
    expect(resolveWorktreePath("fresh-slug", repo, home)).toBe(
      path.join(getMuseWorktreesRoot(home), "fresh-slug"),
    );
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });
});
