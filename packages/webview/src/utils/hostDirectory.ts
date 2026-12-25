import { getHostCapabilities } from "../muse/hostCapabilities";
import { pickServerDirectory } from "../muse/serverDirPicker";

export const PICK_DIRECTORY_TIMEOUT_MS = 15_000;

export type PostToHost = (msg: Record<string, unknown>) => void;

export type WorktreeCreated = {
  name: string;
  path: string;
  branch: string;
  baseBranch: string;
  repoRoot: string;
};

export type GitBranchesResult = {
  branches: string[];
  current: string | null;
};

/** List git branches via Electron; timeout / non-git → null. */
export function listBranchesViaHost(
  postToHost: PostToHost,
  workdir: string,
): Promise<GitBranchesResult | null> {
  if (!getHostCapabilities().gitPanel) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      window.removeEventListener("message", onMessage);
      resolve(null);
    }, PICK_DIRECTORY_TIMEOUT_MS);
    const onMessage = (event: MessageEvent) => {
      const msg = event.data as {
        command?: string;
        workdir?: string;
        paneId?: string;
        result?: GitBranchesResult | null;
      };
      if (msg?.command !== "desktopGitBranches") return;
      // Composer panes poll with paneId; those replies must not resolve this.
      if (typeof msg.paneId === "string" && msg.paneId) return;
      if (msg.workdir !== workdir) return;
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(msg.result ?? null);
    };
    window.addEventListener("message", onMessage);
    postToHost({ command: "desktopListGitBranches", workdir });
  });
}

/** Pick a directory via Electron; canceled/timeout → null. */
export function pickDirectoryViaHost(
  postToHost: PostToHost,
  initialPath?: string,
): Promise<string | null> {
  if (!getHostCapabilities().nativeDialogs) {
    return pickServerDirectory(initialPath);
  }
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      window.removeEventListener("message", onMessage);
      resolve(null);
    }, PICK_DIRECTORY_TIMEOUT_MS);
    const onMessage = (event: MessageEvent) => {
      const msg = event.data as { command?: string; path?: string };
      if (msg?.command !== "desktopPickDirectoryResult") return;
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(typeof msg.path === "string" && msg.path ? msg.path : null);
    };
    window.addEventListener("message", onMessage);
    postToHost({
      command: "desktopPickDirectory",
      ...(initialPath ? { workdir: initialPath } : {}),
    });
  });
}
