/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { useConversationColumnWidth } from "../../src/hooks/useConversationColumnWidth";
import {
  getConversationWidth,
  resetConversationWidths,
  setConversationWidth,
} from "../../src/muse/conversationWidth";

afterEach(() => {
  resetConversationWidths();
});

function container(width: number) {
  return { current: { clientWidth: width } as HTMLDivElement };
}

describe("useConversationColumnWidth", () => {
  it("defaults the conversation width and persists it under the surface scope", () => {
    const { result } = renderHook(() =>
      useConversationColumnWidth({
        scope: "session",
        open: true,
        chatColumnWidth: 1400,
        chatMinWidth: 572,
        containerRef: container(1400),
      }),
    );

    expect(result.current.width).toBe(700);
    expect(getConversationWidth("session")).toBe(700);
    expect(getConversationWidth("assistant")).toBeNull();
  });

  it("keeps a saved width instead of replacing it with the default", () => {
    setConversationWidth("assistant", 640);
    const { result } = renderHook(() =>
      useConversationColumnWidth({
        scope: "assistant",
        open: true,
        chatColumnWidth: 1400,
        chatMinWidth: 572,
        containerRef: container(1400),
      }),
    );

    expect(result.current.width).toBe(640);
    expect(getConversationWidth("assistant")).toBe(640);
  });

  it("does not persist a default while the dock is closed", () => {
    renderHook(() =>
      useConversationColumnWidth({
        scope: "session",
        open: false,
        chatColumnWidth: 1400,
        chatMinWidth: 572,
        containerRef: container(1400),
      }),
    );

    expect(getConversationWidth("session")).toBeNull();
  });
});
