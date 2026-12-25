/** Git worktree fields needed to ask Electron to delete the dir + branch. */
export type WorktreeRemoval = {
  path: string;
  branch: string;
  repoRoot: string;
};

type WorktreeSessionLike = {
  workdir?: string;
  worktreeName?: string;
  worktreeBranch?: string;
  worktreeRepoRoot?: string;
};

export function worktreeRemovalForSession(
  session: WorktreeSessionLike,
): WorktreeRemoval | null {
  const path = session.workdir?.trim() ?? "";
  const branch = session.worktreeBranch?.trim() ?? "";
  const repoRoot = session.worktreeRepoRoot?.trim() ?? "";
  if (!session.worktreeName || !path || !branch || !repoRoot) return null;
  return { path, branch, repoRoot };
}
