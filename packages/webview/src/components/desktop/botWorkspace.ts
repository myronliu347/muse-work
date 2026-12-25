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
  dock: DockChrome;
  /** Per center-tab chrome: Muse Bot and each session tab remember their own dock. */
  docks: Record<string, DockChrome>;
  lastIssueId: string | null;
}

function withDockForTab(
  state: BotWorkspaceState,
  nextActive: string,
): Pick<BotWorkspaceState, "dock" | "docks"> {
  const docks = { ...state.docks, [state.active]: state.dock };
  const dock = docks[nextActive] ?? "detail";
  docks[nextActive] = dock;
  return { docks, dock };
}

export function initialBotWorkspace(firstIssueId: string | null): BotWorkspaceState {
  return {
    active: "bot",
    openTabs: [],
    panel: firstIssueId ? { kind: "issue", issueId: firstIssueId } : { kind: "none" },
    dock: "detail",
    docks: {},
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
  const docks = { ...state.docks, [state.active]: state.dock };
  docks[state.active] = dock;
  return {
    ...state,
    panel,
    dock,
    lastIssueId,
    docks,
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
  if (state.active === tab.sessionId && exists) {
    return { ...state, openTabs };
  }
  const next = { ...state, openTabs };
  return { ...next, active: tab.sessionId, ...withDockForTab(next, tab.sessionId) };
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
  if (tab === "bot") {
    if (state.active === "bot") return state;
    return { ...state, active: tab, ...withDockForTab(state, tab) };
  }
  if (state.active === tab) return state;
  return { ...state, active: tab, ...withDockForTab(state, tab) };
}

export function closeSessionTab(
  state: BotWorkspaceState,
  sessionId: string,
): BotWorkspaceState {
  if (!state.openTabs.some((item) => item.sessionId === sessionId)) return state;
  const hadActive = state.active === sessionId;
  const docks = { ...state.docks };
  delete docks[sessionId];
  const active = hadActive ? "bot" : state.active;
  const dock = state.dock;
  docks[active] = dock;
  return {
    ...state,
    openTabs: state.openTabs.filter((item) => item.sessionId !== sessionId),
    active,
    dock,
    docks,
  };
}

export function selectDock(state: BotWorkspaceState, dock: DockChrome): BotWorkspaceState {
  if (state.dock === dock && state.docks[state.active] === dock) return state;
  return {
    ...state,
    dock,
    docks: { ...state.docks, [state.active]: dock },
  };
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
