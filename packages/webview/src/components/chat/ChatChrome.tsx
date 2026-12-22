import React, { forwardRef, type Dispatch } from "react";
import { ChatHeader } from "./ChatHeader";
import { PanelToggleControl } from "../panels/PanelToggleControl";
import { ChatBody, type ChatBodyProps } from "./ChatBody";
import { SessionInfoPanel } from "./SessionInfoPanel";
import type {
  ChatAction,
  DesktopPanelKind,
  Message,
  SessionMetadata,
  VsCodeApi,
} from "../../types";
import type { PaneGitBranches } from "../../stores";
import type { ChatAppCore } from "../../hooks/useChatAppCore";
export interface ChatChromeProps extends ChatBodyProps {
  onNewSession: () => void;
  onAbortMessage: () => void;
  messages: Message[];
  currentSession?: SessionMetadata;
  onOpenSettings: () => void;
  onLogin: () => void;
  onLogout: () => void;
  isAuthenticated: boolean;
  postToHost: ChatAppCore["postToHost"];
  patchPane: ChatAppCore["patchPane"];
  dispatch: Dispatch<ChatAction>;
  gitBranches: PaneGitBranches | null;
  isDraftSession: boolean;
  effectiveWorkdir?: string;
  checkedPanels: DesktopPanelKind[];
  onToggleDock: () => void;
  vscode: VsCodeApi;
  /** Issue 详情：标题 + 规划/执行 Tab，渲染在顶栏与会话正文之间。 */
  issueSessionHeader?: React.ReactNode;
  hideChatTitle?: boolean;
}

/**
 * Conversation chrome: the header (incl. the dock panel-toggle hint) above
 * the chat body. headerGitContext is re-derived here
 * from the branch/workdir props instead of being passed down.
 */
export const ChatChrome = forwardRef<
  { scrollToBottom: (behavior?: ScrollBehavior) => void },
  ChatChromeProps
>(function ChatChrome(
  {
    onNewSession,
    onAbortMessage,
    messages,
    currentSession,
    onOpenSettings,
    onLogin,
    onLogout,
    isAuthenticated,
    gitBranches,
    isDraftSession,
    effectiveWorkdir,
    checkedPanels,
    onToggleDock,
    vscode,
    patchPane,
    postToHost,
    issueSessionHeader,
    hideChatTitle = false,
    ...bodyProps
  },
  ref,
) {
  const sessionGitMeta = currentSession as
    | { worktreeBranch?: string; worktreeName?: string }
    | undefined;
  const headerGitContext =
    !isDraftSession
      ? {
          branch:
            gitBranches?.current || sessionGitMeta?.worktreeBranch || undefined,
          worktreeName: sessionGitMeta?.worktreeName,
          workdir: effectiveWorkdir,
        }
      : undefined;

  const panelToggle =
    checkedPanels.length === 0
      ? {
          onToggleDock,
        }
      : undefined;
  const sessionInfo = (
    <SessionInfoPanel
      key={currentSession?.id ?? "none"}
      workdir={effectiveWorkdir ?? bodyProps.workdir}
      tasks={bodyProps.tasks}
      isTaskListCollapsed={bodyProps.isTaskListCollapsed}
      onToggleTaskList={bodyProps.onToggleTaskList}
      backgroundTasks={bodyProps.backgroundTasks}
      isBackgroundTasksCollapsed={bodyProps.isBackgroundTasksCollapsed}
      onToggleBackgroundTasks={bodyProps.onToggleBackgroundTasks}
      onStopTask={bodyProps.onStopTask}
      sessionId={currentSession?.id}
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
  );
  const issueHeaderToolbar = (
    <div className="header-buttons">
      {hideChatTitle ? sessionInfo : null}
      {panelToggle ? <PanelToggleControl {...panelToggle} /> : null}
    </div>
  );

  const issueHeaderWithToolbar =
    issueSessionHeader && hideChatTitle
      ? React.isValidElement(issueSessionHeader)
        ? React.cloneElement(issueSessionHeader, {
            actions: issueHeaderToolbar,
          })
        : issueSessionHeader
      : issueSessionHeader;

  return (
    <>
      {!hideChatTitle ? (
        <ChatHeader
          onNewSession={onNewSession}
          newSessionDisabled={false}
          onAbortMessage={onAbortMessage}
          messages={messages}
          currentSession={currentSession}
          onOpenSettings={onOpenSettings}
          onLogin={onLogin}
          onLogout={onLogout}
          isAuthenticated={isAuthenticated}
          hideSessionButtons
          hideMoreButton
          gitContext={headerGitContext}
          panelToggle={panelToggle}
          sessionInfo={sessionInfo}
        />
      ) : null}
      <div className="chat-conversation-stack">
        {issueHeaderWithToolbar}
        <ChatBody
          ref={ref}
          vscode={vscode}
          messages={messages}
          currentSession={currentSession}
          isAuthenticated={isAuthenticated}
          onLogin={onLogin}
          hideInlineTaskLists
          {...bodyProps}
        />
      </div>
    </>
  );
});
