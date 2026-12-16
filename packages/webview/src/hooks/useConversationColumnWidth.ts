import {
  useCallback,
  useEffect,
  useSyncExternalStore,
  type RefObject,
} from "react";
import {
  getConversationWidth,
  setConversationWidth,
  subscribeConversationWidths,
  type ConversationWidthScope,
} from "../muse/conversationWidth";
import { defaultConversationWidth } from "../muse/panelFit";

/**
 * Resolve the conversation column width for one surface.
 *
 * A saved width wins. Before the first drag (or first open after upgrading)
 * the width falls back to the same half-column default the old dock-width
 * planner used, and that default is saved when the dock is open so reopening
 * keeps the conversation width rather than recomputing it from the window.
 */
export function useConversationColumnWidth({
  scope,
  open,
  chatColumnWidth,
  chatMinWidth,
  containerRef,
}: {
  scope: ConversationWidthScope;
  /** The dock is open, so the conversation column is split with it. */
  open: boolean;
  /** Measured width of the chat container (chat + dock). */
  chatColumnWidth: number;
  chatMinWidth: number;
  containerRef: RefObject<HTMLDivElement | null>;
}) {
  const saved = useSyncExternalStore(
    subscribeConversationWidths,
    () => getConversationWidth(scope),
    () => getConversationWidth(scope),
  );

  const measured = containerRef.current?.clientWidth || chatColumnWidth;
  const fallback = open ? defaultConversationWidth(measured, chatMinWidth) : null;
  const width = saved ?? fallback ?? chatMinWidth;

  useEffect(() => {
    if (!open || saved !== null) return;
    const containerW = containerRef.current?.clientWidth ?? 0;
    if (!(containerW > 0)) return;
    const next = defaultConversationWidth(containerW, chatMinWidth);
    if (next !== null) setConversationWidth(scope, next);
  }, [
    open,
    saved,
    chatColumnWidth,
    chatMinWidth,
    scope,
    containerRef,
  ]);

  const onWidthChange = useCallback(
    (next: number) => setConversationWidth(scope, next),
    [scope],
  );

  return { width, onWidthChange };
}
