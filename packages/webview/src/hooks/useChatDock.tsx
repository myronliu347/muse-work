import { useEffect, useMemo, useState } from "react";
import type React from "react";
import type { DockSurface } from "./useDockSurface";
import type { BotIssueBoard } from "./useBotIssueBoard";
import { DockDetail } from "../components/desktop/DockDetail";
import type { BotWorkspaceContextValue } from "../components/desktop/BotTabs";
import type { BotListIssue, BotListQueueItem } from "../components/desktop/BotLists";
import type { DesktopPanelSlotsProps } from "../components/desktop/DesktopPanelSlots";
import type { MessageInputHandle } from "../components/chat/MessageInput";
import { DOCK_DETAIL_TAB } from "../muse/panelTabs";
import { patchDockTool } from "../muse/dockTools";
import {
  issueGroupWorkdir,
  issueWorkdirChoices,
} from "../utils/issueGroups";
import type { MuseApiClient } from "../muse/apiClient";
import type { ConversationTab } from "../components/desktop/botWorkspace";
import { getHostCapabilities } from "../muse/hostCapabilities";
import {
  ASSISTANT_PANEL_GROUP_KEY,
  EMPTY_DOCK_TOOLS,
  emptyFileTreeState,
  usePanelGroupStore,
} from "../stores";
import type { IssuePresence } from "../components/session/SessionStatusGlyph";
import type {
  ChatState,
  DesktopHostProps,
  DesktopIssueGroup,
  DesktopSessionEntry,
  DesktopPanelKind,
  DiffViewState,
  Task,
  VsCodeApi,
} from "../types";

/**
 * Props for the right-hand dock. Muse Bot, the sessions page, and an issue
 * each contribute a different directory, file list, and chrome tab.
 */
export function useChatDock(input: {
  surface: DockSurface;
  board: BotIssueBoard;
  workspace: BotWorkspaceContextValue;
  host: DesktopHostProps | undefined;
  panelDisabled: DesktopPanelKind[];
  assistantVisible: boolean;
  recentDiffFiles: DesktopPanelSlotsProps["recentFiles"];
  api: MuseApiClient;
  state: ChatState;
  effectiveWorkdir: string | undefined;
  sessionBaseBranch: string | undefined;
  paneId: string | undefined;
  vscode: VsCodeApi;
  postToHost: (message: Record<string, unknown>) => void;
  openBotTerminal: (placeAtEnd?: boolean) => boolean;
  openBotPreview: (placeAtEnd?: boolean) => boolean;
  focusBotTool: (id: string) => void;
  closeBotTool: (id: string) => void;
  restartBotTerminal: (id: string, workdir?: string) => void;
  handleAddPanel: (
    kind: DesktopPanelKind,
    options?: { placeAtEnd?: boolean },
  ) => void;
  handleSelectPanel: (kind: DesktopPanelKind) => void;
  handleTogglePanel: (kind: DesktopPanelKind) => void;
  handleToggleDock: () => void;
  toggleAssistantDock: () => void;
  handleToggleFullscreen: () => void;
  handlePreviewNavigate: (url: string) => void;
  handleRemotePreviewRetry: () => void;
  handleAddComment: (text: string) => void;
  acquireForward: (host: string, url: string) => void;
  updatePreviewGroup: (patch: { previewUrl?: string; previewTitle?: string | null }) => void;
  restoreAssistantToolsRef: React.MutableRefObject<boolean>;
  setAssistantDockOpen: (open: boolean) => void;
  handleOpenFile: (path: string, startLine?: number, endLine?: number, pinned?: boolean) => void;
  handleOpenFilePin: (path: string) => void;
  openChangedFile: (path: string) => void;
  openArtifact: (path: string, workdir?: string, gallery?: string[]) => void;
  /** Open a manual follow / worker session as an ordinary conversation tab. */
  onOpenConversation?: (tab: ConversationTab) => void;
  /** Open a worker's own workdir in the file tree or a terminal. */
  onOpenWorkerWorkspace?: (
    tab: ConversationTab,
    target: "file" | "diff" | "terminal",
  ) => void;
  onFocusAssistant?: () => void;
  onIssueChanged?: () => void;
  candidateSessions?: DesktopSessionEntry[];
  recentWorkdirs?: string[];
  revealOpenedFile: () => void;
  handleRefreshOpenFile: (path: string) => void;
  sendToChat: (text: string) => void;
  selectShownFileTab: (path: string) => void;
  closeShownFileTab: (path: string) => void;
  pinShownFileTab: (path: string) => void;
  botComposerFocused: boolean;
  assistantInputRef: React.RefObject<MessageInputHandle>;
  messageInputRef: React.RefObject<MessageInputHandle>;
  handleFileTreeChange: DesktopPanelSlotsProps["onFileTreeChange"];
  handleFileSidebarModeChange: DesktopPanelSlotsProps["onFileSidebarModeChange"];
  handleContentSearchChange: DesktopPanelSlotsProps["onContentSearchChange"];
  handleOpenLocalFilePreview: (url: string) => void;
  handleRevealInFinder: (path: string) => void;
  openPreviewHandler: DesktopPanelSlotsProps["openPreviewHandler"];
}): DesktopPanelSlotsProps {
  const capabilities = getHostCapabilities();
  const { surface, board, ...extras } = input;
  const {
    workspace,
    host,
    botQueue,
    botIssues,
    chromeChecked,
    chromeActive,
    activePanel,
    slotCheckedWithFile,
    slotMountedWithFile,
    panelDisabled,
    dockFullscreen,
    assistantVisible,
    onSessionsSurface,
    dockIssueId,
    dockIssueGroup,
    groupKey,
    assistantTools,
    assistantActiveToolId,
    dockTabOrder,
    previewTitle,
    shownPreviewEpoch,
    shownPreviewUrl,
    shownForward,
    shownForwardError,
    diffView,
    recentDiffFiles,
    state,
    effectiveWorkdir,
    dockWorkdir,
    fileTreeWorkdir,
    revealFileTree,
    sessionBaseBranch,
    paneId,
    vscode,
    postToHost,
    selectBotPanel,
    openBotTerminal,
    openBotPreview,
    focusBotTool,
    closeBotTool,
    restartBotTerminal,
    handleAddPanel,
    handleSelectPanel,
    handleTogglePanel,
    handleToggleDock,
    toggleAssistantDock,
    handleToggleFullscreen,
    handlePreviewNavigate,
    handleRemotePreviewRetry,
    handleAddComment,
    acquireForward,
    updatePreviewGroup,
    previewGroupKeyRef,
    restoreAssistantToolsRef,
    setAssistantDockOpen,
    handleOpenFile,
    handleOpenFilePin,
    openChangedFile,
    openArtifact,
    api,
    onOpenConversation,
    onOpenWorkerWorkspace,
    onFocusAssistant,
    onIssueChanged,
    candidateSessions,
    recentWorkdirs,
    revealOpenedFile,
    handleRefreshOpenFile,
    sendToChat,
    fileView,
    shownFileTabs,
    shownActiveFilePath,
    selectShownFileTab,
    closeShownFileTab,
    pinShownFileTab,
    botComposerFocused,
    assistantInputRef,
    messageInputRef,
    shownFileTree,
    handleFileTreeChange,
    fileSidebarMode,
    handleFileSidebarModeChange,
    shownContentSearch,
    handleContentSearchChange,
    handleOpenLocalFilePreview,
    handleRevealInFinder,
    openPreviewHandler,
  } = { ...extras, ...surface, ...board };
  const [diffWorkdirChoice, setDiffWorkdirChoice] = useState<{
    issueId: string;
    workdir: string;
  } | null>(null);
  // The diff panel's chosen worker directory belongs to the issue it was
  // picked for; selecting another issue (from any entry point) drops it. A
  // left conversation-tab switch also goes back to that session's default.
  useEffect(() => {
    setDiffWorkdirChoice((current) =>
      current && current.issueId === dockIssueId ? current : null,
    );
  }, [dockIssueId]);
  useEffect(() => {
    setDiffWorkdirChoice(null);
  }, [workspace.active]);
  const issueDirChoices = useMemo(
    () =>
      assistantVisible
        ? issueWorkdirChoices(host?.issueGroups ?? [], host?.workdir)
        : undefined,
    [assistantVisible, host?.issueGroups, host?.workdir],
  );
  const diffWorkdir =
    diffWorkdirChoice &&
    diffWorkdirChoice.issueId === dockIssueId &&
    issueDirChoices?.some(
      (choice) =>
        choice.issueId === dockIssueId &&
        choice.workdir === diffWorkdirChoice.workdir,
    )
      ? diffWorkdirChoice.workdir
      : undefined;
  const detailSelection = (() => {
    const panel = workspace.panel;
    if (panel.kind === "issue") {
      const found =
        (host?.issueGroups ?? []).find(
          (group) => group.issueId === panel.issueId,
        ) ??
        (host?.closedIssueGroups ?? []).find(
          (group) => group.issueId === panel.issueId,
        );
      return found
        ? { kind: "issue" as const, issue: found }
        : { kind: "none" as const };
    }
    if (panel.kind === "queue") {
      const found = botQueue.find((item) => item.id === panel.id);
      return found
        ? {
            kind: "queue" as const,
            typeLabel: found.kind,
            title: found.title,
            body: "",
          }
        : { kind: "none" as const };
    }
    return { kind: "none" as const };
  })();
  const detailPanel = workspace.panel;
  const detailIssueGroup =
    detailPanel.kind === "issue"
      ? ((host?.issueGroups ?? []).find(
          (group) => group.issueId === detailPanel.issueId,
        ) ??
        (host?.closedIssueGroups ?? []).find(
          (group) => group.issueId === detailPanel.issueId,
        ))
      : undefined;
  // Shared dock payload: the 4 panel slots + dock chrome (rendered by
  // ChatContainer when a bound session is showing).
  // The highlighted kind and the visible pane follow the chrome tab.
  // The other group's active must not paint through when it differs.
  // Panes share workspace.dock, and an unfocused pane does not write it.
  // If that chrome kind is not in this pane's checked set, show this pane's
  // detail layer. Leave the shared chrome alone until this pane can write.
  const chromeKindMissing =
    workspace.dock !== DOCK_DETAIL_TAB &&
    !chromeChecked.includes(workspace.dock);
  const issueDiffView = useMemo<DiffViewState | null>(
    () => (dockIssueId ? { mode: "unstaged" } : null),
    [dockIssueId, diffWorkdir],
  );
  // 详情只属于 Muse Bot / Issue。会话页用自己目录里正在打开的那种面板，
  // 不因为这边停在详情就把那边也打开。
  const showIssueDetail = assistantVisible;
  const detailActive =
    showIssueDetail &&
    (workspace.dock === DOCK_DETAIL_TAB || chromeKindMissing);
  const sessionChromeKind =
    workspace.dock !== DOCK_DETAIL_TAB && chromeChecked.includes(workspace.dock)
      ? workspace.dock
      : activePanel;
  const dock: DesktopPanelSlotsProps = {
    checked: slotCheckedWithFile,
    active: showIssueDetail
      ? workspace.dock === DOCK_DETAIL_TAB
        ? chromeActive
        : workspace.dock
      : sessionChromeKind,
    mounted: slotMountedWithFile,
    disabledPanels: panelDisabled,
    fullscreen: dockFullscreen,
    onSelect: (kind) => {
      if (showIssueDetail || onSessionsSurface) workspace.selectDock(kind);
      handleSelectPanel(kind);
    },
    onSelectDetail: showIssueDetail
      ? () => {
          workspace.selectDock(DOCK_DETAIL_TAB);
        }
      : undefined,
    detailActive,
    detail: showIssueDetail ? (
      <DockDetail
        selection={detailSelection}
        visible={detailActive}
        api={api}
        issues={host?.issueGroups ?? []}
        closedIssues={host?.closedIssueGroups ?? []}
        closedIssueHasMore={host?.closedIssueHasMore}
        closedIssueTotal={host?.closedIssueTotal}
        closedIssueCounts={host?.closedIssueCounts}
        onLoadMoreClosedIssues={host?.onLoadMoreClosedIssues}
        onSelectIssue={(issueId) => selectBotPanel({ kind: "issue", issueId })}
        onOpenConversation={onOpenConversation}
        onOpenWorkerWorkspace={onOpenWorkerWorkspace}
        onFocusAssistant={onFocusAssistant}
        onOpenArtifact={openArtifact}
        onChanged={onIssueChanged}
        candidateSessions={candidateSessions}
        recentWorkdirs={recentWorkdirs}
        issueSessions={detailIssueGroup?.sessions}
        workdirFallback={dockWorkdir ?? host?.workdir}
        currentSessionId={state.currentSession?.id}
        isStreaming={state.isStreaming}
      />
    ) : undefined,
    onCloseTab: (kind) => {
      // Closing the 文件 browser while file tabs are open should drop the
      // browser view, not the whole panel and its files. Show the most
      // recent file instead.
      if (kind === "file" && shownFileTabs.length > 0) {
        selectShownFileTab(shownFileTabs[shownFileTabs.length - 1].path);
        return;
      }
      handleTogglePanel(kind);
    },
    onAddPanel: (kind, options) => {
      if (assistantVisible && kind === "terminal") {
        openBotTerminal(options?.placeAtEnd);
        return;
      }
      if (assistantVisible && kind === "preview") {
        openBotPreview(options?.placeAtEnd);
        return;
      }
      if (kind === "file") {
        if (assistantVisible) {
          revealFileTree();
        } else if (groupKey) {
          // Session dock: same browser mode, but its tree lives on the
          // session/workdir group.
          usePanelGroupStore.getState().patchGroup(groupKey, (group) => ({
            fileTree: {
              ...(group.fileTree ?? emptyFileTreeState()),
              collapsed: false,
            },
            activeFilePath: null,
            active: "file",
          }));
        }
        workspace.selectDock("file");
        handleAddPanel(kind, options);
        return;
      }
      handleAddPanel(kind, options);
      if (assistantVisible) workspace.selectDock(kind);
      if (!onSessionsSurface || !groupKey) return;
      const opened = usePanelGroupStore.getState().groups[groupKey];
      if (opened?.checked.includes(kind)) workspace.selectDock(kind);
    },
    tools: assistantVisible ? assistantTools : EMPTY_DOCK_TOOLS,
    activeToolId: assistantActiveToolId,
    onSelectTool: focusBotTool,
    onCloseTool: closeBotTool,
    onRestartTool: restartBotTerminal,
    tabOrder: dockTabOrder,
    onTabOrderChange: (order) => {
      const key = assistantVisible ? ASSISTANT_PANEL_GROUP_KEY : groupKey;
      if (!key) return;
      usePanelGroupStore.getState().patchGroup(key, { tabOrder: order });
    },
    onToolPreviewNavigate: (id, url) => {
      focusBotTool(id);
      handlePreviewNavigate(url);
    },
    onPreviewLocationChange: (url) => {
      updatePreviewGroup({ previewUrl: url });
    },
    onPreviewTitleChange: (title) => {
      const next = title || null;
      const key = previewGroupKeyRef.current;
      if (!key) return;
      const current = usePanelGroupStore.getState().groups[key]?.previewTitle ?? null;
      if (current === next) return;
      updatePreviewGroup({ previewTitle: next });
    },
    previewLabel: previewTitle?.trim() || undefined,
    onToolPreviewLocationChange: (id, url) => {
      const store = usePanelGroupStore.getState();
      const tools = store.groups[ASSISTANT_PANEL_GROUP_KEY]?.tools ?? [];
      if (!tools.some((tool) => tool.id === id)) return;
      store.patchGroup(ASSISTANT_PANEL_GROUP_KEY, {
        tools: patchDockTool(tools, id, { previewUrl: url }),
      });
    },
    onToolPreviewTitle: (id, title) => {
      const store = usePanelGroupStore.getState();
      const tools = store.groups[ASSISTANT_PANEL_GROUP_KEY]?.tools ?? [];
      const tool = tools.find((item) => item.id === id);
      if (!tool || (tool.pageTitle ?? null) === (title || null)) return;
      store.patchGroup(ASSISTANT_PANEL_GROUP_KEY, {
        tools: patchDockTool(tools, id, { pageTitle: title || null }),
      });
    },
    onToolPreviewRetry: (id) => {
      const tool = assistantTools.find((item) => item.id === id);
      if (!tool?.forward) return;
      focusBotTool(id);
      acquireForward(tool.forward.host, tool.forward.originalUrl);
    },
    onToggleDock: assistantVisible ? toggleAssistantDock : handleToggleDock,
    onCloseDock: () => {
      if (assistantVisible) {
        restoreAssistantToolsRef.current = false;
        setAssistantDockOpen(false);
        return;
      }
      const group = groupKey
        ? usePanelGroupStore.getState().groups[groupKey]
        : undefined;
      if ((group?.checked.length ?? 0) > 0) handleToggleDock();
    },
    onToggleFullscreen: handleToggleFullscreen,
    vscode,
    paneId,
    isStreaming: state.isStreaming,
    sessionId: state.currentSession?.id,
    workdir: (assistantVisible || onSessionsSurface ? dockWorkdir : effectiveWorkdir) || undefined,
    diffWorkdir: diffWorkdir ?? undefined,
    fileWorkdir: fileTreeWorkdir ?? undefined,
    baseBranch:
      dockIssueId || assistantVisible ? undefined : sessionBaseBranch,
    homeDir: host?.homeDir,
    previewEpoch: shownPreviewEpoch,
    previewUrl: shownPreviewUrl,
    currentForward: shownForward,
    previewForwardError: shownForwardError,
    onRemotePreviewRetry: handleRemotePreviewRetry,
    onPreviewNavigate: handlePreviewNavigate,
    onAddComment: handleAddComment,
    // An explicit file target on the issue's worktree diff (本轮改动 row)
    // must reach the pane; otherwise the issue defaults to plain 工作区改动.
    diffView:
      dockIssueId && diffView?.mode !== "recent"
        ? diffView?.mode === "unstaged" && diffView.file
          ? diffView
          : issueDiffView
        : diffView,
    recentFiles: recentDiffFiles,
    issues: issueDirChoices,
    terminalIssues: issueDirChoices,
    issueId: assistantVisible ? dockIssueId ?? undefined : undefined,
    onSelectIssue: assistantVisible
      ? (issueId: string, workdir?: string) => {
          const group = (host?.issueGroups ?? []).find(
            (item) => item.issueId === issueId,
          );
          const nextWorkdir =
            workdir ??
            (group ? issueGroupWorkdir(group, host?.workdir) : undefined);
          if (nextWorkdir) {
            const store = usePanelGroupStore.getState();
            const existing = store.groups[ASSISTANT_PANEL_GROUP_KEY];
            const checked = existing?.checked ?? [];
            const mounted = existing?.mounted ?? [];
            // Keep 变更 available for the new issue, but do not pull the
            // visible tab there: switching the issue must not steal the tab
            // the user is reading (文件 / 详情 / 终端 ...).
            store.patchGroup(ASSISTANT_PANEL_GROUP_KEY, {
              checked: checked.includes("diff") ? checked : [...checked, "diff"],
              mounted: mounted.includes("diff") ? mounted : [...mounted, "diff"],
            });
          }
          selectBotPanel({ kind: "issue", issueId });
          if (workdir) {
            // A specific worker/worktree directory was chosen in 变更.
            setDiffWorkdirChoice({ issueId, workdir });
            const store = usePanelGroupStore.getState();
            if (store.groups[ASSISTANT_PANEL_GROUP_KEY]?.diffView) {
              store.patchGroup(ASSISTANT_PANEL_GROUP_KEY, { diffView: null });
            }
          } else {
            setDiffWorkdirChoice(null);
          }
        }
      : undefined,
    onOpenFile: (
      path: string,
      startLine?: number,
      endLine?: number,
      pinned?: boolean,
    ) => {
      handleOpenFile(path, startLine, endLine, pinned);
      // Browser mode keeps activeFilePath null; a tree/link click must also
      // select the tab in the group the dock is showing, not just write it.
      selectShownFileTab(path);
    },
    onOpenFilePinned: (path) => {
      handleOpenFilePin(path);
      revealOpenedFile();
      selectShownFileTab(path);
    },
    onRefreshOpenFile: handleRefreshOpenFile,
    onSendMessage: (text) => sendToChat(text),
    fileView,
    fileTabs: shownFileTabs,
    activeFilePath: shownActiveFilePath,
    onSelectFileTab: (path) => {
      if (showIssueDetail || onSessionsSurface) workspace.selectDock("file");
      selectShownFileTab(path);
    },
    onCloseFileTab: closeShownFileTab,
    onPinFileTab: pinShownFileTab,
    onAddFileToChat: (path) => {
      const input = botComposerFocused
        ? assistantInputRef.current ?? messageInputRef.current
        : messageInputRef.current ?? assistantInputRef.current;
      input?.insertFile(path);
    },
    onAddSelectionToChat: (selection) => {
      const input = botComposerFocused
        ? assistantInputRef.current ?? messageInputRef.current
        : messageInputRef.current ?? assistantInputRef.current;
      input?.insertSelection(selection);
    },
    fileTree: shownFileTree,
    onFileTreeChange: handleFileTreeChange,
    fileSidebarMode,
    onFileSidebarModeChange: handleFileSidebarModeChange,
    contentSearch: shownContentSearch,
    onContentSearchChange: handleContentSearchChange,
    onOpenInPreview: handleOpenLocalFilePreview,
    onRevealInFinder: capabilities.revealInFinder
      ? handleRevealInFinder
      : undefined,
    openPreviewHandler,
  };

  return dock;
}
