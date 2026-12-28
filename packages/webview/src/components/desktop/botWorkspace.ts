export type PanelSelection =
  | { kind: "issue"; issueId: string }
  | { kind: "queue"; id: string }
  | { kind: "none" };

export type DockChrome = "detail" | "file" | "terminal" | "preview" | "diff";

/** A normal conversation tab opened in the left chat column. */
export type ConversationTabKind = "manual" | "worker";

export interface ConversationTab {
  /** Ordinary session id — manual follow session or a worker session. */
  sessionId: string;
  kind: ConversationTabKind;
  issueId: string;
  title: string;
  workdir?: string;
}

export interface BotWorkspaceState {
  /** "bot" (小盏) or a session id from `openTabs`. */
  active: "bot" | string;
  /** 小盏 + manual follow / worker sessions, keyed by sessionId. */
  openTabs: ConversationTab[];
  panel: PanelSelection;
  /** Right-hand dock tab, shared across the center tabs (it does not follow
   *  switching between 小盏 and an issue conversation tab). */
  dock: DockChrome;
  lastIssueId: string | null;
}

export function initialBotWorkspace(firstIssueId: string | null): BotWorkspaceState {
  return {
    active: "bot",
    openTabs: [],
    panel: firstIssueId ? { kind: "issue", issueId: firstIssueId } : { kind: "none" },
    dock: "detail",
    lastIssueId: firstIssueId,
  };
}

export function selectPanel(
  state: BotWorkspaceState,
  panel: Exclude<PanelSelection, { kind: "none" }>,
  _opts?: { followTab?: boolean },
): BotWorkspaceState {
  // Selecting an Issue drives the detail pane only; conversation tabs keep
  // the session the user was reading.
  const lastIssueId = panel.kind === "issue" ? panel.issueId : state.lastIssueId;
  const samePanel =
    state.panel.kind === panel.kind &&
    ((state.panel.kind === "issue" &&
      panel.kind === "issue" &&
      state.panel.issueId === panel.issueId) ||
      (state.panel.kind === "queue" &&
        panel.kind === "queue" &&
        state.panel.id === panel.id));
  if (samePanel && state.lastIssueId === lastIssueId) return state;
  const dock = panel.kind === "issue" ? state.dock : "detail";
  return {
    ...state,
    panel,
    dock,
    lastIssueId,
  };
}

/** Open (or focus) a normal conversation tab keyed by its sessionId. */
export function openSessionTab(
  state: BotWorkspaceState,
  tab: ConversationTab,
): BotWorkspaceState {
  const exists = state.openTabs.some((item) => item.sessionId === tab.sessionId);
  const openTabs = exists
    ? state.openTabs.map((item) => (item.sessionId === tab.sessionId ? tab : item))
    : [...state.openTabs, tab];
  // The right dock tab is shared across the center tabs; opening/focusing a
  // conversation tab changes the left active tab only.
  return { ...state, openTabs, active: tab.sessionId };
}

/** Companion for people opening a worker / manual session that is already in `state`. */
export function openIssueSession(
  state: BotWorkspaceState,
  issueId: string,
): BotWorkspaceState {
  // Kept for callers that only know the issue: focus an existing tab for it.
  const tab = state.openTabs.find((item) => item.issueId === issueId);
  if (!tab) return state;
  return focusTab(state, tab.sessionId);
}

export function findSessionTab(
  state: BotWorkspaceState,
  sessionId: string | undefined,
): ConversationTab | undefined {
  if (!sessionId) return undefined;
  return state.openTabs.find((item) => item.sessionId === sessionId);
}

export function focusTab(state: BotWorkspaceState, tab: "bot" | string): BotWorkspaceState {
  if (
    tab !== "bot" &&
    !state.openTabs.some((item) => item.sessionId === tab)
  ) {
    return state;
  }
  if (state.active === tab) return state;
  return { ...state, active: tab };
}

export function closeSessionTab(
  state: BotWorkspaceState,
  sessionId: string,
): BotWorkspaceState {
  if (!state.openTabs.some((item) => item.sessionId === sessionId)) return state;
  const hadActive = state.active === sessionId;
  const active = hadActive ? "bot" : state.active;
  return {
    ...state,
    openTabs: state.openTabs.filter((item) => item.sessionId !== sessionId),
    active,
  };
}

export function selectDock(state: BotWorkspaceState, dock: DockChrome): BotWorkspaceState {
  if (state.dock === dock) return state;
  return { ...state, dock };
}

/** The manual-follow chat tab for an issue, when one has been opened. */
export function issueFollowTab(
  state: BotWorkspaceState,
  issueId: string,
): ConversationTab | undefined {
  return state.openTabs.find(
    (tab) => tab.issueId === issueId && tab.kind === "manual",
  );
}
