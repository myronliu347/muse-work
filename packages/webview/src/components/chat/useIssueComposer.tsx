import type { ReactNode, RefObject } from "react";
import { ChatComposer, type ChatComposerProps } from "./ChatComposer";
import type { MessageInputHandle } from "./MessageInput";
import type { ChatAppCore } from "../../hooks/useChatAppCore";
import type { ChatState, DesktopHostProps, VsCodeApi } from "../../types";

type Send = (
  text: string,
  images?: Array<{ data: string; mediaType: string }>,
  force?: boolean,
) => void;

/**
 * Builds the normal chat composer. Manual follow / worker conversation tabs
 * reuse it unchanged — a manual follow tab is just an ordinary conversation,
 * while a worker tab renders without a composer at all.
 */
export function useIssueComposer(input: {
  handleSendMessage: Send;
  messageInputRef: RefObject<MessageInputHandle>;
  state: ChatState;
  handleAbortMessage: () => void;
  handleSubmitQueuedEdit: ChatComposerProps["onSubmitQueuedEdit"];
  handleCancelQueuedEdit: () => void;
  handleInputCleared: () => void;
  vscode: VsCodeApi;
  host: DesktopHostProps | undefined;
  isDraftSession: boolean;
  effectiveHost: string;
  effectiveWorkdir?: string;
  panelWorkdir?: string;
  onOpenFile?: ChatComposerProps["onOpenFile"];
  gitBranches: ChatComposerProps["gitBranches"];
  worktreeBranch: string;
  worktreeChecked: boolean;
  onRefreshBranches?: () => void;
  patchPane: ChatAppCore["patchPane"];
  resolvedModelId?: string;
  handleSessionModelChange: (modelId: string) => void;
  rewindPopupOpen: boolean;
  rewindCheckpointsLoading: boolean;
  rewindCheckpoints: ChatComposerProps["rewindCheckpoints"];
  handleRewindCheckpointSelect: (messageId: string) => void;
  handleRewindPopupClose: () => void;
  modelPopupOpen: boolean;
  modelLoading: boolean;
  configuredModels: string[];
  currentModel: string | undefined;
  handleModelSelect: (model: string) => void;
  handleModelPopupClose: () => void;
}): { composer: ReactNode } {
  const {
    handleSendMessage,
    messageInputRef,
    state,
    handleAbortMessage,
    handleSubmitQueuedEdit,
    handleCancelQueuedEdit,
    handleInputCleared,
    vscode,
    host,
    isDraftSession,
    effectiveHost,
    effectiveWorkdir,
    panelWorkdir,
    onOpenFile,
    gitBranches,
    worktreeBranch,
    worktreeChecked,
    onRefreshBranches,
    patchPane,
    resolvedModelId,
    handleSessionModelChange,
    rewindPopupOpen,
    rewindCheckpointsLoading,
    rewindCheckpoints,
    handleRewindCheckpointSelect,
    handleRewindPopupClose,
    modelPopupOpen,
    modelLoading,
    configuredModels,
    currentModel,
    handleModelSelect,
    handleModelPopupClose,
  } = input;

  const composer = (
    <ChatComposer
      ref={messageInputRef}
      onSendMessage={handleSendMessage}
      isStreaming={state.isStreaming}
      onAbortMessage={handleAbortMessage}
      onSubmitQueuedEdit={handleSubmitQueuedEdit}
      editingQueuedId={state.editingQueuedId}
      onCancelQueuedEdit={handleCancelQueuedEdit}
      shouldClearInput={state.shouldClearInput}
      onInputCleared={handleInputCleared}
      vscode={vscode}
      selection={state.selection}
      inputContent={state.inputContent}
      sessionId={state.currentSession?.id}
      permissionMode={state.permissionMode}
      initialAttachedImages={state.attachedImages}
      host={host}
      isDraftSession={isDraftSession}
      effectiveHost={effectiveHost}
      effectiveWorkdir={effectiveWorkdir}
      panelWorkdir={panelWorkdir}
      onOpenFile={onOpenFile}
      gitBranches={gitBranches}
      worktreeBranch={worktreeBranch}
      worktreeChecked={worktreeChecked}
      onRefreshBranches={onRefreshBranches}
      patchPane={patchPane}
      modelId={resolvedModelId}
      onModelChange={handleSessionModelChange}
      rewindPopupOpen={rewindPopupOpen}
      rewindCheckpointsLoading={rewindCheckpointsLoading}
      rewindCheckpoints={rewindCheckpoints}
      onRewindCheckpointSelect={handleRewindCheckpointSelect}
      onRewindPopupClose={handleRewindPopupClose}
      modelPopupOpen={modelPopupOpen}
      modelLoading={modelLoading}
      configuredModels={configuredModels}
      currentModel={currentModel}
      onModelSelect={handleModelSelect}
      onModelPopupClose={handleModelPopupClose}
      showDraftControls={isDraftSession}
    />
  );

  return { composer };
}
