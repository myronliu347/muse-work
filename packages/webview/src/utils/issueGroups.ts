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

/** Workdir shown by the issue dock: follow/worker sessions carry it. */
export function issueGroupSessionWorkdir(
  group: DesktopIssueGroup,
  sessionId?: string,
  fallbackWorkdir?: string,
): string {
  const sessions = group.sessions ?? [];
  return (
    sessions.find((session) => session.sessionId === sessionId)?.workdir ??
    sessions.find((session) => session.sessionId === group.followSessionId)
      ?.workdir ??
    sessions[0]?.workdir ??
    group.workdir ??
    fallbackWorkdir ??
    ""
  );
}

/**
 * A best-effort workdir for an issue that has no open follow/worker session
 * yet. The detail fetch carries per-worker workdirs; this is only the list
 * fallback so the file tree has somewhere to point before that arrives.
 */
export function issueGroupWorkdir(
  group: DesktopIssueGroup,
  fallbackWorkdir?: string,
): string {
  return issueGroupSessionWorkdir(group, undefined, fallbackWorkdir);
}
