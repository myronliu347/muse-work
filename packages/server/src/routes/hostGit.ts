import { Hono } from "hono";
import type { HonoEnv } from "../honoEnv.js";
import { listGitBranches } from "../services/host/gitBranches.js";
import {
  getBranchDiff,
  getCommitDiff,
  getWorkspaceDiff,
  listRecentCommits,
  readDiffFileSides,
  revertWorkspaceDiff,
} from "../services/host/gitDiff.js";
import {
  createWorktree,
  removeWorktree,
  worktreeName,
} from "../services/gitWorktree.js";

export const hostGitRoutes = new Hono<HonoEnv>();

function workdirOf(c: { req: { query: (name: string) => string | undefined } }): string {
  return c.req.query("workdir")?.trim() ?? "";
}

hostGitRoutes.get("/git/workspace-diff", async (c) => {
  const workdir = workdirOf(c);
  if (!workdir) return c.json({ kind: "not-a-repo" });
  return c.json(await getWorkspaceDiff(workdir));
});

hostGitRoutes.get("/git/diff-sides", async (c) => {
  const workdir = workdirOf(c);
  const filePath = c.req.query("path") ?? "";
  const oldRev = c.req.query("oldRev") ?? "";
  const newRev = c.req.query("newRev") || undefined;
  const oldPath = c.req.query("oldPath") || undefined;
  const snapshotPath = c.req.query("snapshotPath") || undefined;
  if (!workdir || !filePath || (!oldRev && !snapshotPath)) {
    return c.json({ error: "无法读取文件" });
  }
  return c.json(
    await readDiffFileSides(workdir, {
      path: filePath,
      ...(oldPath ? { oldPath } : {}),
      oldRev,
      ...(newRev ? { newRev } : {}),
      ...(snapshotPath ? { snapshotPath } : {}),
    }),
  );
});

hostGitRoutes.get("/git/branch-diff", async (c) => {
  const workdir = workdirOf(c);
  if (!workdir) return c.json({ kind: "not-a-repo" });
  const baseBranch = c.req.query("baseBranch") || undefined;
  return c.json(
    await getBranchDiff(workdir, baseBranch ? { baseBranch } : undefined),
  );
});

hostGitRoutes.get("/git/commits", async (c) => {
  const workdir = workdirOf(c);
  if (!workdir) return c.json({ kind: "not-a-repo" });
  return c.json(await listRecentCommits(workdir));
});

hostGitRoutes.get("/git/commit-diff", async (c) => {
  const workdir = workdirOf(c);
  if (!workdir) return c.json({ kind: "not-a-repo" });
  return c.json(await getCommitDiff(workdir, c.req.query("rev") ?? ""));
});

hostGitRoutes.post("/git/revert", async (c) => {
  let body: { workdir?: unknown; paths?: unknown } | null = null;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  const workdir =
    typeof body?.workdir === "string" ? body.workdir.trim() : "";
  if (!workdir) {
    return c.json({ ok: false, error: "无法确定仓库目录" });
  }
  const paths = Array.isArray(body?.paths)
    ? body.paths.filter(
        (item): item is string => typeof item === "string",
      )
    : undefined;
  return c.json(await revertWorkspaceDiff(workdir, paths));
});

hostGitRoutes.get("/git/branches", async (c) => {
  const workdir = workdirOf(c);
  return c.json(await listGitBranches(workdir));
});

hostGitRoutes.post("/git/worktrees", async (c) => {
  const ctx = c.get("ctx");
  let body:
    | { workdir?: unknown; baseBranch?: unknown; name?: unknown }
    | null = null;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  const workdir =
    typeof body?.workdir === "string" ? body.workdir.trim() : "";
  if (!workdir) {
    return c.json({ error: "无法确定仓库目录" }, 400);
  }
  const name =
    typeof body?.name === "string" && body.name.trim()
      ? body.name.trim()
      : worktreeName();
  const baseBranch =
    typeof body?.baseBranch === "string" && body.baseBranch.trim()
      ? body.baseBranch.trim()
      : undefined;
  try {
    return c.json(
      await createWorktree(name, workdir, {
        home: ctx.home,
        ...(baseBranch ? { baseBranch } : {}),
      }),
    );
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : String(err) },
      400,
    );
  }
});

hostGitRoutes.delete("/git/worktrees", async (c) => {
  let body:
    | { path?: unknown; branch?: unknown; repoRoot?: unknown }
    | null = null;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  const path = typeof body?.path === "string" ? body.path : "";
  const branch = typeof body?.branch === "string" ? body.branch : "";
  const repoRoot = typeof body?.repoRoot === "string" ? body.repoRoot : "";
  if (!path || !branch || !repoRoot) {
    return c.json({ error: "path, branch and repoRoot are required" }, 400);
  }
  await removeWorktree({ path, branch, repoRoot });
  return c.json({ ok: true });
});
