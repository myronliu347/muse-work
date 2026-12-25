import { describe, expect, it } from "vitest";
import type {
  DesktopIssueGroup,
  DesktopSessionEntry,
} from "../../src/types";
import {
  issueGroupSessionWorkdir,
  issueGroupWorkdir,
} from "../../src/utils/issueGroups";

function entry(
  sessionId: string,
  workdir: string,
  lastActiveAt: number,
  extra: Partial<DesktopSessionEntry> = {},
): DesktopSessionEntry {
  return {
    sessionId,
    title: sessionId,
    lastActiveAt,
    workdir,
    hasWorktree: false,
    ...extra,
  };
}

function group(
  sessions: DesktopSessionEntry[],
  followSessionId?: string,
): DesktopIssueGroup {
  return {
    issueId: "issue-1",
    title: "Issue",
    status: "working",
    followMode: followSessionId ? "manual" : "assistant",
    ...(followSessionId ? { followSessionId } : {}),
    sessions,
  };
}

describe("issue workdir for docks after the multi-worker refactor", () => {
  it("prefers the most recently active worker over the follow session", () => {
    const follow = entry("follow", "/repo", 50);
    const oldWorker = entry("worker-old", "/trees/old", 10);
    const newWorker = entry("worker-new", "/trees/new", 30);
    const g = group([follow, oldWorker, newWorker], "follow");
    expect(issueGroupWorkdir(g)).toBe("/trees/new");
  });

  it("uses the currently viewed worker session when it belongs to the issue", () => {
    const follow = entry("follow", "/repo", 50);
    const oldWorker = entry("worker-old", "/trees/old", 10);
    const newWorker = entry("worker-new", "/trees/new", 30);
    const g = group([follow, oldWorker, newWorker], "follow");
    expect(issueGroupWorkdir(g, "/fallback", "worker-old")).toBe("/trees/old");
  });

  it("ignores an active session from another issue", () => {
    const worker = entry("worker", "/trees/work", 20);
    const g = group([worker]);
    expect(issueGroupWorkdir(g, "/fallback", "someone-else")).toBe(
      "/trees/work",
    );
  });

  it("falls back to the manual follow session before the generic fallback", () => {
    const follow = entry("follow", "/repo", 10);
    expect(issueGroupSessionWorkdir(group([follow], "follow"), undefined, "/fallback")).toBe("/repo");
    expect(issueGroupSessionWorkdir(group([]), undefined, "/fallback")).toBe("/fallback");
  });
});
