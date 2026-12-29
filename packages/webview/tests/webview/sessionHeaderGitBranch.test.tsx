/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, within, act, fireEvent } from "@testing-library/react";
import React from "react";
import { DesktopApp } from "../../src/components/DesktopApp";
import { resetWebviewStores } from "../../src/stores";
import {
  sendCommand,
  sendHostMessage,
  renderDesktopApp,
  bootstrapDesktopAuth,
  fireInput,
} from "./test-utils";

vi.mock("../../src/styles/DesktopApp.css", () => ({}));

function renderDesktop(workdir = "/work/a") {
  const { vscode } = renderDesktopApp();
  sendCommand("desktopWorkdirState", {
    workdir,
    recentWorkdirs: [workdir],
  });
  bootstrapDesktopAuth();
  sendCommand("updateWorkdir", { workdir });
  fireEvent.click(screen.getByTestId("desktop-sessions-menu"));
  return { vscode };
}

beforeEach(() => {
  resetWebviewStores();
});

afterEach(() => {
  document.head
    .querySelectorAll('script[src="./terminal.js"]')
    .forEach((s) => s.remove());
});

describe("session header git branch", () => {
  it("bound session omits the git badge from chat-header", () => {
    renderDesktop("/work/a");
    act(() => {
      sendCommand("updateCurrentSession", {
        session: {
          id: "s1",
          sessionType: "main",
          workdir: "/work/a",
          firstMessage: "hello",
          lastActiveAt: new Date().toISOString(),
          worktreeName: "login-form",
          worktreeBranch: "worktree-login-form",
        },
      });
    });
    act(() => {
      sendCommand("desktopGitBranches", {
        workdir: "/work/a",
        result: {
          branches: ["main", "worktree-login-form"],
          current: "worktree-login-form",
        },
      });
    });

    const header = screen.getByTestId("chat-header");
    expect(
      within(header).queryByTestId("desktop-git-context"),
    ).not.toBeInTheDocument();
  });

  it("draft keeps branch controls in the input area and omits header badge", () => {
    renderDesktop("/work/a");
    // No bound session → draft / new-session UI (NewSessionPage has no chat-header)
    act(() => {
      sendCommand("desktopGitBranches", {
        workdir: "/work/a",
        result: { branches: ["main", "dev"], current: "main" },
      });
    });

    expect(screen.getByTestId("desktop-worktree-controls")).toBeInTheDocument();
    expect(
      screen.getByTestId("desktop-worktree-mode-selector"),
    ).toHaveTextContent("本地");
    expect(
      screen.getByTestId("desktop-worktree-mode-selector"),
    ).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("desktop-branch-selector")).not.toBeInTheDocument();
    expect(screen.getByTestId("desktop-current-branch")).toHaveTextContent(
      "main",
    );
    expect(screen.queryByTestId("desktop-git-context")).not.toBeInTheDocument();
  });

  it("reveals the base-branch picker only in worktree mode", () => {
    renderDesktop("/work/a");
    act(() => {
      sendCommand("desktopGitBranches", {
        workdir: "/work/a",
        result: { branches: ["main", "dev"], current: "main" },
      });
    });

    expect(screen.queryByTestId("desktop-branch-selector")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("desktop-worktree-mode-selector"));
    expect(screen.getByTestId("desktop-worktree-mode-menu")).toBeInTheDocument();
    expect(screen.getByTestId("desktop-worktree-mode-local")).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByTestId("desktop-worktree-mode-worktree")).toHaveAttribute(
      "aria-checked",
      "false",
    );

    fireEvent.click(screen.getByTestId("desktop-worktree-mode-worktree"));
    expect(screen.getByTestId("desktop-worktree-mode-selector")).toHaveTextContent(
      "新建 worktree",
    );
    expect(screen.getByTestId("desktop-branch-selector")).toHaveTextContent(
      "main",
    );
    expect(screen.queryByTestId("desktop-current-branch")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("desktop-worktree-mode-selector"));
    fireEvent.click(screen.getByTestId("desktop-worktree-mode-local"));
    expect(screen.queryByTestId("desktop-branch-selector")).not.toBeInTheDocument();
    expect(screen.getByTestId("desktop-worktree-mode-selector")).toHaveTextContent(
      "本地",
    );
    expect(screen.getByTestId("desktop-current-branch")).toHaveTextContent(
      "main",
    );
  });

  it("keeps worktree opt-in across silent branch poll updates", () => {
    renderDesktop("/work/a");
    act(() => {
      sendCommand("desktopGitBranches", {
        workdir: "/work/a",
        result: { branches: ["main", "dev"], current: "main" },
      });
    });

    fireEvent.click(screen.getByTestId("desktop-worktree-mode-selector"));
    fireEvent.click(screen.getByTestId("desktop-worktree-mode-worktree"));
    expect(screen.getByTestId("desktop-worktree-mode-selector")).toHaveTextContent(
      "新建 worktree",
    );
    fireEvent.click(screen.getByTestId("desktop-branch-selector"));
    fireEvent.click(screen.getAllByTestId("desktop-branch-item")[1]!);
    expect(screen.getByTestId("desktop-worktree-mode-selector")).toHaveTextContent(
      "新建 worktree",
    );
    expect(screen.getByTestId("desktop-branch-selector")).toHaveTextContent(
      "dev",
    );

    // Silent poll / visibility refresh: same workdir, fresh result object
    act(() => {
      sendCommand("desktopGitBranches", {
        workdir: "/work/a",
        result: { branches: ["main", "dev"], current: "main" },
      });
    });

    expect(screen.getByTestId("desktop-worktree-mode-selector")).toHaveTextContent(
      "新建 worktree",
    );
    expect(screen.getByTestId("desktop-branch-selector")).toHaveTextContent(
      "dev",
    );
  });

  it("creates a worktree from the selected base branch, not HEAD/current", async () => {
    const { vscode } = renderDesktop("/work/a");
    act(() => {
      sendCommand("desktopGitBranches", {
        workdir: "/work/a",
        result: { branches: ["main", "dev"], current: "main" },
      });
    });

    fireEvent.click(screen.getByTestId("desktop-worktree-mode-selector"));
    fireEvent.click(screen.getByTestId("desktop-worktree-mode-worktree"));
    fireEvent.click(screen.getByTestId("desktop-branch-selector"));
    fireEvent.click(screen.getAllByTestId("desktop-branch-item")[1]!);
    expect(screen.getByTestId("desktop-branch-selector")).toHaveTextContent(
      "dev",
    );

    vscode.postMessage.mockClear();
    const input = screen.getByTestId("message-input");
    input.textContent = "在新 worktree 里改登录";
    await fireInput(input, { inputType: "insertText" });
    fireEvent.click(screen.getByTestId("send-btn"));

    expect(vscode.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "desktopCreateWorktree",
        workdir: "/work/a",
        baseBranch: "dev",
      }),
    );
  });

  it("refreshes git branches on focus instead of a constant poll", () => {
    vi.useFakeTimers();
    try {
      const { vscode } = renderDesktop("/work/a");
      act(() => {
        sendCommand("updateCurrentSession", {
          session: {
            id: "s1",
            sessionType: "main",
            workdir: "/work/a",
            firstMessage: "hello",
            lastActiveAt: new Date().toISOString(),
          },
        });
      });
      act(() => {
        sendCommand("desktopGitBranches", {
          workdir: "/work/a",
          result: { branches: ["main"], current: "main" },
        });
      });
      vscode.postMessage.mockClear();

      act(() => {
        vi.advanceTimersByTime(10000);
      });

      expect(vscode.postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({
          command: "desktopListGitBranches",
        }),
      );

      act(() => {
        window.dispatchEvent(new Event("focus"));
      });

      expect(vscode.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          command: "desktopListGitBranches",
          workdir: "/work/a",
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("refreshes git branches when the branch picker opens", () => {
    const { vscode } = renderDesktop("/work/a");
    act(() => {
      sendCommand("desktopGitBranches", {
        workdir: "/work/a",
        result: { branches: ["main", "dev"], current: "main" },
      });
    });
    fireEvent.click(screen.getByTestId("desktop-worktree-mode-selector"));
    fireEvent.click(screen.getByTestId("desktop-worktree-mode-worktree"));
    vscode.postMessage.mockClear();

    fireEvent.click(screen.getByTestId("desktop-branch-selector"));

    expect(vscode.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "desktopListGitBranches",
        workdir: "/work/a",
      }),
    );
  });
});
