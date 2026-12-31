/** @vitest-environment jsdom */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { IssueFollowModeSwitch } from "../../src/components/issue/IssueFollowModeSwitch";
import type { MuseApiClient, MuseIssue } from "../../src/muse/apiClient";
import type { DesktopSessionEntry } from "../../src/types";

function issue(patch: Partial<MuseIssue> = {}): MuseIssue {
  return {
    id: "i1",
    title: "登录页 500",
    description: "",
    type: "work",
    status: "working",
    followMode: "assistant",
    createdAt: 1,
    updatedAt: 2,
    ...patch,
  };
}

function session(sessionId: string, title: string, workdir: string): DesktopSessionEntry {
  return { sessionId, title, workdir, lastActiveAt: 1, hasWorktree: false };
}

function makeApi(overrides: Partial<Record<keyof MuseApiClient, unknown>> = {}) {
  const setIssueFollowMode = vi.fn(async (_id: string, input: {
    mode: "assistant" | "manual";
    sessionId?: string;
    workdir?: string;
  }) => {
    const bound = input.mode === "manual" ? (input.sessionId ?? "follow-1") : undefined;
    return {
      issue: issue({
        followMode: input.mode,
        ...(bound ? { followSessionId: bound } : {}),
      }),
      ...(input.mode === "manual"
        ? {
            session: {
              id: bound!,
              title: "跟进会话",
              workdir: input.workdir ?? "/repo/login",
            },
          }
        : {}),
    };
  });
  return {
    setIssueFollowMode,
    api: { setIssueFollowMode, ...overrides } as unknown as MuseApiClient,
  };
}

describe("IssueFollowModeSwitch", () => {
  it("asks for confirmation before switching assistant → manual and binds a new session", async () => {
    const user = userEvent.setup();
    const { api, setIssueFollowMode } = makeApi();
    const onUpdated = vi.fn();
    const onOpenManualSession = vi.fn();
    render(
      <IssueFollowModeSwitch
        issue={issue()}
        api={api}
        recentWorkdirs={["/repo/a", "/repo/work"]}
        onUpdated={onUpdated}
        onOpenManualSession={onOpenManualSession}
      />,
    );

    await user.click(screen.getByTestId("issue-follow-menu"));
    await user.click(screen.getByTestId("issue-follow-manual"));
    expect(screen.getByText("切换到人工跟进？")).toBeInTheDocument();
    expect(setIssueFollowMode).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("confirm-dialog-confirm"));
    expect(await screen.findByText("选择人工跟进会话")).toBeInTheDocument();
    await user.clear(screen.getByTestId("issue-follow-workdir"));
    await user.type(screen.getByTestId("issue-follow-workdir"), "/repo/work");
    await user.click(screen.getByTestId("confirm-dialog-confirm"));

    await waitFor(() => {
      expect(setIssueFollowMode).toHaveBeenCalledWith("i1", {
        mode: "manual",
        workdir: "/repo/work",
      });
    });
    expect(onUpdated).toHaveBeenCalledWith(
      expect.objectContaining({ followMode: "manual", followSessionId: "follow-1" }),
      expect.objectContaining({ id: "follow-1" }),
    );
    expect(onOpenManualSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "follow-1",
        kind: "manual",
        issueId: "i1",
        workdir: "/repo/work",
      }),
    );
  });

  it("binds an existing ordinary session from the picker", async () => {
    const user = userEvent.setup();
    const { api, setIssueFollowMode } = makeApi();
    const onOpenManualSession = vi.fn();
    render(
      <IssueFollowModeSwitch
        issue={issue()}
        api={api}
        candidateSessions={[session("s9", "已有排查会话", "/repo/b")]}
        onUpdated={vi.fn()}
        onOpenManualSession={onOpenManualSession}
      />,
    );

    await user.click(screen.getByTestId("issue-follow-menu"));
    await user.click(screen.getByTestId("issue-follow-manual"));
    await user.click(screen.getByTestId("confirm-dialog-confirm"));
    await user.selectOptions(
      await screen.findByTestId("issue-follow-session-select"),
      "s9",
    );
    await user.click(screen.getByTestId("confirm-dialog-confirm"));
    await waitFor(() => {
      expect(setIssueFollowMode).toHaveBeenCalledWith("i1", {
        mode: "manual",
        sessionId: "s9",
      });
    });
    expect(onOpenManualSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "s9",
        kind: "manual",
        title: "跟进会话",
        workdir: "/repo/login",
      }),
    );
  });

  it("switches manual → assistant without a confirmation dialog", async () => {
    const user = userEvent.setup();
    const { api, setIssueFollowMode } = makeApi();
    const onFocusAssistant = vi.fn();
    render(
      <IssueFollowModeSwitch
        issue={issue({ followMode: "manual", followSessionId: "f1" })}
        api={api}
        onUpdated={vi.fn()}
        onOpenManualSession={vi.fn()}
        onFocusAssistant={onFocusAssistant}
      />,
    );

    await user.click(screen.getByTestId("issue-follow-menu"));
    await user.click(screen.getByTestId("issue-follow-assistant"));
    await waitFor(() => {
      expect(setIssueFollowMode).toHaveBeenCalledWith("i1", { mode: "assistant" });
    });
    expect(screen.queryByText("切换到人工跟进？")).toBeNull();
    expect(onFocusAssistant).toHaveBeenCalled();
  });

  it("opens the bound manual follow session when 人工跟进 is already active", async () => {
    const user = userEvent.setup();
    const { api, setIssueFollowMode } = makeApi();
    const onOpenManualSession = vi.fn();
    render(
      <IssueFollowModeSwitch
        issue={issue({ followMode: "manual", followSessionId: "f1" })}
        api={api}
        candidateSessions={[session("f1", "人工跟进会话", "/repo/login")]}
        onUpdated={vi.fn()}
        onOpenManualSession={onOpenManualSession}
      />,
    );
    const followMenu = screen.getByTestId("issue-follow-menu");
    const openSession = screen.getByTestId("issue-open-manual-session");
    expect(openSession).toBeInTheDocument();
    // Positions stay: follow-mode menu first, open-session second. The mode
    // switch uses swap arrows; opening the bound session uses its own glyph.
    expect(followMenu.querySelector("i")).toHaveClass("codicon-arrow-swap");
    expect(openSession.querySelector("svg")).toBeInTheDocument();
    expect(openSession.querySelector("i")).toBeNull();
    await user.click(openSession);
    expect(onOpenManualSession).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "f1", kind: "manual" }),
    );
    expect(setIssueFollowMode).not.toHaveBeenCalled();
  });

  it("hides the bound follow-session button after the issue is closed", () => {
    render(
      <IssueFollowModeSwitch
        issue={issue({
          status: "done",
          followMode: "manual",
          followSessionId: "f1",
        })}
        api={makeApi().api}
        onUpdated={vi.fn()}
        onOpenManualSession={vi.fn()}
        disabled
      />,
    );

    expect(screen.queryByTestId("issue-follow-menu")).toBeNull();
    expect(screen.queryByTestId("issue-open-manual-session")).toBeNull();
  });

  it("builds a worktree object when the worktree option is selected", async () => {
    const user = userEvent.setup();
    const { api, setIssueFollowMode } = makeApi();
    render(
      <IssueFollowModeSwitch
        issue={issue()}
        api={api}
        recentWorkdirs={["/repo/login"]}
        onUpdated={vi.fn()}
        onOpenManualSession={vi.fn()}
      />,
    );

    await user.click(screen.getByTestId("issue-follow-menu"));
    await user.click(screen.getByTestId("issue-follow-manual"));
    await user.click(screen.getByTestId("confirm-dialog-confirm"));
    await user.click(await screen.findByTestId("issue-follow-use-worktree"));
    await user.type(screen.getByTestId("issue-follow-worktree-name"), "issue-1");
    await user.type(screen.getByTestId("issue-follow-worktree-branch"), "worktree-issue-1");
    await user.type(screen.getByTestId("issue-follow-worktree-repo"), "/repo/login");
    await user.click(screen.getByTestId("confirm-dialog-confirm"));
    await waitFor(() => {
      expect(setIssueFollowMode).toHaveBeenCalledWith("i1", {
        mode: "manual",
        workdir: "/repo/login",
        worktree: {
          name: "issue-1",
          branch: "worktree-issue-1",
          repoRoot: "/repo/login",
        },
      });
    });
  });
});
