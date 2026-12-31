import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DropdownMenu, Select } from "@radix-ui/themes";
import { PatchDiff } from "@pierre/diffs/react";
import type { DiffLineAnnotation, FileDiffLoadedFiles, FileDiffMetadata } from "@pierre/diffs";
import type { VsCodeApi, DiffViewState } from "../../types";
import {
  resolveDiffLineText,
  toPierrePatch,
} from "../../utils/toPierrePatch";
import {
  resolveWorkspaceFilePath,
  displayFilePath,
  displayHomePath,
} from "../../utils/filePathDisplay";
import { buildPathTree, pathSegments } from "../../utils/pathTree";
import {
  clampFileTreeWidth,
  FILE_TREE_WIDTH_MAX,
  FILE_TREE_WIDTH_MIN,
} from "../../stores/panelGroupStore";
import { ConfirmDialog } from "../dialogs/ConfirmDialog";
import { Tooltip } from "../shared/Tooltip";
import { PathTree } from "./PathTree";
import { FileIcon } from "./FileIcon";
import { getOverlayHost } from "../../utils/bodyPortal";
import { localizeDiffHost } from "../../utils/diffSeparatorLabel";
import { normalizeWorkdirPath } from "../../utils/workdirScope";
import {
  issueWorkdirChoiceTitle,
  type IssueWorkdirWorktree,
} from "../../utils/issueGroups";
import "../../styles/DiffViewer.css";
import "../../styles/DiffPane.css";
import { PANEL_MOTION_MS, useExitHold } from "../../hooks/useExitHold";
import { ResizableSplit } from "../shared/ResizableSplit";

type PendingRevert = { scope: "all" } | { scope: "file"; path: string };

function DiffTreeNav({
  closing,
  animate,
  onAnimationDone,
  children,
}: {
  closing: boolean;
  /** Only a click on the view toggle animates the column; data changes do not. */
  animate: boolean;
  onAnimationDone: () => void;
  children: React.ReactNode;
}) {
  const [opening, setOpening] = useState(animate);
  const motion = closing
    ? animate
      ? " is-closing"
      : ""
    : opening
      ? " is-opening"
      : "";
  return (
    <nav
      className={`diff-pane-tree-nav${motion}`}
      data-testid="diff-tree-nav"
      onAnimationEnd={(event) => {
        if (event.target !== event.currentTarget) return;
        setOpening(false);
        onAnimationDone();
      }}
    >
      {children}
    </nav>
  );
}

export type WorkspaceFileStatus =
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "untracked";

export interface WorkspaceDiffFile {
  path: string;
  status: WorkspaceFileStatus;
  oldPath?: string;
  additions: number;
  deletions: number;
  hunks: string;
  truncated: boolean;
  binary: boolean;
  /** Pre-edit snapshot, present for 最近一次修改. */
  snapshotPath?: string;
}

type DiffMode = "recent" | "unstaged" | "patch" | "branch";

type DiffState =
  | { kind: "loading" }
  | { kind: "not-a-repo" }
  | { kind: "error"; message: string }
  | { kind: "ok"; files: WorkspaceDiffFile[] };

function DiffSelect({
  label,
  testId,
  value,
  disabled,
  placeholder,
  className,
  contentClassName,
  options,
  onChange,
}: {
  label: string;
  testId: string;
  value: string;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  contentClassName?: string;
  options: { value: string; label: React.ReactNode; testId?: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <Select.Root
      value={value}
      onValueChange={onChange}
      disabled={disabled}
      size="1"
    >
      <Select.Trigger
        variant="ghost"
        color="gray"
        aria-label={label}
        data-testid={testId}
        placeholder={placeholder}
        className={className}
      />
      <Select.Content
        position="popper"
        side="bottom"
        align="start"
        sideOffset={4}
        container={getOverlayHost()}
        className={["diff-pane-select-content", contentClassName]
          .filter(Boolean)
          .join(" ")}
      >
        {options.map((option) => (
          <Select.Item
            key={option.value}
            value={option.value}
            data-testid={option.testId}
          >
            {option.label}
          </Select.Item>
        ))}
      </Select.Content>
    </Select.Root>
  );
}

function stripPatchPrefix(name: string | undefined): string {
  if (!name || name === "/dev/null") return "";
  if (name.startsWith("a/") || name.startsWith("b/")) return name.slice(2);
  return name;
}

const DIFF_MODE_OPTIONS: { value: DiffMode; label: string; testId: string }[] = [
  { value: "recent", label: "最近一次修改", testId: "diff-mode-recent" },
  { value: "unstaged", label: "工作区改动", testId: "diff-mode-unstaged" },
  { value: "patch", label: "某次提交的改动", testId: "diff-mode-patch" },
  { value: "branch", label: "当前分支所有改动", testId: "diff-mode-branch" },
];

interface GitCommitSummary {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  date: string;
}

function CommitOptionLabel({ commit }: { commit: GitCommitSummary }) {
  const day = commit.date.slice(0, 10);
  const meta = [commit.author, day].filter(Boolean).join(" · ");
  return (
    <span className="diff-commit-option">
      <span className="diff-commit-hash">{commit.shortHash}</span>
      <span className="diff-commit-subject">{commit.subject}</span>
      {meta ? <span className="diff-commit-meta">{meta}</span> : null}
    </span>
  );
}

export interface DiffComment {
  path?: string;
  prefix?: string;
  text?: string;
  comment?: string;
}

/** User-visible markdown for a diff-line comment — appended to the chat input. */
export function formatDiffComment(msg: DiffComment): string {
  const prefixLabel =
    msg.prefix && msg.prefix !== " " ? `\`${msg.prefix}\`` : "";
  const location = [prefixLabel, msg.text ? `「${msg.text}」` : ""]
    .filter(Boolean)
    .join("");
  const lines = [
    `**差异评论** · ${msg.path ?? ""}`,
    location,
    "",
    msg.comment ?? "",
  ];
  return lines.join("\n");
}

function fileBaseName(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut >= 0 ? path.slice(cut + 1) : path;
}

/** The same file may arrive as a workdir-relative git path or an absolute
 *  snapshot path; treat those as equal when selecting a target file. */
function matchesDiffPath(
  filePath: string,
  target: string,
  workdir?: string,
): boolean {
  if (filePath === target) return true;
  if (displayFilePath(filePath, workdir) === displayFilePath(target, workdir)) {
    return true;
  }
  return filePath.endsWith(`/${target}`) || target.endsWith(`/${filePath}`);
}

const PATCH_DIFF_OPTIONS = {
  diffStyle: "unified" as const,
  disableFileHeader: true,
  lineDiffType: "word" as const,
  overflow: "scroll" as const,
  enableGutterUtility: true,
  // One click on a collapsed gap reveals 20 lines.
  expansionLineCount: 20,
  theme: { dark: "pierre-dark" as const, light: "pierre-light" as const },
  // Pierre defaults the utility slot to the right edge of the gutter (between
  // line numbers and code). GitHub-style comments put "+" on the far left.
  unsafeCSS: `
    [data-gutter-utility-slot] {
      right: unset;
      left: 0;
      justify-content: flex-start;
    }
    [data-gutter-utility-slot] button {
      margin-left: calc(-1lh + 2px);
    }
  `,
};

export interface DiffIssueChoice {
  id: string;
  /** Issue this directory belongs to; defaults to `id` for single-dir entries. */
  issueId?: string;
  title: string;
  workdir: string;
  worktree?: IssueWorkdirWorktree;
}

function DiffIssueSelect({
  issues,
  issueId,
  workdir,
  homeDir,
  onSelectIssue,
}: {
  issues: DiffIssueChoice[];
  issueId?: string;
  workdir?: string;
  homeDir?: string;
  onSelectIssue?: (issueId: string, workdir?: string) => void;
}) {
  const matching = issues.filter(
    (issue) => (issue.issueId ?? issue.id) === issueId,
  );
  const current =
    matching.find(
      (issue) =>
        workdir !== undefined &&
        normalizeWorkdirPath(issue.workdir) === normalizeWorkdirPath(workdir),
    ) ??
    matching[0] ??
    issues[0];
  if (!current) return null;
  const workdirLabel = (workdir: string) => displayHomePath(workdir, homeDir);
  const currentTitle = issueWorkdirChoiceTitle(current);
  return (
    <Select.Root
      value={current.id}
      onValueChange={(id) => {
        const picked = issues.find((issue) => issue.id === id);
        if (!picked) return;
        onSelectIssue?.(picked.issueId ?? picked.id, picked.workdir);
      }}
      size="1"
    >
      <Select.Trigger
        variant="ghost"
        color="gray"
        className="diff-issue-select"
        data-testid="diff-issue-select"
        aria-label="切换事项"
        title={currentTitle}
      >
        <span className="diff-issue-select-title">{currentTitle}</span>
      </Select.Trigger>
      <Select.Content
        position="popper"
        side="bottom"
        align="start"
        sideOffset={4}
        container={getOverlayHost()}
        className="diff-issue-menu diff-pane-select-content"
        data-testid="diff-issue-menu"
      >
        {issues.map((issue) => (
          <Select.Item
            key={issue.id}
            value={issue.id}
            data-testid={`diff-issue-option-${issue.id}`}
          >
            <span className="diff-issue-option">
              <span className="diff-issue-option-title">
                {issueWorkdirChoiceTitle(issue)}
              </span>
              <span
                className="diff-issue-option-workdir"
                title={workdirLabel(issue.workdir)}
              >
                <span>{workdirLabel(issue.workdir) || "没有工作目录"}</span>
              </span>
              {issue.worktree?.repoRoot ? (
                <span
                  className="diff-issue-option-source"
                  title={issue.worktree.repoRoot}
                >
                  来自 {workdirLabel(issue.worktree.repoRoot)}
                </span>
              ) : null}
            </span>
          </Select.Item>
        ))}
      </Select.Content>
    </Select.Root>
  );
}

function shortBranchName(ref: string): string {
  return ref.replace(/^refs\/remotes\//, "").replace(/^refs\/heads\//, "");
}

/** The change tree only opens automatically when the pane can give it 200px
 *  and still leave a readable diff (~440px). Below this the list view wins. */
const DIFF_TREE_OPEN_MIN = 640;
const DIFF_TREE_WIDTH_DEFAULT = 200;
/** Side-by-side needs two readable columns; below this it stays unified. */
const DIFF_SPLIT_MIN = 700;
const EMPTY_DIFF_FILES: WorkspaceDiffFile[] = [];

export interface DiffPaneProps {
  vscode: VsCodeApi;
  /** Test/legacy fallback until the pane is measured. */
  width?: number;
  onClose: () => void;
  /** Split-view pane this diff panel belongs to; filters host responses. */
  paneId?: string;
  /** Hidden panels stay mounted; a re-show triggers a fresh load. */
  visible: boolean;
  /** True→false edge while visible triggers a refresh (generation ended). */
  isStreaming: boolean;
  /** Session identity / workdir changes re-point the panel while visible. */
  sessionId?: string;
  workdir?: string;
  /** Receives a formatted diff-line comment; appended to this pane's chat input. */
  onAddComment?: (text: string) => void;
  /** Opens a workspace file in the desktop file panel. */
  onOpenFile?: (path: string) => void;
  /** Sends text as a real chat message (not append-to-input). */
  onSendMessage?: (text: string) => void;
  /** Per-session target state: recent mode renders the last message's
   *  file_history snapshot diff; unstaged renders the workspace git diff. */
  diffView?: DiffViewState | null;
  /** "最近一次修改" source: last assistant message's enriched file_history
   *  snapshots mapped to diff files. Survives session switches (derived from
   *  the live transcript in ChatApp). */
  recentFiles?: WorkspaceDiffFile[];
  /** Branch this session's worktree was cut from, when the reflog is gone. */
  baseBranch?: string;
  /** Home directory, so issue workdirs render as `~/…`. */
  homeDir?: string;
  /** 助手右侧变更：当前事项，以及可以切过去的其他事项。 */
  issues?: DiffIssueChoice[];
  issueId?: string;
  onSelectIssue?: (issueId: string, workdir?: string) => void;
}

interface CommentTarget {
  file: WorkspaceDiffFile;
  side: "additions" | "deletions";
  lineNumber: number;
  prefix: string;
  text: string;
}

/** Workspace git-diff panel: accordion of per-file collapsible diff blocks. */
export const DiffPane: React.FC<DiffPaneProps> = ({
  vscode,
  width,
  paneId,
  visible,
  isStreaming,
  sessionId,
  workdir,
  onAddComment,
  onOpenFile,
  onSendMessage,
  diffView,
  recentFiles,
  baseBranch,
  homeDir,
  issues,
  issueId,
  onSelectIssue,
}) => {
  const [state, setState] = useState<DiffState>({ kind: "loading" });
  // recent: last assistant turn. unstaged: uncommitted worktree vs HEAD.
  // patch: one commit's own change. branch: worktree vs the branch fork point.
  const [mode, setMode] = useState<DiffMode>(
    diffView?.mode === "unstaged" ? "unstaged" : "recent",
  );
  const [commits, setCommits] = useState<GitCommitSummary[]>([]);
  const [selectedHash, setSelectedHash] = useState<string | null>(null);
  const [commitListReady, setCommitListReady] = useState(false);
  // Mutual-exclusion accordion: at most one file is expanded at a time, so the
  // DOM holds every file header but only one file's hunks (bounded rendering
  // for large workspace diffs — data is still loaded once for all files).
  // The expanded path survives refreshes; defaults to the first file.
  const [expandedPath, setExpandedPath] = useState<string | null>(null);
  // File to expand once the next workspace-diff response arrives (set when a
  // diffView target comes from outside the pane, e.g. 本轮改动).
  const pendingSelectRef = useRef<string | null>(null);
  // 本轮改动 can be clicked before its session transcript/snapshots have
  // landed. Keep the recent-mode target until recentFiles contains it.
  const pendingRecentSelectRef = useRef<string | null>(null);
  // Tree view splits the panel into a selected-file diff (left) and a
  // directory-organized change tree (right). It starts open when there are
  // files and the pane can fit the column. An empty diff or a pane that is
  // too narrow falls back to the list; widening it, or files arriving, opens
  // the tree again unless the user closed it.
  const [treeDismissed, setTreeDismissed] = useState(false);
  // Actual rendered width. The dock forces the pane to 100% of its body, so
  // the width prop (the saved dock width) is wrong in fullscreen and after a
  // window resize; the measured width keeps the tree/split thresholds honest.
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [wrapLines, setWrapLines] = useState(false);
  const [splitView, setSplitView] = useState(false);
  // Only an explicit 视图 -> 列表/树 choice animates the change-tree column. The
  // tree also appears on its own after a hard refresh (switching issues) or
  // when files arrive; those must paint at the final width without replaying
  // the 280ms slide.
  const [animateTreeToggle, setAnimateTreeToggle] = useState(false);
  const layoutWidth = measuredWidth ?? width ?? 0;
  const treeFits = layoutWidth >= DIFF_TREE_OPEN_MIN;
  const splitAvailable = layoutWidth >= DIFF_SPLIT_MIN;
  const splitActive = splitView && splitAvailable;
  const allFiles = state.kind === "ok" ? state.files : EMPTY_DIFF_FILES;
  const searchTerm = searchQuery.trim().toLowerCase();
  const visibleFiles = useMemo(() => {
    if (!searchTerm) return allFiles;
    return allFiles.filter(
      (file) =>
        file.path.toLowerCase().includes(searchTerm) ||
        (file.oldPath?.toLowerCase().includes(searchTerm) ?? false),
    );
  }, [allFiles, searchTerm]);
  const hasChangeFiles = state.kind === "ok" && state.files.length > 0;
  const hasVisibleFiles = visibleFiles.length > 0;
  const viewMode =
    treeFits && hasVisibleFiles && !treeDismissed ? "tree" : "list";
  const treePresence = useExitHold(viewMode === "tree");
  // Keep the column mounted for the close slide only when the user clicked the
  // toggle. An automatic close (narrow pane, empty diff, issue switch) should
  // swap to the list view immediately.
  const treeClosing = treePresence.closing && animateTreeToggle;
  const showTree = viewMode === "tree" || treeClosing;
  useEffect(() => {
    if (!animateTreeToggle) return;
    // onAnimationEnd clears this in the browser; the timer covers reduced
    // motion (no animation event) and an interrupted mount.
    const timer = window.setTimeout(
      () => setAnimateTreeToggle(false),
      PANEL_MOTION_MS + 50,
    );
    return () => window.clearTimeout(timer);
  }, [animateTreeToggle]);
  // Hiding the panel mid-animation must not make the next show replay it.
  useEffect(() => {
    if (!visible) setAnimateTreeToggle(false);
  }, [visible]);
  const [treeSelected, setTreeSelected] = useState<string | null>(null);
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(new Set());
  /** Right-side change-tree column width (tree view only); session-local. */
  const [treeNavWidth, setTreeNavWidth] = useState(DIFF_TREE_WIDTH_DEFAULT);
  // True while a refresh request is in flight; drives the toolbar spinner.
  const [refreshing, setRefreshing] = useState(false);
  const [pendingRevert, setPendingRevert] = useState<PendingRevert | null>(
    null,
  );
  const [reverting, setReverting] = useState(false);
  const [revertError, setRevertError] = useState<string | null>(null);
  const asideRef = useRef<HTMLElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // The dock renders the slot at 100% of its body even when the saved width
  // prop says 420 (fullscreen, assistant frame). Measure the pane so layout
  // decisions follow the width the user actually sees. The layout effect
  // seeds the first paint; the observer handles dock/window resizes.
  useLayoutEffect(() => {
    const el = asideRef.current;
    if (!el) return;
    const next = el.getBoundingClientRect().width;
    if (next > 0) setMeasuredWidth(Math.round(next));
  }, []);

  useEffect(() => {
    const el = asideRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const target = entries[0]?.target as HTMLElement | undefined;
      const next = target?.getBoundingClientRect().width ?? 0;
      // Hidden dock layers report 0; keep the last real width.
      if (next && next > 0) setMeasuredWidth(Math.round(next));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  // Side-by-side is unusable once the pane narrows past its threshold; drop
  // the choice instead of keeping a hidden preference that would pop back in
  // when the pane widens again.
  useEffect(() => {
    if (!splitAvailable && splitView) setSplitView(false);
  }, [splitAvailable, splitView]);

  // Inline diff-line comment box (GitHub/GitLab style): hovering a line shows a
  // "+" button; clicking opens a comment box under that line whose contents
  // are appended to the chat input (not sent) so several can be batched.
  const [commentTarget, setCommentTarget] = useState<CommentTarget | null>(
    null,
  );
  const [commentDraft, setCommentDraft] = useState("");
  const onAddCommentRef = useRef(onAddComment);
  onAddCommentRef.current = onAddComment;
  const commentInputRef = useRef<HTMLTextAreaElement | null>(null);

  const clearComment = useCallback(() => {
    setCommentTarget(null);
    setCommentDraft("");
  }, []);

  const submitComment = useCallback(() => {
    const target = commentTarget;
    const comment = commentDraft.trim();
    if (!target || !comment) return;
    onAddCommentRef.current?.(
      formatDiffComment({
        path: target.file.path,
        prefix: target.prefix,
        text: target.text,
        comment,
      }),
    );
    clearComment();
  }, [commentTarget, commentDraft, clearComment]);

  const cancelComment = useCallback(() => {
    clearComment();
  }, [clearComment]);

  // Auto-focus the textarea when a comment box opens.
  useEffect(() => {
    if (commentTarget) commentInputRef.current?.focus();
  }, [commentTarget]);

  // Hard refresh clears current content to the loading placeholder (used when
  // the session/workdir context changes); soft refresh keeps showing the old
  // content until the new diff arrives, so auto-refreshes don't flicker.
  const requestSeq = useRef(0);
  const latestRequestRef = useRef<string | null>(null);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const selectedHashRef = useRef(selectedHash);
  selectedHashRef.current = selectedHash;
  // The pane is shared across sessions. Remember each session's range so
  // switching away and back does not fall back to 最近一次修改.
  const sessionViewRef = useRef(
    new Map<string, { mode: DiffMode; hash: string | null }>(),
  );
  const filesRef = useRef<WorkspaceDiffFile[]>([]);
  const baseBranchRef = useRef(baseBranch);
  baseBranchRef.current = baseBranch;
  const [branchOverride, setBranchOverride] = useState<string | null>(null);
  const [resolvedBase, setResolvedBase] = useState<string | null>(null);
  const [gitBranches, setGitBranches] = useState<string[]>([]);
  const branchOverrideRef = useRef<string | null>(null);
  const workdirRef = useRef(workdir);
  workdirRef.current = workdir;
  const sideLoadsRef = useRef(
    new Map<
      string,
      (result: { oldContent?: string; newContent?: string; error?: string }) => void
    >(),
  );
  const sideSeqRef = useRef(0);

  const nextRequestId = useCallback(() => {
    const requestId = String(++requestSeq.current);
    latestRequestRef.current = requestId;
    return requestId;
  }, []);

  const refresh = useCallback(
    (hard = false) => {
      if (hard) setState({ kind: "loading" });
      setRefreshing(true);
      // Refresh rewrites the hunks, so any open comment box + draft is stale.
      clearComment();
      vscode.postMessage({
        command: "desktopGetWorkspaceDiff",
        requestId: nextRequestId(),
        ...(paneId ? { paneId } : {}),
        ...(workdir ? { workdir } : {}),
      });
    },
    [vscode, paneId, workdir, clearComment, nextRequestId],
  );

  const requestBranchDiff = useCallback(
    (hard = false, base?: string) => {
      if (hard) setState({ kind: "loading" });
      setRefreshing(true);
      clearComment();
      const chosen = (base ?? branchOverrideRef.current ?? baseBranch)?.trim();
      vscode.postMessage({
        command: "desktopGetBranchDiff",
        requestId: nextRequestId(),
        ...(paneId ? { paneId } : {}),
        ...(workdir ? { workdir } : {}),
        ...(chosen ? { baseBranch: chosen } : {}),
      });
    },
    [vscode, paneId, workdir, baseBranch, clearComment, nextRequestId],
  );

  const requestCommitDiff = useCallback(
    (rev: string, hard = false) => {
      if (hard) setState({ kind: "loading" });
      setRefreshing(true);
      clearComment();
      vscode.postMessage({
        command: "desktopGetCommitDiff",
        requestId: nextRequestId(),
        rev,
        ...(paneId ? { paneId } : {}),
        ...(workdir ? { workdir } : {}),
      });
    },
    [vscode, paneId, workdir, clearComment, nextRequestId],
  );

  const loadCommits = useCallback(() => {
    setCommitListReady(false);
    setState({ kind: "loading" });
    setRefreshing(true);
    clearComment();
    vscode.postMessage({
      command: "desktopListCommits",
      ...(paneId ? { paneId } : {}),
      ...(workdir ? { workdir } : {}),
    });
  }, [vscode, paneId, workdir, clearComment]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const msg = event.data;
      if (paneId !== undefined && msg.paneId !== paneId) return;
      if (msg?.command === "desktopWorkspaceDiffReverted") {
        setReverting(false);
        if (msg.ok) {
          refresh();
        } else {
          setRevertError(msg.error ?? "丢弃失败");
        }
        return;
      }
      if (msg?.command === "desktopCommits") {
        if (modeRef.current !== "patch") return;
        setRefreshing(false);
        setCommitListReady(true);
        if (msg.result?.kind !== "ok") {
          setCommits([]);
          setSelectedHash(null);
          selectedHashRef.current = null;
          setState({ kind: "not-a-repo" });
          return;
        }
        const list: GitCommitSummary[] = Array.isArray(msg.result.commits)
          ? msg.result.commits
          : [];
        setCommits(list);
        const prevHash = selectedHashRef.current;
        const hash =
          prevHash && list.some((c) => c.hash === prevHash)
            ? prevHash
            : (list[0]?.hash ?? null);
        setSelectedHash(hash);
        selectedHashRef.current = hash;
        if (hash) requestCommitDiff(hash, true);
        else setState({ kind: "ok", files: [] });
        return;
      }
      if (msg?.command === "desktopGitBranches") {
        if (workdirRef.current && msg.workdir && msg.workdir !== workdirRef.current) return;
        const listed = [
          ...(Array.isArray(msg.result?.branches) ? msg.result.branches : []),
          ...(Array.isArray(msg.result?.remotes) ? msg.result.remotes : []),
        ];
        setGitBranches(
          listed
            .filter((name: unknown): name is string => typeof name === "string" && name.trim() !== "")
            .map((name: string) => shortBranchName(name)),
        );
        return;
      }
      if (msg?.command === "desktopDiffFileSides") {
        const requestId = typeof msg.requestId === "string" ? msg.requestId : "";
        const pending = sideLoadsRef.current.get(requestId);
        if (pending) {
          sideLoadsRef.current.delete(requestId);
          pending(msg);
        }
        return;
      }
      if (msg?.command !== "desktopWorkspaceDiff") return;
      if (
        typeof msg.requestId === "string" &&
        msg.requestId !== latestRequestRef.current
      ) {
        return;
      }
      const result = msg.result;
      setRefreshing(false);
      if (
        modeRef.current === "branch" &&
        typeof result?.baseRef === "string" &&
        result.baseRef
      ) {
        setResolvedBase(shortBranchName(result.baseRef));
      }
      setState(
        result?.kind === "ok"
          ? { kind: "ok", files: result.files }
          : result?.kind === "error"
            ? { kind: "error", message: result.message || "无法读取差异" }
            : { kind: "not-a-repo" },
      );
      const pendingTarget = pendingSelectRef.current;
      if (pendingTarget) {
        pendingSelectRef.current = null;
        if (modeRef.current === "unstaged") {
          const targetFiles: WorkspaceDiffFile[] =
            result?.kind === "ok" && Array.isArray(result.files)
              ? result.files
              : [];
          const hit = targetFiles.find((file) =>
            matchesDiffPath(file.path, pendingTarget, workdirRef.current),
          );
          if (hit) {
            setExpandedPath(hit.path);
            setTreeSelected(hit.path);
          } else {
            // The file is not part of this diff; drop the placeholder target
            // so the usual first-file default applies.
            setExpandedPath((prev) => (prev === pendingTarget ? null : prev));
            setTreeSelected((prev) => (prev === pendingTarget ? null : prev));
          }
        }
      }
      // Default the first file to expanded on the first diff; keep the
      // currently expanded file across refreshes once the user has chosen one.
      setExpandedPath((prev) => prev ?? result?.files?.[0]?.path ?? null);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [paneId, refresh, requestCommitDiff]);

  const requestDiffSides = useCallback(
    (input: {
      path: string;
      oldPath?: string;
      oldRev: string;
      newRev?: string;
      snapshotPath?: string;
    }) =>
      new Promise<{ oldContent: string; newContent: string }>((resolve, reject) => {
        const requestId = `sides-${++sideSeqRef.current}`;
        const timer = window.setTimeout(() => {
          sideLoadsRef.current.delete(requestId);
          reject(new Error("读取文件超时"));
        }, 20000);
        sideLoadsRef.current.set(requestId, (result) => {
          window.clearTimeout(timer);
          if (result.error || result.oldContent === undefined || result.newContent === undefined) {
            reject(new Error(result.error || "无法读取文件"));
            return;
          }
          resolve({ oldContent: result.oldContent, newContent: result.newContent });
        });
        vscode.postMessage({
          command: "desktopReadDiffSides",
          requestId,
          ...(paneId ? { paneId } : {}),
          ...(workdirRef.current ? { workdir: workdirRef.current } : {}),
          path: input.path,
          ...(input.oldPath ? { oldPath: input.oldPath } : {}),
          ...(input.snapshotPath ? { snapshotPath: input.snapshotPath } : {}),
          oldRev: input.oldRev,
          ...(input.newRev ? { newRev: input.newRev } : {}),
        });
      }),
    [paneId, vscode],
  );

  const loadDiffFiles = useCallback(
    async (meta: FileDiffMetadata): Promise<FileDiffLoadedFiles> => {
      const named = stripPatchPrefix(meta.name);
      const file = filesRef.current.find(
        (item) => item.path === named || item.path === meta.name,
      );
      const rel = file?.path ?? named;
      const oldPath = file?.oldPath ?? stripPatchPrefix(meta.prevName);
      const current = modeRef.current;
      if (current === "recent") {
        if (!file?.snapshotPath) throw new Error("无法展开");
        const sides = await requestDiffSides({
          path: rel,
          oldRev: "HEAD",
          snapshotPath: file.snapshotPath,
        });
        return {
          oldFile: { name: rel, contents: sides.oldContent },
          newFile: { name: rel, contents: sides.newContent },
        };
      }
      let oldRev = "HEAD";
      let newRev: string | undefined;
      if (current === "branch") {
        const base = baseBranchRef.current?.trim();
        if (!base) throw new Error("没有对比分支");
        oldRev = base;
      } else if (current === "patch") {
        const hash = selectedHashRef.current;
        if (!hash) throw new Error("没有选中提交");
        oldRev = `${hash}^`;
        newRev = hash;
      }
      const sides = await requestDiffSides({
        path: rel,
        oldPath: oldPath && oldPath !== rel ? oldPath : undefined,
        oldRev,
        newRev,
      });
      return {
        oldFile: { name: oldPath ?? rel, contents: sides.oldContent },
        newFile: { name: rel, contents: sides.newContent },
      };
    },
    [requestDiffSides],
  );

  const patchDiffOptions = useMemo(
    () => ({
      ...PATCH_DIFF_OPTIONS,
      diffStyle: splitActive ? ("split" as const) : ("unified" as const),
      overflow: wrapLines ? ("wrap" as const) : ("scroll" as const),
      onPostRender: (node: HTMLElement) => localizeDiffHost(node),
      loadDiffFiles,
    }),
    [loadDiffFiles, splitActive, wrapLines],
  );

  // Refresh triggers: first mount (prev.visible starts false), re-show,
  // session/workdir change while visible, generation end while visible.
  // Only the unstaged (workspace git) mode issues a desktop request — recent
  // mode renders the transcript-derived recentFiles prop. Switching sessions
  // restores that session's last range; a workdir change inside one session
  // drops back to 最近一次修改 because the previous branch base no longer applies.
  const prevRef = useRef({ visible: false, sessionId, workdir, isStreaming, baseBranch });
  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { visible, sessionId, workdir, isStreaming, baseBranch };
    const becameVisible = visible && !prev.visible;
    const becameHidden = !visible && prev.visible;
    const sessionChanged = prev.sessionId !== sessionId;
    const workdirChanged = prev.workdir !== workdir;
    const contextChanged = visible && (sessionChanged || workdirChanged);
    const generationEnded = visible && prev.isStreaming && !isStreaming;
    const baseChanged = prev.baseBranch !== baseBranch;
    if (contextChanged) {
      branchOverrideRef.current = null;
      setBranchOverride(null);
      setResolvedBase(null);
      setGitBranches([]);
      if (sessionChanged && prev.sessionId) {
        sessionViewRef.current.set(prev.sessionId, {
          mode: modeRef.current,
          hash: selectedHashRef.current,
        });
      }
      if (!sessionChanged && workdirChanged && sessionId) {
        sessionViewRef.current.delete(sessionId);
      }
      const saved =
        sessionChanged && sessionId
          ? sessionViewRef.current.get(sessionId)
          : undefined;
      const nextMode = saved?.mode ?? "recent";
      const nextHash = saved?.hash ?? null;
      setMode(nextMode);
      modeRef.current = nextMode;
      setSelectedHash(nextHash);
      selectedHashRef.current = nextHash;
      setCommits([]);
      setCommitListReady(false);
      setSearchOpen(false);
      setSearchQuery("");
      if (nextMode === "unstaged") {
        refresh(true);
      } else if (nextMode === "branch") {
        requestBranchDiff(true);
      } else if (nextMode === "patch") {
        loadCommits();
      } else {
        const files = recentFiles ?? [];
        setState({ kind: "ok", files });
        if (files.length > 0) setExpandedPath(files[0].path);
      }
    } else if (becameHidden) {
      // The panel stays mounted while hidden (display:none) — release the held
      // diff content so a closed panel does not pin the workspace diff in
      // memory forever. Re-shown it is rebuilt (recent) or re-fetched
      // (unstaged) below.
      setState({ kind: "ok", files: [] });
      setExpandedPath(null);
    } else if (becameVisible) {
      if (mode === "unstaged") {
        refresh();
      } else if (mode === "branch") {
        requestBranchDiff();
      } else if (mode === "patch") {
        loadCommits();
      } else {
        const files = recentFiles ?? [];
        setState({ kind: "ok", files });
        if (files.length > 0) {
          setExpandedPath((prev) => prev ?? files[0].path);
        }
      }
    } else if (mode === "unstaged" && generationEnded) {
      refresh();
    } else if (mode === "branch" && (generationEnded || baseChanged)) {
      requestBranchDiff();
    }
  }, [
    visible,
    sessionId,
    workdir,
    isStreaming,
    refresh,
    mode,
    recentFiles,
    requestBranchDiff,
    loadCommits,
    baseBranch,
  ]);

  useEffect(() => {
    if (mode !== "branch" || !visible) return;
    vscode.postMessage({
      command: "desktopListGitBranches",
      ...(paneId ? { paneId } : {}),
      ...(workdir ? { workdir } : {}),
    });
  }, [mode, visible, vscode, paneId, workdir]);

  // Recent mode renders the live recentFiles prop; keep state in sync when the
  // transcript reloads (session switch, generation end, revert broadcast).
  // Guard against a setState feedback loop: if the parent hands us a fresh
  // recentFiles array on every render (e.g. it re-maps messages), setState
  // would re-render → new array → setState… ("Maximum update depth exceeded").
  // Compare the rendered file paths instead; identical content is a no-op.
  const prevRecentRef = useRef<{ files: WorkspaceDiffFile[]; mode: "recent" | "unstaged" }>({ files: [], mode: "recent" });
  useEffect(() => {
    if (mode !== "recent") return;
    const files = recentFiles ?? [];
    const prev = prevRecentRef.current;
    const samePaths =
      prev.mode === "recent" &&
      prev.files.length === files.length &&
      prev.files.every((f, i) => f.path === files[i]?.path);
    if (samePaths) return;
    prevRecentRef.current = { files, mode };
    setState({ kind: "ok", files });
    if (files.length > 0) {
      setExpandedPath((prev2) => prev2 ?? files[0].path);
    }
  }, [recentFiles, mode]);

  // A fresh diffView target (card row click) switches mode; the file target is
  // resolved against recentFiles (path may be relative vs absolute).
  // The initial target applies on mount too: opening the pane for the first
  // time with a target must still select that file.
  const initialDiffViewRef = useRef(diffView);
  const prevDiffViewRef = useRef<DiffViewState | null>(null);
  useEffect(() => {
    if (!diffView || diffView === prevDiffViewRef.current) return;
    const initial = prevDiffViewRef.current === null && diffView === initialDiffViewRef.current;
    prevDiffViewRef.current = diffView;
    if (diffView.mode === "unstaged") {
      pendingRecentSelectRef.current = null;
      setMode("unstaged");
      modeRef.current = "unstaged";
      if (diffView.file?.path) {
        pendingSelectRef.current = diffView.file.path;
        setExpandedPath(diffView.file.path);
        setTreeSelected(diffView.file.path);
      }
      // A first mount already refreshes through the visibility effect.
      if (!initial) refresh(true);
    } else {
      setMode("recent");
      modeRef.current = "recent";
      if (diffView.file?.path) {
        const files = recentFiles ?? [];
        const hit = files.find((f) =>
          matchesDiffPath(f.path, diffView.file!.path, workdir),
        );
        if (hit) {
          pendingRecentSelectRef.current = null;
          setExpandedPath(hit.path);
          setTreeSelected(hit.path);
        } else {
          pendingRecentSelectRef.current = diffView.file.path;
        }
      } else {
        pendingRecentSelectRef.current = null;
      }
    }
  }, [diffView, refresh, recentFiles, workdir]);

  // The target can arrive before its snapshot files do (the issue detail
  // may need to load its transcript first). Expand it once the files land.
  useEffect(() => {
    if (mode !== "recent") return;
    const target = pendingRecentSelectRef.current;
    if (!target) return;
    const hit = (recentFiles ?? []).find((file) =>
      matchesDiffPath(file.path, target, workdir),
    );
    if (!hit) return;
    pendingRecentSelectRef.current = null;
    setExpandedPath(hit.path);
    setTreeSelected(hit.path);
  }, [recentFiles, mode, workdir]);

  const switchMode = (next: DiffMode) => {
    if (next === mode) return;
    pendingRecentSelectRef.current = null;
    setMode(next);
    modeRef.current = next;
    setSearchOpen(false);
    setSearchQuery("");
    if (next === "recent") {
      const files = recentFiles ?? [];
      setState({ kind: "ok", files });
      if (files.length > 0) setExpandedPath(files[0].path);
    } else if (next === "branch") {
      requestBranchDiff(true);
    } else if (next === "patch") {
      loadCommits();
    } else {
      refresh(true);
    }
  };

  const onCommitChange = (hash: string) => {
    setSelectedHash(hash);
    selectedHashRef.current = hash;
    requestCommitDiff(hash, true);
  };

  const confirmRevert = () => {
    if (!pendingRevert || state.kind !== "ok") {
      setPendingRevert(null);
      return;
    }
    const paths =
      pendingRevert.scope === "all"
        ? state.files.map((f) => f.path)
        : [pendingRevert.path];
    setPendingRevert(null);
    setReverting(true);
    setRevertError(null);
    vscode.postMessage({
      command: "desktopRevertWorkspaceDiff",
      ...(paneId ? { paneId } : {}),
      ...(workdir ? { workdir } : {}),
      paths,
    });
  };

  const toggleFile = (path: string) => {
    // Mutual exclusion: expanding one file collapses every other.
    setExpandedPath((prev) => (prev === path ? null : path));
    clearComment();
  };

  // Tree view data derived from the files that survive the path filter.
  const diffTree = useMemo(
    () =>
      buildPathTree(
        visibleFiles.map((file) => ({
          segments: pathSegments(displayFilePath(file.path, workdir)),
          path: file.path,
          data: file,
        })),
      ),
    [visibleFiles, workdir],
  );
  const treeFiles = visibleFiles;
  // The file shown on the tree view's left side: the tree selection when set,
  // else the list view's expanded file, else the first file. Falls back to the
  // first file whenever the picked path is no longer among the files.
  const activeFile =
    treeFiles.find((f) => f.path === (treeSelected ?? expandedPath)) ??
    treeFiles[0] ??
    null;
  const activePath = activeFile?.path ?? null;
  // While searching, open the first match if the user's expanded file was
  // filtered out; clearing the search restores their original expansion.
  const expandedVisible = visibleFiles.some((f) => f.path === expandedPath);
  const listOpenPath = expandedVisible
    ? expandedPath
    : searchTerm
      ? (visibleFiles[0]?.path ?? null)
      : expandedPath;

  // Drop a stale tree selection once its file disappears from the diff.
  useEffect(() => {
    if (treeSelected == null || state.kind !== "ok") return;
    if (!state.files.some((f) => f.path === treeSelected)) {
      setTreeSelected(null);
    }
  }, [state, treeSelected]);

  const toggleDir = (dirPath: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  };

  const renderCommentBox = (file: WorkspaceDiffFile) => (
    <div className="diff-comment-box" data-testid="diff-comment-box">
      <textarea
        ref={commentInputRef}
        className="diff-comment-input"
        data-testid="diff-comment-input"
        placeholder="评论这行改动…"
        value={commentDraft}
        onChange={(e) => setCommentDraft(e.target.value)}
        onKeyDown={(e) => {
          // IME composing (e.g. Chinese pinyin): Enter confirms the
          // candidate, not a submit. keyCode 229 covers older engines
          // where isComposing is unset.
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submitComment();
          } else if (e.key === "Escape") {
            e.preventDefault();
            cancelComment();
          }
        }}
      />
      <div className="diff-comment-box-footer">
        <span
          className="diff-comment-box-tag"
          title={displayHomePath(file.path)}
        >
          {displayHomePath(file.path)}
        </span>
        <button
          className="diff-comment-box-cancel"
          data-testid="diff-comment-cancel"
          onClick={cancelComment}
        >
          取消
        </button>
        <button
          className="diff-comment-box-send"
          title="添加到输入框"
          data-testid="diff-comment-submit"
          disabled={commentDraft.trim() === ""}
          onClick={submitComment}
        >
          添加
        </button>
      </div>
    </div>
  );

  filesRef.current = state.kind === "ok" ? state.files : [];

  const renderFileBody = (file: WorkspaceDiffFile) => {
    if (file.binary) {
      return <div className="diff-line-ellipsis">二进制文件，不显示差异</div>;
    }
    const patch = toPierrePatch(file);
    if (!patch) {
      return (
        <div className="diff-line-ellipsis">
          {file.status === "renamed" && file.oldPath
            ? `重命名自 ${file.oldPath}`
            : "无内容差异"}
        </div>
      );
    }

    const lineAnnotations: DiffLineAnnotation[] =
      commentTarget?.file.path === file.path
        ? [
            {
              side: commentTarget.side,
              lineNumber: commentTarget.lineNumber,
            },
          ]
        : [];

    return (
      <PatchDiff
        patch={patch}
        disableWorkerPool
        options={patchDiffOptions}
        lineAnnotations={lineAnnotations}
        renderGutterUtility={(getHoveredLine) => (
          <button
            type="button"
            className="diff-pierre-comment-btn"
            data-testid="diff-comment-add"
            title="评论这行"
            aria-label={`评论 ${file.path}`}
            onClick={() => {
              const hovered = getHoveredLine();
              if (!hovered) return;
              const prefix = hovered.side === "additions" ? "+" : "-";
              const text = resolveDiffLineText(
                patch,
                hovered.side,
                hovered.lineNumber,
              ).slice(0, 30);
              setCommentTarget({
                file,
                side: hovered.side,
                lineNumber: hovered.lineNumber,
                prefix,
                text,
              });
            }}
          >
            <i className="codicon codicon-add" />
          </button>
        )}
        renderAnnotation={() =>
          commentTarget?.file.path === file.path
            ? renderCommentBox(file)
            : null
        }
      />
    );
  };

  const renderFilePath = (file: WorkspaceDiffFile) => (
    <span
      className="diff-file-path"
      data-testid="diff-file-path"
      title={
        file.oldPath
          ? `${displayHomePath(file.oldPath)} → ${displayHomePath(file.path)}`
          : displayHomePath(file.path)
      }
    >
      {displayFilePath(file.path, workdir)}
    </span>
  );

  const renderFileStats = (file: WorkspaceDiffFile) => (
    <span className="diff-file-stats">
      <span className="diff-file-stats-add">+{file.additions}</span>
      <span className="diff-file-stats-del">-{file.deletions}</span>
    </span>
  );

  /** Shared per-file header row: chevron + icon + path, with explicit
   *  open/revert actions and +/- stats. Clicking the header toggles the file;
   *  opening the file is its own button so a stray click cannot switch the
   *  dock away. The tree view's detail renders the same row without the
   *  chevron. */
  const renderFileHeader = (
    file: WorkspaceDiffFile,
    opts: { expanded: boolean; onToggle?: () => void },
  ) => {
    const { expanded, onToggle } = opts;
    const headerContent = (
      <>
        {onToggle && (
          <i
            className={`codicon codicon-chevron-${expanded ? "down" : "right"}`}
          />
        )}
        <FileIcon
          name={fileBaseName(file.path)}
          className="diff-file-icon"
        />
        {renderFilePath(file)}
      </>
    );
    return (
      <div className="diff-file-header-row">
        {onToggle ? (
          <button
            className="diff-file-header"
            aria-expanded={expanded}
            onClick={onToggle}
          >
            {headerContent}
          </button>
        ) : (
          <div className="diff-file-header">{headerContent}</div>
        )}
        {onOpenFile && (
          <Tooltip text="打开文件" position="bottom" wrap={false}>
            <button
              type="button"
              className="diff-file-open preview-pane-button"
              data-testid="diff-open-file"
              data-path={file.path}
              aria-label={`打开 ${file.path}`}
              onClick={() =>
                onOpenFile(resolveWorkspaceFilePath(file.path, workdir))
              }
            >
              <i className="codicon codicon-link-external" />
            </button>
          </Tooltip>
        )}
        {mode === "branch" || mode === "patch" ? null : (
          <Tooltip text="丢弃此文件的改动" position="bottom" wrap={false}>
            <button
              type="button"
              className="diff-file-revert preview-pane-button"
              data-testid="diff-revert-file"
              data-path={file.path}
              aria-label={`丢弃 ${file.path} 的改动`}
              disabled={reverting}
              onClick={() =>
                setPendingRevert({ scope: "file", path: file.path })
              }
            >
              <i className="codicon codicon-discard" />
            </button>
          </Tooltip>
        )}
        {renderFileStats(file)}
      </div>
    );
  };

  const renderFile = (file: WorkspaceDiffFile, openPath: string | null) => {
    const isExpanded = openPath === file.path;
    return (
      <div
        className="diff-file"
        key={file.path}
        data-testid={`diff-file-${file.status}`}
      >
        {renderFileHeader(file, {
          expanded: isExpanded,
          onToggle: () => toggleFile(file.path),
        })}
        {isExpanded && (
          <div className="diff-file-body">
            {renderFileBody(file)}
            {file.truncated && (
              <div className="diff-line-ellipsis">差异过大，已截断…</div>
            )}
          </div>
        )}
      </div>
    );
  };

  /** Tree view's left side: the selected file's full diff (always expanded),
   *  keeping every list-view interaction (line comments, open file, revert). */
  const renderFileDetail = (file: WorkspaceDiffFile) => (
    <div
      className="diff-file"
      key={file.path}
      data-testid={`diff-file-${file.status}`}
    >
      {renderFileHeader(file, { expanded: true })}
      <div className="diff-file-body">
        {renderFileBody(file)}
        {file.truncated && (
          <div className="diff-line-ellipsis">差异过大，已截断…</div>
        )}
      </div>
    </div>
  );

  const renderTreeView = (closing: boolean) => (
    <ResizableSplit
      className="diff-pane-tree-view"
      side="end"
      width={treeNavWidth}
      minWidth={FILE_TREE_WIDTH_MIN}
      maxWidth={FILE_TREE_WIDTH_MAX}
      onWidthChange={(next) => setTreeNavWidth(clampFileTreeWidth(next))}
      visible={visible && showTree}
      contentClassName="diff-pane-tree-content"
      sideStyle={{ display: "flex" }}
      separatorClassName="diff-pane-tree-resize"
      separatorTestId="diff-tree-resize"
      separatorLabel="调整变更树宽度"
      sideContent={
        <DiffTreeNav
          closing={closing}
          animate={animateTreeToggle}
          onAnimationDone={() => setAnimateTreeToggle(false)}
        >
        <div className="diff-pane-tree-header" data-testid="diff-tree-header">
          <span>
            {searchTerm
              ? `${treeFiles.length} / ${allFiles.length} 个文件`
              : `${treeFiles.length} 个文件变更`}
          </span>
          <span className="diff-pane-tree-totals">
            <span className="diff-pane-tree-totals-add">
              +{treeFiles.reduce((sum, file) => sum + file.additions, 0)}
            </span>
            <span className="diff-pane-tree-totals-del">
              -{treeFiles.reduce((sum, file) => sum + file.deletions, 0)}
            </span>
          </span>
        </div>
        <div className="diff-pane-tree-scroll">
          <PathTree
            nodes={diffTree}
            collapsedDirs={collapsedDirs}
            onToggleDir={toggleDir}
            selectedPath={activePath}
            onFileClick={(node) => {
              setTreeSelected(node.path);
              clearComment();
            }}
            getDirTestId={(node) => `diff-tree-dir-${node.path}`}
            getFileTestId={(node) => `diff-tree-file-${node.data.status}`}
            getFileClassName={(_node, selected) =>
              selected ? "diff-tree-file--active" : undefined
            }
            getFileDataAttrs={(node) => ({
              title: node.data.oldPath
                ? `${displayHomePath(node.data.oldPath)} → ${displayHomePath(node.data.path)}`
                : displayHomePath(node.data.path),
            })}
            renderDirTrailing={(node) => (
              <span className="path-tree-trailing">{node.fileCount}</span>
            )}
            renderFileTrailing={(node) => {
              const file = node.data;
              return (
                <span className="path-tree-trailing">
                  <span className="diff-tree-file-stats">
                    <span className="diff-tree-file-stats-add">
                      +{file.additions}
                    </span>
                    <span className="diff-tree-file-stats-del">
                      -{file.deletions}
                    </span>
                  </span>
                </span>
              );
            }}
          />
        </div>
        </DiffTreeNav>
      }
    >
      <div className="diff-pane-tree-file" data-testid="diff-tree-file-scroll">
        {activeFile ? renderFileDetail(activeFile) : null}
      </div>
    </ResizableSplit>
  );

  const toolbarActionsDisabled =
    state.kind !== "ok" || state.files.length === 0 || reverting;
  const toolbarActionsTip =
    reverting
      ? "正在丢弃改动…"
      : state.kind === "loading"
        ? "加载中…"
          : state.kind === "not-a-repo"
            ? "非 git 仓库"
            : state.kind === "error"
              ? state.message
              : state.kind === "ok" && state.files.length === 0
                ? "无改动"
                : null;
  const shownBase = shortBranchName(branchOverride ?? resolvedBase ?? baseBranch ?? "");
  const baseBranchNames = new Set<string>();
  if (shownBase) baseBranchNames.add(shownBase);
  for (const name of gitBranches) baseBranchNames.add(name);
  const baseBranchOptions = [...baseBranchNames].map((name) => ({
    value: name,
    label: name,
    testId: `diff-base-option-${name}`,
  }));

  return (
    <aside
      ref={asideRef}
      className="preview-pane diff-pane"
      data-testid="diff-pane"
    >
      <div className="preview-pane-inner">
        <div className="preview-pane-toolbar">
        {issues && issues.length > 0 ? (
          <DiffIssueSelect
            issues={issues}
            issueId={issueId}
            workdir={workdir}
            homeDir={homeDir}
            onSelectIssue={onSelectIssue}
          />
        ) : null}
        <DiffSelect
          label="变更范围"
          testId="diff-mode-select"
          className="diff-pane-mode-select"
          value={mode}
          options={DIFF_MODE_OPTIONS}
          onChange={(value) => switchMode(value as DiffMode)}
        />
        {mode === "branch" ? (
          <DiffSelect
            label="对比分支"
            testId="diff-base-select"
            className="diff-pane-mode-select diff-pane-base-select"
            value={shownBase}
            disabled={!shownBase && gitBranches.length === 0}
            placeholder="对比分支"
            options={baseBranchOptions}
            onChange={(next) => {
              if (!next || next === shownBase) return;
              branchOverrideRef.current = next;
              setBranchOverride(next);
              requestBranchDiff(true, next);
            }}
          />
        ) : null}
        {mode === "patch" && (
          <DiffSelect
            label="提交"
            testId="diff-commit-select"
            className="diff-pane-mode-select diff-pane-commit-select"
            contentClassName="diff-pane-commit-content"
            value={selectedHash ?? ""}
            disabled={commits.length === 0}
            placeholder={commitListReady ? "没有提交" : "加载中"}
            options={commits.map((commit) => ({
              value: commit.hash,
              label: <CommitOptionLabel commit={commit} />,
              testId: `diff-commit-option-${commit.hash}`,
            }))}
            onChange={onCommitChange}
          />
        )}
        <div className="diff-pane-toolbar-actions">
        {hasChangeFiles && (
          <Tooltip text={searchOpen ? "关闭搜索" : "搜索文件"} position="bottom">
            <button
              type="button"
              className={`preview-pane-button${searchOpen ? " active" : ""}`}
              data-testid="diff-search-toggle"
              aria-label="搜索文件"
              aria-pressed={searchOpen}
              onClick={() => {
                if (searchOpen) {
                  setSearchOpen(false);
                  setSearchQuery("");
                  return;
                }
                setSearchOpen(true);
              }}
            >
              <i className="codicon codicon-search" aria-hidden />
            </button>
          </Tooltip>
        )}
        {hasChangeFiles && (
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              <button
                type="button"
                className="preview-pane-button diff-view-menu-trigger"
                data-testid="diff-view-menu"
                title="视图"
                aria-label="视图"
              >
                <i className="codicon codicon-layout" aria-hidden />
                <i
                  className="codicon codicon-chevron-down diff-view-menu-chevron"
                  aria-hidden
                />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content
              size="1"
              variant="soft"
              color="gray"
              highContrast
              align="end"
              sideOffset={4}
              container={getOverlayHost()}
              data-testid="diff-view-menu-content"
            >
              <DropdownMenu.RadioGroup
                value={viewMode}
                onValueChange={(value) => {
                  if (value === "tree" && !treeFits) return;
                  setAnimateTreeToggle(true);
                  setTreeDismissed(value === "list");
                }}
              >
                <DropdownMenu.RadioItem
                  value="list"
                  data-testid="diff-view-list"
                >
                  列表视图
                </DropdownMenu.RadioItem>
                <DropdownMenu.RadioItem
                  value="tree"
                  disabled={!treeFits}
                  data-testid="diff-view-tree"
                >
                  树视图
                </DropdownMenu.RadioItem>
              </DropdownMenu.RadioGroup>
              {!treeFits && (
                <DropdownMenu.Label>
                  加宽到 {DIFF_TREE_OPEN_MIN}px 可打开树视图
                </DropdownMenu.Label>
              )}
              <DropdownMenu.Separator />
              <DropdownMenu.CheckboxItem
                checked={wrapLines}
                onCheckedChange={(checked) => setWrapLines(checked === true)}
                onSelect={(event) => event.preventDefault()}
                data-testid="diff-view-wrap"
              >
                自动换行
              </DropdownMenu.CheckboxItem>
              <DropdownMenu.CheckboxItem
                checked={splitActive}
                disabled={!splitAvailable}
                onCheckedChange={(checked) => setSplitView(checked === true)}
                onSelect={(event) => event.preventDefault()}
                data-testid="diff-view-split"
              >
                并排对比
              </DropdownMenu.CheckboxItem>
              {!splitAvailable && (
                <DropdownMenu.Label>
                  并排对比需 {DIFF_SPLIT_MIN}px 以上
                </DropdownMenu.Label>
              )}
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        )}
        {mode === "unstaged" && (
          <>
            <Tooltip
              text={toolbarActionsTip ?? "提交改动"}
              position="bottom"
            >
              <button
                type="button"
                className="preview-pane-button"
                aria-label="提交改动"
                data-testid="diff-commit"
                disabled={toolbarActionsDisabled}
                onClick={() => onSendMessage?.("git commit")}
              >
                <i className="codicon codicon-git-commit" />
              </button>
            </Tooltip>
            <Tooltip
              text={toolbarActionsTip ?? "丢弃全部改动"}
              position="bottom"
            >
              <button
                type="button"
                className="preview-pane-button"
                aria-label="丢弃全部改动"
                data-testid="diff-revert-all"
                disabled={toolbarActionsDisabled}
                onClick={() => setPendingRevert({ scope: "all" })}
              >
                <i className="codicon codicon-discard" />
              </button>
            </Tooltip>
          </>
        )}
        <button
          className="preview-pane-button"
          title="刷新"
          data-testid="diff-refresh"
          onClick={() => {
            if (mode === "branch") requestBranchDiff();
            else if (mode === "patch") loadCommits();
            else if (mode === "recent") {
              // The prop is the source; re-read it so the button is not a no-op.
              const files = recentFiles ?? [];
              setState({ kind: "ok", files });
              setExpandedPath((prev) => prev ?? files[0]?.path ?? null);
            } else refresh();
          }}
        >
          <i
            className={`codicon codicon-refresh${refreshing ? " codicon-modifier-spin" : ""}`}
          />
        </button>
        </div>
      </div>
        {hasChangeFiles && searchOpen && (
          <div className="diff-pane-search" data-testid="diff-pane-search">
            <i className="codicon codicon-search" aria-hidden />
            <input
              ref={searchInputRef}
              className="diff-pane-search-input"
              data-testid="diff-search-input"
              aria-label="筛选文件"
              placeholder="筛选文件路径…"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                setSearchOpen(false);
                setSearchQuery("");
              }}
            />
            {searchTerm && (
              <span
                className="diff-pane-search-count"
                data-testid="diff-search-count"
              >
                {visibleFiles.length}/{allFiles.length}
              </span>
            )}
            {searchQuery && (
              <button
                type="button"
                className="preview-pane-button"
                data-testid="diff-search-clear"
                aria-label="清除搜索"
                title="清除搜索"
                onClick={() => setSearchQuery("")}
              >
                <i className="codicon codicon-close" aria-hidden />
              </button>
            )}
          </div>
        )}
        <div className="diff-pane-body">
          {revertError && (
            <div className="diff-revert-error" data-testid="diff-revert-error">
              <span>{revertError}</span>
              <button
                type="button"
                className="preview-pane-button"
                aria-label="关闭"
                onClick={() => setRevertError(null)}
              >
                <i className="codicon codicon-close" />
              </button>
            </div>
          )}
          {state.kind === "loading" && (
            <div className="desktop-panel-placeholder">加载中…</div>
          )}
          {state.kind === "not-a-repo" && (
            <div className="desktop-panel-placeholder">非 git 仓库</div>
          )}
          {state.kind === "error" && (
            <div className="desktop-panel-placeholder">{state.message}</div>
          )}
          {state.kind === "ok" && mode === "recent" && isStreaming && (
            <div className="desktop-panel-placeholder">响应中…</div>
          )}
          {state.kind === "ok" &&
            mode === "patch" &&
            commitListReady &&
            commits.length === 0 && (
              <div className="desktop-panel-placeholder">没有提交</div>
            )}
          {state.kind === "ok" &&
            state.files.length === 0 &&
            !(mode === "patch" && commitListReady && commits.length === 0) && (
              <div className="desktop-panel-placeholder">无改动</div>
            )}
          {state.kind === "ok" &&
            state.files.length > 0 &&
            !hasVisibleFiles && (
              <div
                className="desktop-panel-placeholder"
                data-testid="diff-search-empty"
              >
                没有匹配的文件
              </div>
            )}
          {state.kind === "ok" &&
            !(mode === "recent" && isStreaming) &&
            hasVisibleFiles &&
            (showTree
              ? renderTreeView(treeClosing)
              : visibleFiles.map((file) => renderFile(file, listOpenPath)))}
        </div>
      </div>
      {pendingRevert && (
        <ConfirmDialog
          title={
            pendingRevert.scope === "all"
              ? "丢弃全部改动？"
              : `丢弃「${displayHomePath(pendingRevert.path)}」的改动？`
          }
          description={
            pendingRevert.scope === "all"
              ? "将恢复已跟踪文件到 HEAD，并删除未跟踪文件。此操作不可撤销。"
              : "将恢复该已跟踪文件到 HEAD；若为未跟踪则删除该文件。此操作不可撤销。"
          }
          confirmText="丢弃"
          onConfirm={confirmRevert}
          onCancel={() => setPendingRevert(null)}
        />
      )}
    </aside>
  );
};

export default DiffPane;
