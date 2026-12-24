import type React from "react";
import { AssistantPage } from "./AssistantPage";
import { AssistantListsPanel } from "./AssistantListsPanel";
import {
  BOT_MESSAGE_COLUMN_MAX,
  botListsColumnWidth,
  botListsWideForPanel,
  BotLists,
} from "../desktop/BotLists";
import { BotTabs } from "../desktop/BotTabs";
import type { BotWorkspaceContextValue } from "../desktop/BotTabs";
import { DesktopPanelSlots, type DesktopPanelSlotsProps } from "../desktop/DesktopPanelSlots";
import type { PanelSelection } from "../desktop/botWorkspace";
import { ChatBody } from "../chat/ChatBody";
import { SessionInfoPanel } from "../chat/SessionInfoPanel";
import type { MessageInputHandle } from "../chat/MessageInput";
import { IssueSessionHeader, type IssueViewTab } from "../issue/IssueSessionHeader";
import { PanelToggleControl } from "../panels/PanelToggleControl";
import { type IssuePresence } from "../session/SessionStatusGlyph";
import { Tooltip } from "../shared/Tooltip";
import { PANEL_MIN_WIDTH } from "../../muse/layout";
import { DOCK_DETAIL_TAB } from "../../muse/panelTabs";
import { ResizableSplit } from "../shared/ResizableSplit";
import { useConversationColumnWidth } from "../../hooks/useConversationColumnWidth";
import type { ChatAppCore } from "../../hooks/useChatAppCore";
import type { BotIssueBoard } from "../../hooks/useBotIssueBoard";
import type { MuseApiClient } from "../../muse/apiClient";
import { isSplitIssueGroup } from "../../utils/issueGroups";
import type {
  ChatAction,
  ChatState,
  ConfirmationDecision,
  DesktopHostProps,
  DesktopIssueGroup,
  ToolBlock,
  VsCodeApi,
} from "../../types";

function AssistantWelcome() {
  return (
    <div className="assistant-welcome">
      <h1 className="welcome-headline" data-testid="welcome-headline">
        今天想让我帮你办点什么？
      </h1>
    </div>
  );
}

/**
 * Opening an Issue's detail keeps whatever scroll position the previous Issue
 * had. 「看总结」 must land on the 完成结论 at the top, even when the same
 * closed Issue was already selected (so selecting it again is a state no-op).
 */
function scrollIssueDetailToTop(container: HTMLElement | null): void {
  if (typeof requestAnimationFrame !== "function") return;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      container
        ?.querySelectorAll<HTMLElement>(".dock-detail-scroll")
        .forEach((el) => {
          el.scrollTop = 0;
        });
    });
  });
}

export function AssistantFrame({
  leftPanelWidth,
  botListsWide,
  workspace,
  assistantVisible,
  dockFullscreen,
  assistantView,
  board,
  setAssistantDockOpen,
  openIssueViewTab,
  setIssueTabChoice,
  assistantDockOpen,
  toggleAssistantDock,
  chatContainerRef,
  chatColumnWidth,
  chatMinWidth,
  issueTitles,
  museApi,
  vscode,
  assistantInputRef,
  messageInputRef,
  onAssistantViewMode,
  openMessageFile,
  openIssueMessageFile,
  handleOpenPreview,
  host,
  setBotComposerFocused,
  issueShowWelcome,
  shownIssueMessages,
  state,
  handleLogin,
  issueLoading,
  issueStreaming,
  handleRewindToMessage,
  dockWorkdir,
  handleOpenAgentTranscript,
  loadOlderIssueMessages,
  handleRevertFileHistory,
  revertingFileHistory,
  openFileHistoryDiff,
  postToHost,
  patchPane,
  dispatch,
  handleEditQueuedMessage,
  handleDeleteQueuedMessage,
  handleConfirmation,
  handleRejection,
  composer,
  dock,
}: {
  leftPanelWidth: number;
  botListsWide: boolean;
  workspace: BotWorkspaceContextValue;
  assistantVisible: boolean;
  dockFullscreen: boolean;
  assistantView: "chat" | "transcript";
  board: BotIssueBoard;
  setAssistantDockOpen: (open: boolean) => void;
  openIssueViewTab: IssueViewTab;
  setIssueTabChoice: (choice: { issueId: string; tab: IssueViewTab }) => void;
  assistantDockOpen: boolean;
  toggleAssistantDock: () => void;
  chatContainerRef: React.RefObject<HTMLDivElement>;
  /** Measured width of the assistant container (chat + dock). */
  chatColumnWidth: number;
  chatMinWidth: number;
  issueTitles: Record<string, string>;
  museApi: MuseApiClient;
  vscode: VsCodeApi;
  assistantInputRef: React.RefObject<MessageInputHandle>;
  messageInputRef: React.RefObject<MessageInputHandle>;
  onAssistantViewMode: (mode: "chat" | "transcript") => void;
  openMessageFile: (path: string, startLine?: number, endLine?: number) => void;
  openIssueMessageFile: (path: string, startLine?: number, endLine?: number) => void;
  handleOpenPreview: (url: string) => void;
  host: DesktopHostProps | undefined;
  setBotComposerFocused: (focused: boolean) => void;
  issueShowWelcome: boolean;
  shownIssueMessages: ChatState["messages"];
  state: ChatState;
  handleLogin: () => void;
  /** The issue session is still being activated; its chat state is not ours yet. */
  issueLoading: boolean;
  issueStreaming: boolean;
  handleRewindToMessage: (messageId: string) => void;
  dockWorkdir: string | null | undefined;
  handleOpenAgentTranscript: (toolBlock: ToolBlock) => void;
  loadOlderIssueMessages: () => void;
  handleRevertFileHistory: (messageIds: string[]) => void;
  revertingFileHistory: boolean;
  openFileHistoryDiff: (path: string) => void;
  postToHost: (message: Record<string, unknown>) => void;
  patchPane: ChatAppCore["patchPane"];
  dispatch: React.Dispatch<ChatAction>;
  handleEditQueuedMessage: (id: string) => void;
  handleDeleteQueuedMessage: (id: string) => void;
  handleConfirmation: (confirmationId: string, decision?: ConfirmationDecision) => void;
  handleRejection: (confirmationId: string) => void;
  composer: React.ReactNode;
  dock: DesktopPanelSlotsProps;
}) {
  const {
    botQueue,
    botIssues,
    botMenu,
    selectBotPanel,
    setBotMenu,
    clearIssueUnreadRef,
    shownIssueGroup,
    issueTabPresence,
    setBotSwitchHost,
    markAllProgressSeen,

    botSwitchHost,
  } = board;
  const showWideCards =
    leftPanelWidth > 0 ? botListsWideForPanel(leftPanelWidth) : botListsWide;
  const onBotHome = workspace.active === "bot";
  const showBotLists =
    assistantVisible &&
    !dockFullscreen &&
    !(onBotHome && assistantView === "transcript");
  // The assistant home keeps the queue/issues above the sender; only issue
  // sessions still use the corner cards or title-bar tools.
  const showComposerLists =
    showBotLists && !shownIssueGroup && assistantView === "chat";
  const showCornerLists = showBotLists && Boolean(shownIssueGroup);
  const showCards = showCornerLists && onBotHome && showWideCards;
  const botColumnMax =
    showCards && leftPanelWidth > 0
      ? Math.min(BOT_MESSAGE_COLUMN_MAX, Math.floor(botListsColumnWidth(leftPanelWidth)))
      : undefined;
  const progressUnread = botIssues.some((issue) => (issue.unreadCount ?? 0) > 0);
  const progressItems = botIssues
    .filter((issue) => (issue.unreadCount ?? 0) > 0)
    .map((issue) => ({
      issueId: issue.issueId,
      title: issue.title,
      unread: issue.unreadCount ?? 0,
      ...(issue.latestUpdate ? { summary: issue.latestUpdate.summary, at: issue.latestUpdate.at } : {}),
    }));
  const botLists = showCornerLists ? (
    <BotLists
      queue={botQueue}
      issues={botIssues}
      selected={workspace.panel}
      wide={showCards}
      menu={botMenu}
      showQueue={false}
      showIssues={false}
      onSelect={selectBotPanel}
      onOpenIssue={(issueId) => {
        workspace.openIssueSession(issueId);
        workspace.selectPanel({ kind: "issue", issueId });
        setBotMenu(null);
        clearIssueUnreadRef.current(issueId);
      }}
      onOpenDock={() => setAssistantDockOpen(true)}
      onToggleMenu={(next) => setBotMenu((current) => (current === next ? null : next))}
      onDismissMenu={() => setBotMenu(null)}
    />
  ) : null;

  const composerLists = showComposerLists ? (
    <AssistantListsPanel
      queue={botQueue}
      issues={botIssues}
      progress={progressItems}
      selected={workspace.panel}
      onSelect={selectBotPanel}
      onOpenIssue={(issueId) => {
        workspace.openIssueSession(issueId);
        workspace.selectPanel({ kind: "issue", issueId });
        clearIssueUnreadRef.current(issueId);
      }}
      onOpenDock={() => setAssistantDockOpen(true)}
      onOpenProgressIssue={(issueId) => {
        selectBotPanel({ kind: "issue", issueId });
        workspace.selectDock(DOCK_DETAIL_TAB);
        setAssistantDockOpen(true);
      }}
      onMarkAllProgressRead={markAllProgressSeen}
    />
  ) : null;

  const issueSessionInfo = shownIssueGroup ? (
    <SessionInfoPanel
      key={state.currentSession?.id ?? shownIssueGroup.issueId}
      workdir={dockWorkdir ?? state.workdir}
      tasks={state.tasks}
      isTaskListCollapsed={state.isTaskListCollapsed}
      onToggleTaskList={() =>
        dispatch({ type: "TOGGLE_TASK_LIST_COLLAPSE" })
      }
      backgroundTasks={state.backgroundTasks}
      isBackgroundTasksCollapsed={state.isBackgroundTasksCollapsed}
      onToggleBackgroundTasks={() =>
        dispatch({ type: "TOGGLE_BACKGROUND_TASKS_COLLAPSE" })
      }
      onStopTask={(taskId) =>
        postToHost({ command: "stopBackgroundTask", taskId })
      }
      sessionId={state.currentSession?.id}
      vscode={vscode}
      onRevealWorkdir={(path) =>
        postToHost({ command: "revealInFinder", path })
      }
      onOpenAgentTranscript={(task) =>
        patchPane({
          agentTranscript: {
            subagentId: task.subagentId ?? task.id,
            title:
              task.description?.trim() ||
              task.command?.trim() ||
              "Agent",
          },
        })
      }
    />
  ) : null;

  const shownIssueHeader = shownIssueGroup ? (
    <IssueSessionHeader
      placement="corner"
      title={shownIssueGroup.title}
      activeTab={openIssueViewTab}
      onTabChange={(tab) => {
        if (tab === "execution" && !shownIssueGroup.executionSessionId) return;
        setIssueTabChoice({ issueId: shownIssueGroup.issueId, tab });
      }}
      showTabs={isSplitIssueGroup(shownIssueGroup)}
      executionEnabled={Boolean(shownIssueGroup.executionSessionId)}
      actions={issueSessionInfo}
    />
  ) : null;

  const dockToggle = assistantDockOpen ? null : (
    <div className="bot-frame-dock-toggle">
      <PanelToggleControl onToggleDock={toggleAssistantDock} />
    </div>
  );
  const { width: conversationWidth, onWidthChange: onConversationWidthChange } =
    useConversationColumnWidth({
      scope: "assistant",
      open: assistantDockOpen,
      chatColumnWidth,
      chatMinWidth,
      containerRef: chatContainerRef,
    });
  return (
    <div
      className="chat-container assistant-frame"
      ref={chatContainerRef}
      data-testid="assistant-frame"
      style={
        {
          ...(botColumnMax != null ? { "--bot-column-max": `${botColumnMax}px` } : {}),
        } as React.CSSProperties
      }
    >
      <ResizableSplit
        className="assistant-frame-body"
        style={{ height: "auto" }}
        side="end"
        sized={assistantDockOpen ? "content" : "side"}
        fixed={assistantDockOpen ? "content" : "side"}
        width={assistantDockOpen ? conversationWidth : 0}
        minWidth={assistantDockOpen ? chatMinWidth : 0}
        sideMinWidth={assistantDockOpen ? PANEL_MIN_WIDTH : undefined}
        contentMinWidth={chatMinWidth}
        onWidthChange={onConversationWidthChange}
        visible={assistantDockOpen}
        disabled={!assistantDockOpen || dockFullscreen}
        contentClassName="assistant-chat-panel"
        contentStyle={{ overflow: "hidden" }}
        separatorClassName="desktop-chat-separator"
        separatorTestId="desktop-panel-dock-resize"
        separatorLabel="调整面板宽度"
        separatorHidden={!assistantDockOpen || dockFullscreen}
        sideContent={assistantDockOpen ? <DesktopPanelSlots {...dock} /> : null}
      >
      <div className="bot-frame-bar">
          <BotTabs
            state={workspace}
            titles={issueTitles}
            presence={issueTabPresence}
            onFocus={workspace.focusTab}
            onClose={workspace.closeIssueTab}
            progressUnread={progressUnread}
          />
          <div className="bot-frame-switch" ref={setBotSwitchHost}>
            {shownIssueHeader}
          </div>
        {showCards ? null : botLists}
        {/* The end group owns the bar's right inset (8px). With the dock open
            it has no toggle and an empty div would add a second 8px, pushing
            the list tools off the edge they share with other bars. */}
        {dockToggle ? <div className="bot-frame-end">{dockToggle}</div> : null}
      </div>
        <div className="desktop-chat-main">
          {shownIssueGroup ? (
            <div className="assistant-split-passthrough">
            <div className="issue-tab-transcript" data-testid="issue-tab-transcript">
              <ChatBody
                hideInlineTaskLists
                hideWelcome={issueLoading ? true : !issueShowWelcome}
                transcriptSkeleton={issueLoading}
                onSelectPrompt={(text) => messageInputRef.current?.setText(text)}
                isRestoring={false}
                messages={shownIssueMessages}
                initialized
                isAuthenticated={state.isAuthenticated}
                configurationData={state.configurationData}
                onLogin={handleLogin}
                queuedMessages={state.queuedMessages}
                isStreaming={issueStreaming}
                isCompacting={state.isCompacting}
                vscode={vscode}
                onRewindToMessage={handleRewindToMessage}
                workdir={dockWorkdir ?? undefined}
                onOpenPreview={handleOpenPreview}
                onOpenFile={openIssueMessageFile}
                onOpenAgentTranscript={handleOpenAgentTranscript}
                hasOlderMessages={state.hasOlderMessages}
                onLoadOlder={loadOlderIssueMessages}
                onRevertFileHistory={handleRevertFileHistory}
                revertingFileHistory={revertingFileHistory}
                onOpenFileHistoryFile={openFileHistoryDiff}
                backgroundTasks={state.backgroundTasks}
                isBackgroundTasksCollapsed={state.isBackgroundTasksCollapsed}
                onToggleBackgroundTasks={() =>
                  dispatch({ type: "TOGGLE_BACKGROUND_TASKS_COLLAPSE" })
                }
                onStopTask={(taskId) =>
                  postToHost({ command: "stopBackgroundTask", taskId })
                }
                tasks={state.tasks}
                isTaskListCollapsed={state.isTaskListCollapsed}
                onToggleTaskList={() => dispatch({ type: "TOGGLE_TASK_LIST_COLLAPSE" })}
                isQueueCollapsed={state.isQueueCollapsed}
                onToggleQueueCollapse={() => dispatch({ type: "TOGGLE_QUEUE_COLLAPSE" })}
                onEditQueuedMessage={handleEditQueuedMessage}
                onDeleteQueuedMessage={handleDeleteQueuedMessage}
                editingQueuedId={state.editingQueuedId}
                pendingConfirmations={state.pendingConfirmations}
                onConfirm={handleConfirmation}
                onReject={handleRejection}
                currentSession={state.currentSession}
                composer={composer}
              />
            </div>
            </div>
          ) : (
            <AssistantPage
              api={museApi}
              vscode={vscode}
              showPanelToggle={false}
              onToggleDock={toggleAssistantDock}
              onViewModeChange={onAssistantViewMode}
              onOpenFile={openMessageFile}
              onOpenUrl={handleOpenPreview}
              hideQueue={assistantVisible}
              inputRef={messageInputRef}
              composerLead={composerLists}
              mentionIssues={(host?.issueGroups ?? []).map((group) => ({
                id: group.issueId,
                title: group.title,
                type: group.type,
              }))}
              onSelectIssue={(issueId) => selectBotPanel({ kind: "issue", issueId })}
              onOpenIssue={(issueId) => {
                selectBotPanel({ kind: "issue", issueId });
                workspace.selectDock(DOCK_DETAIL_TAB);
                setAssistantDockOpen(true);
                scrollIssueDetailToTop(chatContainerRef.current);
              }}
              emptyState={<AssistantWelcome />}
              viewSwitchHost={botSwitchHost}
            />
          )}
          {showCards ? botLists : null}
        </div>
      </ResizableSplit>
    </div>
  )
}
