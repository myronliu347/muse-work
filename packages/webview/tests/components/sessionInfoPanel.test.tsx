/** @vitest-environment jsdom */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  SESSION_INFO_WIDE_MIN_WIDTH,
  SessionInfoPanel,
  sessionInfoWideForWidth,
} from "../../src/components/chat/SessionInfoPanel";

afterEach(() => cleanup());

const props = {
  workdir: "/Users/me/Documents/projects/codes/muse-work",
  tasks: [
    {
      id: "1",
      subject: "实现会话信息卡片",
      description: "",
      status: "pending" as const,
      blocks: [],
      blockedBy: [],
      metadata: {},
    },
  ],
  isTaskListCollapsed: false,
  onToggleTaskList: vi.fn(),
  backgroundTasks: [
    {
      id: "bg-1",
      type: "shell",
      status: "running" as const,
      startTime: 1000,
      command: "npm run build",
      description: "构建",
    },
  ],
  isBackgroundTasksCollapsed: false,
  onToggleBackgroundTasks: vi.fn(),
  onStopTask: vi.fn(),
  onRevealWorkdir: vi.fn(),
};

describe("SessionInfoPanel", () => {
  it("shows the environment, background tasks and task list", () => {
    render(<SessionInfoPanel {...props} />);

    expect(screen.getByTestId("session-info-card")).toBeInTheDocument();
    expect(screen.getByTestId("session-info-workdir")).toHaveTextContent(
      "muse-work",
    );
    expect(screen.getByTestId("session-info-workdir")).toHaveTextContent(
      "Documents/projects/codes",
    );
    expect(screen.getByTestId("background-task-list")).toHaveTextContent(
      "后台任务1",
    );
    expect(screen.getByTestId("task-list")).toHaveTextContent(
      "任务列表 (1)",
    );
  });

  it("shows worktree branch and source workdir in the environment card", () => {
    render(
      <SessionInfoPanel
        {...props}
        worktree={{
          name: "gentle-river-662",
          branch: "worktree-gentle-river-662",
          baseBranch: "main",
          repoRoot: "/Users/me/Documents/projects/codes/sandbox",
        }}
      />,
    );
    expect(screen.getByTestId("session-info-worktree-badge")).toHaveTextContent(
      "worktree",
    );
    const block = screen.getByTestId("session-info-worktree");
    expect(block).toHaveTextContent("worktree-gentle-river-662");
    expect(block).toHaveTextContent("基于 main");
    expect(block).toHaveTextContent(
      "来自 /Users/me/Documents/projects/codes/sandbox",
    );
  });

  it("keeps the wide card open when clicking outside", () => {
    render(
      <>
        <SessionInfoPanel {...props} />
        <button type="button">outside</button>
      </>,
    );
    fireEvent.mouseDown(screen.getByText("outside"));
    expect(screen.getByTestId("session-info-card")).toBeInTheDocument();
  });

  it("uses the chat content width when a dock narrows the Issue transcript", async () => {
    const { container } = render(
      <div className="chat-container desktop-layout">
        <div className="desktop-chat-main">
          <div className="messages-column">
            <div data-testid="narrow-host">
              <SessionInfoPanel {...props} />
            </div>
          </div>
        </div>
      </div>,
    );
    const main = container.querySelector(".desktop-chat-main") as HTMLElement;
    const column = container.querySelector(".messages-column") as HTMLElement;
    const host = container.querySelector(".chat-container") as HTMLElement;
    vi.spyOn(host, "getBoundingClientRect").mockReturnValue({
      width: 1200,
      height: 600,
      top: 0,
      left: 0,
      right: 1200,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    vi.spyOn(main, "getBoundingClientRect").mockReturnValue({
      width: 900,
      height: 600,
      top: 0,
      left: 0,
      right: 900,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    vi.spyOn(column, "getBoundingClientRect").mockReturnValue({
      width: 700,
      height: 400,
      top: 0,
      left: 0,
      right: 700,
      bottom: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    fireEvent(window, new Event("resize"));
    await waitFor(() => {
      expect(
        screen.getByTestId("session-info-panel"),
      ).toHaveClass("session-info-panel--narrow");
    });
  });

  it("folds into a trigger + dropdown when the pane gets narrow", async () => {
    render(<SessionInfoPanel {...props} />);
    const panel = screen.getByTestId("session-info-panel");
    const host = panel.parentElement!;
    vi.spyOn(host, "getBoundingClientRect").mockReturnValue({
      width: SESSION_INFO_WIDE_MIN_WIDTH - 1,
      height: 600,
      top: 0,
      left: 0,
      right: SESSION_INFO_WIDE_MIN_WIDTH - 1,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    fireEvent(window, new Event("resize"));

    const trigger = await screen.findByTestId("session-info-trigger");
    expect(sessionInfoWideForWidth(SESSION_INFO_WIDE_MIN_WIDTH)).toBe(true);
    expect(sessionInfoWideForWidth(SESSION_INFO_WIDE_MIN_WIDTH - 1)).toBe(false);
    expect(screen.queryByTestId("session-info-card")).not.toBeInTheDocument();

    fireEvent.click(trigger);
    await waitFor(() => {
      expect(screen.getByTestId("session-info-card")).toBeInTheDocument();
    });
    expect(trigger).toHaveAttribute("aria-expanded", "true");
  });

  it("offers reveal and copy actions on the hovered directory row", async () => {
    const onRevealWorkdir = vi.fn();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(
      <SessionInfoPanel {...props} onRevealWorkdir={onRevealWorkdir} />,
    );

    fireEvent.click(screen.getByTestId("session-info-env-more"));
    expect(screen.getByTestId("session-info-env-menu")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("session-info-env-reveal"));
    expect(onRevealWorkdir).toHaveBeenCalledWith(props.workdir);
    expect(
      screen.queryByTestId("session-info-env-menu"),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("session-info-env-more"));
    fireEvent.click(screen.getByTestId("session-info-env-copy"));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(props.workdir);
    });
  });
});
