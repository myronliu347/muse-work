import type { DesktopPanelKind } from "../types";

/**
 * Capabilities that differ between the Electron host and a plain browser.
 * Everything else is server-backed and available in both.
 */
export type HostCapabilities = {
  terminal: boolean;
  browserPreview: boolean;
  nativeDialogs: boolean;
  openInEditor: boolean;
  openInTerminal: boolean;
  revealInFinder: boolean;
  desktopUpdate: boolean;
  desktopLifecycle: boolean;
  /** File tree/search/read APIs are available in both hosts. */
  filePanel: boolean;
  /** Git diff/branch/worktree APIs are available in both hosts. */
  gitPanel: boolean;
};

export function isDesktopHost(): boolean {
  return (
    typeof window !== "undefined" && window.museHostType === "desktop"
  );
}

export function getHostCapabilities(): HostCapabilities {
  const desktop = isDesktopHost();
  return {
    terminal: desktop,
    browserPreview: desktop,
    nativeDialogs: desktop,
    openInEditor: desktop,
    openInTerminal: desktop,
    revealInFinder: desktop,
    desktopUpdate: desktop,
    desktopLifecycle: desktop,
    filePanel: true,
    gitPanel: true,
  };
}

/** Panel kinds the current host cannot offer yet. */
export function unsupportedPanelKinds(): DesktopPanelKind[] {
  const caps = getHostCapabilities();
  const kinds: DesktopPanelKind[] = [];
  if (!caps.browserPreview) kinds.push("preview");
  if (!caps.terminal) kinds.push("terminal");
  if (!caps.gitPanel) kinds.push("diff");
  if (!caps.filePanel) kinds.push("file");
  return kinds;
}

export function isPanelAvailable(kind: DesktopPanelKind): boolean {
  return !unsupportedPanelKinds().includes(kind);
}
