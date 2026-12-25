/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  resetAssistantNoticeForTests,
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
});
