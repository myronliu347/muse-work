/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  beginPanelDrag,
  endPanelDrag,
  isPanelDragging,
  onPanelDragEnd,
} from "../../src/muse/panelDrag";

afterEach(() => {
  endPanelDrag();
  document.body.className = "";
});

describe("panel drag signal", () => {
  it("locks the column cursor and notifies once after the gesture ends", () => {
    const listener = vi.fn();
    const unsubscribe = onPanelDragEnd(listener);

    beginPanelDrag();
    expect(isPanelDragging()).toBe(true);
    expect(document.body.classList.contains("is-panel-resizing")).toBe(true);
    beginPanelDrag();
    expect(listener).not.toHaveBeenCalled();

    endPanelDrag();
    expect(isPanelDragging()).toBe(false);
    expect(document.body.classList.contains("is-panel-resizing")).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);

    endPanelDrag();
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("distinguishes a vertical split by its row cursor class", () => {
    beginPanelDrag("y");
    expect(document.body.classList.contains("is-panel-resizing-row")).toBe(true);
    expect(document.body.classList.contains("is-panel-resizing")).toBe(false);
    endPanelDrag();
    expect(document.body.classList.contains("is-panel-resizing-row")).toBe(false);
  });
});
