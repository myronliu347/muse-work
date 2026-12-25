/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useConversationTabs } from "../../src/hooks/useConversationTabs";
import { initialBotWorkspace, openSessionTab } from "../../src/components/desktop/botWorkspace";
import type { BotWorkspaceContextValue } from "../../src/components/desktop/BotTabs";
import type { DesktopHostProps, Message } from "../../src/types";

function host(onSelectSession: (workdir: string, sessionId: string) => void): DesktopHostProps {
  return {
    type: "desktop",
    host: "local",
    workdir: "/repo",
    recentWorkdirs: [],
    onSelectWorkdir: vi.fn(),
    onSelectRecentWorkdir: vi.fn(),
    onRemoveRecentWorkdir: vi.fn(),
    sessionTree: [],
    onSelectSession,
    onDeleteSession: vi.fn(),
    onTogglePin: vi.fn(),
    onRenameSession: vi.fn(),
    onOpenPane: vi.fn(),
    panes: [],
    focusedPaneId: null,
  };
}

function workspace(): BotWorkspaceContextValue {
  const state = openSessionTab(initialBotWorkspace(null), {
    sessionId: "sess-1",
    kind: "manual",
    issueId: "i1",
    title: "人工跟进会话",
    workdir: "/repo",
  });
  return {
    ...state,
    focusTab: vi.fn(),
    closeSessionTab: vi.fn(),
    openSessionTab: vi.fn(),
    selectPanel: vi.fn(),
    selectDock: vi.fn(),
  };
}

const message = {
  id: "m1",
  role: "user",
  timestamp: "2026-12-25T00:00:00.000Z",
  blocks: [{ type: "text", content: "hello" }],
} as unknown as Message;

describe("useConversationTabs", () => {
  it("activates the sessionId-keyed tab through the ordinary host path", async () => {
    const onSelectSession = vi.fn();
    const ws = workspace();
    const { result } = renderHook(() =>
      useConversationTabs({
        workspace: ws,
        host: host(onSelectSession),
        assistantVisible: true,
        currentSessionId: undefined,
        messages: [],
        isStreaming: false,
        postToHost: vi.fn(),
      }),
    );
    await waitFor(() => {
      expect(onSelectSession).toHaveBeenCalledWith("/repo", "sess-1");
    });
    expect(result.current.activeSessionId).toBe("sess-1");
    expect(result.current.loading).toBe(true);
    expect(result.current.shownMessages).toEqual([]);
  });

  it("does not steal the session while the assistant surface is hidden", () => {
    const onSelectSession = vi.fn();
    renderHook(() =>
      useConversationTabs({
        workspace: workspace(),
        host: host(onSelectSession),
        assistantVisible: false,
        currentSessionId: "other",
        messages: [],
        isStreaming: false,
        postToHost: vi.fn(),
      }),
    );
    expect(onSelectSession).not.toHaveBeenCalled();
  });

  it("shows the live transcript once the session is current and loads older", async () => {
    const onSelectSession = vi.fn();
    const postToHost = vi.fn();
    const { result, rerender } = renderHook(
      ({ currentId }: { currentId: string | undefined }) =>
        useConversationTabs({
          workspace: workspace(),
          host: host(onSelectSession),
          assistantVisible: true,
          currentSessionId: currentId,
          messages: [message],
          isStreaming: true,
          postToHost,
        }),
      { initialProps: { currentId: undefined as string | undefined } },
    );
    expect(result.current.loading).toBe(true);

    rerender({ currentId: "sess-1" });
    await waitFor(() => {
      expect(result.current.sessionActive).toBe(true);
    });
    expect(result.current.loading).toBe(false);
    expect(result.current.shownMessages).toEqual([message]);
    expect(result.current.streaming).toBe(true);

    act(() => {
      result.current.loadOlderMessages();
    });
    expect(postToHost).toHaveBeenCalledWith({
      command: "loadOlderMessages",
      before: "m1",
    });
  });
});
