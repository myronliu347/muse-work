/** @vitest-environment jsdom */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { ChatApp } from "../../src/components/ChatApp";
import { BotTabs, useBotWorkspaceController } from "../../src/components/desktop/BotTabs";
import { DesktopShell } from "../../src/components/desktop/DesktopShell";
import {
  focusTab,
  initialBotWorkspace,
  openSessionTab,
  type ConversationTab,
} from "../../src/components/desktop/botWorkspace";
import { ShellSurfaceProvider } from "../../src/components/desktop/shellSurface";
import { MuseApiClient } from "../../src/muse/apiClient";
import { resetWebviewStores } from "../../src/stores";
import { MuseTheme } from "../../src/ui/theme";
import {
  createMockDesktopHost,
  createMockVscode,
  establishSession,
} from "../webview/test-utils";

const ISSUE_ID = "radii";
const ISSUE_TITLE = "圆角还没对齐";

function tab(overrides: Partial<ConversationTab> = {}): ConversationTab {
  return {
    sessionId: "manual-1",
    kind: "manual",
    issueId: ISSUE_ID,
    title: "登录页 500 排查",
    workdir: "/mock/workdir",
    ...overrides,
  };
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function stubEmptyAssistant() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/assistant/messages")) return jsonResponse({ messages: [], hasMore: false });
      if (url.includes("/assistant/queue")) return jsonResponse({ items: [] });
      if (url.includes("/assistant/session")) {
        return jsonResponse({
          sessionId: "assistant",
          title: "小盏",
          workdir: "/tmp/proj",
          working: false,
        });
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
            title: ISSUE_TITLE,
            description: "",
            type: "work",
            status: "working",
            followMode: "manual",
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

describe("BotTabs", () => {
  it("drops tab chrome when only the assistant tab is visible", () => {
    const state = initialBotWorkspace(null);
    const { container, rerender } = render(
      <BotTabs state={state} onFocus={vi.fn()} onClose={vi.fn()} />,
    );
    expect(container.querySelector(".bot-tabs")?.classList.contains("bot-tabs--single")).toBe(true);

    rerender(
      <BotTabs
        state={openSessionTab(state, tab())}
        onFocus={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(container.querySelector(".bot-tabs")?.classList.contains("bot-tabs--single")).toBe(false);
  });

  it("renders manual follow and worker session tabs keyed by sessionId", () => {
    let state = openSessionTab(initialBotWorkspace(ISSUE_ID), tab());
    state = openSessionTab(
      state,
      tab({ sessionId: "worker-1", kind: "worker", title: "补回归测试" }),
    );
    render(<BotTabs state={state} onFocus={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByTestId("bot-tab-kind-manual-1")).not.toBeInTheDocument();
    expect(screen.queryByTestId("bot-tab-kind-worker-1")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /登录页 500 排查/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /补回归测试/ })).toBeInTheDocument();
  });

  it("does not duplicate the worker prefix for an already unique worker title", () => {
    let state = openSessionTab(initialBotWorkspace(ISSUE_ID), tab());
    state = openSessionTab(
      state,
      tab({
        sessionId: "worker-58de81",
        kind: "worker",
        title: "工作会话 58de81",
      }),
    );
    render(<BotTabs state={state} onFocus={vi.fn()} onClose={vi.fn()} />);
    expect(
      screen.getByRole("button", { name: /工作会话 58de81/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /工作会话 · 工作会话 58de81/ }),
    ).toBeNull();
  });

  it("focuses and closes a conversation tab without focusing the assistant", () => {
    const onFocus = vi.fn();
    const onClose = vi.fn();
    const state = openSessionTab(initialBotWorkspace(ISSUE_ID), tab());
    render(<BotTabs state={state} onFocus={onFocus} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: /登录页 500 排查/ }));
    expect(onFocus).toHaveBeenCalledWith("manual-1");
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(onClose).toHaveBeenCalledWith("manual-1");
    expect(onFocus).toHaveBeenCalledTimes(1);
  });
});

describe("bot workspace owner", () => {
  it("adopts the first issue and keeps opened conversation tabs across issue refreshes", async () => {
    const { result, rerender } = renderHook(
      ({ issueId }: { issueId: string | null }) => useBotWorkspaceController(issueId),
      { initialProps: { issueId: null as string | null } },
    );
    expect(result.current.lastIssueId).toBeNull();
    expect(result.current.panel).toEqual({ kind: "none" });

    rerender({ issueId: ISSUE_ID });
    await waitFor(() => {
      expect(result.current.lastIssueId).toBe(ISSUE_ID);
    });
    expect(result.current.active).toBe("bot");
    expect(result.current.openTabs).toEqual([]);

    act(() => {
      result.current.openSessionTab(tab());
    });
    rerender({ issueId: "later" });
    expect(result.current.active).toBe("manual-1");
    expect(result.current.openTabs.map((item) => item.sessionId)).toEqual(["manual-1"]);
    expect(result.current.panel).toEqual({ kind: "issue", issueId: ISSUE_ID });
  });
});

describe("assistant frame", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows the empty assistant prompt and keeps the frame when the session id changes", async () => {
    resetWebviewStores();
    stubEmptyAssistant();
    render(
      <MuseTheme>
        <ShellSurfaceProvider value="assistant">
          <ChatApp vscode={createMockVscode()} host={createMockDesktopHost()} />
        </ShellSurfaceProvider>
      </MuseTheme>,
    );

    expect(await screen.findByText("今天想让我帮你办点什么？")).toBeInTheDocument();
    const frame = screen.getByTestId("assistant-frame");
    expect(within(frame).getByRole("button", { name: "小盏" })).toBeInTheDocument();

    establishSession({ sessionId: "sess-a" });
    establishSession({ sessionId: "sess-b" });
    expect(screen.getByTestId("assistant-frame")).toBeInTheDocument();
    expect(screen.queryByTestId("chat-container")).toBeNull();
  });

  it("shows a manual follow session tab from workspace in the assistant frame", async () => {
    resetWebviewStores();
    stubEmptyAssistant();
    const { result } = renderHook(() => useBotWorkspaceController(ISSUE_ID));
    act(() => {
      result.current.openSessionTab(tab());
    });

    render(
      <MuseTheme>
        <DesktopShell
          workspace={result.current}
          vscode={createMockVscode()}
          host={createMockDesktopHost({
            panes: [{ paneId: "pane-1", sessionId: "sess-1" }],
            focusedPaneId: "pane-1",
            issueGroups: [
              {
                issueId: ISSUE_ID,
                title: ISSUE_TITLE,
                type: "work",
                status: "working",
                followMode: "manual",
                followSessionId: "manual-1",
                sessions: [
                  {
                    sessionId: "manual-1",
                    title: "登录页 500 排查",
                    lastActiveAt: 1,
                    workdir: "/mock/workdir",
                    hasWorktree: false,
                  },
                ],
              },
            ],
          })}
          api={new MuseApiClient({ baseUrl: "http://127.0.0.1:9" })}
          postToHost={vi.fn()}
        />
      </MuseTheme>,
    );

    const frame = await screen.findByTestId("assistant-frame");
    expect(
      within(frame)
        .getAllByRole("button")
        .some((button) => button.textContent?.includes("登录页 500 排查")),
    ).toBe(true);
    expect(within(frame).queryByTestId("bot-tab-kind-manual-1")).not.toBeInTheDocument();
  });

  it("closes the focused session tab with Cmd+W but leaves 小盏 alone", () => {
    const onFocus = vi.fn();
    const onClose = vi.fn();
    const mac = /mac|iphone|ipad|ipod/i.test(navigator.platform);
    const chord = mac ? { metaKey: true } : { ctrlKey: true };
    const state = openSessionTab(initialBotWorkspace(null), tab());
    const { rerender } = render(
      <div className="assistant-frame">
        <BotTabs state={state} onFocus={onFocus} onClose={onClose} />
        <div data-testid="conversation-body">body</div>
      </div>,
    );
    const now = vi.spyOn(Date, "now");
    now.mockReturnValue(20_000);
    fireEvent.pointerDown(screen.getByTestId("conversation-body"));
    fireEvent.keyDown(document.body, { key: "w", code: "KeyW", ...chord });
    expect(onClose).toHaveBeenCalledWith("manual-1");

    onClose.mockClear();
    now.mockReturnValue(20_400);
    rerender(
      <div className="assistant-frame">
        <BotTabs
          state={focusTab(state, "bot")}
          onFocus={onFocus}
          onClose={onClose}
        />
        <div data-testid="conversation-body">body</div>
      </div>,
    );
    fireEvent.pointerDown(screen.getByTestId("conversation-body"));
    fireEvent.keyDown(document.body, { key: "w", code: "KeyW", ...chord });
    expect(onClose).not.toHaveBeenCalled();
    now.mockRestore();
  });
});
