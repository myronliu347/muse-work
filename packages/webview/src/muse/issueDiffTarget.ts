import type { PanelSelection } from "../components/desktop/botWorkspace";
import { ASSISTANT_PANEL_GROUP_KEY, usePanelGroupStore } from "../stores";

/**
 * Drop the assistant dock's per-issue diff target when the selected issue
 * changes. "最近一次修改" targets are tied to the issue that was on screen;
 * keeping them makes the 变更 panel replay the old issue's snapshot instead of
 * loading the new issue's worktree diff.
 */
export function clearIssueDiffTarget(
  previousIssueId: string | undefined,
  panel: Exclude<PanelSelection, { kind: "none" }>,
): void {
  if (panel.kind !== "issue" || panel.issueId === previousIssueId) return;
  const store = usePanelGroupStore.getState();
  if (!store.groups[ASSISTANT_PANEL_GROUP_KEY]?.diffView) return;
  store.patchGroup(ASSISTANT_PANEL_GROUP_KEY, { diffView: null });
}
