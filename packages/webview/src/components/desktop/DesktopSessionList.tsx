import React, { useId, useLayoutEffect, useRef, useState } from "react";
import { Group, Panel, Separator, usePanelRef } from "react-resizable-panels";
import {
  SessionTree,
  resolveSidebarSessions,
} from "../session/SessionTree";
import {
  DESKTOP_SIDEBAR_MAX_WIDTH,
  DESKTOP_SIDEBAR_MIN_WIDTH,
  DESKTOP_SIDEBAR_WIDTH,
  clampSidebarWidth,
} from "../../muse/layout";
import { beginPanelDrag, endPanelDrag } from "../../muse/panelDrag";
import { useDesktopSidebarCollapsed } from "../../hooks/useDesktopSidebarCollapsed";
import { NewSessionIcon } from "../shared/HeaderIcons";
import type {
  DesktopSessionEntry,
  DesktopSessionGroup,
} from "../../types";

/** Width of the ordinary-session column beside the icon rail. */
export const DESKTOP_SESSION_LIST_WIDTH = 232;

export interface DesktopSessionListProps {
  onNewSession: () => void;
  onNewSessionInWorkdir?: (workdir: string) => void;
  isStreaming: boolean;
  disabled?: boolean;
  sessionTree?: DesktopSessionGroup[];
  pinnedSessions?: DesktopSessionEntry[];
  recentSessions?: DesktopSessionEntry[];
  currentSessionId?: string;
  visibleSessionIds?: string[];
  onSelectSession: (workdir: string, sessionId: string) => void;
  onOpenPane: (workdir: string, sessionId: string) => void;
  onDeleteSession: (sessionId: string) => void;
  onTogglePin: (sessionId: string, pinned: boolean) => void;
  onRenameSession?: (sessionId: string, title: string) => void;
  onOpenInEditor?: (workdir: string) => void;
  onOpenInTerminal?: (workdir: string) => void;
  onRevealInFinder?: (workdir: string) => void;
  width?: number;
  onWidthChange?: (width: number) => void;
}

/**
 * Ordinary sessions beside the icon rail. Issue groups stay out of this column.
 */
export const DesktopSessionList: React.FC<DesktopSessionListProps> = ({
  onNewSession,
  onNewSessionInWorkdir,
  isStreaming,
  disabled = false,
  sessionTree,
  pinnedSessions,
  recentSessions,
  currentSessionId,
  visibleSessionIds,
  onSelectSession,
  onOpenPane,
  onDeleteSession,
  onTogglePin,
  onRenameSession,
  onOpenInEditor,
  onOpenInTerminal,
  onRevealInFinder,
  width = DESKTOP_SESSION_LIST_WIDTH,
  onWidthChange,
}) => {
  const panelRef = usePanelRef();
  const groupRef = useRef<HTMLDivElement | null>(null);
  const baseId = useId();
  const clampedWidth = clampSidebarWidth(width);
  const { collapsed } = useDesktopSidebarCollapsed();
  const resizable = Boolean(onWidthChange) && !collapsed;
  const [measured, setMeasured] = useState(false);
  const [query, setQuery] = useState("");

  useLayoutEffect(() => {
    const el = groupRef.current;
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

  useLayoutEffect(() => {
    const handle = panelRef.current;
    if (!handle) return;
    if (Math.abs(handle.getSize().inPixels - clampedWidth) > 0.5) {
      handle.resize(clampedWidth);
    }
  }, [panelRef, clampedWidth]);

  // The list overlays the conversation; the chat is inset by the same width
  // (--desktop-sidebar-width), so a drag has to move both or the list would
  // paint over the text until the release.
  const setLayoutInset = (panelWidth: number) => {
    if (collapsed) return;
    const layout = groupRef.current?.closest<HTMLElement>(".desktop-layout");
    layout?.style.setProperty(
      "--desktop-sidebar-width",
      `${DESKTOP_SIDEBAR_WIDTH + panelWidth}px`,
    );
  };

  const handleLayoutChange = () => {
    beginPanelDrag();
    const current = panelRef.current?.getSize().inPixels ?? 0;
    if (current > 0) setLayoutInset(Math.round(current));
  };

  const handleLayoutChanged = (
    _layout: unknown,
    meta: { isUserInteraction?: boolean },
  ) => {
    endPanelDrag();
    const current = panelRef.current?.getSize().inPixels ?? 0;
    if (!meta.isUserInteraction || !onWidthChange) {
      // A window resize can fire a transient group layout (often a relative
      // size) before the panel settles. The persisted pixel width remains the
      // source of truth, so restore both the panel and the CSS inset instead
      // of leaving the message column shifted by a stale `--desktop-sidebar-width`.
      setLayoutInset(clampedWidth);
      if (current > 0 && Math.abs(current - clampedWidth) > 0.5) {
        panelRef.current?.resize(clampedWidth);
      }
      return;
    }
    if (!onWidthChange) return;
    if (!(current > 0)) return;
    const next = clampSidebarWidth(Math.round(current));
    setLayoutInset(next);
    onWidthChange(next);
  };

  const resolved = resolveSidebarSessions({
    sessionTree,
    pinnedSessions,
    recentSessions,
  });
  const q = query.trim().toLocaleLowerCase();
  const match = (session: { title?: string; workdir?: string }) =>
    !q ||
    [session.title ?? "", session.workdir ?? ""].some((value) =>
      value.toLocaleLowerCase().includes(q),
    );
  const filteredPinned = q
    ? resolved.pinnedSessions.filter(match)
    : resolved.pinnedSessions;
  const filteredRecent = q
    ? resolved.recentSessions.filter(match)
    : resolved.recentSessions;
  const noMatches =
    Boolean(q) && filteredPinned.length === 0 && filteredRecent.length === 0;

  return (
    <Group
      className="desktop-session-list-shell"
      orientation="horizontal"
      elementRef={groupRef}
      style={{
        position: "absolute",
        left: DESKTOP_SIDEBAR_WIDTH,
        top: 0,
        right: 0,
        bottom: 0,
        width: "auto",
        height: "100%",
        pointerEvents: "none",
        zIndex: 5,
      }}
      disabled={!resizable || !measured}
      onLayoutChange={handleLayoutChange}
      onLayoutChanged={handleLayoutChanged}
    >
      <Panel
        id={`${baseId}-list`}
        panelRef={panelRef}
        defaultSize={clampedWidth}
        minSize={DESKTOP_SIDEBAR_MIN_WIDTH}
        maxSize={DESKTOP_SIDEBAR_MAX_WIDTH}
        groupResizeBehavior="preserve-pixel-size"
        className="desktop-session-list"
        data-testid="desktop-session-list"
        style={{ overflow: "hidden", pointerEvents: "auto" }}
      >
      <button
        type="button"
        className="app-menu"
        data-testid="desktop-new-session"
        disabled={disabled}
        onClick={onNewSession}
      >
        <NewSessionIcon className="app-menu-icon" />
        新对话
      </button>
      <div className="desktop-session-search">
        <i className="codicon codicon-search" aria-hidden="true" />
        <input
          type="search"
          value={query}
          placeholder="搜索会话"
          aria-label="搜索会话"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && query) {
              event.stopPropagation();
              setQuery("");
            }
          }}
        />
        {query ? (
          <button
            type="button"
            className="desktop-session-search-clear"
            aria-label="清除搜索"
            onClick={() => setQuery("")}
          >
            <i className="codicon codicon-close" aria-hidden="true" />
          </button>
        ) : null}
      </div>
      {noMatches ? (
        <div
          className="desktop-session-search-empty"
          data-testid="desktop-session-search-empty"
          role="status"
        >
          没有匹配「{query.trim()}」的会话
        </div>
      ) : (
        <SessionTree
          pinnedSessions={filteredPinned}
          recentSessions={filteredRecent}
          searchQuery={query}
          currentSessionId={currentSessionId}
          visibleSessionIds={visibleSessionIds}
          isStreaming={isStreaming}
          onSelectSession={onSelectSession}
          onOpenPane={onOpenPane}
          onDeleteSession={onDeleteSession}
          onTogglePin={onTogglePin}
          onRenameSession={onRenameSession}
          onNewSessionInWorkdir={onNewSessionInWorkdir}
          onOpenInEditor={onOpenInEditor}
          onOpenInTerminal={onOpenInTerminal}
          onRevealInFinder={onRevealInFinder}
        />
      )}
      </Panel>
      <Separator
        className="desktop-session-list-resize"
        data-testid="desktop-session-list-resize"
        aria-label="调整会话列表宽度"
        style={{
          pointerEvents: "auto",
          ...(resizable ? {} : { display: "none" }),
        }}
      />
      <Panel
        id={`${baseId}-filler`}
        className="desktop-session-list-spacer"
        style={{ overflow: "hidden" }}
      />
    </Group>
  );
};
