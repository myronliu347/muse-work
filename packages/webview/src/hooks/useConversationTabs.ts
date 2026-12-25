import { useEffect, useRef } from "react";
import type { BotWorkspaceContextValue } from "../components/desktop/BotTabs";
import type { DesktopHostProps, Message } from "../types";

const EMPTY_MESSAGES: Message[] = [];

/**
 * Drives the ordinary conversation tabs opened in the left chat column:
 * the manual follow session and worker sessions. Selecting a tab makes its
 * session current through the normal host path, so messages stream in exactly
 * like any other conversation.
 */
export function useConversationTabs({
  workspace,
  host,
  assistantVisible,
  currentSessionId,
  messages,
  isStreaming,
  postToHost,
}: {
  workspace: BotWorkspaceContextValue;
  host: DesktopHostProps | undefined;
  assistantVisible: boolean;
  currentSessionId: string | undefined;
  messages: Message[];
  isStreaming: boolean;
  postToHost: (message: { command: "loadOlderMessages"; before: string }) => void;
}) {
  const activeTab = workspace.openTabs.find(
    (tab) => tab.sessionId === workspace.active,
  );
  const sessionActive =
    Boolean(activeTab) && currentSessionId === activeTab?.sessionId;
  const loading = Boolean(activeTab) && !sessionActive;
  const shownMessages: Message[] = sessionActive ? messages : EMPTY_MESSAGES;
  const showWelcome =
    sessionActive && messages.length === 0 && activeTab?.kind === "manual";
  const streaming = sessionActive && isStreaming;
  const requestedSwitchRef = useRef<{
    target: string;
    from: string | undefined;
  } | null>(null);

  useEffect(() => {
    if (!activeTab || sessionActive) {
      if (sessionActive) requestedSwitchRef.current = null;
      return;
    }
    if (!assistantVisible || host?.type !== "desktop") return;
    const last = requestedSwitchRef.current;
    if (last?.target === activeTab.sessionId && last.from === currentSessionId) {
      return;
    }
    requestedSwitchRef.current = {
      target: activeTab.sessionId,
      from: currentSessionId,
    };
    host.onSelectSession(
      activeTab.workdir ?? host.workdir ?? "",
      activeTab.sessionId,
    );
  }, [activeTab, sessionActive, host, currentSessionId, assistantVisible]);

  const loadOlderMessages = () => {
    if (!sessionActive) return;
    const before = messages[0]?.id;
    if (!before) return;
    postToHost({ command: "loadOlderMessages", before });
  };

  return {
    activeTab,
    activeSessionId: activeTab?.sessionId,
    sessionActive,
    loading,
    shownMessages,
    showWelcome,
    streaming,
    loadOlderMessages,
  };
}
