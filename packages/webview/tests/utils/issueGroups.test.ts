import { describe, expect, it } from "vitest";
import type {
  DesktopIssueGroup,
  DesktopSessionEntry,
} from "../../src/types";
import {
  issueGroupSessionWorkdir,
  issueGroupWorkdir,
  issueWorkdirChoiceTitle,
  issueWorkdirChoices,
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

  it("lists every distinct worker workdir for the terminal 前往目录 menu", () => {
    const g = group(
      [
        entry("follow", "/repo", 50),
        entry("worker-a", "/trees/a", 10),
        entry("worker-b", "/trees/b", 20),
        entry("worker-a2", "/trees/b", 5),
      ],
      "follow",
    );
    const choices = issueWorkdirChoices([g], "/fallback");
    expect(choices.map((choice) => choice.workdir)).toEqual([
      "/repo",
      "/trees/a",
      "/trees/b",
    ]);
    expect(choices.map((choice) => choice.id)).toEqual([
      "issue-1:follow",
      "issue-1:worker-a",
      "issue-1:worker-b",
    ]);
    expect(choices.every((choice) => choice.issueId === "issue-1")).toBe(true);
    expect(choices.every((choice) => choice.title === "Issue")).toBe(true);
  });

  it("keeps the issue id for a single-dir issue and falls back without sessions", () => {
    const single = group([entry("worker-a", "/trees/a", 10)]);
    expect(issueWorkdirChoices([single])).toEqual([
      { id: "issue-1", issueId: "issue-1", title: "Issue", workdir: "/trees/a" },
    ]);
    expect(
      issueWorkdirChoices([{ ...single, sessions: [] }], "/fallback"),
    ).toEqual([
      { id: "issue-1", issueId: "issue-1", title: "Issue", workdir: "/fallback" },
    ]);
  });

  it("keeps worktree source metadata and gives each worktree a distinct title", () => {
    const worker = entry("worker-wt", "/trees/gentle-river-662", 10, {
      hasWorktree: true,
      worktreeName: "gentle-river-662",
      worktreeBranch: "worktree-gentle-river-662",
      worktreeRepoRoot: "/repo/sandbox",
    });
    const choices = issueWorkdirChoices([group([worker])]);
    expect(choices).toHaveLength(1);
    expect(choices[0]?.worktree).toEqual({
      name: "gentle-river-662",
      branch: "worktree-gentle-river-662",
      repoRoot: "/repo/sandbox",
    });
    expect(issueWorkdirChoiceTitle(choices[0]!)).toBe(
      "gentle-river-662 · Issue",
    );
  });
});
