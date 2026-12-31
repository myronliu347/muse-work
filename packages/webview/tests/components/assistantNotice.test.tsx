/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  resetAssistantNoticeForTests,
  useAssistantHomeVisible,
  useAssistantNotice,
} from "../../src/components/assistant/museBotNotice";

afterEach(() => resetAssistantNoticeForTests());

function post(line: Record<string, unknown>) {
  window.dispatchEvent(
    new MessageEvent("message", {
      data: { command: "assistant:chat", line },
    }),
  );
}

describe("useAssistantNotice", () => {
  it("ignores event-only lines but flags actual assistant messages", () => {
    const { result } = renderHook(() => useAssistantNotice());
    act(() => {
      post({
        id: "event-1",
        role: "assistant",
        message: "",
        event: { kind: "issue-turn" },
      });
    });
    expect(result.current.unread).toBe(false);

    act(() => {
      post({ id: "message-1", role: "assistant", message: "好了，处理完了" });
    });
    expect(result.current.unread).toBe(true);
    expect(result.current.notice?.text).toContain("处理完了");
  });

  it("stays read while the assistant home is visible and clears on re-entry", async () => {
    const notice = renderHook(() => useAssistantNotice());
    const home = renderHook(
      ({ visible }: { visible: boolean }) => useAssistantHomeVisible(visible),
      { initialProps: { visible: true } },
    );

    act(() => {
      post({ id: "while-visible", role: "assistant", message: "正在看的消息" });
    });
    expect(notice.result.current.unread).toBe(false);

    home.rerender({ visible: false });
    act(() => {
      post({ id: "while-away", role: "assistant", message: "离开后的消息" });
    });
    expect(notice.result.current.unread).toBe(true);

    home.rerender({ visible: true });
    await waitFor(() => {
      expect(notice.result.current.unread).toBe(false);
    });
  });
});
