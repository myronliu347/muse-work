/** @vitest-environment jsdom */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { AssistantListsPanel } from "../../src/components/assistant/AssistantListsPanel";

const QUEUE = [
  { id: "ty", kind: "聊天", title: "回复 Ty" },
  { id: "log", kind: "自动化", title: "工作日巡检" },
];
const ISSUES = [
  { issueId: "radii", title: "圆角还没对齐", priority: "p1" },
  { issueId: "a11y", title: "无障碍检查", priority: "p2" },
];
const PROGRESS = [
  { issueId: "radii", title: "圆角还没对齐", unread: 2, summary: "圆角已对齐" },
  { issueId: "a11y", title: "无障碍检查", unread: 1, summary: "清单更新了" },
];

function renderPanel(overrides: Partial<Parameters<typeof AssistantListsPanel>[0]> = {}) {
  const onSelect = vi.fn();
  const onOpenProgressIssue = vi.fn();
  const onMarkAllProgressRead = vi.fn();
  render(
    <AssistantListsPanel
      queue={QUEUE}
      issues={ISSUES}
      progress={PROGRESS}
      selected={{ kind: "none" }}
      onSelect={onSelect}
      onOpenProgressIssue={onOpenProgressIssue}
      onMarkAllProgressRead={onMarkAllProgressRead}
      {...overrides}
    />,
  );
  return { onSelect, onOpenProgressIssue, onMarkAllProgressRead };
}

describe("AssistantListsPanel", () => {
  it("starts collapsed with three capsules and no popover", () => {
    renderPanel();
    const panel = screen.getByTestId("assistant-lists-panel");

    expect(within(panel).getByTestId("assistant-lists-progress-toggle")).toHaveTextContent(
      "进展 2",
    );
    expect(
      within(panel).getByTestId("assistant-lists-queue-toggle"),
    ).toHaveTextContent("处理中消息 2");
    expect(within(panel).getByTestId("assistant-lists-issues-toggle")).toHaveTextContent(
      "事项 2",
    );
    expect(within(panel).queryByTestId("assistant-lists-progress-body")).toBeNull();
    expect(within(panel).queryByTestId("assistant-lists-issues-body")).toBeNull();
  });

  it("opens one capsule at a time and closes on a second click", () => {
    renderPanel();
    const panel = screen.getByTestId("assistant-lists-panel");
    const issuesToggle = within(panel).getByTestId("assistant-lists-issues-toggle");
    const progressToggle = within(panel).getByTestId("assistant-lists-progress-toggle");

    fireEvent.click(issuesToggle);
    expect(issuesToggle).toHaveAttribute("aria-expanded", "true");
    expect(within(panel).getByTestId("assistant-lists-issues-body")).toBeInTheDocument();
    expect(within(panel).queryByTestId("assistant-lists-progress-body")).toBeNull();

    fireEvent.click(progressToggle);
    expect(progressToggle).toHaveAttribute("aria-expanded", "true");
    expect(issuesToggle).toHaveAttribute("aria-expanded", "false");
    expect(within(panel).getByTestId("assistant-lists-progress-body")).toBeInTheDocument();
    expect(within(panel).queryByTestId("assistant-lists-issues-body")).toBeNull();

    fireEvent.click(progressToggle);
    expect(progressToggle).toHaveAttribute("aria-expanded", "false");
    expect(within(panel).queryByTestId("assistant-lists-progress-body")).toBeNull();
  });

  it("shows progress rows and wires open / mark-read", () => {
    const { onOpenProgressIssue, onMarkAllProgressRead } = renderPanel();
    const panel = screen.getByTestId("assistant-lists-panel");

    fireEvent.click(within(panel).getByTestId("assistant-lists-progress-toggle"));
    const body = within(panel).getByTestId("assistant-lists-progress-body");
    expect(within(body).getByText("有 2 件事有新进展")).toBeInTheDocument();
    expect(within(body).getByText("共 3 条")).toBeInTheDocument();

    fireEvent.click(within(body).getByText("圆角还没对齐"));
    expect(onOpenProgressIssue).toHaveBeenCalledWith("radii");

    fireEvent.click(within(body).getByText("全部已读"));
    expect(onMarkAllProgressRead).toHaveBeenCalledTimes(1);
    expect(within(panel).queryByTestId("assistant-lists-progress-body")).toBeNull();
  });

  it("selects a row from the issue popover", () => {
    const { onSelect } = renderPanel();
    const panel = screen.getByTestId("assistant-lists-panel");

    fireEvent.click(within(panel).getByTestId("assistant-lists-issues-toggle"));
    fireEvent.click(within(panel).getByRole("button", { name: /无障碍检查/ }));
    expect(onSelect).toHaveBeenCalledWith({ kind: "issue", issueId: "a11y" });
  });

  it("keeps queue rows non-selectable regardless of processing state", () => {
    const { onSelect } = renderPanel({
      queue: [
        { id: "ty", kind: "聊天", title: "回复 Ty", active: true },
        { id: "log", kind: "自动化", title: "工作日巡检" },
      ],
    });
    const panel = screen.getByTestId("assistant-lists-panel");

    fireEvent.click(within(panel).getByTestId("assistant-lists-queue-toggle"));
    const active = within(panel).getByRole("button", { name: /回复 Ty/ });
    fireEvent.click(active);
    expect(onSelect).not.toHaveBeenCalled();

    const waiting = within(panel).getByRole("button", { name: /工作日巡检/ });
    fireEvent.click(waiting);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("closes the progress popover when the progress clears", () => {
    const first = render(
      <AssistantListsPanel
        queue={QUEUE}
        issues={ISSUES}
        progress={PROGRESS}
        selected={{ kind: "none" }}
        onSelect={() => {}}
      />,
    );
    const panel = screen.getByTestId("assistant-lists-panel");
    fireEvent.click(within(panel).getByTestId("assistant-lists-progress-toggle"));
    expect(within(panel).getByTestId("assistant-lists-progress-body")).toBeInTheDocument();

    first.rerender(
      <AssistantListsPanel
        queue={QUEUE}
        issues={ISSUES}
        progress={[]}
        selected={{ kind: "none" }}
        onSelect={() => {}}
      />,
    );

    expect(screen.queryByTestId("assistant-lists-progress-body")).toBeNull();
    expect(screen.queryByTestId("assistant-lists-progress-toggle")).toBeNull();
  });

  it("shows a loading icon while a queue item or Issue is running", () => {
    renderPanel({
      queue: [{ id: "ty", kind: "聊天", title: "回复 Ty", active: true }],
      issues: [{ issueId: "radii", title: "圆角还没对齐", priority: "p1", presence: "running" }],
    });
    const panel = screen.getByTestId("assistant-lists-panel");

    expect(within(panel).getByTestId("assistant-lists-queue-busy")).toBeInTheDocument();
    expect(within(panel).getByTestId("assistant-lists-issues-busy")).toBeInTheDocument();
    expect(within(panel).queryByTestId("assistant-lists-progress-busy")).toBeNull();
  });

  it("does not show a loading icon when everything is idle", () => {
    renderPanel();
    const panel = screen.getByTestId("assistant-lists-panel");
    expect(within(panel).queryByTestId("assistant-lists-queue-busy")).toBeNull();
    expect(within(panel).queryByTestId("assistant-lists-issues-busy")).toBeNull();
  });

  it("renders nothing when every list is empty", () => {
    render(
      <AssistantListsPanel
        queue={[]}
        issues={[]}
        progress={[]}
        selected={{ kind: "none" }}
        onSelect={() => {}}
      />,
    );
    expect(screen.queryByTestId("assistant-lists-panel")).toBeNull();
  });
});
