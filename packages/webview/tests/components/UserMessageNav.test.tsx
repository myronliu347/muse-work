/** @vitest-environment jsdom */
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import type { Message } from "@muse-work/agent";
import {
  UserMessageNav,
  navEntriesFromMessages,
  pickActiveUserMessageId,
} from "../../src/components/message/UserMessageNav";

afterEach(() => {
  cleanup();
});

function userMsg(id: string, text: string, extra?: Partial<Message>): Message {
  return {
    id,
    role: "user",
    timestamp: "0",
    blocks: [{ type: "text", content: text }],
    ...extra,
  };
}

describe("navEntriesFromMessages", () => {
  it("keeps user messages and skips meta / empty / assistant", () => {
    expect(
      navEntriesFromMessages([
        userMsg("u1", "mac 终端启动 iterm2"),
        { id: "a1", role: "assistant", timestamp: "0", blocks: [] },
        { ...userMsg("u-meta", "hidden"), isMeta: true },
        userMsg("u2", "  "),
        userMsg("u3", "open 命令系统内置么"),
      ]),
    ).toEqual([
      { id: "u1", text: "mac 终端启动 iterm2" },
      { id: "u3", text: "open 命令系统内置么" },
    ]);
  });

  it("shows readable mention text instead of raw tokens", () => {
    expect(
      navEntriesFromMessages([
        userMsg(
          "u1",
          "看 [@file:/work/shots/a.png] 和 [@issue:abc 登录失败] 还有 [Selection: src/a.ts|little.ts#2-5]",
        ),
      ])[0].text,
    ).toBe("看 @a.png 和 @登录失败 还有 @little.ts");
  });

  it("looks past a meta user row for the final assistant text", () => {
    const assistant = (
      id: string,
      content: string,
    ): Message => ({
      id,
      role: "assistant",
      timestamp: "0",
      blocks: [{ type: "text", content }],
    });
    expect(
      navEntriesFromMessages([
        userMsg("u1", "先看结构"),
        assistant("a1", "开始做：先读入口"),
        { ...userMsg("u-meta", "继续"), isMeta: true },
        assistant("a2", "9 个非合并提交，另有 7 个合并提交。现在读结构与入口。"),
      ]),
    ).toEqual([
      {
        id: "u1",
        text: "先看结构",
        reply:
          "9 个非合并提交，另有 7 个合并提交。现在读结构与入口。",
      },
    ]);
  });

  it("attaches the last assistant text block to the preceding question", () => {
    const assistant = (
      id: string,
      blocks: Message["blocks"],
    ): Message => ({ id, role: "assistant", timestamp: "0", blocks });

    expect(
      navEntriesFromMessages([
        userMsg("u1", "这个抖动怎么处理"),
        assistant("a1", [
          { type: "text", content: "先看第一段" },
          { type: "text", content: "最后这段是结论" },
        ]),
        userMsg("u2", "接着呢"),
        assistant("a2", [{ type: "text", content: "第二条回复" }]),
      ]),
    ).toEqual([
      { id: "u1", text: "这个抖动怎么处理", reply: "最后这段是结论" },
      { id: "u2", text: "接着呢", reply: "第二条回复" },
    ]);
  });
});

describe("pickActiveUserMessageId", () => {
  const items = [
    { id: "u1", top: 0 },
    { id: "u2", top: 400 },
    { id: "u3", top: 800 },
  ];

  it("keeps the user message at the top of the viewport active", () => {
    expect(
      pickActiveUserMessageId(items, { scrollTop: 0, clientHeight: 900 }),
    ).toBe("u1");
    expect(
      pickActiveUserMessageId(items, { scrollTop: 400, clientHeight: 500 }),
    ).toBe("u2");
    expect(
      pickActiveUserMessageId(items, { scrollTop: 800, clientHeight: 400 }),
    ).toBe("u3");
  });
});

describe("UserMessageNav", () => {
  const entries = [
    { id: "u1", text: "mac 终端启动 iterm2" },
    { id: "u2", text: "open ?" },
    {
      id: "u3",
      text: "能打开终端并且cd 到某个目录吗这是一段很长的用户消息",
    },
  ];

  it("hides the rail below three messages by default", () => {
    const { rerender } = render(
      <UserMessageNav
        entries={entries.slice(0, 2)}
        activeId="u1"
        onSelect={() => {}}
      />,
    );
    expect(screen.queryByTestId("user-message-nav")).toBeNull();
    rerender(
      <UserMessageNav entries={entries} activeId="u1" onSelect={() => {}} />,
    );
    expect(screen.getByTestId("user-message-nav")).toBeInTheDocument();
  });

  it("renders a tick per user message and shows one popover on hover", () => {
    render(
      <UserMessageNav entries={entries} activeId="u3" onSelect={() => {}} minEntries={1} />,
    );
    expect(screen.getByTestId("user-message-nav")).toBeInTheDocument();
    expect(screen.queryByTestId("user-message-nav-popover")).toBeNull();
    expect(screen.getByTestId("user-message-nav-u1")).toHaveAccessibleName(
      /跳到：.*mac 终端/,
    );
    expect(screen.getByTestId("user-message-nav-u3")).toHaveAttribute(
      "aria-current",
      "true",
    );

    fireEvent.pointerEnter(screen.getByTestId("user-message-nav-u1"));
    const popover = screen.getByTestId("user-message-nav-popover");
    expect(popover).toHaveTextContent("mac 终端启动 iterm2");
    expect(screen.getByTestId("user-message-nav-u1")).toHaveClass(
      "user-message-nav-item--hover",
    );

    fireEvent.pointerEnter(screen.getByTestId("user-message-nav-u3"));
    expect(screen.getByTestId("user-message-nav-popover")).toHaveTextContent(
      "能打开终端并且cd 到某个目录吗这是一段很长的用户消息",
    );
    expect(screen.queryByText("mac 终端启动 iterm2", { selector: ".user-message-nav-popover-user" })).toBeNull();
  });

  it("reveals the full message and scrolls on click", () => {
    const onSelect = vi.fn();
    render(
      <UserMessageNav entries={entries} activeId="u3" onSelect={onSelect} minEntries={1} />,
    );
    fireEvent.pointerEnter(screen.getByTestId("user-message-nav-u3"));
    expect(screen.getByTestId("user-message-nav-popover")).toHaveTextContent(
      "能打开终端并且cd 到某个目录吗这是一段很长的用户消息",
    );
    fireEvent.click(screen.getByTestId("user-message-nav-u3"));
    expect(onSelect).toHaveBeenCalledWith("u3");
    expect(screen.queryByTestId("user-message-nav-popover")).toBeNull();
  });

  it("shows the assistant reply in the popover", () => {
    render(
      <UserMessageNav
        entries={[
          {
            id: "u1",
            text: "这个抖动怎么处理",
            reply: "先看第一段，最后这段是结论",
          },
        ]}
        onSelect={() => {}}
        minEntries={1}
      />,
    );
    fireEvent.pointerEnter(screen.getByTestId("user-message-nav-u1"));
    const popover = screen.getByTestId("user-message-nav-popover");
    expect(popover).toHaveTextContent("这个抖动怎么处理");
    expect(popover).toHaveTextContent("先看第一段，最后这段是结论");
  });

  it("stays hidden until there are three entries", () => {
    const two = Array.from({ length: 2 }, (_, i) => ({
      id: `u${i}`,
      text: `q${i}`,
    }));
    const { rerender } = render(
      <UserMessageNav entries={two} onSelect={() => {}} />,
    );
    expect(screen.queryByTestId("user-message-nav")).toBeNull();

    rerender(
      <UserMessageNav
        entries={[...two, { id: "u2", text: "q2" }]}
        onSelect={() => {}}
      />,
    );
    expect(screen.getByTestId("user-message-nav")).toBeInTheDocument();
  });

  it("marks the active entry", () => {
    render(
      <UserMessageNav entries={entries} activeId="u3" onSelect={() => {}} minEntries={1} />,
    );
    expect(screen.getByTestId("user-message-nav-u3")).toHaveClass(
      "user-message-nav-item--active",
    );
    expect(screen.getByTestId("user-message-nav-u1")).not.toHaveClass(
      "user-message-nav-item--active",
    );
  });
});
