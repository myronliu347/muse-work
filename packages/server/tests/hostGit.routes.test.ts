import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getMuseHomeDir } from "@muse-work/provider";
import { closeTestApp, listenTestApp } from "./helpers.js";

const repoDirs: string[] = [];
const closes: Array<() => Promise<void>> = [];

function initRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muse-git-api-"));
  repoDirs.push(dir);
  execFileSync("git", ["init", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "t"], { cwd: dir });
  fs.writeFileSync(path.join(dir, "a.txt"), "hello\n");
  execFileSync("git", ["add", "a.txt"], { cwd: dir });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir });
  return dir;
}

async function appWithServer() {
  const app = await listenTestApp();
  closes.push(() => closeTestApp(app.server, app.home));
  return app;
}

afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close();
  for (const dir of repoDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("host git API", () => {
  it("reads workspace diff, branches, commits, diff sides and reverts a file", async () => {
    const app = await appWithServer();
    const workdir = initRepo();
    fs.writeFileSync(path.join(workdir, "a.txt"), "hello\nworld\n");

    const diff = await (
      await fetch(
        `${app.baseUrl}/git/workspace-diff?workdir=${encodeURIComponent(workdir)}`,
      )
    ).json();
    expect(diff.kind).toBe("ok");
    expect(diff.files[0]).toMatchObject({ path: "a.txt", status: "modified" });

    const branches = await (
      await fetch(
        `${app.baseUrl}/git/branches?workdir=${encodeURIComponent(workdir)}`,
      )
    ).json();
    expect(branches.current).toBe("main");
    expect(branches.branches).toContain("main");

    const commits = await (
      await fetch(
        `${app.baseUrl}/git/commits?workdir=${encodeURIComponent(workdir)}`,
      )
    ).json();
    expect(commits.kind).toBe("ok");
    expect(commits.commits.length).toBeGreaterThan(0);

    const sides = await (
      await fetch(
        `${app.baseUrl}/git/diff-sides?workdir=${encodeURIComponent(workdir)}&path=a.txt&oldRev=HEAD`,
      )
    ).json();
    expect(sides).toEqual({ oldContent: "hello\n", newContent: "hello\nworld\n" });

    const reverted = await (
      await fetch(`${app.baseUrl}/git/revert`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workdir, paths: ["a.txt"] }),
      })
    ).json();
    expect(reverted).toEqual({ ok: true });
    expect(fs.readFileSync(path.join(workdir, "a.txt"), "utf8")).toBe("hello\n");
  });

  it("creates and removes a worktree through the host API", async () => {
    const app = await appWithServer();
    const workdir = initRepo();
    const name = "api-worktree-123";
    const created = await (
      await fetch(`${app.baseUrl}/git/worktrees`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workdir, baseBranch: "main", name }),
      })
    ).json();
    expect(created).toMatchObject({
      name,
      branch: `worktree-${name}`,
      baseBranch: "main",
      isNew: true,
    });
    expect(fs.realpathSync(created.path)).toBe(
      fs.realpathSync(path.join(getMuseHomeDir(app.home), "worktrees", name)),
    );

    const removed = await (
      await fetch(`${app.baseUrl}/git/worktrees`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          path: created.path,
          branch: created.branch,
          repoRoot: created.repoRoot,
        }),
      })
    ).json();
    expect(removed).toEqual({ ok: true });
    expect(fs.existsSync(created.path)).toBe(false);
  });
});
