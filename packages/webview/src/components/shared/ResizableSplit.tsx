import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  Group,
  Panel,
  Separator,
  usePanelRef,
} from "react-resizable-panels";
import { beginPanelDrag, endPanelDrag } from "../../muse/panelDrag";

export interface ResizableSplitProps {
  /** Which side the measured column is on. */
  side: "start" | "end";
  /**
   * Which column keeps its pixel size when the container resizes.
   * - "side": a sidebar keeps its saved width and the content absorbs the change.
   * - "content": the conversation keeps its width and the dock/side column absorbs it.
   */
  fixed?: "side" | "content";
  /**
   * Which column `width`, `minWidth` and `maxWidth` describe.
   * Defaults to "side" so sidebar callers keep their existing meaning.
   */
  sized?: "side" | "content";
  /** Committed width of the sized column, in pixels. */
  width: number;
  /** Minimum width of the sized column, in pixels. */
  minWidth: number;
  /** Maximum width of the sized column, in pixels. */
  maxWidth?: number;
  /** Minimum width of the content column, in pixels. */
  contentMinWidth?: number;
  /** Minimum width of the side column when the content column is sized. */
  sideMinWidth?: number;
  /** Called once when a user drag or keyboard resize finishes. */
  onWidthChange: (width: number) => void;
  /** Called on every layout change while dragging (CSS-only live preview). */
  onWidthPreview?: (width: number) => void;
  /** Re-seed when a hidden tab/slot becomes visible. */
  visible?: boolean;

  className?: string;
  style?: CSSProperties;
  sideClassName?: string;
  sideStyle?: CSSProperties;
  contentClassName?: string;
  contentStyle?: CSSProperties;
  separatorClassName?: string;
  separatorStyle?: CSSProperties;
  separatorTestId?: string;
  separatorLabel?: string;
  /** Hide the splitter (e.g. a collapsed sidebar) while keeping the group mounted. */
  separatorHidden?: boolean;
  /** Test id / accessible name for the side Panel wrapper. */
  sideTestId?: string;
  sideAriaLabel?: string;
  groupTestId?: string;
  disabled?: boolean;

  /** The content column. */
  children: ReactNode;
  /** The side column. */
  sideContent: ReactNode;
}

/**
 * A horizontal two-column layout driven by react-resizable-panels.
 *
 * The persisted widths in Muse Work are pixels (panel snapshots, localStorage,
 * dock widths), while the library's layout state is percentage based. This
 * wrapper keeps the pixel value authoritative: it seeds the side Panel from
 * `width`, keeps the side Panel at its pixel size on container resizes, and
 * reports the pixel size back once a gesture ends. Programmatic syncing is
 * ignored by the persistence callback so external width changes cannot echo
 * back into the store.
 */
export function ResizableSplit({
  side,
  fixed,
  sized = "side",
  width,
  minWidth,
  maxWidth,
  contentMinWidth,
  sideMinWidth,
  onWidthChange,
  onWidthPreview,
  visible,
  className,
  style,
  sideClassName,
  sideStyle,
  contentClassName,
  contentStyle,
  separatorClassName,
  separatorStyle,
  separatorTestId,
  separatorLabel,
  separatorHidden,
  sideTestId,
  sideAriaLabel,
  groupTestId,
  disabled,
  children,
  sideContent,
}: ResizableSplitProps) {
  const sidePanelRef = usePanelRef();
  const contentPanelRef = usePanelRef();
  const groupElRef = useRef<HTMLDivElement | null>(null);
  const [measured, setMeasured] = useState(false);
  const baseId = useId();
  const panelId = `${baseId}-side`;
  const contentId = `${baseId}-content`;
  const separatorId = `${baseId}-separator`;
  const fixedBehavior = fixed ?? sized;
  const sizedPanelRef =
    sized === "content" ? contentPanelRef : sidePanelRef;

  // Keep resizing off until the group has real geometry. Besides avoiding
  // work in hidden tab slots, this keeps jsdom (where every rect is zero)
  // from treating the unlaid-out panel edges as resize hit targets.
  useLayoutEffect(() => {
    const el = groupElRef.current;
    if (!el) return;
    const check = () => {
      const rect = el.getBoundingClientRect();
      setMeasured(rect.width > 0 && rect.height > 0);
    };
    check();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const effectiveMax =
    maxWidth !== undefined && Number.isFinite(maxWidth) && maxWidth > 0
      ? maxWidth
      : undefined;
  const effectiveMin =
    effectiveMax !== undefined ? Math.min(minWidth, effectiveMax) : minWidth;
  const target =
    effectiveMax !== undefined
      ? Math.min(effectiveMax, Math.max(effectiveMin, width))
      : Math.max(effectiveMin, width);

  // Follow external width changes (first-open planning, clamping, reset) and
  // re-seed a tab that was hidden behind display:none while the value moved.
  useLayoutEffect(() => {
    const handle = sizedPanelRef.current;
    if (!handle) return;
    const current = handle.getSize().inPixels;
    if (Math.abs(current - target) > 0.5) handle.resize(target);
  }, [sizedPanelRef, target, visible, side, fixedBehavior, sized]);

  const handleLayoutChange = () => {
    beginPanelDrag();
    if (!onWidthPreview) return;
    const current = sizedPanelRef.current?.getSize().inPixels ?? 0;
    if (current > 0) onWidthPreview(Math.round(current));
  };

  const handleLayoutChanged = (
    _layout: unknown,
    meta: { isUserInteraction?: boolean },
  ) => {
    endPanelDrag();
    if (!meta.isUserInteraction) return;
    const current = sizedPanelRef.current?.getSize().inPixels ?? 0;
    if (current > 0) onWidthChange(Math.round(current));
  };

  const sidePanel = (
    <Panel
      id={panelId}
      panelRef={sidePanelRef}
      {...(sized === "side"
        ? {
            defaultSize: target,
            minSize: effectiveMin,
            ...(effectiveMax !== undefined ? { maxSize: effectiveMax } : {}),
          }
        : {
            minSize: sideMinWidth ?? 0,
          })}
      groupResizeBehavior={
        fixedBehavior === "side"
          ? "preserve-pixel-size"
          : "preserve-relative-size"
      }
      className={sideClassName}
      style={{ overflow: "hidden", ...sideStyle }}
      data-testid={sideTestId}
      aria-label={sideAriaLabel}
    >
      {sideContent}
    </Panel>
  );

  const contentPanel = (
    <Panel
      id={contentId}
      panelRef={contentPanelRef}
      {...(sized === "content"
        ? {
            defaultSize: target,
            minSize: effectiveMin,
            ...(effectiveMax !== undefined ? { maxSize: effectiveMax } : {}),
          }
        : {
            minSize: contentMinWidth ?? 0,
          })}
      groupResizeBehavior={
        fixedBehavior === "content"
          ? "preserve-pixel-size"
          : "preserve-relative-size"
      }
      className={contentClassName}
      style={{ overflow: "hidden", ...contentStyle }}
    >
      {children}
    </Panel>
  );

  return (
    <Group
      orientation="horizontal"
      className={className}
      style={style}
      elementRef={groupElRef}
      data-testid={groupTestId}
      disabled={disabled || !measured}
      onLayoutChange={handleLayoutChange}
      onLayoutChanged={handleLayoutChanged}
    >
      {side === "start" ? sidePanel : contentPanel}
      <Separator
        id={separatorId}
        className={separatorClassName}
        style={{ ...separatorStyle, ...(separatorHidden ? { display: "none" } : {}) }}
        data-testid={separatorTestId}
        aria-label={separatorLabel}
      />
      {side === "start" ? contentPanel : sidePanel}
    </Group>
  );
}
