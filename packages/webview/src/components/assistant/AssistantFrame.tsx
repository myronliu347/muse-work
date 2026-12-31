import type React from "react";
import { AssistantPage } from "./AssistantPage";
import { AssistantListsPanel } from "./AssistantListsPanel";
import { BotTabs } from "../desktop/BotTabs";
import type { BotWorkspaceContextValue } from "../desktop/BotTabs";
import { DesktopPanelSlots, type DesktopPanelSlotsProps } from "../desktop/DesktopPanelSlots";
import type { ConversationTab } from "../desktop/botWorkspace";
import { ChatBody } from "../chat/ChatBody";
import {
  SessionInfoPanel,
  sessionWorktreeInfo,
} from "../chat/SessionInfoPanel";
import { PanelToggleControl } from "../panels/PanelToggleControl";
import { type IssuePresence } from "../session/SessionStatusGlyph";
import { PANEL_MIN_WIDTH } from "../../muse/layout";
import { DOCK_DETAIL_TAB } from "../../muse/panelTabs";
import { ResizableSplit } from "../shared/ResizableSplit";
import { useConversationColumnWidth } from "../../hooks/useConversationColumnWidth";
import type { ChatAppCore } from "../../hooks/useChatAppCore";
import type { BotIssueBoard } from "../../hooks/useBotIssueBoard";
import type { MuseApiClient } from "../../muse/apiClient";
import type {
  ChatAction,
  ChatState,
  ConfirmationDecision,
  DesktopHostProps,
  Message,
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
  assistantDockOpen,
  toggleAssistantDock,
  chatContainerRef,
  chatColumnWidth,
  chatMinWidth,
  museApi,
  vscode,
  assistantInputRef,
  messageInputRef,
  onAssistantViewMode,
  openMessageFile,
  handleOpenPreview,
  host,
  setBotComposerFocused,
  state,
  handleLogin,
  handleRewindToMessage,
  dockWorkdir,
  handleOpenAgentTranscript,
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
  conversationTab,
  conversationLoading,
  conversationShowWelcome,
  conversationStreaming,
  conversationMessages,
  loadOlderConversationMessages,
  sessionPresence,
}: {
  leftPanelWidth: number;
  botListsWide: boolean;
  workspace: BotWorkspaceContextValue;
  assistantVisible: boolean;
  dockFullscreen: boolean;
  assistantView: "chat" | "transcript";
  board: BotIssueBoard;
  setAssistantDockOpen: (open: boolean) => void;
  assistantDockOpen: boolean;
  toggleAssistantDock: () => void;
  chatContainerRef: React.RefObject<HTMLDivElement>;
  chatColumnWidth: number;
  chatMinWidth: number;
  museApi: MuseApiClient;
  vscode: VsCodeApi;
  assistantInputRef: React.RefObject<import("../chat/MessageInput").MessageInputHandle>;
  messageInputRef: React.RefObject<import("../chat/MessageInput").MessageInputHandle>;
  onAssistantViewMode: (mode: "chat" | "transcript") => void;
  openMessageFile: (path: string, startLine?: number, endLine?: number) => void;
  handleOpenPreview: (url: string) => void;
  host: DesktopHostProps | undefined;
  setBotComposerFocused: (focused: boolean) => void;
  state: ChatState;
  handleLogin: () => void;
  handleRewindToMessage: (messageId: string) => void;
  dockWorkdir: string | null | undefined;
  handleOpenAgentTranscript: (toolBlock: ToolBlock) => void;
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
  /** Active ordinary conversation tab (manual follow / worker). */
  conversationTab?: ConversationTab;
  conversationLoading: boolean;
  conversationShowWelcome: boolean;
  conversationStreaming: boolean;
  conversationMessages: Message[];
  loadOlderConversationMessages: () => void;
  sessionPresence: Record<string, IssuePresence | null>;
}) {
  const {
    botQueue,
    botIssues,
    botMenu,
    selectBotPanel,
    setBotMenu,
    clearIssueUnreadRef,
    setBotSwitchHost,
    markAllProgressSeen,
    botSwitchHost,
  } = board;
  const onBotHome = workspace.active === "bot";
  const showBotLists =
    assistantVisible &&
    !dockFullscreen &&
    onBotHome &&
    assistantView === "chat";
  const progressUnread = botIssues.some((issue) => (issue.unreadCount ?? 0) > 0);
  const progressItems = botIssues
    .filter((issue) => (issue.unreadCount ?? 0) > 0)
    .map((issue) => ({
      issueId: issue.issueId,
      title: issue.title,
      unread: issue.unreadCount ?? 0,
      ...(issue.latestProgress
        ? {
            summary: issue.latestProgress.summary,
            at: issue.latestProgress.createdAt,
          }
        : {}),
    }));
  void botListsWide;
  void leftPanelWidth;
  void assistantInputRef;
  void messageInputRef;

  const composerLists = showBotLists ? (
    <AssistantListsPanel
      queue={botQueue}
      issues={botIssues}
      progress={progressItems}
      selected={workspace.panel}
      onSelect={selectBotPanel}
      onOpenIssue={(issueId) => selectBotPanel({ kind: "issue", issueId })}
      onOpenDock={() => setAssistantDockOpen(true)}
      onOpenProgressIssue={(issueId) => {
        selectBotPanel({ kind: "issue", issueId });
        workspace.selectDock(DOCK_DETAIL_TAB);
        setAssistantDockOpen(true);
      }}
      onMarkAllProgressRead={markAllProgressSeen}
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

  const workerReadOnly = conversationTab?.kind === "worker";
  const conversationInfo = conversationTab && !dockFullscreen ? (
    <SessionInfoPanel
      key={state.currentSession?.id ?? conversationTab.sessionId}
      workdir={dockWorkdir ?? state.workdir}
      worktree={sessionWorktreeInfo(state.currentSession)}
      tasks={state.tasks}
      isTaskListCollapsed={state.isTaskListCollapsed}
      onToggleTaskList={() => dispatch({ type: "TOGGLE_TASK_LIST_COLLAPSE" })}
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
  const conversationBody = conversationTab ? (
    <div className="assistant-split-passthrough">
      <div
        className={`issue-tab-transcript conversation-tab-transcript conversation-tab-transcript--${conversationTab.kind}`}
        data-testid="conversation-tab-transcript"
        data-tab-kind={conversationTab.kind}
        data-tab-session={conversationTab.sessionId}
      >
        {conversationTab.kind === "worker" ? (
          <div className="issue-worker-readonly" data-testid="issue-worker-readonly">
            只读工作会话 · 由当前跟进方补充信息
          </div>
        ) : null}
        <ChatBody
          hideInlineTaskLists
          messageNavMinEntries={1}
          hideWelcome={conversationLoading ? true : !conversationShowWelcome}
          transcriptSkeleton={conversationLoading}
          onSelectPrompt={(text) => messageInputRef.current?.setText(text)}
          isRestoring={false}
          messages={conversationMessages}
          initialized
          isAuthenticated={state.isAuthenticated}
          configurationData={state.configurationData}
          onLogin={handleLogin}
          queuedMessages={state.queuedMessages}
          isStreaming={conversationStreaming}
          isCompacting={state.isCompacting}
          vscode={vscode}
          onRewindToMessage={workerReadOnly ? () => {} : handleRewindToMessage}
          workdir={dockWorkdir ?? undefined}
          onOpenPreview={handleOpenPreview}
          onOpenFile={openMessageFile}
          onOpenAgentTranscript={handleOpenAgentTranscript}
          hasOlderMessages={state.hasOlderMessages}
          onLoadOlder={loadOlderConversationMessages}
          onRevertFileHistory={
            workerReadOnly ? () => {} : handleRevertFileHistory
          }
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
          pendingConfirmations={
            workerReadOnly ? [] : state.pendingConfirmations
          }
          onConfirm={
            workerReadOnly
              ? () => {}
              : handleConfirmation
          }
          onReject={workerReadOnly ? () => {} : handleRejection}
          currentSession={state.currentSession}
          composer={conversationTab.kind === "manual" ? composer : undefined}
        />
      </div>
    </div>
  ) : null;

  return (
    <div
      className="chat-container assistant-frame"
      ref={chatContainerRef}
      data-testid="assistant-frame"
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
            presence={sessionPresence}
            onFocus={workspace.focusTab}
            onClose={workspace.closeSessionTab}
            progressUnread={progressUnread}
          />
          <div className="bot-frame-switch" ref={setBotSwitchHost}>
            {conversationInfo}
          </div>
          {dockToggle ? <div className="bot-frame-end">{dockToggle}</div> : null}
        </div>
        <div className="desktop-chat-main">
          {conversationTab ? (
            conversationBody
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
        </div>
      </ResizableSplit>
    </div>
  );
}
