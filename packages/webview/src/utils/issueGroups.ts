import type { DesktopIssueGroup } from "../types";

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
