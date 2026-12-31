import React, { forwardRef, type Dispatch } from "react";
import { ChatHeader } from "./ChatHeader";
import { PanelToggleControl } from "../panels/PanelToggleControl";
import { ChatBody, type ChatBodyProps } from "./ChatBody";
import {
  SessionInfoPanel,
  sessionWorktreeInfo,
} from "./SessionInfoPanel";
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
  /** The right dock covers the conversation column. */
  panelFullscreen?: boolean;
  vscode: VsCodeApi;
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
    panelFullscreen = false,
    vscode,
    patchPane,
    postToHost,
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
  const sessionInfo = panelFullscreen ? null : (
    <SessionInfoPanel
      key={currentSession?.id ?? "none"}
      workdir={effectiveWorkdir ?? bodyProps.workdir}
      worktree={sessionWorktreeInfo(currentSession)}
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
  return (
    <>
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
      <div className="chat-conversation-stack">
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
