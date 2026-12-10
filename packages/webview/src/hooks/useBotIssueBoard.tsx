import { useCallback, useEffect, useRef, useState } from "react";
import { readBotQueue, type BotListQueueItem } from "../components/desktop/BotLists";
import type { BotWorkspaceContextValue } from "../components/desktop/BotTabs";
import {
  issueTabSessionId,
  sessionActionLabel,
  type PanelSelection,
} from "../components/desktop/botWorkspace";
import { issueGroupActivity } from "../components/session/SessionStatusGlyph";
import type { MuseApiClient } from "../muse/apiClient";
import type { ChatState, DesktopHostProps } from "../types";
import {
  isIssueUpdateUnread,
  markIssueSeen,
  markIssuesSeen,
  useIssueSeen,
} from "../muse/issueSeen";

/** Muse Bot queue, issue rows, and which issue column is on screen. */
export function useBotIssueBoard({
  assistantVisible,
  museApi,
  host,
  workspace,
  state,
}: {
  assistantVisible: boolean;
  museApi: MuseApiClient;
  host: DesktopHostProps | undefined;
  workspace: BotWorkspaceContextValue;
  state: ChatState;
}) {
  const [botSwitchHost, setBotSwitchHost] = useState<HTMLDivElement | null>(null);
  const [botMenu, setBotMenu] = useState<"queue" | "todo" | null>(null);
  const [botQueue, setBotQueue] = useState<BotListQueueItem[]>([]);
  useEffect(() => {
    if (!assistantVisible) return;
    let cancelled = false;
    let sawPush = false;
    const apply = (items: unknown) => {
      if (!cancelled && Array.isArray(items)) setBotQueue(readBotQueue(items));
    };
    void museApi
      .listAssistantQueue()
      .then((page) => {
        if (sawPush) return;
        apply(page.items);
      })
      .catch(() => undefined);
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { command?: string; items?: unknown };
      if (data?.command !== "assistant:queue") return;
      sawPush = true;
      apply(data.items);
    };
    window.addEventListener("message", onMessage);
    return () => {
      cancelled = true;
      window.removeEventListener("message", onMessage);
    };
  }, [assistantVisible, museApi]);
  const seen = useIssueSeen();
  const issueActivityById = new Map(
    (host?.issueGroups ?? []).map((group) => [
      group.issueId,
      issueGroupActivity(group, {
        currentSessionId: state.currentSession?.id,
        isStreaming: state.isStreaming,
      }),
    ]),
  );
  const botIssues = (host?.issueGroups ?? []).map((group) => {
    const activity = issueActivityById.get(group.issueId);
    const presence = activity?.presence ?? null;
    const latest = group.latestUpdate;
    const unreadCount = (group.updates ?? []).filter(
      (update) =>
        !update.userPresent &&
        isIssueUpdateUnread(group.issueId, update.at, seen),
    ).length;
    return {
      issueId: group.issueId,
      title: group.title,
      priority: group.priority,
      type: group.type,
      presence:
        presence === "unread" && !workspace.openIssueIds.includes(group.issueId)
          ? null
          : presence,
      statusLabel: activity?.label,
      started: Boolean(issueTabSessionId(group)),
      openLabel: issueTabSessionId(group)
        ? sessionActionLabel(workspace, group.issueId)
        : null,
      ...(latest
        ? { latestUpdate: { summary: latest.summary, at: latest.at } }
        : {}),
      ...(unreadCount > 0 ? { unreadCount } : {}),
    };
  });
  const issueTabPresence: Record<string, ReturnType<typeof issueGroupActivity>["presence"]> = {};
  for (const [issueId, activity] of issueActivityById) {
    issueTabPresence[issueId] = activity.presence;
  }
  const clearIssueUnreadRef = useRef<(issueId: string) => void>(() => {});
  // Reclaim a tab only when its issue moved from the open list to the closed
  // list. An issue that was already closed can still be opened read-only from
  // the detail rail; selecting it or opening its session must not clear it.
  const seenOpenRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (host?.type !== "desktop") return;
    const open = new Set((host.issueGroups ?? []).map((group) => group.issueId));
    const closed = new Set(
      (host.closedIssueGroups ?? []).map((group) => group.issueId),
    );
    const previousOpen = seenOpenRef.current;
    seenOpenRef.current = open;
    if (!previousOpen) return;
    const justClosed = new Set(
      [...previousOpen].filter(
        (issueId) => !open.has(issueId) && closed.has(issueId),
      ),
    );
    if (justClosed.size === 0) return;
    for (const issueId of workspace.openIssueIds) {
      if (justClosed.has(issueId)) workspace.closeIssueTab(issueId);
    }
  }, [host?.type, host?.issueGroups, host?.closedIssueGroups, workspace]);
  const selectBotPanel = useCallback(
    (
      panel: Exclude<PanelSelection, { kind: "none" }>,
      opts?: { followTab?: boolean },
    ) => {
      workspace.selectPanel(panel, opts);
      setBotMenu(null);
      if (panel.kind === "issue") {
        clearIssueUnreadRef.current(panel.issueId);
        markIssueSeen(panel.issueId);
      }
    },
    [workspace],
  );
  useEffect(() => {
    if (workspace.panel.kind === "issue") markIssueSeen(workspace.panel.issueId);
    if (workspace.active !== "bot") markIssueSeen(workspace.active);
  }, [workspace.panel, workspace.active]);

  const markAllProgressSeen = useCallback(() => {
    markIssuesSeen(
      botIssues
        .filter((issue) => (issue.unreadCount ?? 0) > 0)
        .map((issue) => issue.issueId),
    );
  }, [botIssues]);

  const openIssueGroup =
    workspace.active === "bot"
      ? undefined
      : ((host?.issueGroups ?? []).find(
          (group) => group.issueId === workspace.active,
        ) ??
        (host?.closedIssueGroups ?? []).find(
          (group) => group.issueId === workspace.active,
        ));
  // One session at a time: the issue column shows the active issue, there is
  // no second bot+issue split view.
  const shownIssueGroup = openIssueGroup;

  return {
    botSwitchHost,
    setBotSwitchHost,
    botMenu,
    setBotMenu,
    botQueue,
    botIssues,
    issueTabPresence,
    clearIssueUnreadRef,
    selectBotPanel,
    shownIssueGroup,
    markAllProgressSeen,
  };
}

export type BotIssueBoard = ReturnType<typeof useBotIssueBoard>;
