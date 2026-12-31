import type { DesktopIssueGroup, DesktopSessionEntry } from "../types";
import { normalizeWorkdirPath } from "./workdirScope";

export interface IssueWorkdirWorktree {
  name?: string;
  branch?: string;
  baseBranch?: string;
  /** The main workdir this worktree was created from. */
  repoRoot?: string;
}

export interface IssueWorkdirChoice {
  id: string;
  issueId: string;
  title: string;
  workdir: string;
  worktree?: IssueWorkdirWorktree;
}

/** Worktree name first so parallel worktrees stay distinguishable in menus. */
export function issueWorkdirChoiceTitle(choice: {
  title: string;
  worktree?: IssueWorkdirWorktree;
}): string {
  const name = choice.worktree?.name?.trim();
  return name ? `${name} · ${choice.title}` : choice.title;
}

function worktreeMetadata(
  session: DesktopSessionEntry | undefined,
): IssueWorkdirWorktree | undefined {
  if (!session) return undefined;
  const name = session.worktreeName?.trim();
  const branch = session.worktreeBranch?.trim();
  const baseBranch = session.baseBranch?.trim();
  const repoRoot = session.worktreeRepoRoot?.trim();
  if (!name && !branch && !baseBranch && !repoRoot) return undefined;
  return {
    ...(name ? { name } : {}),
    ...(branch ? { branch } : {}),
    ...(baseBranch ? { baseBranch } : {}),
    ...(repoRoot ? { repoRoot } : {}),
  };
}

export function findIssueGroupForSession(
  issueGroups: DesktopIssueGroup[] | undefined,
  sessionId: string | undefined,
): DesktopIssueGroup | undefined {
  if (!sessionId || !issueGroups?.length) return undefined;
  return issueGroups.find(
    (group) =>
      group.followSessionId === sessionId ||
      (group.sessions ?? []).some((session) => session.sessionId === sessionId),
  );
}

/**
 * Workdir for an issue's docks (变更 / 终端 / 文件树).
 *
 * An Issue no longer owns one workdir: its manual follow session and workers
 * each have their own. Prefer the selected session when it belongs to this
 * Issue, then the most recently active worker (execution), then the manual
 * follow session (planning), then the caller's fallback.
 */
export function issueGroupSessionWorkdir(
  group: DesktopIssueGroup,
  sessionId?: string,
  fallbackWorkdir?: string,
): string {
  const sessions = group.sessions ?? [];
  const chosen = sessionId
    ? sessions.find((session) => session.sessionId === sessionId)
    : undefined;
  const workers = sessions.filter(
    (session) => session.sessionId !== group.followSessionId,
  );
  const worker = workers
    .sort(
      (a, b) =>
        Number(Boolean(b.running)) - Number(Boolean(a.running)) ||
        (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0),
    )[0];
  const follow = sessions.find(
    (session) => session.sessionId === group.followSessionId,
  );
  return (
    chosen?.workdir ??
    worker?.workdir ??
    follow?.workdir ??
    sessions[0]?.workdir ??
    group.workdir ??
    fallbackWorkdir ??
    ""
  );
}

/**
 * The issue-wide workdir list/default (when no explicit session tab is open):
 * latest worker first, otherwise the manual follow session.
 */
export function issueGroupWorkdir(
  group: DesktopIssueGroup,
  fallbackWorkdir?: string,
  activeSessionId?: string,
): string {
  return issueGroupSessionWorkdir(group, activeSessionId, fallbackWorkdir);
}

/**
 * Every distinct workdir an issue's sessions live in (manual follow + workers,
 * including parallel workers in separate worktrees). Used by the terminal's
 * "前往目录" menu and the diff pane's directory selector. Duplicate workdirs
 * collapse into one entry; an issue without session workdirs falls back to its
 * own/host workdir.
 */
export function issueWorkdirChoices(
  groups: readonly DesktopIssueGroup[],
  fallbackWorkdir?: string,
): IssueWorkdirChoice[] {
  const out: IssueWorkdirChoice[] = [];
  for (const group of groups) {
    const seen = new Set<string>();
    const entries: Array<{
      workdir: string;
      sessionId?: string;
      session?: DesktopSessionEntry;
    }> = [];
    for (const session of group.sessions ?? []) {
      const workdir = session.workdir?.trim();
      if (!workdir) continue;
      const key = normalizeWorkdirPath(workdir);
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({ workdir, sessionId: session.sessionId, session });
    }
    if (entries.length === 0) {
      const fallback = (group.workdir ?? fallbackWorkdir)?.trim();
      if (fallback) entries.push({ workdir: fallback });
    }
    entries.forEach((entry, index) => {
      out.push({
        // Preserve the issue id for single-dir issues (existing testids/keys);
        // parallel workers need a per-session key.
        id:
          entries.length === 1
            ? group.issueId
            : `${group.issueId}:${entry.sessionId ?? `dir-${index}`}`,
        issueId: group.issueId,
        title: group.title,
        workdir: entry.workdir,
        ...(worktreeMetadata(entry.session)
          ? { worktree: worktreeMetadata(entry.session) }
          : {}),
      });
    });
  }
  return out;
}
