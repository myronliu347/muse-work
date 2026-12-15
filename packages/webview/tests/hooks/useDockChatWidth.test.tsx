/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useDockChatWidth } from "../../src/hooks/useDockChatWidth";

function makeFrame(initialWidth: number) {
  const el = document.createElement("div");
  let width = initialWidth;
  Object.defineProperty(el, "clientWidth", {
    configurable: true,
    get: () => width,
  });
  return {
    ref: { current: el },
    setWidth: (next: number) => {
      width = next;
    },
  };
}

describe("useDockChatWidth", () => {
  it("keeps the chat width when the window widens while the dock is open", () => {
    const frame = makeFrame(1400);
    const { result, rerender } = renderHook(
      (props: {
        containerW: number;
        dockWidth?: number;
        open?: boolean;
        resetKey?: string;
      }) =>
        useDockChatWidth({
          open: props.open ?? true,
          dockWidth: props.dockWidth ?? 420,
          chatColumnWidth: props.containerW,
          chatMinWidth: 520,
          chatContainerRef: frame.ref,
          resetKey: props.resetKey ?? "workdir",
        }),
      { initialProps: { containerW: 1400 } as { containerW: number } },
    );

    expect(result.current.chatPaneWidth).toBe(980);

    frame.setWidth(1600);
    rerender({ containerW: 1600 });
    expect(result.current.chatPaneWidth).toBe(980);
  });

  it("recomputes on close, reopen, drag, and surface switch", () => {
    const frame = makeFrame(1600);
    const { result, rerender } = renderHook(
      (props: {
        containerW: number;
        dockWidth?: number;
        open?: boolean;
        resetKey?: string;
      }) =>
        useDockChatWidth({
          open: props.open ?? true,
          dockWidth: props.dockWidth ?? 420,
          chatColumnWidth: props.containerW,
          chatMinWidth: 520,
          chatContainerRef: frame.ref,
          resetKey: props.resetKey ?? "a",
        }),
      { initialProps: { containerW: 1600 } },
    );

    expect(result.current.chatPaneWidth).toBe(1180);

    rerender({ containerW: 1600, open: false });
    expect(result.current.chatPaneWidth).toBeNull();

    rerender({ containerW: 1600, open: true });
    expect(result.current.chatPaneWidth).toBe(1180);

    act(() => result.current.pinChatPane(500));
    expect(result.current.chatPaneWidth).toBe(1100);

    rerender({ containerW: 1600, dockWidth: 600, resetKey: "b" });
    expect(result.current.chatPaneWidth).toBe(1000);
  });
});
