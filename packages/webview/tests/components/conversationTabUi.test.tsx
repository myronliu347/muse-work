/** @vitest-environment jsdom */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChatApp } from "../../src/components/ChatApp";
import { BotWorkspaceProvider } from "../../src/components/desktop/BotTabs";
import type { BotWorkspaceContextValue } from "../../src/components/desktop/BotTabs";
import {
  initialBotWorkspace,
  openSessionTab,
  type ConversationTab,
} from "../../src/components/desktop/botWorkspace";
import { resetWebviewStores } from "../../src/stores";
import { MuseTheme } from "../../src/ui/theme";
import type { DesktopIssueGroup } from "../../src/types";
import { createMockDesktopHost, createMockVscode } from "../webview/test-utils";

const ISSUE_ID = "radii";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function stubFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/assistant/messages")) return jsonResponse({ messages: [], hasMore: false });
      if (url.includes("/assistant/queue")) return jsonResponse({ items: [] });
      if (url.includes("/assistant/session")) {
        return jsonResponse({ sessionId: "assistant", title: "小盏", workdir: "/tmp/proj", working: false });
      }
      if (url.includes("/automations")) return jsonResponse({ automations: [] });
      if (url.includes("/scenarios/models")) return jsonResponse({ models: {} });
      if (url.includes("/providers")) {
        return jsonResponse({ providers: [], active: { providerId: "stub", modelId: "stub" } });
      }
      if (url.includes("/issues/")) {
        return jsonResponse({
          issue: {
            id: ISSUE_ID,
            title: "登录页 500",
            description: "",
            type: "work",
            status: "working",
            followMode: "manual",
            followSessionId: "manual-1",
            createdAt: 1,
            updatedAt: 2,
          },
          tasks: [],
          workers: [],
          dispatches: [],
          progress: [],
          deliverables: [],
          questions: [],
          permissions: [],
        });
      }
      return jsonResponse({});
    }),
  );
}

function group(): DesktopIssueGroup {
  return {
    issueId: ISSUE_ID,
    title: "登录页 500",
    type: "work",
    status: "working",
    followMode: "manual",
    followSessionId: "manual-1",
    sessions: [
      {
        sessionId: "manual-1",
        title: "人工跟进会话",
        lastActiveAt: 1,
        workdir: "/repo",
        hasWorktree: false,
      },
      {
        sessionId: "worker-1",
        title: "worker 会话",
        lastActiveAt: 1,
        workdir: "/repo",
        hasWorktree: false,
      },
    ],
  };
}

function workspaceWith(tab: ConversationTab): BotWorkspaceContextValue {
  const state = openSessionTab(initialBotWorkspace(ISSUE_ID), tab);
  return {
    ...state,
    focusTab: vi.fn(),
    closeSessionTab: vi.fn(),
    openSessionTab: vi.fn(),
    selectPanel: vi.fn(),
    selectDock: vi.fn(),
  };
}

function renderTab(tab: ConversationTab) {
  return render(
    <MuseTheme>
      <BotWorkspaceProvider value={workspaceWith(tab)}>
        <ChatApp
          vscode={createMockVscode()}
          host={createMockDesktopHost({ issueGroups: [group()] })}
        />
      </BotWorkspaceProvider>
    </MuseTheme>,
  );
}

describe("conversation tabs", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders a manual follow tab as a normal conversation with its composer", async () => {
    resetWebviewStores();
    stubFetch();
    renderTab({
      sessionId: "manual-1",
      kind: "manual",
      issueId: ISSUE_ID,
      title: "人工跟进会话",
      workdir: "/repo",
    });
    expect(await screen.findByTestId("conversation-tab-transcript")).toHaveAttribute(
      "data-tab-kind",
      "manual",
    );
    await waitFor(() => {
      expect(screen.getByTestId("message-input")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("issue-worker-readonly")).toBeNull();
    expect(screen.queryByText("今天想让我帮你办点什么？")).toBeNull();
    expect(screen.getByTestId("session-info-panel")).toBeInTheDocument();
  });

  it("renders a worker tab read-only with no input", async () => {
    resetWebviewStores();
    stubFetch();
    renderTab({
      sessionId: "worker-1",
      kind: "worker",
      issueId: ISSUE_ID,
      title: "worker 会话",
      workdir: "/repo",
    });
    expect(await screen.findByTestId("issue-worker-readonly")).toBeInTheDocument();
    expect(screen.getByTestId("issue-worker-readonly")).toHaveTextContent(
      "只读工作会话 · 由当前跟进方补充信息",
    );
    expect(screen.queryByTestId("message-input")).toBeNull();
    expect(screen.getByTestId("session-info-panel")).toBeInTheDocument();
  });

  it("hides the session info panel while the right dock is fullscreen", async () => {
    resetWebviewStores();
    stubFetch();
    const user = userEvent.setup();
    renderTab({
      sessionId: "manual-1",
      kind: "manual",
      issueId: ISSUE_ID,
      title: "人工跟进会话",
      workdir: "/repo",
    });
    expect(await screen.findByTestId("session-info-panel")).toBeInTheDocument();

    await user.click(await screen.findByTestId("panel-toggle-btn"));
    await user.click(await screen.findByTestId("desktop-panel-fullscreen-btn"));
    await waitFor(() => {
      expect(screen.queryByTestId("session-info-panel")).toBeNull();
    });

    await user.click(screen.getByRole("button", { name: "退出全屏" }));
    expect(await screen.findByTestId("session-info-panel")).toBeInTheDocument();
  });
});
