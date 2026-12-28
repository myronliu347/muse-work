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

/**
 * A real pointer is held down somewhere in the document. Layout changes can
 * also come from window resizes and imperative width seeding; those must not
 * start (or restart) a drag.
 */
let pointerHeld = false;

function onPointerDown(): void {
  pointerHeld = true;
}

/**
 * Runs in the bubble phase so react-resizable-panels' capture-phase pointerup
 * handler commits the final layout (and fires onLayoutChanged) first. If the
 * final layout equals the last reported one, that callback is skipped; ending
 * here still clears the body state whenever the pointer is actually released.
 */
function onPointerEnd(): void {
  pointerHeld = false;
  endPanelDrag();
}

function onWindowBlur(): void {
  pointerHeld = false;
  endPanelDrag();
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  document.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("pointerup", onPointerEnd);
  window.addEventListener("pointercancel", onPointerEnd);
  window.addEventListener("blur", onWindowBlur);
  window.addEventListener("pagehide", onWindowBlur);
}

/**
 * Called on every layout change while a separator is being dragged.
 *
 * Pass `fromLayoutChange` from a Group `onLayoutChange` callback: layout
 * updates that happen without a held pointer (window resize, imperative
 * resize, post-drag re-seeding) are ignored instead of leaving the global
 * resize cursor on.
 */
export function beginPanelDrag(
  axis: "x" | "y" = "x",
  options?: { fromLayoutChange?: boolean },
): void {
  if (options?.fromLayoutChange && !pointerHeld) return;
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
