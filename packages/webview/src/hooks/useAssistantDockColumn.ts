import { useCallback, useEffect, useRef, useState } from "react";
import {
  ASSISTANT_PANEL_GROUP_KEY,
  usePanelGroupStore,
} from "../stores";

/** Muse Bot dock column visibility. */
export function useAssistantDockColumn({
  assistantVisible,
  checkedPanels,
  workspaceActive,
}: {
  assistantVisible: boolean;
  checkedPanels: readonly string[];
  workspaceActive: string;
}) {
  const assistantDockToggleRef = useRef<(() => void) | null>(null);
  const restoreAssistantToolsRef = useRef(false);
  const [assistantDockOpen, setAssistantDockOpenState] = useState(
    () =>
      usePanelGroupStore.getState().groups[ASSISTANT_PANEL_GROUP_KEY]?.dockColumnOpen ===
      true,
  );
  const setAssistantDockOpen = useCallback((open: boolean) => {
    setAssistantDockOpenState(open);
    usePanelGroupStore.getState().patchGroup(ASSISTANT_PANEL_GROUP_KEY, {
      dockColumnOpen: open,
    });
  }, []);
  const [assistantView, setAssistantView] = useState<"chat" | "transcript">("chat");
  const onAssistantViewMode = useCallback((mode: "chat" | "transcript") => {
    setAssistantView(mode);
  }, []);
  useEffect(() => {
    if (workspaceActive !== "bot") setAssistantView("chat");
  }, [workspaceActive]);
  const handleToggleDockRef = useRef<(() => void) | null>(null);
  const toggleAssistantDock = useCallback(() => {
    const handleToggleDock = handleToggleDockRef.current;
    if (!handleToggleDock) return;
    if (!assistantVisible) {
      handleToggleDock();
      return;
    }
    if (assistantDockOpen) {
      restoreAssistantToolsRef.current = checkedPanels.length > 0;
      if (checkedPanels.length > 0) handleToggleDock();
      setAssistantDockOpen(false);
      return;
    }
    setAssistantDockOpen(true);
    if (restoreAssistantToolsRef.current) {
      restoreAssistantToolsRef.current = false;
      handleToggleDock();
    }
  }, [
    assistantDockOpen,
    assistantVisible,
    checkedPanels.length,
    setAssistantDockOpen,
  ]);
  return {
    assistantDockOpen,
    setAssistantDockOpen,
    assistantDockToggleRef,
    restoreAssistantToolsRef,
    assistantView,
    onAssistantViewMode,
    toggleAssistantDock,
    handleToggleDockRef,
  };
}
