/**
 * Shared "a panel separator is being dragged" signal.
 *
 * Layout measurements (chat column width, left pane width) used to be skipped
 * during a drag because every frame re-rendered the conversation. The layouts
 * now come from react-resizable-panels, so the wrapper components report that
 * fact here. Measurements still only re-read the layout once, when the gesture
 * ends.
 */

let dragging = false;
const endListeners = new Set<() => void>();

/** Called on every layout change while a separator is being dragged. */
export function beginPanelDrag(axis: "x" | "y" = "x"): void {
  dragging = true;
  document.body.classList.add(
    axis === "y" ? "is-panel-resizing-row" : "is-panel-resizing",
  );
}

/** Called once a layout change has been committed (pointer/keyboard release). */
export function endPanelDrag(): void {
  if (!dragging) return;
  dragging = false;
  document.body.classList.remove(
    "is-panel-resizing",
    "is-panel-resizing-row",
  );
  for (const listener of endListeners) listener();
}

/** True while any separator is being dragged. */
export function isPanelDragging(): boolean {
  return dragging;
}

/**
 * Fires once when the last gesture ends, so measurement observers can re-read
 * the layout a single time instead of per frame during the drag.
 */
export function onPanelDragEnd(listener: () => void): () => void {
  endListeners.add(listener);
  return () => {
    endListeners.delete(listener);
  };
}
