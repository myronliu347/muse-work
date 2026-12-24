import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import type { MessageInputHandle } from "../../src/components/chat/MessageInput";
import {
  AssistantPage,
  clearAssistantComposerDraft,
} from "../../src/components/assistant/AssistantPage";
import {
  classifyAssistantHref,
  isHtmlPreviewPath,
  collectAssistantFilePaths,
  splitAssistantFileLines,
  stripClosedFileLinks,
} from "../../src/components/assistant/assistantLinks";

function typeComposer(text: string) {
  const input = screen.getByTestId("message-input");
  Object.defineProperty(input, "innerText", {
    value: text,
    configurable: true,
    writable: true,
  });
  input.textContent = text;
  fireEvent.input(input);
}

describe("AssistantPage", () => {
  afterEach(() => {
    cleanup();
    clearAssistantComposerDraft();
  });

  it("paints the cached transcript immediately when the page remounts", async () => {
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [
          {
            id: "cached-1",
            at: Date.now(),
            role: "assistant",
            message: "上一条助手消息",
          },
        ],
        hasMore: false,
      }),
    };
    const first = render(<AssistantPage api={api as never} />);
    expect(await screen.findByText(/上一条助手消息/)).toBeInTheDocument();
    first.unmount();

    // Coming back from 会话 must not wait for another fetch: the snapshot from
    // the previous mount seeds the first paint.
    api.listAssistantMessages.mockImplementation(
      () => new Promise(() => {}) as never,
    );
    render(<AssistantPage api={api as never} />);
    expect(screen.getByText(/上一条助手消息/)).toBeInTheDocument();
  });

  it("offers only issues in the assistant @ menu", async () => {
    const postMessage = vi.fn();
    const api = {
      listAssistantMessages: vi
        .fn()
        .mockResolvedValue({ messages: [], hasMore: false }),
    };
    render(
      <AssistantPage
        api={api as never}
        vscode={
          {
            postMessage,
            getState: () => null,
            setState: () => {},
          } as never
        }
        mentionIssues={[{ id: "abc123", title: "登录失败" }]}
      />,
    );

    const input = screen.getByTestId("message-input");
    input.focus();
    input.textContent = "@登";
    const textNode = input.firstChild as Text;
    const range = document.createRange();
    range.setStart(textNode, textNode.length);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    fireEvent.input(input);

    expect(
      await screen.findByTestId("suggestion-issue-abc123"),
    ).toBeInTheDocument();
    expect(postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ command: "requestFileSuggestions" }),
    );
  });

  it("hides session instructions in the assistant + command palette", async () => {
    const api = {
      listAssistantMessages: vi
        .fn()
        .mockResolvedValue({ messages: [], hasMore: false }),
    };
    render(<AssistantPage api={api as never} />);

    fireEvent.click(screen.getByTestId("add-local-file-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("slash-commands-popup")).toBeInTheDocument();
    });
    expect(screen.getByTestId("slash-command-file")).toBeInTheDocument();
    expect(
      screen.queryByTestId("slash-command-compact"),
    ).not.toBeInTheDocument();
  });

  it("sizes the transcript spacer by display rows, not raw assistant lines", async () => {
    // A turn whose per-Issue replies are folded into one 本轮结果 row: three
    // chat lines become two display rows. Sizing the virtualizer by lines used
    // to leave phantom rows at the end of the spacer — a blank gap above
    // 「工作中…」 while the assistant was still running.
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [
          { id: "u1", at: 1, role: "user", message: "跑一下" },
          {
            id: "a1",
            at: 2,
            role: "assistant",
            message: "A 完成",
            turnId: "turn-1",
            issueId: "i1",
          },
          {
            id: "a2",
            at: 3,
            role: "assistant",
            message: "B 完成",
            turnId: "turn-1",
            issueId: "i2",
          },
        ],
        hasMore: false,
      }),
    };
    const { container } = render(<AssistantPage api={api as never} />);

    expect(await screen.findByTestId("assistant-turn-receipt")).toBeTruthy();
    const spacer = container.querySelector(".virtual-spacer") as HTMLElement;
    expect(spacer).toBeTruthy();
    // 时间分隔 + 用户行 + 本轮结果：三行按 96px 估高，两个 18px 间距。
    expect(parseFloat(spacer.style.height)).toBe(3 * 96 + 2 * 18);
  });

  it("follows the watched agent session over the socket instead of polling", async () => {
    const api = {
      listAssistantMessages: vi
        .fn()
        .mockResolvedValue({ messages: [], hasMore: false }),
      getAssistantSession: vi.fn().mockResolvedValue({
        sessionId: "agent-1",
        title: "小盏",
        workdir: "/tmp/proj",
        working: false,
      }),
      getMessages: vi.fn().mockResolvedValue({
        messages: [
          {
            id: "m1",
            role: "assistant",
            timestamp: "2026-10-22T00:00:00.000Z",
            blocks: [{ type: "text", content: "起始" }],
          },
        ],
        hasMore: false,
      }),
    };
    const postMessage = vi.fn();
    const vscode = {
      postMessage,
      getState: () => undefined,
      setState: () => undefined,
    };
    const interval = vi.spyOn(window, "setInterval");
    const view = render(
      <AssistantPage api={api} vscode={vscode as never} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "轨迹" }));
    expect(await screen.findByText(/起始/)).toBeTruthy();
    expect(api.getMessages).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith({
      command: "watchSession",
      sessionId: "agent-1",
      watching: true,
    });
    // Push-only: no transcript poll timer is armed (other widgets may tick).
    expect(
      interval.mock.calls.some(([, delay]) => delay === 1500),
    ).toBe(false);

    fireEvent(
      window,
      new MessageEvent("message", {
        data: {
          command: "watchedSessionEvent",
          sessionId: "agent-1",
          event: { type: "message:delta", messageId: "m1", text: "追加" },
        },
      }),
    );
    expect(await screen.findByText(/起始追加/)).toBeTruthy();
    expect(api.getMessages).toHaveBeenCalledTimes(1);

    view.unmount();
    expect(postMessage).toHaveBeenCalledWith({
      command: "watchSession",
      sessionId: "agent-1",
      watching: false,
    });
    interval.mockRestore();
  });

  it("renders issue / automation records as cards and merges repeated turns", async () => {
    const onSelectIssue = vi.fn();
    const onOpenIssue = vi.fn();
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [
          {
            id: "e1",
            at: 1,
            role: "assistant",
            message: "",
            event: { kind: "issue-created", issueId: "i1", title: "修登录" },
          },
          {
            id: "e2",
            at: 10 * 60 * 1000,
            role: "assistant",
            message: "",
            event: {
              kind: "issue-closed",
              issueId: "i1",
              title: "修登录",
              status: "completed",
              note: "改好了，测试全绿",
            },
          },
          {
            id: "e3",
            at: 10 * 60 * 1000 + 1,
            role: "assistant",
            message: "",
            event: {
              kind: "automation",
              automationId: "au1",
              name: "每日看 PR",
              status: "failed",
              error: "登录态过期",
            },
          },
          {
            id: "e4",
            at: 10 * 60 * 1000 + 2,
            role: "assistant",
            message: "",
            event: {
              kind: "issue-turn",
              issueId: "i2",
              title: "跑测试",
              done: 3,
              total: 5,
            },
          },
          {
            id: "e5",
            at: 10 * 60 * 1000 + 3,
            role: "assistant",
            message: "",
            event: {
              kind: "issue-turn",
              issueId: "i2",
              title: "跑测试",
              done: 3,
              total: 5,
            },
          },
          {
            id: "m1",
            at: 10 * 60 * 1000 + 4,
            role: "assistant",
            message: "顺带说一句",
          },
        ],
        hasMore: false,
      }),
    };
    render(
      <AssistantPage
        api={api as never}
        onSelectIssue={onSelectIssue}
        onOpenIssue={onOpenIssue}
      />,
    );

    await screen.findAllByTestId("assistant-event");
    // 事件是记录：不套气泡，只有最后那条真正的消息是气泡。
    expect(document.querySelectorAll(".assistant-bubble-assistant")).toHaveLength(1);
    // 卡片：状态词在 kicker 上，标题只留「标题」，图标复用事项类型图标。
    expect(screen.getAllByText("「修登录」")).toHaveLength(2);
    expect(screen.getByText("创建事项")).toBeTruthy();
    expect(screen.getByText("完成事项")).toBeTruthy();
    expect(screen.getAllByTestId("issue-type-work").length).toBeGreaterThan(0);
    // 完成事项不把结论截在卡片上，结论在「看总结」里。
    expect(screen.queryByText("改好了，测试全绿")).toBeNull();
    expect(screen.getByText("「每日看 PR」没跑成")).toBeTruthy();
    expect(screen.getByText("登录态过期")).toBeTruthy();
    // 同一条事项、同样的 3/5 连着两轮：并成一条，不刷屏。
    expect(screen.getByText("「跑测试」")).toBeTruthy();
    expect(screen.getByText("又跑了 2 轮 · 还是 3/5")).toBeTruthy();
    expect(screen.getAllByTestId("assistant-event")).toHaveLength(4);

    // 时间按 5 分钟分段：开头一条，隔了 10 分钟再一条。
    expect(screen.getAllByTestId("assistant-time-sep")).toHaveLength(2);

    // 定时任务没有入口，只有开了的事项能跳过去。
    const actions = [...document.querySelectorAll(".assistant-event-action")].map(
      (node) => node.textContent,
    );
    expect(actions).toEqual(["看事项", "看总结"]);
    fireEvent.click(screen.getByText("看事项"));
    expect(onOpenIssue).toHaveBeenCalledWith("i1");
    fireEvent.click(screen.getByText("看总结"));
    expect(onOpenIssue).toHaveBeenCalledTimes(2);
    // 事件卡带时间，右侧不再空着。
    expect(document.querySelectorAll(".assistant-event-time")).toHaveLength(3);
  });

  it("adds the rounds of adjacent issue-turn groups when older pages are prepended", async () => {
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [
          {
            id: "e1",
            at: 1,
            role: "assistant",
            message: "",
            event: {
              kind: "issue-turn",
              issueId: "i1",
              title: "跑测试",
              done: 3,
              total: 5,
              rounds: 40,
            },
          },
          {
            id: "e2",
            at: 2,
            role: "assistant",
            message: "",
            event: {
              kind: "issue-turn",
              issueId: "i1",
              title: "跑测试",
              done: 3,
              total: 5,
              rounds: 6,
            },
          },
        ],
        hasMore: false,
      }),
    };
    render(<AssistantPage api={api as never} />);
    expect(await screen.findByText("又跑了 46 轮 · 还是 3/5")).toBeTruthy();
    expect(screen.getAllByTestId("assistant-event")).toHaveLength(1);
  });

  it("renders jsonl roles and sends a user line", async () => {
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [
          { id: "1", at: 1, role: "user", message: "你好" },
          { id: "2", at: 2, role: "assistant", message: "在" },
        ],
        hasMore: false,
      }),
      sendAssistantMessage: vi.fn().mockResolvedValue({
        line: { id: "3", at: 3, role: "user", message: "继续" },
      }),
    };
    render(<AssistantPage api={api} />);
    expect(await screen.findByText("你好")).toBeTruthy();
    expect(screen.getByText("你好").closest(".assistant-bubble-user")).toBeTruthy();
    expect(screen.getByText("在").closest(".assistant-bubble-assistant")).toBeTruthy();
    expect(screen.getAllByText("小盏")).toHaveLength(1);
    // IM 式时间：不再逐条标时间，只在时间段之间出一条。
    expect(document.querySelectorAll(".assistant-bubble-time").length).toBe(0);
    expect(screen.getAllByTestId("assistant-time-sep").length).toBeGreaterThan(0);
    const input = screen.getByTestId("message-input");
    input.textContent = "继续";
    fireEvent.input(input);
    fireEvent.click(screen.getByTestId("send-btn"));
    expect(api.sendAssistantMessage).toHaveBeenCalledWith("继续", undefined);
    expect(await screen.findByTestId("thinking-hint")).toBeTruthy();
    fireEvent(
      window,
      new MessageEvent("message", {
        data: { command: "assistant:status", working: false },
      }),
    );
    expect(screen.queryByTestId("thinking-hint")).toBeNull();
  });

  it("clears the transcript on /clear and does not send it as a message", async () => {
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [{ id: "1", at: 1, role: "user", message: "你好" }],
        hasMore: true,
      }),
      sendAssistantMessage: vi.fn(),
      clearAssistantMessages: vi.fn().mockResolvedValue({ ok: true }),
    };
    render(<AssistantPage api={api} />);
    expect(await screen.findByText("你好")).toBeTruthy();
    typeComposer("/clear");
    fireEvent.click(screen.getByTestId("send-btn"));
    await waitFor(() => expect(api.clearAssistantMessages).toHaveBeenCalledOnce());
    expect(api.sendAssistantMessage).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText("你好")).toBeNull());
  });

  it("ignores /clear while the assistant is working", async () => {
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [{ id: "1", at: 1, role: "user", message: "你好" }],
        hasMore: false,
      }),
      sendAssistantMessage: vi.fn(),
      clearAssistantMessages: vi.fn(),
    };
    render(<AssistantPage api={api} />);
    expect(await screen.findByText("你好")).toBeTruthy();
    fireEvent(
      window,
      new MessageEvent("message", {
        data: { command: "assistant:status", working: true },
      }),
    );
    typeComposer("/clear");
    fireEvent.click(screen.getByTestId("send-btn"));
    expect(api.clearAssistantMessages).not.toHaveBeenCalled();
    expect(api.sendAssistantMessage).not.toHaveBeenCalled();
    expect(screen.getByText("你好")).toBeTruthy();
  });

  it("switches the current issue when the quoted title is clicked", async () => {
    const onSelectIssue = vi.fn();
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [
          {
            id: "2",
            at: 2,
            role: "assistant",
            issueId: "issue-1",
            message: "> 【BugFix】将原型快照补参迁入 dev\n\n已补到最新 dev",
          },
        ],
        hasMore: false,
      }),
      sendAssistantMessage: vi.fn(),
    };
    render(<AssistantPage api={api} onSelectIssue={onSelectIssue} />);
    const title = await screen.findByText("【BugFix】将原型快照补参迁入 dev");
    fireEvent.click(title);
    expect(onSelectIssue).toHaveBeenCalledWith("issue-1");
    fireEvent.click(screen.getByText("已补到最新 dev"));
    expect(onSelectIssue).toHaveBeenCalledTimes(1);
  });

  it("shows the waiting queue", async () => {
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({ messages: [], hasMore: false }),
      listAssistantQueue: vi.fn().mockResolvedValue({
        items: [
          { type: "chat", title: "Muse：现在可以关了", active: true },
          { type: "issue", title: "分析 wave-agent", active: true },
          { type: "chat", title: "Muse：稍后" },
        ],
      }),
      sendAssistantMessage: vi.fn(),
    };
    render(<AssistantPage api={api} />);
    expect(await screen.findByText("Muse：现在可以关了")).toBeTruthy();
    expect(screen.getByText("分析 wave-agent")).toBeTruthy();
    expect(screen.getAllByText("处理中")).toHaveLength(2);
    expect(screen.getByText("等待")).toBeTruthy();
    expect(screen.getByText("Muse：稍后")).toBeTruthy();
    fireEvent(
      window,
      new MessageEvent("message", {
        data: { command: "assistant:queue", items: [] },
      }),
    );
    expect(await screen.findByText("没有等待的事件")).toBeTruthy();
  });

  it("renders assistant messages as markdown", async () => {
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [
          { id: "1", at: 1, role: "assistant", message: "- 读代码\n- 改代码" },
        ],
        hasMore: false,
      }),
      sendAssistantMessage: vi.fn(),
    };
    render(<AssistantPage api={api} />);
    const item = await screen.findByText("读代码");
    expect(item.closest("li")).toBeTruthy();
    expect(screen.getByText("改代码").closest("ul")).toBeTruthy();
  });

  it("switches to the assistant session transcript", async () => {
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [{ id: "1", at: 1, role: "user", message: "你好" }],
        hasMore: false,
      }),
      sendAssistantMessage: vi.fn(),
      getAssistantSession: vi.fn().mockResolvedValue({
        sessionId: "asst",
        title: "助理",
        workdir: "/tmp/assistant-chat",
      }),
      getMessages: vi.fn().mockResolvedValue({
        messages: [
          {
            id: "m1",
            role: "assistant",
            timestamp: "2026-10-08T00:00:00.000Z",
            blocks: [{ type: "text", content: "工具调用了" }],
          },
        ],
      }),
    };
    render(<AssistantPage api={api} />);
    expect(await screen.findByText("小盏")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "轨迹" }));
    expect(await screen.findByText("工具调用了")).toBeTruthy();
    expect(api.getMessages).toHaveBeenCalledWith("asst");
  });

  it("shows compaction status in the chat and the transcript", async () => {
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [{ id: "1", at: 1, role: "user", message: "你好" }],
        hasMore: false,
      }),
      listAssistantQueue: vi.fn().mockResolvedValue({
        items: [{ type: "issue", title: "看会话", active: true }],
      }),
      sendAssistantMessage: vi.fn(),
      getAssistantSession: vi.fn().mockResolvedValue({
        sessionId: "asst",
        title: "助理",
        workdir: "/tmp/assistant-chat",
        compacting: true,
      }),
      getMessages: vi.fn().mockResolvedValue({
        messages: [
          {
            id: "m1",
            role: "user",
            timestamp: "2026-10-08T00:00:00.000Z",
            blocks: [{ type: "text", content: "看一下" }],
          },
        ],
      }),
    };
    render(<AssistantPage api={api} />);
    expect(await screen.findByTestId("compaction-hint")).toBeTruthy();
    expect(screen.getByText("正在压缩对话…")).toBeTruthy();
    expect(screen.getByText("压缩中")).toBeTruthy();
    expect(screen.queryByTestId("thinking-hint")).toBeNull();
    fireEvent(
      window,
      new MessageEvent("message", {
        data: { command: "assistant:status", working: true, compacting: false },
      }),
    );
    expect(screen.queryByTestId("compaction-hint")).toBeNull();
    expect(screen.getByTestId("thinking-hint")).toBeTruthy();
    expect(screen.getByText("处理中")).toBeTruthy();
    fireEvent(
      window,
      new MessageEvent("message", {
        data: { command: "assistant:status", working: true, compacting: true },
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "轨迹" }));
    expect(await screen.findByTestId("compaction-hint")).toBeTruthy();
    expect(screen.getByText("正在压缩对话…")).toBeTruthy();
    expect(screen.getAllByText("看一下").length).toBeGreaterThan(0);
  });

  it("loads the previous transcript page when older history remains", async () => {
    const getMessages = vi
      .fn()
      .mockResolvedValueOnce({
        messages: [
          {
            id: "tail",
            role: "assistant",
            timestamp: "2026-10-08T00:00:00.000Z",
            blocks: [{ type: "text", content: "当前这一页" }],
          },
        ],
        hasMore: true,
      })
      .mockResolvedValueOnce({
        messages: [
          {
            id: "older",
            role: "user",
            timestamp: "2026-10-08T00:00:00.000Z",
            blocks: [{ type: "text", content: "更早的提问" }],
          },
        ],
        hasMore: false,
      })
      .mockResolvedValue({
        messages: [
          {
            id: "tail",
            role: "assistant",
            timestamp: "2026-10-08T00:00:00.000Z",
            blocks: [{ type: "text", content: "当前这一页" }],
          },
        ],
        hasMore: true,
      });
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [{ id: "1", at: 1, role: "user", message: "你好" }],
        hasMore: false,
      }),
      sendAssistantMessage: vi.fn(),
      getAssistantSession: vi.fn().mockResolvedValue({
        sessionId: "asst",
        workdir: "/tmp/assistant-chat",
      }),
      getMessages,
    };
    render(<AssistantPage api={api} />);
    fireEvent.click(screen.getByRole("button", { name: "轨迹" }));
    expect(await screen.findByText("当前这一页")).toBeTruthy();
    await waitFor(() => {
      expect(getMessages).toHaveBeenCalledWith("asst", { before: "tail", limit: 40 });
    });
    expect(
      document.querySelector('[data-message-id="older"]'),
    ).toBeTruthy();
  });

  it("labels channel messages with their app", async () => {
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [
          { id: "1", at: 1, role: "user", message: "私聊过来", app: "desk" },
          { id: "2", at: 2, role: "assistant", message: "私聊回去", app: "desk" },
        ],
        hasMore: false,
      }),
      sendAssistantMessage: vi.fn(),
    };
    render(<AssistantPage api={api} />);
    expect(await screen.findByText("私聊过来")).toBeTruthy();
    expect(screen.getByText("私聊回去")).toBeTruthy();
    expect(screen.getAllByText("desk")).toHaveLength(2);
  });

  it("renders an image tag as a picture", async () => {
    const src = "https://cdn.example.com/file/abc";
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [
          {
            id: "1",
            at: 1,
            role: "user",
            message: `[img]${src}[/img]`,
          },
          {
            id: "2",
            at: 2,
            role: "assistant",
            message: `图在这\n[img]${src}[/img]`,
          },
        ],
        hasMore: false,
      }),
      sendAssistantMessage: vi.fn(),
    };
    render(<AssistantPage api={api} />);
    const shots = await screen.findAllByRole("button", { name: "图片 1" });
    expect(shots).toHaveLength(2);
    expect(shots[0].querySelector("img")?.getAttribute("src")).toBe(src);
    expect(shots[1].querySelector("img")?.getAttribute("src")).toBe(src);
    expect(screen.queryByText(/\[img\]/)).toBeNull();
    expect(screen.getByText("图在这")).toBeTruthy();
  });

  it("shows a user message as plain text inside a capped scroller", async () => {
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [
          {
            id: "1",
            at: 1,
            role: "user",
            message: "# 标题\n第二行 [文档](https://example.com)",
          },
        ],
        hasMore: false,
      }),
      sendAssistantMessage: vi.fn(),
    };
    render(<AssistantPage api={api} />);
    const text = await screen.findByText(/# 标题/);
    expect(text.closest(".assistant-user-body")).toBeTruthy();
    expect(text.closest(".markdown-content")).toBeNull();
    expect(screen.queryByRole("link", { name: "文档" })).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("prepends older lines when the log is scrolled to the top", async () => {
    const api = {
      listAssistantMessages: vi.fn(async (query?: { before?: string }) => {
        if (query?.before === "2") {
          return {
            messages: [{ id: "1", at: 1, role: "user" as const, message: "更早" }],
            hasMore: false,
          };
        }
        return {
          messages: [{ id: "2", at: 2, role: "user" as const, message: "新的" }],
          hasMore: true,
        };
      }),
      sendAssistantMessage: vi.fn(),
    };
    render(<AssistantPage api={api} />);
    expect(await screen.findByText("新的")).toBeTruthy();
    const log = document.querySelector(".assistant-log") as HTMLDivElement;
    Object.defineProperty(log, "scrollTop", { configurable: true, writable: true, value: 0 });
    fireEvent.scroll(log);
    expect(await screen.findByText("更早")).toBeTruthy();
    expect(screen.getByText("新的")).toBeTruthy();
    expect(api.listAssistantMessages).toHaveBeenCalledWith({ before: "2", limit: 50 });
  });

  it("scrolls the chat log to the bottom when switching back from AI messages", async () => {
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [{ id: "1", at: 1, role: "user", message: "你好" }],
        hasMore: false,
      }),
      sendAssistantMessage: vi.fn(),
      getAssistantSession: vi.fn().mockResolvedValue({
        sessionId: "asst",
        title: "小盏",
        workdir: "/tmp/assistant-chat",
      }),
      getMessages: vi.fn().mockResolvedValue({ messages: [] }),
    };
    const scrollHeight = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight");
    Object.defineProperty(Element.prototype, "scrollHeight", {
      configurable: true,
      get() {
        return (this as Element).classList?.contains("assistant-log") ? 900 : 0;
      },
    });
    try {
      render(<AssistantPage api={api} />);
      expect(await screen.findByText("你好")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "轨迹" }));
      expect(document.querySelector(".assistant-log")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "对话" }));
      const log = document.querySelector(".assistant-log") as HTMLDivElement;
      expect(log.scrollTop).toBe(900);
    } finally {
      if (scrollHeight) Object.defineProperty(Element.prototype, "scrollHeight", scrollHeight);
    }
  });

  it("opens file links in the file panel and urls in the browser", async () => {
    const onOpenFile = vi.fn();
    const onOpenUrl = vi.fn();
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [
          {
            id: "1",
            at: 1,
            role: "assistant",
            message:
              "看 [App.tsx](/tmp/proj/App.tsx:8) 和 [文档](https://example.com/docs)",
          },
        ],
        hasMore: false,
      }),
      sendAssistantMessage: vi.fn(),
    };
    render(
      <AssistantPage api={api} onOpenFile={onOpenFile} onOpenUrl={onOpenUrl} />,
    );
    fireEvent.click(await screen.findByRole("link", { name: "App.tsx" }));
    expect(onOpenFile).toHaveBeenCalledWith("/tmp/proj/App.tsx", 8, undefined);
    fireEvent.click(screen.getByRole("link", { name: "文档" }));
    expect(onOpenUrl).toHaveBeenCalledWith("https://example.com/docs");
    expect(onOpenFile).toHaveBeenCalledTimes(1);
  });

  it("does not link a file until the workdir confirms it exists", async () => {
    const onOpenFile = vi.fn();
    const vscode = {
      postMessage: vi.fn(),
      getState: () => null,
      setState: () => {},
    };
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [
          {
            id: "1",
            at: 1,
            role: "assistant",
            message:
              "看 [client.ts](packages/sdk/src/client.ts:12) 和 [文档](https://example.com/docs)",
          },
        ],
        hasMore: false,
      }),
      sendAssistantMessage: vi.fn(),
      getAssistantSession: vi.fn().mockResolvedValue({
        sessionId: "asst",
        workdir: "/Users/liuyuyang/assistant-chat",
      }),
    };
    render(
      <AssistantPage api={api} vscode={vscode} onOpenFile={onOpenFile} />,
    );
    await waitFor(() => {
      expect(vscode.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          command: "probeFileLinks",
          workdir: "/Users/liuyuyang/assistant-chat",
          paths: ["packages/sdk/src/client.ts"],
        }),
      );
    });
    expect(screen.queryByRole("link", { name: "client.ts" })).toBeNull();
    expect(screen.getByText(/client\.ts/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "文档" })).toBeTruthy();
    fireEvent.click(screen.getByText(/看 client\.ts/));
    expect(onOpenFile).not.toHaveBeenCalled();

    const requestId = vscode.postMessage.mock.calls.find(
      (call) => call[0].command === "probeFileLinks",
    )?.[0].requestId;
    fireEvent(
      window,
      new MessageEvent("message", {
        data: {
          command: "probeFileLinksResult",
          requestId,
          openable: ["packages/sdk/src/client.ts"],
        },
      }),
    );
    fireEvent.click(await screen.findByRole("link", { name: "client.ts" }));
    expect(onOpenFile).toHaveBeenCalledWith(
      "/Users/liuyuyang/assistant-chat/packages/sdk/src/client.ts",
      12,
      undefined,
    );
  });

  it("shows SendMessage file lines as chips and opens html in the browser", async () => {
    const onOpenFile = vi.fn();
    const onOpenUrl = vi.fn();
    const structure = "/tmp/proj/wave-agent-structure.html";
    const runtime = "/tmp/proj/wave-agent-runtime.ts";
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [
          {
            id: "1",
            at: 1,
            role: "assistant",
            message: `这就把两份发上来。\n${structure}\n${runtime}`,
          },
        ],
        hasMore: false,
      }),
      sendAssistantMessage: vi.fn(),
    };
    render(
      <AssistantPage api={api} onOpenFile={onOpenFile} onOpenUrl={onOpenUrl} />,
    );
    expect(await screen.findByText("这就把两份发上来。")).toBeTruthy();
    expect(screen.queryByText(structure)).toBeNull();
    expect(screen.queryByText(runtime)).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "在内置浏览器中打开 wave-agent-structure.html" }),
    );
    expect(onOpenUrl).toHaveBeenCalledWith(`file://${structure}`);
    fireEvent.click(screen.getByRole("button", { name: "打开 wave-agent-runtime.ts" }));
    expect(onOpenFile).toHaveBeenCalledWith(runtime, undefined, undefined);
  });

  it("opens image attachments in the image preview instead of a file tab", async () => {
    const onOpenFile = vi.fn();
    const plain = "/tmp/proj/chat-after-plain.png";
    const code = "/tmp/proj/chat-after-code.png";
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [
          {
            id: "1",
            at: 1,
            role: "assistant",
            message: `改完了。\n${plain}\n${code}`,
          },
        ],
        hasMore: false,
      }),
      sendAssistantMessage: vi.fn(),
    };
    render(<AssistantPage api={api} onOpenFile={onOpenFile} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "预览 chat-after-plain.png" }),
    );
    const modal = document.querySelector(".image-preview-modal");
    expect(modal).toBeTruthy();
    const shot = () => modal!.querySelector("img") as HTMLImageElement;
    expect(shot().src).toBe(
      `${window.location.origin}/fs/image?path=${encodeURIComponent(plain)}`,
    );
    expect(modal!.querySelector(".image-preview-count")?.textContent).toBe("1 / 2");

    fireEvent.click(within(modal as HTMLElement).getByRole("button", { name: "下一张" }));
    expect(shot().src).toBe(
      `${window.location.origin}/fs/image?path=${encodeURIComponent(code)}`,
    );
    expect(modal!.querySelector(".image-preview-count")?.textContent).toBe("2 / 2");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.querySelector(".image-preview-modal")).toBeNull();
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("opens an absolute html path in the browser before the workdir probe answers", async () => {
    const onOpenFile = vi.fn();
    const onOpenUrl = vi.fn();
    const vscode = {
      postMessage: vi.fn(),
      getState: () => null,
      setState: () => {},
    };
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [
          {
            id: "1",
            at: 1,
            role: "assistant",
            message: "见 /tmp/proj/wave-agent-structure.html",
          },
        ],
        hasMore: false,
      }),
      sendAssistantMessage: vi.fn(),
      getAssistantSession: vi.fn().mockResolvedValue({
        sessionId: "asst",
        workdir: "/Users/liuyuyang/assistant-chat",
      }),
    };
    render(
      <AssistantPage api={api} vscode={vscode} onOpenFile={onOpenFile} onOpenUrl={onOpenUrl} />,
    );
    fireEvent.click(
      await screen.findByRole("link", { name: "/tmp/proj/wave-agent-structure.html" }),
    );
    expect(onOpenUrl).toHaveBeenCalledWith("file:///tmp/proj/wave-agent-structure.html");
    expect(onOpenFile).not.toHaveBeenCalled();

    const requestId = vscode.postMessage.mock.calls.find(
      (call) => call[0].command === "probeFileLinks",
    )?.[0].requestId;
    fireEvent(
      window,
      new MessageEvent("message", {
        data: {
          command: "probeFileLinksResult",
          requestId,
          openable: [],
        },
      }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("link", { name: "/tmp/proj/wave-agent-structure.html" }),
      ).toBeNull();
    });
  });

  it("appends a browser comment into the assistant input", async () => {
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [],
        hasMore: false,
      }),
      sendAssistantMessage: vi.fn(),
    };
    const inputRef = createRef<MessageInputHandle>();
    render(<AssistantPage api={api} inputRef={inputRef} />);
    expect(await screen.findByTestId("message-input")).toBeTruthy();
    inputRef.current?.appendText("div.shared\n这条元素的评论");
    expect(screen.getByTestId("message-input").textContent).toContain(
      "这条元素的评论",
    );
  });

  it("opens a preview when a message image is clicked", async () => {
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [
          {
            id: "1",
            at: 1,
            role: "user",
            message: "看这个",
            images: [{ data: "data:image/png;base64,abc", mediaType: "image/png" }],
          },
        ],
        hasMore: false,
      }),
      sendAssistantMessage: vi.fn(),
    };
    const { unmount } = render(<AssistantPage api={api} />);
    const shot = await screen.findByRole("button", { name: "图片 1" });
    expect(shot.closest(".assistant-user-images")).toBeTruthy();
    expect(screen.getByText("看这个").closest(".assistant-user-body")).toBeTruthy();
    fireEvent.click(shot);
    const modal = document.querySelector(".image-preview-modal");
    expect(modal?.querySelector("img")?.getAttribute("src")).toBe(
      "data:image/png;base64,abc",
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.querySelector(".image-preview-modal")).toBeNull();
    unmount();
  });

  it("opens a preview when an assistant image is clicked", async () => {
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [
          {
            id: "2",
            at: 2,
            role: "assistant",
            message: "截图在这",
            images: [{ data: "data:image/png;base64,abc", mediaType: "image/png" }],
          },
        ],
        hasMore: false,
      }),
      sendAssistantMessage: vi.fn(),
    };
    render(<AssistantPage api={api} />);
    const shot = await screen.findByRole("button", { name: "图片 1" });
    expect(shot.closest(".assistant-bubble-assistant")).toBeTruthy();
    fireEvent.click(shot);
    expect(document.querySelector(".image-preview-modal img")?.getAttribute("src")).toBe(
      "data:image/png;base64,abc",
    );
  });

  it("steps through the images in one assistant message", async () => {
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [
          {
            id: "3",
            at: 3,
            role: "user",
            message: "两张",
            images: [
              { data: "data:image/png;base64,one", mediaType: "image/png" },
              { data: "data:image/png;base64,two", mediaType: "image/png" },
            ],
          },
        ],
        hasMore: false,
      }),
      sendAssistantMessage: vi.fn(),
    };
    render(<AssistantPage api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "图片 2" }));
    expect(document.querySelector(".image-preview-modal img")?.getAttribute("src")).toBe(
      "data:image/png;base64,two",
    );
    fireEvent.keyDown(document, { key: "ArrowLeft" });
    expect(document.querySelector(".image-preview-modal img")?.getAttribute("src")).toBe(
      "data:image/png;base64,one",
    );
  });

  it("keeps the composer text when the page is left and opened again", () => {
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({ messages: [], hasMore: false }),
      sendAssistantMessage: vi.fn(),
    };
    const first = render(<AssistantPage api={api} />);
    typeComposer("先记着");
    first.unmount();

    render(<AssistantPage api={api} />);
    expect(screen.getByTestId("message-input").textContent).toBe("先记着");
  });

  it("keeps the composer focused after send", () => {
    let release: (value: unknown) => void = () => {};
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({ messages: [], hasMore: false }),
      sendAssistantMessage: vi.fn().mockImplementation(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      ),
    };
    render(<AssistantPage api={api} />);
    const input = screen.getByTestId("message-input");
    typeComposer("接着说");
    const button = screen.getByTestId("send-btn");
    button.focus();
    fireEvent.click(button);
    expect(document.activeElement).toBe(input);
    expect(input).toHaveAttribute("contenteditable", "true");
    release({ line: { id: "1", at: 1, role: "user", message: "接着说" } });
  });

  it("does not bring back text that was already sent", () => {
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({ messages: [], hasMore: false }),
      sendAssistantMessage: vi.fn().mockResolvedValue({
        line: { id: "1", at: 1, role: "user", message: "先记着" },
      }),
    };
    const first = render(<AssistantPage api={api} />);
    typeComposer("先记着");
    fireEvent.click(screen.getByTestId("send-btn"));
    first.unmount();

    render(<AssistantPage api={api} />);
    expect(screen.getByTestId("message-input").textContent).toBe("");
  });

  it("keeps the composer text when switching to the transcript and back", () => {
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({ messages: [], hasMore: false }),
      sendAssistantMessage: vi.fn(),
    };
    render(<AssistantPage api={api} />);
    typeComposer("先记着");
    fireEvent.click(screen.getByRole("button", { name: "轨迹" }));
    expect(screen.queryByTestId("message-input")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "对话" }));
    expect(screen.getByTestId("message-input").textContent).toBe("先记着");
  });
});

describe("classifyAssistantHref", () => {
  it("sends files to the file panel and http links to the browser", () => {
    expect(classifyAssistantHref("/tmp/proj/App.tsx:8")).toEqual({
      kind: "file",
      path: "/tmp/proj/App.tsx",
      startLine: 8,
      endLine: undefined,
    });
    expect(classifyAssistantHref("file:///tmp/proj/App.tsx")).toEqual({
      kind: "file",
      path: "/tmp/proj/App.tsx",
    });
    expect(classifyAssistantHref("https://example.com/docs")).toEqual({
      kind: "browser",
      url: "https://example.com/docs",
    });
    expect(isHtmlPreviewPath("/tmp/proj/page.html")).toBe(true);
    expect(isHtmlPreviewPath("/tmp/proj/page.htm")).toBe(true);
    expect(isHtmlPreviewPath("/tmp/proj/page.xhtml")).toBe(true);
    expect(isHtmlPreviewPath("/tmp/proj/App.tsx")).toBe(false);
    expect(
      splitAssistantFileLines("正文\n/tmp/proj/a.html\n/tmp/proj/b.ts"),
    ).toEqual({
      text: "正文",
      files: ["/tmp/proj/a.html", "/tmp/proj/b.ts"],
    });
  });

  it("collects file paths and drops links the host cannot open", () => {
    expect(collectAssistantFilePaths("见 packages/sdk/src/client.ts:12")).toEqual([
      "packages/sdk/src/client.ts",
    ]);
    const html =
      '<p>看 <a href="packages/sdk/src/client.ts:12">client.ts</a> 和 <a href="https://example.com/docs">文档</a></p>';
    expect(
      stripClosedFileLinks(html, new Set(["packages/sdk/src/client.ts"])),
    ).toBe(
      '<p>看 client.ts 和 <a href="https://example.com/docs">文档</a></p>',
    );
  });
});

  it("groups a multi-issue assistant turn into one receipt", async () => {
    const api = {
      listAssistantMessages: vi.fn().mockResolvedValue({
        messages: [
          {
            id: "a1",
            at: Date.now(),
            role: "assistant",
            turnId: "turn-1",
            issueId: "radii",
            message: "圆角已对齐",
          },
          {
            id: "a2",
            at: Date.now(),
            role: "assistant",
            turnId: "turn-1",
            issueId: "shell",
            message: "壳规范落点已定",
          },
        ],
        hasMore: false,
      }),
    };
    const onSelectIssue = vi.fn();
    render(
      <AssistantPage
        api={api as never}
        mentionIssues={[
          { id: "radii", title: "同页一致性" },
          { id: "shell", title: "壳规范" },
        ]}
        onSelectIssue={onSelectIssue}
      />,
    );

    expect(await screen.findByTestId("assistant-turn-receipt")).toBeInTheDocument();
    expect(screen.getByText("同页一致性")).toBeInTheDocument();
    expect(screen.getByText("壳规范")).toBeInTheDocument();
    const receipt = screen.getByTestId("assistant-turn-receipt");
    const buttons = within(receipt).getAllByRole("button");
    fireEvent.click(buttons[0]);
    expect(onSelectIssue).toHaveBeenCalledWith("radii");
  });
