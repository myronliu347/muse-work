import path from "node:path";
import type { Session } from "../sessionStore.js";
import { createWorktree, worktreeName } from "../gitWorktree.js";
import { invalid } from "./errors.js";
import type { IssueWorker } from "./types.js";

export type IssueWorktree = NonNullable<IssueWorker["worktree"]>;

/**
 * API input for creating a worktree for a worker / follow session. Every
 * field is optional: the server generates a name and branch by default, and
 * derives the repo root from the supplied workdir.
 */
export type IssueWorktreeSpec = {
  name?: string;
  branch?: string;
  baseBranch?: string;
  repoRoot?: string;
};

export function parseIssueWorktreeSpec(value: unknown): IssueWorktreeSpec | undefined {
  if (value === undefined || value === null || value === false) return undefined;
  if (value === true) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw invalid("worktree must be an object or true", "invalid_worktree");
  }
  const raw = value as Record<string, unknown>;
  const spec: IssueWorktreeSpec = {};
  for (const key of ["name", "branch", "baseBranch", "repoRoot"] as const) {
    const field = raw[key];
    if (field === undefined) continue;
    if (typeof field !== "string") {
      throw invalid(`worktree.${key} must be a string`, "invalid_worktree");
    }
    const trimmed = field.trim();
    if (trimmed) spec[key] = trimmed;
  }
  return spec;
}

export async function createIssueWorktree(input: {
  home: string;
  workdir: string;
  spec: IssueWorktreeSpec;
}): Promise<{ path: string; worktree: IssueWorktree; isNew: boolean }> {
  try {
    const created = await createWorktree(
      input.spec.name ?? worktreeName(),
      input.spec.repoRoot ?? input.workdir,
      {
        home: input.home,
        ...(input.spec.baseBranch ? { baseBranch: input.spec.baseBranch } : {}),
        ...(input.spec.branch ? { branch: input.spec.branch } : {}),
      },
    );
    return {
      path: created.path,
      isNew: created.isNew,
      worktree: {
        name: created.name,
        branch: created.branch,
        ...(created.baseBranch ? { baseBranch: created.baseBranch } : {}),
        repoRoot: created.repoRoot,
      },
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw invalid(`failed to create worktree: ${message}`, "worktree_create_failed");
  }
}

export type IssueWorktreeRemoval = {
  path: string;
  branch: string;
  repoRoot: string;
};

/** Worktrees belonging to an Issue's workers and manual follow session. */
export function collectIssueWorktreeRemovals(input: {
  workers: ReadonlyArray<Pick<IssueWorker, "workdir" | "worktree">>;
  followSession?: Pick<
    Session,
    "workdir" | "worktreeName" | "worktreeBranch" | "worktreeRepoRoot"
  > | null;
}): IssueWorktreeRemoval[] {
  const targets = new Map<string, IssueWorktreeRemoval>();
  const add = (
    workdir: string | undefined,
    branch: string | undefined,
    repoRoot: string | undefined,
  ) => {
    const treePath = workdir?.trim();
    const branchName = branch?.trim();
    const root = repoRoot?.trim();
    if (!treePath || !branchName || !root) return;
    const resolvedPath = path.resolve(treePath);
    const resolvedRoot = path.resolve(root);
    // Never pass the main working tree to `git worktree remove`.
    if (resolvedPath === resolvedRoot) return;
    const key = `${resolvedPath}\u0000${branchName}\u0000${resolvedRoot}`;
    targets.set(key, { path: resolvedPath, branch: branchName, repoRoot: resolvedRoot });
  };

  for (const worker of input.workers) {
    if (!worker.worktree) continue;
    add(worker.workdir, worker.worktree.branch, worker.worktree.repoRoot);
  }
  const follow = input.followSession;
  if (follow?.worktreeName) {
    add(follow.workdir, follow.worktreeBranch, follow.worktreeRepoRoot);
  }
  return [...targets.values()];
}
