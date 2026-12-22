import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type RefObject,
} from "react";
import type {
  ChatState,
  ChatAction,
  DesktopHostProps,
  VsCodeApi,
} from "../types";
import type { PaneGitBranches } from "../stores";
import type { ChatAppCore } from "./useChatAppCore";
import {
  findIssueGroupForSession,
  isSplitIssueGroup,
} from "../utils/issueGroups";
import { openDesktopSettingsPage } from "../muse/desktopSettingsNav";

interface UseChatSendParams {
  postToHost: ChatAppCore["postToHost"];
  patchPane: ChatAppCore["patchPane"];
  dispatch: Dispatch<ChatAction>;
  vscode: VsCodeApi;
  stateRef: MutableRefObject<ChatState>;
  messageInputRef: RefObject<{
    focus: () => void;
    appendText: (text: string) => void;
    loadQueuedEditContent: (text: string) => void;
  }>;
  state: ChatState;
  host?: DesktopHostProps;
  worktreeChecked: boolean;
  worktreeBranch: string;
  gitBranches: PaneGitBranches | null;
  effectiveWorkdir?: string;
  /** While an issue tab is on screen, send into that session instead of the pane's. */
  pinnedSessionIdRef?: MutableRefObject<string | undefined>;
}

export interface ChatSendHandlers {
  handleSendMessage: (
    text: string,
    images?: Array<{ data: string; mediaType: string }>,
    force?: boolean,
  ) => void;
  handleAbortMessage: () => void;
  handleClearChat: () => void;
  handleDeleteQueuedMessage: (id: string) => void;
  handleEditQueuedMessage: (id: string) => void;
  handleSubmitQueuedEdit: (
    id: string,
    text: string,
    images?: Array<{ data: string; mediaType: string }>,
  ) => void;
  handleCancelQueuedEdit: () => void;
  handleAddComment: (text: string) => void;
}

export function useChatSend({
  postToHost,
  patchPane,
  dispatch,
  vscode,
  stateRef,
  messageInputRef,
  state,
  host,
  worktreeChecked,
  worktreeBranch,
  gitBranches,
  effectiveWorkdir,
  pinnedSessionIdRef,
}: UseChatSendParams): ChatSendHandlers {
  // Live reads for the first-message worktree create. handleSendMessage can
  // close over an older checkbox/branch if the composer send callback lags
  // one render behind a pick.
  const effectiveWorkdirRef = useRef(effectiveWorkdir);
  const worktreeCheckedRef = useRef(worktreeChecked);
  const worktreeBranchRef = useRef(worktreeBranch);
  const gitBranchesRef = useRef(gitBranches);
  useEffect(() => {
    effectiveWorkdirRef.current = effectiveWorkdir;
  }, [effectiveWorkdir]);
  useEffect(() => {
    worktreeCheckedRef.current = worktreeChecked;
  }, [worktreeChecked]);
  useEffect(() => {
    worktreeBranchRef.current = worktreeBranch;
  }, [worktreeBranch]);
  useEffect(() => {
    gitBranchesRef.current = gitBranches;
  }, [gitBranches]);

  const handleClearChat = useCallback(() => {
    // /clear 斜杠命令：三端统一为"原地清空当前会话"，streaming 期间忽略。
    if (stateRef.current.isStreaming) return;

    postToHost({
      command: "clearChat",
    });
  }, [postToHost]);

  const handleSendMessage = useCallback(
    (
      text: string,
      images?: Array<{ data: string; mediaType: string }>,
      force: boolean = false,
    ) => {
      const trimmedText = text.trim();
      if (!trimmedText && (!images || images.length === 0)) return;

      const currentId = stateRef.current.currentSession?.id;
      // 事项标签把消息发给正在看的会话。宿主当前会话若是另一条已关闭事项，不能把这条发送拦住。
      const pinned = pinnedSessionIdRef?.current;
      const targetId = pinned || currentId;
      if (
        host?.type === "desktop" &&
        findIssueGroupForSession(host.closedIssueGroups, targetId)
      ) {
        return;
      }

      const slashMatch = trimmedText.match(
        /^\/(clear|compact|rewind|mcp|status|tasks|workflows|plugin|config|agents|file)(\s|$)/,
      );
      if (slashMatch) {
        const name = slashMatch[1];
        if (name === "file") {
          vscode.postMessage({
            command: "desktopSelectFiles",
            ...(effectiveWorkdirRef.current
              ? { workdir: effectiveWorkdirRef.current }
              : {}),
          });
          return;
        }
        if (name === "clear") {
          handleClearChat();
          return;
        }
        if (name === "compact") {
          postToHost({ command: "compactChat" });
          return;
        }
        if (name === "rewind") {
          patchPane({
            rewindPopupOpen: true,
            rewindCheckpointsLoading: true,
          });
          postToHost({ command: "listRewindCheckpoints" });
          return;
        }
        if (name === "mcp") {
          dispatch({ type: "SHOW_DIALOG", payload: { type: "mcp" } });
          return;
        }
        if (name === "status") {
          dispatch({ type: "SHOW_DIALOG", payload: { type: "status" } });
          return;
        }
        if (name === "tasks") {
          // 后台任务改为 sender 上方实时内联展示，/tasks 只负责展开列表
          dispatch({ type: "EXPAND_BACKGROUND_TASKS" });
          return;
        }
        if (name === "workflows") {
          dispatch({ type: "SHOW_DIALOG", payload: { type: "workflows" } });
          return;
        }
        if (name === "agents") {
          dispatch({ type: "SHOW_DIALOG", payload: { type: "agents" } });
          return;
        }
        if (name === "config") {
          if (host?.type === "desktop") {
            openDesktopSettingsPage();
          } else {
            dispatch({
              type: "SHOW_DIALOG",
              payload: {
                type: "config",
                data: stateRef.current.configurationData || {},
              },
            });
          }
          vscode.postMessage({ command: "getConfiguration" });
          return;
        }
      }

      // Desktop worktree flow (FR-023): on the first message of a new session
      // with the worktree checkbox on, create the worktree first — the main
      // process switches into it and forwards this message.
      const branches = gitBranchesRef.current;
      const selectedBase =
        worktreeBranchRef.current.trim() || branches?.current || "";
      if (
        host?.type === "desktop" &&
        !stateRef.current.messages.some(
          (m) => !(m.role === "user" && m.isMeta),
        ) &&
        worktreeCheckedRef.current &&
        effectiveWorkdirRef.current &&
        branches
      ) {
        postToHost({
          command: "desktopCreateWorktree",
          workdir: effectiveWorkdirRef.current,
          baseBranch: selectedBase || undefined,
          text: trimmedText,
          images: images,
        });
        // Reset the opt-in immediately: the pane-level reset below (on
        // effectiveWorkdir change) only fires after the main process finishes
        // creating the worktree and pushes the new workdir back — within that
        // window a second message would re-enter this branch and create a
        // duplicate worktree. Clearing here keeps one create per message.
        patchPane({ worktreeChecked: false });
        return;
      }

      const issueGroup =
        host?.type === "desktop"
          ? findIssueGroupForSession(host.issueGroups, currentId)
          : undefined;
      const planningSessionId =
        issueGroup && isSplitIssueGroup(issueGroup)
          ? issueGroup.planningSessionId
          : undefined;

      // Issue tab pins the session that should receive this message. The
      // execution tab retargets that pin to planning before send. Otherwise a
      // split issue still sends into its planning session.
      postToHost({
        command: "sendMessage",
        text: trimmedText,
        images: images,
        force: force,
        ...(pinned
          ? { sessionId: pinned }
          : planningSessionId
            ? { sessionId: planningSessionId }
            : {}),
      });
    },
    [
      handleClearChat,
      host,
      postToHost,
      patchPane,
      vscode,
    ],
  );

  const handleAbortMessage = useCallback(() => {
    const pinned = pinnedSessionIdRef?.current;
    if (!state.isStreaming && !pinned) return;
    postToHost({
      command: "abortMessage",
      ...(pinned ? { sessionId: pinned } : {}),
    });
  }, [pinnedSessionIdRef, postToHost, state.isStreaming]);

  const handleDeleteQueuedMessage = useCallback(
    (id: string) => {
      // Optimistically update local state (filter by id)
      const newQueue = state.queuedMessages.filter((qm) => qm.id !== id);
      dispatch({ type: "SET_QUEUED_MESSAGES", payload: newQueue });

      // If the deleted one is being edited, exit editing mode
      if (state.editingQueuedId === id) {
        dispatch({ type: "SET_EDITING_QUEUED_ID", payload: null });
      }

      // Notify extension to delete from SDK's queue by id
      postToHost({
        command: "deleteQueuedMessageById",
        id,
      });
    },
    [state.queuedMessages, state.editingQueuedId, postToHost],
  );

  const handleEditQueuedMessage = useCallback(
    (id: string) => {
      const qm = state.queuedMessages.find((m) => m.id === id);
      if (!qm) return;

      const text = qm.content || qm.text || "";

      // Load content into this pane's input via the imperative ref (scoped to this
      // pane only; window.postMessage would be received by all split-view panes).
      messageInputRef.current?.loadQueuedEditContent(text);
      dispatch({ type: "SET_EDITING_QUEUED_ID", payload: id });
    },
    [state.queuedMessages],
  );

  const handleSubmitQueuedEdit = useCallback(
    (
      id: string,
      text: string,
      images?: Array<{ data: string; mediaType: string }>,
    ) => {
      postToHost({
        command: "updateQueuedMessage",
        id,
        text,
        images,
      });
      dispatch({ type: "SET_EDITING_QUEUED_ID", payload: null });
    },
    [postToHost],
  );

  const handleCancelQueuedEdit = useCallback(() => {
    dispatch({ type: "SET_EDITING_QUEUED_ID", payload: null });
  }, []);

  // Desktop panel comments (preview element picks, diff-line comments) land in
  // this pane's input (not sent), so several can be batched and edited before
  // sending.
  const handleAddComment = useCallback((text: string) => {
    messageInputRef.current?.appendText(text);
  }, []);

  return {
    handleSendMessage,
    handleAbortMessage,
    handleClearChat,
    handleDeleteQueuedMessage,
    handleEditQueuedMessage,
    handleSubmitQueuedEdit,
    handleCancelQueuedEdit,
    handleAddComment,
  };
}
