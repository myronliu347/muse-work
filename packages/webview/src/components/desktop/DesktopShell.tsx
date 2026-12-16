import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Group,
  Panel,
  Separator,
  type GroupImperativeHandle,
} from "react-resizable-panels";
import { beginPanelDrag, endPanelDrag, isPanelDragging } from "../../muse/panelDrag";
import { ChatApp } from "../ChatApp";
import { DesktopSidebar, SESSION_DRAG_MIME, resolveSidebarSessions } from "./DesktopSidebar";
import { DesktopSessionList } from "./DesktopSessionList";
import { AutomationsPage } from "../automation/AutomationsPage";
import { SkillsPage } from "../skills/SkillsPage";
import ConfigDialog, {
  settingsPageLeaveBlocked,
  type ConfigDialogHandle,
} from "../dialogs/ConfigDialog";
import {
  notifyFocusedPaneNewSession,
  registerDesktopNewSessionOpener,
} from "../../muse/desktopNewSessionNav";
import { registerDesktopSettingsOpener } from "../../muse/desktopSettingsNav";
import { getHostCapabilities } from "../../muse/hostCapabilities";
import { ShellSurfaceProvider, type ShellSurface } from "./shellSurface";
import {
  BotWorkspaceProvider,
  useBotWorkspaceController,
  type BotWorkspaceContextValue,
} from "./BotTabs";
import type { MuseApiClient } from "../../muse/apiClient";
import type {
  ConfigurationData,
  DesktopHostProps,
  DesktopPane,
  OpenPaneOptions,
  VsCodeApi,
} from "../../types";
import "../../styles/DesktopApp.css";
import {
  DESKTOP_SIDEBAR_WIDTH,
  MIN_PANE_WIDTH,
  minPaneWidth,
} from "../../muse/layout";
import { useDesktopSidebarCollapsed } from "../../hooks/useDesktopSidebarCollapsed";
import { useDesktopSessionListWidth } from "../../hooks/useDesktopSidebarWidth";
import { DesktopSidebarToggle } from "./DesktopSidebarToggle";
import { AssistantNotice } from "../assistant/museBotNotice";

/** Minimum height of a pane row; splitting into two rows needs 2× this and
    the row separator clamps to it (the desktop host enforces the same limit). */
const MIN_ROW_HEIGHT = 280;
const PANE_DRAG_MIME = "application/x-muse-pane";

/** Host ratios → react-resizable-panels layout percentages for one row. */
function paneLayoutPercentages(rowPanes: DesktopPane[]): Record<string, number> {
  const widths = rowPanes.map((pane) =>
    typeof pane.width === "number" && pane.width > 0 ? pane.width : null,
  );
  const known = widths.every((width) => width !== null);
  const raw = known
    ? widths.map((width) => width as number)
    : rowPanes.map(() => 1 / Math.max(1, rowPanes.length));
  const sum = raw.reduce((total, width) => total + width, 0);
  const layout: Record<string, number> = {};
  rowPanes.forEach((pane, index) => {
    layout[pane.paneId] =
      sum > 0 ? (raw[index] / sum) * 100 : 100 / rowPanes.length;
  });
  return layout;
}

type DropZone = "above" | "below";

interface DesktopShellProps {
  vscode: VsCodeApi;
  host: DesktopHostProps;
  onLogin?: () => void;
  isAuthenticated?: boolean;
  configurationData?: ConfigurationData;
  configurationLoading?: boolean;
  configurationError?: string;
  onConfigurationSave?: (config: ConfigurationData) => void;
  /** Issue 侧栏分组（与 host.issueGroups 同源，可由父组件显式传入）。 */
  issueGroups?: DesktopHostProps["issueGroups"];
  onNewIssue?: () => void;
  onOpenPlanning?: (issueId: string) => void;
  onSelectIssue?: (issueId: string) => void;
  onCompleteIssue?: (issueId: string, note: string) => void;
  onCancelIssue?: (issueId: string, note: string) => void;
  api: MuseApiClient;
  postToHost: (message: Record<string, unknown>) => void;
  /** 外层 ChatApp 持有的标签状态。传入后本壳不再挂第二份 controller。 */
  workspace?: BotWorkspaceContextValue;
}

/**
 * Desktop split-view layout: sidebar on the left, up to two rows of chat
 * panes in the middle, preview pane (owned by the single-pane ChatApp) on the
 * right.
 *
 * Rendered when the host pushes ≥1 pane via `desktopPanes`. ChatApp delegates
 * here; for each pane it renders one paneId-scoped ChatApp instance, which
 * filters host pushes by paneId and tags outgoing commands with it.
 *
 * The layout itself is host-authoritative: Cmd/Ctrl+Click on a sidebar session
 * appends a pane to the focused pane's row (`desktopOpenPane`), dragging a
 * sidebar session onto a pane gap inserts there, dragging a pane header
 * reorders within a row or moves across rows (`desktopMovePane`), dragging a
 * pane/session onto the top or bottom edge band of a single-row layout splits
 * it into two rows (VS Code-style translucent drop zone), and dragging a
 * separator resizes the adjacent pair (`desktopResizePanes`) or the two rows
 * (`desktopResizePaneRows`), with a live local preview. The webview never
 * applies the new order or sizes on its own — it waits for `desktopPanes`.
 */
export const DesktopShell: React.FC<DesktopShellProps> = (props) => {
  const { workspace, ...rest } = props;
  if (workspace) {
    return <DesktopShellView {...rest} workspace={workspace} />;
  }
  return <DesktopShellWorkspaceOwner {...rest} />;
};

const DesktopShellWorkspaceOwner: React.FC<
  Omit<DesktopShellProps, "workspace">
> = (props) => {
  const issueIds = useMemo(
    () => props.host.issueGroups?.map((group) => group.issueId) ?? [],
    [props.host.issueGroups],
  );
  const viewableIssueIds = useMemo(
    () => props.host.closedIssueGroups?.map((group) => group.issueId) ?? [],
    [props.host.closedIssueGroups],
  );
  const workspace = useBotWorkspaceController(
    props.host.issueGroups?.[0]?.issueId ?? null,
    issueIds,
    viewableIssueIds,
  );
  return <DesktopShellView {...props} workspace={workspace} />;
};

const DesktopShellView: React.FC<
  DesktopShellProps & { workspace: BotWorkspaceContextValue }
> = ({
  vscode,
  host,
  onLogin,
  isAuthenticated,
  configurationData,
  configurationLoading = false,
  configurationError,
  onConfigurationSave,
  api,
  postToHost,
  workspace,
}) => {
  const capabilities = getHostCapabilities();
  const panes: DesktopPane[] = useMemo(() => host.panes ?? [], [host.panes]);
  const sidebarWidth = DESKTOP_SIDEBAR_WIDTH;
  const { collapsed: sidebarCollapsed } = useDesktopSidebarCollapsed();
  const { width: sessionListWidth, setWidth: setSessionListWidth } =
    useDesktopSessionListWidth();
  const layoutSidebarWidth = sidebarWidth;
  const [shellView, setShellView] = useState<ShellSurface>("assistant");
  const settingsPageRef = useRef<ConfigDialogHandle>(null);
  useLayoutEffect(() => {
    return registerDesktopSettingsOpener(() => {
      setShellView("settings");
    });
  }, []);
  useLayoutEffect(() => {
    return registerDesktopNewSessionOpener(() => {
      setShellView("sessions");
      notifyFocusedPaneNewSession();
      vscode.postMessage({ command: "newSession" });
    });
  }, [vscode]);
  const sessionListInset =
    shellView === "sessions" && !sidebarCollapsed ? sessionListWidth : 0;
  const contentInset = layoutSidebarWidth + sessionListInset;
  const focusedPaneId = host.focusedPaneId ?? panes[0]?.paneId ?? null;
  // Panes grouped by row (0 = top, 1 = bottom); the host guarantees row 0 is
  // non-empty and at most two rows exist.
  const paneRows: DesktopPane[][] = [[], []];
  for (const p of panes) paneRows[p.row === 1 ? 1 : 0].push(p);
  if (paneRows[1].length === 0) paneRows.pop();
  const hasTwoRows = paneRows.length === 2;

  const [dropIndicator, setDropIndicator] = useState<{
    row: number;
    x: number;
  } | null>(null);
  // VS Code-style translucent overlay while hovering an edge band (only in a
  // single-row layout): drop splits the layout into two rows.
  const [dropZone, setDropZone] = useState<DropZone | null>(null);
  const rowsContainerRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<(HTMLDivElement | null)[]>([]);
  const paneNodes = useRef(new Map<string, HTMLDivElement>());
  const rowGroupRefs = useRef<(GroupImperativeHandle | null)[]>([]);
  const rowStackRef = useRef<GroupImperativeHandle | null>(null);
  const [panesMeasured, setPanesMeasured] = useState(false);

  useLayoutEffect(() => {
    const el = rowsContainerRef.current;
    if (!el) return;
    const check = () => {
      const rect = el.getBoundingClientRect();
      setPanesMeasured(rect.width > 0 && rect.height > 0);
    };
    check();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [shellView, panes.length]);
  // Insertion boundary (row + gap index) tracked while a pane/session drags.
  const dropBoundary = useRef<{ row: number; index: number } | null>(null);

  const showHint = useCallback(
    (text: string) => {
      // Route local validations (min-size refusals) through the host's global
      // toast so desktop hints share one presentation with host failures.
      vscode.postMessage({ command: "desktopShowHint", text });
    },
    [vscode],
  );

  const clearDragFeedback = useCallback(() => {
    dropBoundary.current = null;
    setDropIndicator(null);
    setDropZone(null);
  }, []);

  const canAddPane = useCallback(
    (row: number): boolean => {
      const rowCount = panes.filter(
        (p) => (p.row === 1 ? 1 : 0) === row,
      ).length;
      const rowWidth =
        rowRefs.current[row]?.getBoundingClientRect().width ??
        window.innerWidth;
      return (
        rowWidth >=
        sidebarWidth + MIN_PANE_WIDTH * (rowCount + 1)
      );
    },
    [panes, sidebarWidth],
  );

  const canSplitRows = useCallback((): boolean => {
    const height =
      rowsContainerRef.current?.getBoundingClientRect().height ??
      window.innerHeight;
    return height / 2 >= MIN_ROW_HEIGHT;
  }, []);

  const rowOfPane = useCallback(
    (paneId: string): 0 | 1 => {
      return panes.find((p) => p.paneId === paneId)?.row === 1 ? 1 : 0;
    },
    [panes],
  );

  // Cmd/Ctrl+Click on a sidebar session or a sidebar drag-drop — guarded by
  // the same min-size rules the host applies, so the refusal hint shows
  // without a round trip. An already-visible session skips the gates: the
  // host just focuses its pane instead of adding one. A drag drop names its
  // target row and is honored like a pane move (the row scrolls horizontally
  // below the min width). A click (no explicit target) spills into the other
  // row when the focused row is full — creating the second row when only one
  // exists — and refuses only when nothing fits.
  const handleOpenPane = useCallback(
    (workdir: string, sessionId: string, opts?: OpenPaneOptions) => {
      if (!panes.some((p) => p.sessionId === sessionId)) {
        if (opts?.newRow && !hasTwoRows) {
          if (!canSplitRows()) {
            showHint("窗口高度不足，无法拆分为两行");
            return;
          }
        } else if (
          opts?.row === undefined &&
          opts?.newRow === undefined &&
          !canAddPane(rowOfPane(focusedPaneId ?? ""))
        ) {
          const focusedRow = rowOfPane(focusedPaneId ?? "");
          if (!hasTwoRows) {
            if (!canSplitRows()) {
              showHint("空间不足，无法添加更多分屏");
              return;
            }
            host.onOpenPane(workdir, sessionId, { ...opts, newRow: "below" });
            return;
          }
          const otherRow = focusedRow === 0 ? 1 : 0;
          if (!canAddPane(otherRow)) {
            showHint("窗口宽度不足，无法添加更多分屏");
            return;
          }
          host.onOpenPane(workdir, sessionId, { ...opts, row: otherRow });
          return;
        }
      }
      host.onOpenPane(workdir, sessionId, opts);
    },
    [
      canAddPane,
      canSplitRows,
      focusedPaneId,
      hasTwoRows,
      host,
      panes,
      rowOfPane,
      showHint,
    ],
  );

  const handleFocusPane = useCallback(
    (paneId: string) => {
      if (paneId === focusedPaneId) return;
      vscode.postMessage({ command: "desktopFocusPane", paneId });
    },
    [focusedPaneId, vscode],
  );

  const handleClosePane = useCallback(
    (paneId: string) => {
      vscode.postMessage({ command: "desktopClosePane", paneId });
    },
    [vscode],
  );

  // The pane header is rendered inside each pane-scoped ChatApp (a shared
  // component), so the reorder drag source is wired imperatively here rather
  // than threading drag props through the shared chat tree.
  useLayoutEffect(() => {
    const disposers: Array<() => void> = [];
    panes.forEach((pane) => {
      const header = paneNodes.current
        .get(pane.paneId)
        ?.querySelector<HTMLElement>(".chat-header");
      if (!header) return;
      header.draggable = true;
      // A press that begins on an interactive header child (panel toggle,
      // popup menu items) must stay a click: any pointer movement during the
      // press would otherwise start a pane drag and swallow the click.
      // dragstart is dispatched to the draggable header itself, so the press
      // target is recorded on mousedown and the drag is vetoed here.
      let pressTarget: EventTarget | null = null;
      const onMouseDown = (e: MouseEvent) => {
        pressTarget = e.target;
      };
      const onDragStart = (e: DragEvent) => {
        if (!e.dataTransfer) return;
        if (
          pressTarget instanceof Element &&
          pressTarget.closest(
            'button, a, input, select, textarea, [role="button"]',
          )
        ) {
          e.preventDefault();
          return;
        }
        e.dataTransfer.setData(
          PANE_DRAG_MIME,
          JSON.stringify({ paneId: pane.paneId }),
        );
        try {
          e.dataTransfer.effectAllowed = "move";
        } catch {
          // jsdom's DataTransfer polyfill exposes a read-only effectAllowed.
        }
      };
      const onDragEnd = () => {
        pressTarget = null;
        clearDragFeedback();
      };
      header.addEventListener("mousedown", onMouseDown);
      header.addEventListener("dragstart", onDragStart);
      header.addEventListener("dragend", onDragEnd);
      disposers.push(() => {
        header.removeEventListener("mousedown", onMouseDown);
        header.removeEventListener("dragstart", onDragStart);
        header.removeEventListener("dragend", onDragEnd);
        header.draggable = false;
      });
    });
    return () => disposers.forEach((dispose) => dispose());
  }, [panes, clearDragFeedback]);

  // Records the insertion boundary in a row and places the marker at markerX
  // (viewport coordinates), converted into row-content coordinates.
  const showDropIndicator = useCallback(
    (row: number, boundary: number, markerX: number) => {
      const rowEl = rowRefs.current[row];
      if (!rowEl) return;
      dropBoundary.current = { row, index: boundary };
      const rowRect = rowEl.getBoundingClientRect();
      // Center the 2px bar on the boundary, clamped inside the content box: an
      // absolutely positioned child past the right content edge would extend the
      // row's scrollable overflow, surfacing a horizontal scrollbar and pushing
      // the bar itself out of view.
      const x = markerX - rowRect.left + rowEl.scrollLeft - 1;
      const maxX = rowEl.scrollWidth - 2;
      setDropZone(null);
      setDropIndicator({ row, x: Math.max(0, Math.min(x, maxX)) });
    },
    [],
  );

  // In a single-row layout the top/bottom edge bands are drop zones that
  // split the layout into two rows. Returns the zone and updates the overlay,
  // or null (and clears the overlay) when the pointer is mid-row or splitting
  // is impossible.
  const updateEdgeZone = useCallback(
    (e: React.DragEvent, enabled: boolean): DropZone | null => {
      if (!enabled || hasTwoRows) return null;
      const rowEl = rowRefs.current[0];
      if (!rowEl) return null;
      const rect = rowEl.getBoundingClientRect();
      const band = Math.max(48, rect.height * 0.25);
      const zone: DropZone | null =
        e.clientY < rect.top + band
          ? "above"
          : e.clientY > rect.bottom - band
            ? "below"
            : null;
      if (!zone) {
        setDropZone(null);
        return null;
      }
      if (!canSplitRows()) {
        setDropZone(null);
        showHint("窗口高度不足，无法拆分为两行");
        return null;
      }
      dropBoundary.current = null;
      setDropIndicator(null);
      setDropZone(zone);
      return zone;
    },
    [canSplitRows, hasTwoRows, showHint],
  );

  const handlePaneDragOver = useCallback(
    (e: React.DragEvent, row: number, index: number) => {
      if (!e.dataTransfer.types.includes(PANE_DRAG_MIME)) return;
      e.preventDefault();
      // Splitting the only pane into its own row is a no-op — hide the zone.
      if (updateEdgeZone(e, panes.length > 1)) return;
      try {
        e.dataTransfer.dropEffect = "move";
      } catch {
        // jsdom's DataTransfer polyfill exposes a read-only dropEffect.
      }
      const rowPanes = panes.filter((p) => (p.row === 1 ? 1 : 0) === row);
      const pane = rowPanes[index];
      const paneEl = pane ? paneNodes.current.get(pane.paneId) : undefined;
      if (!paneEl) return;
      const rect = paneEl.getBoundingClientRect();
      const before = e.clientX < rect.left + rect.width / 2;
      showDropIndicator(
        row,
        before ? index : index + 1,
        before ? rect.left : rect.right,
      );
    },
    [panes, showDropIndicator, updateEdgeZone],
  );

  const handleSeparatorDragOver = useCallback(
    (e: React.DragEvent, row: number, boundary: number) => {
      if (!e.dataTransfer.types.includes(PANE_DRAG_MIME)) return;
      e.preventDefault();
      try {
        e.dataTransfer.dropEffect = "move";
      } catch {
        // jsdom's DataTransfer polyfill exposes a read-only dropEffect.
      }
      setDropZone(null);
      showDropIndicator(
        row,
        boundary,
        e.currentTarget.getBoundingClientRect().left,
      );
    },
    [showDropIndicator],
  );

  const handlePaneDrop = useCallback(
    (e: React.DragEvent, row: number) => {
      const raw = e.dataTransfer.getData(PANE_DRAG_MIME);
      if (!raw) return;
      e.preventDefault();
      const zone = dropZone;
      const boundary = dropBoundary.current;
      clearDragFeedback();
      try {
        const { paneId } = JSON.parse(raw);
        if (!paneId) return;
        if (zone) {
          vscode.postMessage({
            command: "desktopMovePane",
            paneId,
            newRow: zone,
          });
          return;
        }
        if (!boundary || boundary.row !== row) return;
        const fromRow = rowOfPane(paneId);
        const rowPanes = panes.filter((p) => (p.row === 1 ? 1 : 0) === row);
        let toIndex = boundary.index;
        // The boundary refers to the current row order; after pulling the
        // dragged pane out, boundaries to its right shift one slot left.
        if (fromRow === row) {
          const fromIndex = rowPanes.findIndex((p) => p.paneId === paneId);
          if (toIndex > fromIndex && fromIndex !== -1) toIndex -= 1;
          if (toIndex === fromIndex) return;
        }
        vscode.postMessage({
          command: "desktopMovePane",
          paneId,
          toRow: row,
          toIndex,
        });
      } catch {
        // Not a pane payload — ignore.
      }
    },
    [vscode, dropZone, clearDragFeedback, rowOfPane, panes],
  );

  // Sidebar session drags are handled at row level (pane/separator dragovers
  // ignore the session MIME and let the event bubble up here). The insertion
  // boundary follows the same midpoint rule as pane-header drags: hovering a
  // pane's left half inserts before it, right half after it; gaps between
  // panes snap to that boundary; past the last pane appends at the right end.
  const handleSessionDragOver = useCallback(
    (e: React.DragEvent, row: number) => {
      if (!e.dataTransfer.types.includes(SESSION_DRAG_MIME)) return;
      e.preventDefault();
      if (updateEdgeZone(e, true)) return;
      try {
        e.dataTransfer.dropEffect = "copy";
      } catch {
        // jsdom's DataTransfer polyfill exposes a read-only dropEffect.
      }
      const rowPanes = panes.filter((p) => (p.row === 1 ? 1 : 0) === row);
      for (let i = 0; i < rowPanes.length; i += 1) {
        const el = paneNodes.current.get(rowPanes[i].paneId);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (e.clientX < rect.left) {
          // In the gap before this pane.
          showDropIndicator(row, i, rect.left);
          return;
        }
        if (e.clientX <= rect.right) {
          const before = e.clientX < rect.left + rect.width / 2;
          showDropIndicator(
            row,
            before ? i : i + 1,
            before ? rect.left : rect.right,
          );
          return;
        }
        // Past this pane — keep looking (covers inter-pane gaps).
      }
      const lastEl = paneNodes.current.get(
        rowPanes[rowPanes.length - 1]?.paneId,
      );
      if (lastEl)
        showDropIndicator(
          row,
          rowPanes.length,
          lastEl.getBoundingClientRect().right,
        );
    },
    [panes, showDropIndicator, updateEdgeZone],
  );

  const handleSessionDrop = useCallback(
    (e: React.DragEvent, row: number) => {
      const raw = e.dataTransfer.getData(SESSION_DRAG_MIME);
      if (!raw) return;
      e.preventDefault();
      const zone = dropZone;
      const boundary = dropBoundary.current;
      clearDragFeedback();
      try {
        const { workdir, sessionId } = JSON.parse(raw);
        if (!workdir || !sessionId) return;
        if (zone) {
          handleOpenPane(workdir, sessionId, { newRow: zone });
          return;
        }
        handleOpenPane(workdir, sessionId, {
          row: row === 1 ? 1 : 0,
          insertionIndex:
            boundary && boundary.row === row ? boundary.index : undefined,
        });
      } catch {
        // Not a session payload — ignore.
      }
    },
    [dropZone, clearDragFeedback, handleOpenPane],
  );

  // Clear the indicator/zone when the drag leaves a row entirely.
  const handleRowDragLeave = useCallback(
    (e: React.DragEvent, row: number) => {
      const next = e.relatedTarget;
      if (next instanceof Node && rowRefs.current[row]?.contains(next)) return;
      clearDragFeedback();
    },
    [clearDragFeedback],
  );

  // Sidebar drags end on the sidebar item (no drop on a row) — clear the
  // indicator from anywhere. The pane-header dragend does the same for its
  // own drag; this is the backstop for every source.
  useEffect(() => {
    document.addEventListener("dragend", clearDragFeedback);
    return () => document.removeEventListener("dragend", clearDragFeedback);
  }, [clearDragFeedback]);

  const focusedSessionId = panes.find(
    (p) => p.paneId === focusedPaneId,
  )?.sessionId;
  // Every session shown in a pane is highlighted in the sidebar — the focused
  // one strongly (current), the rest weakly. New-session panes carry no id.
  const visibleSessionIds = panes
    .map((p) => p.sessionId)
    .filter((id): id is string => id != null);
  // 顶栏菜单占住选中时，会话和待办不再同时亮着。
  const menuOwnsSelection =
    shellView === "assistant" ||
    shellView === "automations" ||
    shellView === "skills" ||
    shellView === "settings";

  const paneLayoutKey = paneRows
    .map((rowPanes) =>
      rowPanes.map((pane) => `${pane.paneId}:${pane.width ?? ""}`).join(","),
    )
    .join("|");
  const rowHeightsKey = hasTwoRows
    ? `${host.rowHeights?.[0] ?? ""}:${host.rowHeights?.[1] ?? ""}`
    : "single";

  // The host owns pane order and ratios; mirror its ratios into each row's
  // Group after a push. Skipped mid-drag so a host echo cannot snap the panes
  // back under the pointer.
  useEffect(() => {
    if (isPanelDragging()) return;
    // Let the Group register its new Panel(s) before writing a layout; adding
    // a pane makes the group update its item list in the same commit.
    queueMicrotask(() => {
      paneRows.forEach((rowPanes, rowIdx) => {
        const group = rowGroupRefs.current[rowIdx];
        if (!group) return;
        group.setLayout(paneLayoutPercentages(rowPanes));
      });
    });
  }, [paneLayoutKey]);

  useEffect(() => {
    if (isPanelDragging() || !hasTwoRows) return;
    const heights = host.rowHeights;
    const top = heights && heights.length === 2 ? heights[0] : 0.5;
    const clamped = Math.max(0, Math.min(1, top));
    queueMicrotask(() => {
      const group = rowStackRef.current;
      if (!group) return;
      group.setLayout({
        "row-0": clamped * 100,
        "row-1": (1 - clamped) * 100,
      });
    });
  }, [rowHeightsKey, hasTwoRows]);

  const handleColumnResizeLayoutChange = useCallback(() => {
    beginPanelDrag("x");
  }, []);

  const handleRowResizeLayoutChange = useCallback(() => {
    beginPanelDrag("y");
  }, []);

  const handleRowStackLayoutChanged = useCallback(
    (
      layout: Record<string, number>,
      meta: { isUserInteraction?: boolean },
    ) => {
      endPanelDrag();
      if (!meta.isUserInteraction || !hasTwoRows) return;
      const total =
        rowsContainerRef.current?.getBoundingClientRect().height ?? 0;
      if (!(total > 0)) return;
      const top = ((layout["row-0"] ?? 50) / 100) * total;
      vscode.postMessage({
        command: "desktopResizePaneRows",
        heights: [top, total - top],
      });
    },
    [hasTwoRows, vscode],
  );

  const handleRowPanesLayoutChanged = useCallback(
    (
      row: number,
      layout: Record<string, number>,
      meta: { isUserInteraction?: boolean },
    ) => {
      endPanelDrag();
      if (!meta.isUserInteraction) return;
      const rowPanes = panes.filter((p) => (p.row === 1 ? 1 : 0) === row);
      const raw = rowPanes.map((p) => layout[p.paneId] ?? 0);
      const sum = raw.reduce((total, value) => total + value, 0);
      if (!(sum > 0)) return;
      vscode.postMessage({
        command: "desktopResizePanes",
        row,
        widths: raw.map((value) => value / sum),
      });
    },
    [panes, vscode],
  );

  return (
    <ShellSurfaceProvider value={shellView}>
    <BotWorkspaceProvider value={workspace}>
    <div
      className="desktop-layout"
      data-testid="desktop-shell"
      data-sidebar-collapsed={sidebarCollapsed ? "true" : undefined}
      style={
        {
          "--desktop-sidebar-width": `${contentInset}px`,
          "--desktop-sidebar-drawer-width": `${sidebarWidth}px`,
        } as React.CSSProperties
      }
    >
      <AssistantNotice
        onOpen={() => {
          setShellView("assistant");
          workspace.focusTab("bot");
        }}
      />
      {shellView === "sessions" ? <DesktopSidebarToggle /> : null}
      <DesktopSidebar
        onNewSession={() => {
          setShellView("sessions");
          vscode.postMessage({ command: "newSession" });
        }}
        onNewSessionInPane={() =>
          vscode.postMessage({ command: "desktopNewSessionInPane" })
        }
        onNewSessionInWorkdir={(workdir) =>
          vscode.postMessage({ command: "newSession", workdir })
        }
        isStreaming={false}
        disabled={false}
        onOpenSettings={() => {
          setShellView("settings");
          vscode.postMessage({ command: "getConfiguration" });
        }}
        onLogin={onLogin}
        isAuthenticated={isAuthenticated}
        {...resolveSidebarSessions({ sessionTree: host.sessionTree })}
        currentSessionId={menuOwnsSelection ? undefined : focusedSessionId}
        visibleSessionIds={menuOwnsSelection ? [] : visibleSessionIds}
        onSelectSession={(workdir, sessionId) => {
          setShellView("sessions");
          host.onSelectSession(workdir, sessionId);
        }}
        onOpenPane={handleOpenPane}
        onDeleteSession={host.onDeleteSession}
        onTogglePin={host.onTogglePin}
        onRenameSession={host.onRenameSession}
        onOpenInEditor={
          capabilities.openInEditor
            ? (workdir) =>
                vscode.postMessage({ command: "desktopOpenInEditor", workdir })
            : undefined
        }
        onOpenInTerminal={
          capabilities.openInTerminal
            ? (workdir) =>
                vscode.postMessage({ command: "desktopOpenInTerminal", workdir })
            : undefined
        }
        onRevealInFinder={
          capabilities.revealInFinder
            ? (workdir) =>
                vscode.postMessage({ command: "revealInFinder", path: workdir })
            : undefined
        }
        onOpenSessions={() => {
          if (settingsPageLeaveBlocked(shellView, "sessions", settingsPageRef.current)) {
            return;
          }
          setShellView("sessions");
        }}
        onOpenAutomations={() => {
          if (
            settingsPageLeaveBlocked(shellView, "automations", settingsPageRef.current)
          ) {
            return;
          }
          setShellView("automations");
        }}
        onOpenSkills={() => {
          if (
            settingsPageLeaveBlocked(shellView, "skills", settingsPageRef.current)
          ) {
            return;
          }
          setShellView("skills");
        }}
        onOpenAssistant={() => {
          if (settingsPageLeaveBlocked(shellView, "assistant", settingsPageRef.current)) {
            return;
          }
          setShellView("assistant");
        }}
        activeMenu={shellView}
      />
      {shellView === "sessions" ? (
        <DesktopSessionList
          onNewSession={() => {
            setShellView("sessions");
            vscode.postMessage({ command: "newSession" });
          }}
          onNewSessionInWorkdir={(workdir) =>
            vscode.postMessage({ command: "newSession", workdir })
          }
          isStreaming={false}
          disabled={false}
          {...resolveSidebarSessions({ sessionTree: host.sessionTree })}
          currentSessionId={focusedSessionId}
          visibleSessionIds={visibleSessionIds}
          onSelectSession={(workdir, sessionId) => {
            host.onSelectSession(workdir, sessionId);
          }}
          onOpenPane={handleOpenPane}
          onDeleteSession={host.onDeleteSession}
          onTogglePin={host.onTogglePin}
          onRenameSession={host.onRenameSession}
          onOpenInEditor={
            capabilities.openInEditor
              ? (workdir) =>
                  vscode.postMessage({ command: "desktopOpenInEditor", workdir })
              : undefined
          }
          onOpenInTerminal={
            capabilities.openInTerminal
              ? (workdir) =>
                  vscode.postMessage({ command: "desktopOpenInTerminal", workdir })
              : undefined
          }
          onRevealInFinder={
            capabilities.revealInFinder
              ? (workdir) =>
                  vscode.postMessage({ command: "revealInFinder", path: workdir })
              : undefined
          }
          width={sessionListWidth}
          onWidthChange={setSessionListWidth}
        />
      ) : null}
      {shellView === "automations" ? (
        <AutomationsPage
          api={api}
          postToHost={postToHost}
          recentWorkdirs={host.recentWorkdirs ?? []}
        />
      ) : shellView === "skills" ? (
        <SkillsPage
          api={api}
          onRunInTerminal={(command) =>
            vscode.postMessage({ command: "desktopRunInTerminal", text: command })
          }
        />
      ) : shellView === "settings" ? (
        <ConfigDialog
          ref={settingsPageRef}
          layout="page"
          vscode={vscode}
          configurationData={configurationData ?? {}}
          isLoading={configurationLoading}
          error={configurationError}
          onSave={onConfigurationSave ?? (() => {})}
          onCancel={() => {}}
          isAuthenticated={isAuthenticated}
          onLogin={onLogin}
        />
      ) : (
      <div
        className="desktop-pane-rows"
        ref={rowsContainerRef}
        data-testid="desktop-pane-rows"
      >
        <Group
          orientation="vertical"
          className="desktop-pane-rows-group"
          groupRef={rowStackRef}
          disabled={!hasTwoRows || !panesMeasured}
          onLayoutChange={handleRowResizeLayoutChange}
          onLayoutChanged={handleRowStackLayoutChanged}
        >
          {paneRows.map((rowPanes, rowIdx) => {
            const rowHeight = Math.max(
              0,
              Math.min(
                1,
                rowIdx === 0
                  ? (host.rowHeights?.[0] ?? 0.5)
                  : (host.rowHeights?.[1] ?? 0.5),
              ),
            );
            const layout = paneLayoutPercentages(rowPanes);
            return (
              <React.Fragment key={rowIdx}>
                {rowIdx > 0 && (
                  <Separator
                    className="desktop-row-separator"
                    data-testid="desktop-row-separator"
                    aria-label="调整上下分屏高度"
                  />
                )}
                <Panel
                  id={`row-${rowIdx}`}
                  defaultSize={hasTwoRows ? `${rowHeight * 100}%` : "100%"}
                  minSize={hasTwoRows ? MIN_ROW_HEIGHT : undefined}
                  groupResizeBehavior="preserve-relative-size"
                  className={`desktop-pane-row${rowIdx === 0 ? " desktop-pane-row--first" : ""}`}
                  data-testid={
                    rowIdx === 0 ? "desktop-pane-row" : `desktop-pane-row-${rowIdx}`
                  }
                  elementRef={(el) => {
                    rowRefs.current[rowIdx] =
                      el?.querySelector<HTMLDivElement>(".desktop-pane-row") ??
                      el;
                  }}
                  style={{ overflow: "auto" }}
                  onDragOver={(e) => handleSessionDragOver(e, rowIdx)}
                  onDrop={(e) => handleSessionDrop(e, rowIdx)}
                  onDragLeave={(e) => handleRowDragLeave(e, rowIdx)}
                >
                  <Group
                    orientation="horizontal"
                    className="desktop-pane-row-group"
                    groupRef={(group) => {
                      rowGroupRefs.current[rowIdx] = group;
                    }}
                    disabled={!panesMeasured}
                    onLayoutChange={handleColumnResizeLayoutChange}
                    onLayoutChanged={(rowLayout, meta) =>
                      handleRowPanesLayoutChanged(rowIdx, rowLayout, meta)
                    }
                    style={{ overflow: "visible" }}
                  >
                    {rowPanes.map((pane, index) => (
                      <React.Fragment key={pane.paneId}>
                        {index > 0 && (
                          <Separator
                            className="desktop-pane-separator"
                            onDragOver={(e) =>
                              handleSeparatorDragOver(e, rowIdx, index)
                            }
                            onDrop={(e) => handlePaneDrop(e, rowIdx)}
                            data-testid={
                              rowIdx === 0
                                ? `desktop-pane-separator-${index - 1}`
                                : `desktop-pane-separator-${rowIdx}-${index - 1}`
                            }
                            aria-label="调整分屏宽度"
                          />
                        )}
                        <Panel
                          id={pane.paneId}
                          defaultSize={`${layout[pane.paneId] ?? 0}%`}
                          minSize={minPaneWidth(index === 0, contentInset)}
                          groupResizeBehavior="preserve-relative-size"
                          className={`desktop-pane${index === 0 ? " desktop-pane--first" : ""}${index === rowPanes.length - 1 ? " desktop-pane--last" : ""}${pane.paneId === focusedPaneId ? " desktop-pane--focused" : ""}${panes.length > 1 ? " desktop-pane--closable" : ""}`}
                          elementRef={(el) => {
                            if (el) paneNodes.current.set(pane.paneId, el);
                            else paneNodes.current.delete(pane.paneId);
                          }}
                          style={{ overflow: "visible" }}
                          onMouseDown={() => handleFocusPane(pane.paneId)}
                          onDragOver={(e) =>
                            handlePaneDragOver(e, rowIdx, index)
                          }
                          onDrop={(e) => handlePaneDrop(e, rowIdx)}
                          data-testid={`desktop-pane-${pane.paneId}`}
                        >
                          {panes.length > 1 && (
                            <button
                              className="desktop-pane-close"
                              title="关闭分屏"
                              onMouseDown={(e) => e.stopPropagation()}
                              onClick={() => handleClosePane(pane.paneId)}
                              data-testid={`desktop-pane-close-${pane.paneId}`}
                            >
                              <span className="codicon codicon-close"></span>
                            </button>
                          )}
                          <ChatApp
                            vscode={vscode}
                            host={host}
                            paneId={pane.paneId}
                          />
                        </Panel>
                      </React.Fragment>
                    ))}
                  </Group>
                  {dropIndicator && dropIndicator.row === rowIdx && (
                    <div
                      className="desktop-pane-drop-indicator"
                      style={{ left: dropIndicator.x }}
                      data-testid="desktop-pane-drop-indicator"
                    />
                  )}
                </Panel>
              </React.Fragment>
            );
          })}
        </Group>
        {dropZone && (
          <div
            className={`desktop-pane-dropzone desktop-pane-dropzone--${dropZone}`}
            data-testid="desktop-pane-dropzone"
          />
        )}
      </div>
      )}
    </div>
    </BotWorkspaceProvider>
    </ShellSurfaceProvider>
  );
};

export default DesktopShell;
