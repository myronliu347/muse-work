import type { FC, RefObject } from "react";
import LoadingLogo from "./LoadingLogo";
import { ChatBody } from "./ChatBody";
import { ChatChrome, type ChatChromeProps } from "./ChatChrome";
import { DesktopPanelSlots, type DesktopPanelSlotsProps } from "../desktop/DesktopPanelSlots";
import type { MainView } from "../ChatApp";
import type {
  SessionMetadata,
  VsCodeApi,
} from "../../types";
import type { ChatAppCore } from "../../hooks/useChatAppCore";
import { PANEL_MIN_WIDTH } from "../../muse/layout";
import { ResizableSplit } from "../shared/ResizableSplit";
import { useConversationColumnWidth } from "../../hooks/useConversationColumnWidth";

export interface ChatContainerProps extends ChatChromeProps {
  /** The chat column element; measured for dock width planning + focus routing. */
  chatContainerRef: RefObject<HTMLDivElement>;
  queueEditWarning: string | null;
  onDismissQueueEditWarning: () => void;
  view: MainView;
  postToHost: ChatAppCore["postToHost"];
  currentSession?: SessionMetadata;
  initialized: boolean;
  /** Computed once here and shared by every render consumer (composer/dock/dialogs). */
  effectiveWorkdir?: string;
  dock: DesktopPanelSlotsProps;
  vscode: VsCodeApi;
  /** Measured width of the chat container (chat + dock). */
  chatColumnWidth: number;
  chatMinWidth: number;
}

/**
 * The chat column: queue-edit warning bar, the view router (new-session
 * page / conversation chrome) and the shared panel dock.
 * isDraftSession / showNewSessionPage are re-derived from the session props.
 */
export const ChatContainer: FC<ChatContainerProps> = ({
  chatContainerRef,
  queueEditWarning,
  onDismissQueueEditWarning,
  view,
  postToHost,
  currentSession,
  initialized,
  effectiveWorkdir,
  dock,
  vscode,
  chatColumnWidth,
  chatMinWidth,
  ...chromeProps
}) => {
  const isDraftSession =
    !currentSession?.id || currentSession.id === "__draft__";
  const showNewSessionPage = isDraftSession && initialized;
  const dockOpen = Boolean(
    view === "chat" &&
      !isDraftSession &&
      (dock.detailActive || (dock.checked.length > 0 && dock.active)),
  );
  const { width: conversationWidth, onWidthChange: onConversationWidthChange } =
    useConversationColumnWidth({
      scope: "session",
      open: dockOpen,
      chatColumnWidth,
      chatMinWidth,
      containerRef: chatContainerRef,
    });

  return (
    <div
      className="chat-container"
      data-testid="chat-container"
      ref={chatContainerRef}
    >
      {queueEditWarning && (
        <div
          className="queue-edit-warning-banner"
          role="alert"
          data-testid="queue-edit-warning"
        >
          <span className="queue-edit-warning-text">{queueEditWarning}</span>
          <button
            className="queue-edit-warning-close"
            onClick={onDismissQueueEditWarning}
            aria-label="关闭"
          >
            <i className="codicon codicon-close"></i>
          </button>
        </div>
      )}
      <ResizableSplit
        className="desktop-chat-body"
        style={{ height: "auto" }}
        side="end"
        sized={dockOpen ? "content" : "side"}
        fixed={dockOpen ? "content" : "side"}
        width={dockOpen ? conversationWidth : 0}
        minWidth={dockOpen ? chatMinWidth : 0}
        sideMinWidth={dockOpen ? PANEL_MIN_WIDTH : undefined}
        contentMinWidth={chatMinWidth}
        onWidthChange={onConversationWidthChange}
        visible={dockOpen}
        disabled={!dockOpen || dock.fullscreen}
        contentClassName="desktop-chat-main"
        contentStyle={{ overflow: "visible" }}
        separatorClassName="desktop-chat-separator"
        separatorTestId="desktop-panel-dock-resize"
        separatorLabel="调整面板宽度"
        separatorHidden={!dockOpen || dock.fullscreen}
        sideContent={dockOpen ? <DesktopPanelSlots {...dock} /> : null}
      >
        {isDraftSession && !initialized ? (
          <LoadingLogo />
        ) : view === "newChat" || showNewSessionPage ? (
          <ChatBody
            {...chromeProps}
            currentSession={currentSession}
            initialized={initialized}
            vscode={vscode}
            newSessionPage
          />
        ) : (
          <ChatChrome
            {...chromeProps}
            currentSession={currentSession}
            postToHost={postToHost}
            initialized={initialized}
            effectiveWorkdir={effectiveWorkdir}
            panelFullscreen={dock.fullscreen}
            vscode={vscode}
          />
        )}
      </ResizableSplit>
    </div>
  );
};
