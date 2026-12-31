import { useCallback, useEffect, useRef, useState } from "react";
import { readBotQueue, type BotListQueueItem } from "../components/desktop/BotLists";
import type { BotWorkspaceContextValue } from "../components/desktop/BotTabs";
import type { PanelSelection } from "../components/desktop/botWorkspace";
import { issueGroupActivity, type IssuePresence } from "../components/session/SessionStatusGlyph";
import type { MuseApiClient } from "../muse/apiClient";
import type { ChatState, DesktopHostProps } from "../types";
import {
  isIssueUpdateUnread,
  markIssueSeen,
  markIssuesSeen,
  useIssueSeen,
} from "../muse/issueSeen";
import { clearIssueDiffTarget } from "../muse/issueDiffTarget";

/** Muse Bot queue, issue rows, and which issue is selected for the detail dock. */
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

  const allGroups = [
    ...(host?.issueGroups ?? []),
    ...(host?.closedIssueGroups ?? []),
  ];
  const issueActivityById = new Map(
    allGroups.map((group) => [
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
    const latest = group.latestProgress;
    const unreadCount = latest
      ? isIssueUpdateUnread(group.issueId, latest.createdAt, seen)
        ? 1
        : 0
      : 0;
    return {
      issueId: group.issueId,
      title: group.title,
      type: group.type,
      status: group.status,
      followMode: group.followMode,
      presence,
      statusLabel: activity?.label,
      ...(latest
        ? {
            latestProgress: {
              summary: latest.summary,
              createdAt: latest.createdAt,
            },
          }
        : {}),
      ...(unreadCount > 0 ? { unreadCount } : {}),
    };
  });
  // Presence is per ordinary session now (manual follow / worker tabs).
  const sessionPresence: Record<string, IssuePresence | null> = {};
  for (const group of allGroups) {
    for (const session of group.sessions ?? []) {
      if (session.waitingConfirmation) sessionPresence[session.sessionId] = "waiting";
      else if (session.running) sessionPresence[session.sessionId] = "running";
      else if (session.unreadDone) sessionPresence[session.sessionId] = "unread";
      else sessionPresence[session.sessionId] = null;
    }
  }
  const clearIssueUnreadRef = useRef<(issueId: string) => void>(() => {});
  const selectBotPanel = useCallback(
    (
      panel: Exclude<PanelSelection, { kind: "none" }>,
      opts?: { followTab?: boolean },
    ) => {
      const previousIssueId =
        workspace.panel.kind === "issue" ? workspace.panel.issueId : undefined;
      workspace.selectPanel(panel, opts);
      clearIssueDiffTarget(previousIssueId, panel);
      setBotMenu(null);
      if (panel.kind === "issue") {
        clearIssueUnreadRef.current(panel.issueId);
        markIssueSeen(panel.issueId);
      }
    },
    [workspace],
  );
  const selectedIssueId =
    workspace.panel.kind === "issue" ? workspace.panel.issueId : undefined;
  const selectedLatestProgressAt = selectedIssueId
    ? allGroups.find((group) => group.issueId === selectedIssueId)?.latestProgress?.createdAt
    : undefined;
  useEffect(() => {
    if (selectedIssueId) markIssueSeen(selectedIssueId);
  }, [selectedIssueId, selectedLatestProgressAt]);
  // Reading an Issue's follow/worker conversation tab counts as reading that
  // Issue. Without this, its progress stays "unread" and keeps lighting the
  // 小盏 tab dot even though the user is already inside the Issue.
  const activeConversation =
    workspace.active !== "bot"
      ? workspace.openTabs.find((tab) => tab.sessionId === workspace.active)
      : undefined;
  const activeConversationIssueId = activeConversation?.issueId;
  const activeConversationLatestProgressAt = activeConversationIssueId
    ? allGroups.find((group) => group.issueId === activeConversationIssueId)
        ?.latestProgress?.createdAt
    : undefined;
  useEffect(() => {
    if (activeConversationIssueId) markIssueSeen(activeConversationIssueId);
  }, [activeConversationIssueId, activeConversationLatestProgressAt]);

  const markAllProgressSeen = useCallback(() => {
    markIssuesSeen(
      botIssues
        .filter((issue) => (issue.unreadCount ?? 0) > 0)
        .map((issue) => issue.issueId),
    );
  }, [botIssues]);

  return {
    botSwitchHost,
    setBotSwitchHost,
    botMenu,
    setBotMenu,
    botQueue,
    botIssues,
    sessionPresence,
    clearIssueUnreadRef,
    selectBotPanel,
    markAllProgressSeen,
  };
}

export type BotIssueBoard = ReturnType<typeof useBotIssueBoard>;
