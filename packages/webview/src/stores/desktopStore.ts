import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type {
  DesktopIssueGroup,
  DesktopPane,
  DesktopSessionGroup,
  DesktopWorkdirState,
} from "../types";

interface DesktopStore {
  workdirState: DesktopWorkdirState | null;
  sessionTree: DesktopSessionGroup[];
  issueGroups: DesktopIssueGroup[];
  closedIssueGroups: DesktopIssueGroup[];
  closedIssueTotal: number;
  closedIssueHasMore: boolean;
  closedIssueCounts: { done: number; canceled: number };
  panes: DesktopPane[];
  rowHeights: number[] | undefined;
  focusedPaneId: string | null;
  setWorkdirState: (state: DesktopWorkdirState) => void;
  setSessionTree: (groups: DesktopSessionGroup[]) => void;
  setIssueGroups: (groups: DesktopIssueGroup[]) => void;
  setClosedIssueGroups: (groups: DesktopIssueGroup[]) => void;
  setClosedIssueMeta: (meta: {
    total: number;
    hasMore: boolean;
    counts: { done: number; canceled: number };
  }) => void;
  setPanes: (
    panes: DesktopPane[],
    rowHeights: number[] | undefined,
    focusedPaneId: string | null,
  ) => void;
  reset: () => void;
}

export const useDesktopStore = create<DesktopStore>((set) => ({
  workdirState: null,
  sessionTree: [],
  issueGroups: [],
  closedIssueGroups: [],
  closedIssueTotal: 0,
  closedIssueHasMore: false,
  closedIssueCounts: { done: 0, canceled: 0 },
  panes: [],
  rowHeights: undefined,
  focusedPaneId: null,

  setWorkdirState: (workdirState) => set({ workdirState }),
  setSessionTree: (sessionTree) => set({ sessionTree }),
  setIssueGroups: (issueGroups) => set({ issueGroups }),
  setClosedIssueGroups: (closedIssueGroups) => set({ closedIssueGroups }),
  setClosedIssueMeta: (meta) =>
    set({
      closedIssueTotal: meta.total,
      closedIssueHasMore: meta.hasMore,
      closedIssueCounts: meta.counts,
    }),
  setPanes: (panes, rowHeights, focusedPaneId) =>
    set({ panes, rowHeights, focusedPaneId }),

  reset: () =>
    set({
      workdirState: null,
      sessionTree: [],
      issueGroups: [],
      closedIssueGroups: [],
      closedIssueTotal: 0,
      closedIssueHasMore: false,
      closedIssueCounts: { done: 0, canceled: 0 },
      panes: [],
      rowHeights: undefined,
      focusedPaneId: null,
    }),
}));

/** Single subscription for DesktopApp shell state + actions. */
export function useDesktopShell() {
  return useDesktopStore(
    useShallow((s) => ({
      workdirState: s.workdirState,
      sessionTree: s.sessionTree,
      issueGroups: s.issueGroups,
      closedIssueGroups: s.closedIssueGroups,
      closedIssueTotal: s.closedIssueTotal,
      closedIssueHasMore: s.closedIssueHasMore,
      closedIssueCounts: s.closedIssueCounts,
      panes: s.panes,
      rowHeights: s.rowHeights,
      focusedPaneId: s.focusedPaneId,
      setWorkdirState: s.setWorkdirState,
      setSessionTree: s.setSessionTree,
      setIssueGroups: s.setIssueGroups,
      setClosedIssueGroups: s.setClosedIssueGroups,
      setClosedIssueMeta: s.setClosedIssueMeta,
      setPanes: s.setPanes,
    })),
  );
}
