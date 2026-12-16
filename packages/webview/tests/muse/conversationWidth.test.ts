/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getConversationWidth,
  resetConversationWidths,
  setConversationWidth,
  subscribeConversationWidths,
} from "../../src/muse/conversationWidth";

afterEach(() => {
  resetConversationWidths();
});

describe("conversation width store", () => {
  it("keeps the assistant and ordinary-session widths separate", () => {
    setConversationWidth("assistant", 780);
    setConversationWidth("session", 520);

    expect(getConversationWidth("assistant")).toBe(780);
    expect(getConversationWidth("session")).toBe(520);
    expect(JSON.parse(localStorage.getItem("muse.desktopConversationWidths")!)).toEqual({
      assistant: 780,
      session: 520,
    });
  });

  it("notifies subscribers only when a value actually changes", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeConversationWidths(listener);

    setConversationWidth("session", 600);
    setConversationWidth("session", 600);
    setConversationWidth("session", 601);

    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it("ignores non-positive widths", () => {
    setConversationWidth("session", 500);
    setConversationWidth("session", 0);
    setConversationWidth("session", -10);

    expect(getConversationWidth("session")).toBe(500);
  });
});
