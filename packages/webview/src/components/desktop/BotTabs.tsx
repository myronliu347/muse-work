import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useAssistantNotice } from "../assistant/museBotNotice";
import { OverflowScroller } from "../shared/OverflowScroller";
import { OverflowText } from "../shared/OverflowText";
import { IssuePresenceMark, type IssuePresence } from "../session/SessionStatusGlyph";
import { Tooltip } from "../shared/Tooltip";
import {
  closeSessionTab as applyCloseSessionTab,
  focusTab as applyFocusTab,
  initialBotWorkspace,
  openSessionTab as applyOpenSessionTab,
  selectDock as applySelectDock,
  selectPanel as applySelectPanel,
  type BotWorkspaceState,
  type ConversationTab,
  type DockChrome,
  type PanelSelection,
} from "./botWorkspace";
import {
  botPagePersistenceEnabled,
  pruneBotWorkspace,
  readInitialBotWorkspace,
  saveBotWorkspace,
} from "../../muse/botPageState";
import { stepTab } from "../../muse/panelShortcuts";
import { registerSidePanel } from "../../muse/sidePanelTabs";

export interface BotTabsProps {
  state: BotWorkspaceState;
  /** Session titles by sessionId (falls back to the stored tab title). */
  titles?: Record<string, string>;
  presence?: Record<string, IssuePresence | null>;
  /** Three columns already show Muse Bot on the left, so its tab is not a destination. */
  lockBotTab?: boolean;
  /** Issue 进展有未读；和 assistant notice 一起点亮「小盏」标签。 */
  progressUnread?: boolean;
  /** Which tabs this bar owns. Three columns give Muse Bot and issues their own bars. */
  scope?: "all" | "bot" | "issues";
  onFocus: (tab: "bot" | string) => void;
  onClose: (sessionId: string) => void;
}

export interface BotWorkspaceContextValue extends BotWorkspaceState {
  focusTab: (tab: "bot" | string) => void;
  closeSessionTab: (sessionId: string) => void;
  openSessionTab: (tab: ConversationTab) => void;
  selectPanel: (
    panel: Exclude<PanelSelection, { kind: "none" }>,
    opts?: { followTab?: boolean },
  ) => void;
  selectDock: (dock: DockChrome) => void;
}

const BotWorkspaceContext = createContext<BotWorkspaceContextValue | null>(null);

export function BotWorkspaceProvider({
  value,
  children,
}: {
  value: BotWorkspaceContextValue;
  children: ReactNode;
}) {
  return (
    <BotWorkspaceContext.Provider value={value}>{children}</BotWorkspaceContext.Provider>
  );
}

export function useBotWorkspace(): BotWorkspaceContextValue | null {
  return useContext(BotWorkspaceContext);
}

/** Owns tab state for one running app. Mount this only in the child that exists when nothing else owns the workspace. */
export function useBotWorkspaceController(
  firstIssueId: string | null,
  issueIds?: readonly string[],
  viewableIssueIds?: readonly string[],
): BotWorkspaceContextValue {
  const [state, setState] = useState(() =>
    botPagePersistenceEnabled()
      ? readInitialBotWorkspace(firstIssueId, issueIds, viewableIssueIds)
      : initialBotWorkspace(firstIssueId),
  );
  const seededIssue = useRef(firstIssueId != null);
  useEffect(() => {
    if (!botPagePersistenceEnabled()) return;
    saveBotWorkspace(state);
  }, [state]);
  useEffect(() => {
    if (!botPagePersistenceEnabled() || !issueIds || issueIds.length === 0) return;
    setState((current) =>
      pruneBotWorkspace(current, issueIds, viewableIssueIds),
    );
  }, [issueIds, viewableIssueIds]);
  useEffect(() => {
    if (!firstIssueId || seededIssue.current) return;
    seededIssue.current = true;
    setState((current) => {
      if (
        current.lastIssueId ||
        current.openTabs.length > 0 ||
        current.panel.kind !== "none"
      ) {
        return current;
      }
      return initialBotWorkspace(firstIssueId);
    });
  }, [firstIssueId]);
  const focusTab = useCallback((tab: "bot" | string) => {
    setState((current) => applyFocusTab(current, tab));
  }, []);
  const closeSessionTab = useCallback((sessionId: string) => {
    setState((current) => applyCloseSessionTab(current, sessionId));
  }, []);
  const openSessionTab = useCallback((tab: ConversationTab) => {
    setState((current) => applyOpenSessionTab(current, tab));
  }, []);
  const selectPanel = useCallback(
    (
      panel: Exclude<PanelSelection, { kind: "none" }>,
      opts?: { followTab?: boolean },
    ) => {
      setState((current) => applySelectPanel(current, panel, opts));
    },
    [],
  );
  const selectDock = useCallback((dock: DockChrome) => {
    setState((current) => applySelectDock(current, dock));
  }, []);
  return useMemo(
    () => ({
      ...state,
      focusTab,
      closeSessionTab,
      openSessionTab,
      selectPanel,
      selectDock,
    }),
    [state, focusTab, closeSessionTab, openSessionTab, selectPanel, selectDock],
  );
}

function scrollTabIntoView(container: HTMLElement, tab: HTMLElement) {
  const root = container.getBoundingClientRect();
  const box = tab.getBoundingClientRect();
  const gap = 4;
  // scroll-behavior: smooth on .bot-tabs eases this assignment.
  if (box.left < root.left + gap) {
    container.scrollLeft -= root.left + gap - box.left;
  } else if (box.right > root.right - gap) {
    container.scrollLeft += box.right - (root.right - gap);
  }
}

function tabClass(active: boolean): string {
  return active ? "bot-tab active" : "bot-tab";
}

/** Keep an existing worker label intact; only add the prefix to bare titles. */
function workerTabTitle(rawTitle: string): string {
  const title = rawTitle.trim();
  if (/^(?:Worker|工作会话)(?:\s|·)/.test(title)) return title;
  return `工作会话 · ${title}`;
}

export function BotTabs({
  state,
  titles,
  presence,
  lockBotTab,
  progressUnread = false,
  scope = "all",
  onFocus,
  onClose,
}: BotTabsProps) {
  const botUnread =
    (useAssistantNotice().unread || progressUnread) && state.active !== "bot";
  const tabs = ["bot", ...state.openTabs.map((tab) => tab.sessionId)];
  const visibleTabs = tabs.filter((tab) => {
    if (scope === "bot" && tab !== "bot") return false;
    if (scope === "issues" && tab === "bot") return false;
    return true;
  });
  const singleTab = visibleTabs.length <= 1;
  const scrollerRef = useRef<HTMLDivElement>(null);
  const reveal = useCallback((tab: "bot" | string) => {
    onFocus(tab);
    const root = scrollerRef.current;
    const el = root?.querySelector<HTMLElement>(`[data-bot-tab="${CSS.escape(tab)}"]`);
    if (root && el) scrollTabIntoView(root, el);
  }, [onFocus]);
  useEffect(() => {
    const root = scrollerRef.current;
    if (!root) return;
    const el = root.querySelector<HTMLElement>(
      `[data-bot-tab="${CSS.escape(state.active)}"]`,
    );
    if (el) scrollTabIntoView(root, el);
  }, [state.active, state.openTabs.length]);
  useEffect(() => {
    const root = scrollerRef.current;
    if (!root) return;
    const panel = root.closest(".assistant-frame");
    if (!(panel instanceof HTMLElement)) return;
    const visible = ["bot", ...state.openTabs.map((tab) => tab.sessionId)].filter((tab) => {
      if (scope === "bot" && tab !== "bot") return false;
      if (scope === "issues" && tab === "bot") return false;
      return true;
    });
    return registerSidePanel(
      panel,
      (direction) => {
        const next = stepTab(
          visible,
          visible.includes(state.active) ? state.active : null,
          direction,
        );
        if (!next || (next === "bot" && lockBotTab)) return;
        onFocus(next);
      },
      () => {
        if (scope === "bot" || state.active === "bot") return false;
        if (!visible.includes(state.active)) return false;
        onClose(state.active);
        return true;
      },
    );
  }, [lockBotTab, onClose, onFocus, scope, state.active, state.openTabs.length]);
  return (
    <OverflowScroller
      className={`bot-tabs${singleTab ? " bot-tabs--single" : ""}`}
      aria-label="小盏"
      ref={scrollerRef}
    >
      {tabs.map((tab) => {
        if (scope === "bot" && tab !== "bot") return null;
        if (scope === "issues" && tab === "bot") return null;
        const active = state.active === tab;
        if (tab === "bot") {
          return (
            <button
              key="bot"
              type="button"
              data-bot-tab="bot"
              className={tabClass(active && !lockBotTab)}
              disabled={lockBotTab}
              onClick={() => reveal("bot")}
            >
              {botUnread ? (
                <span className="bot-tab-status" data-testid="bot-tab-unread-dot">
                  <IssuePresenceMark presence="unread" />
                </span>
              ) : null}
              小盏
            </button>
          );
        }
        const record = state.openTabs.find((item) => item.sessionId === tab);
        const rawTitle = titles?.[tab] ?? record?.title ?? tab;
        const title = record
          ? record.kind === "manual"
            ? rawTitle.replace(/^跟进 · /, "")
            : workerTabTitle(rawTitle)
          : rawTitle;
        return (
          <Tooltip key={tab} text={title} position="bottom" wrap={false} className="bot-tab-tip">
            <span
              data-bot-tab={tab}
              className={active ? "bot-tab-group active" : "bot-tab-group"}
              data-tab-kind={record?.kind}
            >
              <button
                type="button"
                className={tabClass(active)}
                onClick={() => reveal(tab)}
              >
                {presence?.[tab] ? (
                  <span className="bot-tab-status" aria-hidden="true">
                    <IssuePresenceMark presence={presence[tab]} />
                  </span>
                ) : null}
                <OverflowText
                  className="bot-tab-label"
                  text={title}
                  scrollOnHover={false}
                  nativeTitle={false}
                />
              </button>
              <button
                type="button"
                className="bot-tab-close"
                aria-label="关闭"
                onClick={(event) => {
                  event.stopPropagation();
                  onClose(tab);
                }}
              >
                <span aria-hidden="true">×</span>
              </button>
            </span>
          </Tooltip>
        );
      })}
    </OverflowScroller>
  );
}
