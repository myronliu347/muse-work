/** Fixed icon-rail width. Chat content is padded by this on the leftmost pane. */
export const DESKTOP_SIDEBAR_WIDTH = 52;

/** Narrowest the overlay sidebar can be dragged. */
export const DESKTOP_SIDEBAR_MIN_WIDTH = 180;

/** Widest the overlay sidebar can be dragged. */
export const DESKTOP_SIDEBAR_MAX_WIDTH = 400;

/** Usable conversation column, excluding overlay-sidebar padding. */
export const CHAT_CONTENT_MIN_WIDTH = 520;

/**
 * Breathing room between the tick rail and the 800px message column.
 * The rail intrudes 12px into the content box and the right gutter is 28px, so
 * gap = (frameWidth - leftInset - 852) / 2. Requiring 24px means 900.
 */
export const USER_MESSAGE_NAV_CLEARANCE = 24;

/** Narrowest chat frame that still has a gutter for the left tick rail. */
export const USER_MESSAGE_NAV_MIN_WIDTH =
  852 + USER_MESSAGE_NAV_CLEARANCE * 2;

/**
 * Width of the frame that actually holds the message column. With the right
 * dock open the outer `.chat-container` keeps its full width while
 * `.desktop-chat-main` is the part that shrinks, so the outer container must
 * not be used to decide whether the tick rail still has room.
 */
export function chatFrameWidth(chatContainer: HTMLElement): number {
  const main = chatContainer.querySelector<HTMLElement>(".desktop-chat-main");
  return (main ?? chatContainer).clientWidth;
}

/** The tick rail lives in the left gutter and hides once it runs out of room. */
export function shouldHideUserMessageNav(
  frameWidth: number,
  leftInset: number,
): boolean {
  return frameWidth - leftInset < USER_MESSAGE_NAV_MIN_WIDTH;
}

/** Minimum width of a split-view pane before overlay-sidebar padding. */
export const MIN_PANE_WIDTH = 360;

/** Preferred minimum dock width when the window has room. */
export const PANEL_MIN_WIDTH = 320;

/** Narrowest the issue column stays. Same conversation floor as a chat column, without the rail. */
export const SPLIT_ISSUE_MIN_WIDTH = CHAT_CONTENT_MIN_WIDTH;

export function clampSidebarWidth(width: number): number {
  return Math.min(
    DESKTOP_SIDEBAR_MAX_WIDTH,
    Math.max(DESKTOP_SIDEBAR_MIN_WIDTH, width),
  );
}

export function chatMainMinWidth(
  sidebarInset: boolean,
  sidebarWidth: number = DESKTOP_SIDEBAR_WIDTH,
): number {
  return CHAT_CONTENT_MIN_WIDTH + (sidebarInset ? sidebarWidth : 0);
}

export function minPaneWidth(
  firstInRow: boolean,
  sidebarWidth: number = DESKTOP_SIDEBAR_WIDTH,
): number {
  return MIN_PANE_WIDTH + (firstInRow ? sidebarWidth : 0);
}

/**
 * Clamp dock width into [min, maxWidth] where min is PANEL_MIN_WIDTH when
 * there is room, otherwise maxWidth itself — so min never exceeds max.
 */
export function clampDockWidth(width: number, maxWidth: number): number {
  if (!(maxWidth > 0)) return 0;
  const min = Math.min(PANEL_MIN_WIDTH, maxWidth);
  return Math.min(maxWidth, Math.max(min, width));
}

export function paneHasSidebarInset(
  panes:
    | Array<{ paneId: string; row?: number }>
    | undefined,
  paneId: string | undefined,
): boolean {
  if (!panes || panes.length === 0 || paneId === undefined) return true;
  const pane = panes.find((p) => p.paneId === paneId);
  if (!pane) return true;
  const row = pane.row === 1 ? 1 : 0;
  const first = panes.find((p) => (p.row === 1 ? 1 : 0) === row);
  return first?.paneId === paneId;
}
