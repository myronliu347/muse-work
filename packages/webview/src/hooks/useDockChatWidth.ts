import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { clampDockWidth } from "../muse/layout";

/**
 * Pin the chat column while a dock column is open. Window resizes then land
 * in the dock instead of the conversation; chat only changes when the dock is
 * opened, closed, dragged, or the surface switches to another session.
 */
export function useDockChatWidth({
  open,
  dockWidth,
  chatColumnWidth,
  chatMinWidth,
  chatContainerRef,
  resetKey = null,
}: {
  open: boolean;
  /** Committed width of the dock column. */
  dockWidth: number;
  /** Measured width of the panel that hosts chat + dock. */
  chatColumnWidth: number;
  /** Conversation floor (may include the overlay-sidebar inset). */
  chatMinWidth: number;
  chatContainerRef: RefObject<HTMLDivElement | null>;
  /** Changing key re-measures the chat column for the new surface. */
  resetKey?: string | null;
}) {
  const [chatPaneWidth, setChatPaneWidth] = useState<number | null>(null);
  const lastResetKey = useRef(resetKey);

  useLayoutEffect(() => {
    const keyChanged = lastResetKey.current !== resetKey;
    lastResetKey.current = resetKey;
    if (!open) {
      setChatPaneWidth(null);
      return;
    }
    setChatPaneWidth((current) => {
      if (!keyChanged && current != null) return current;
      const frame = chatContainerRef.current?.clientWidth ?? 0;
      const containerW = frame > 0 ? frame : chatColumnWidth;
      if (!(containerW > 0)) return null;
      const px = clampDockWidth(
        dockWidth,
        Math.max(0, containerW - chatMinWidth),
      );
      if (!(px > 0)) return null;
      return Math.max(0, Math.round(containerW - px));
    });
  }, [
    open,
    dockWidth,
    chatColumnWidth,
    chatMinWidth,
    resetKey,
    chatContainerRef,
  ]);

  const pinChatPane = useCallback(
    (width: number) => {
      const frame = chatContainerRef.current?.clientWidth ?? 0;
      if (!(frame > 0)) return;
      setChatPaneWidth(Math.max(0, Math.round(frame - width)));
    },
    [chatContainerRef],
  );

  return { chatPaneWidth, pinChatPane };
}
