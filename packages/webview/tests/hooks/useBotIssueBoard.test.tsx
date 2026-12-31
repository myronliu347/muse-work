/** @vitest-environment jsdom */
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BotWorkspaceContextValue } from "../../src/components/desktop/BotTabs";
import { useBotIssueBoard } from "../../src/hooks/useBotIssueBoard";
import type { MuseApiClient } from "../../src/muse/apiClient";
import {
  isIssueUpdateUnread,
  resetIssueSeenForTests,
} from "../../src/muse/issueSeen";
import type { ChatState, DesktopHostProps } from "../../src/types";

beforeEach(() => {
  resetIssueSeenForTests();
});

describe("useBotIssueBoard unread", () => {
  it("marks an Issue seen while its conversation tab is active", async () => {
    const workspace = {
      active: "worker-1",
      openTabs: [
        {
          sessionId: "worker-1",
          kind: "worker",
          issueId: "issue-1",
          title: "工作会话",
        },
      ],
      panel: { kind: "none" },
      dock: "detail",
      lastIssueId: null,
    } as unknown as BotWorkspaceContextValue;
    const host = {
      issueGroups: [
        {
          issueId: "issue-1",
          title: "事项",
          status: "working",
          latestProgress: {
            id: "p1",
            kind: "worker-progress",
            summary: "正在处理",
            createdAt: 100,
          },
          sessions: [],
        },
      ],
    } as unknown as DesktopHostProps;
    const api = {
      listAssistantQueue: vi.fn(async () => ({ items: [] })),
    } as unknown as MuseApiClient;
    const state = {
      currentSession: undefined,
      isStreaming: false,
    } as unknown as ChatState;

    expect(isIssueUpdateUnread("issue-1", 100)).toBe(true);
    renderHook(() =>
      useBotIssueBoard({
        assistantVisible: true,
        museApi: api,
        host,
        workspace,
        state,
      }),
    );
    await waitFor(() => {
      expect(isIssueUpdateUnread("issue-1", 100)).toBe(false);
    });
  });
});
