import React, { useEffect, useRef, useState } from "react";
import type { BackgroundTaskSummary, Task, VsCodeApi } from "../../types";
import { displayHomePath } from "../../utils/filePathDisplay";
import { SessionBackgroundTasks } from "./SessionBackgroundTasks";
import { TaskList } from "./TaskList";
import "../../styles/SessionInfoPanel.css";

/**
 * Minimum chat-column width that leaves room for the 800px message column plus
 * the 268px info card and its gutter. Below this the card folds into a trigger.
 */
export const SESSION_INFO_WIDE_MIN_WIDTH = 1392;
const SESSION_INFO_CARD_WIDTH = 268;

export function sessionInfoWideForWidth(width: number): boolean {
  // jsdom / first paint has no measured width. Keep the full card until the
  // ResizeObserver provides a real number instead of flashing a dropdown.
  return width <= 0 || width >= SESSION_INFO_WIDE_MIN_WIDTH;
}

function splitWorkdir(workdir: string): { name: string; parent: string } {
  const normalized = workdir.replace(/\\/g, "/").replace(/\/+$/, "");
  const cut = normalized.lastIndexOf("/");
  if (cut < 0) return { name: normalized, parent: "" };
  return {
    name: normalized.slice(cut + 1) || normalized,
    parent: displayHomePath(normalized.slice(0, cut)),
  };
}

export interface SessionWorktreeInfo {
  name?: string;
  branch?: string;
  baseBranch?: string;
  repoRoot?: string;
}

export function sessionWorktreeInfo(session: unknown): SessionWorktreeInfo | undefined {
  if (!session || typeof session !== "object") return undefined;
  const value = session as Record<string, unknown>;
  const read = (key: string) =>
    typeof value[key] === "string" ? value[key].trim() : "";
  const name = read("worktreeName");
  const branch = read("worktreeBranch");
  const baseBranch = read("baseBranch");
  const repoRoot = read("worktreeRepoRoot");
  if (!name && !branch && !baseBranch && !repoRoot) return undefined;
  return {
    ...(name ? { name } : {}),
    ...(branch ? { branch } : {}),
    ...(baseBranch ? { baseBranch } : {}),
    ...(repoRoot ? { repoRoot } : {}),
  };
}

export interface SessionInfoPanelProps {
  workdir?: string;
  worktree?: SessionWorktreeInfo;
  tasks: Task[];
  isTaskListCollapsed: boolean;
  onToggleTaskList: () => void;
  backgroundTasks: BackgroundTaskSummary[];
  isBackgroundTasksCollapsed: boolean;
  onToggleBackgroundTasks: () => void;
  onStopTask?: (taskId: string) => void;
  onOpenAgentTranscript?: (task: BackgroundTaskSummary) => void;
  onRevealWorkdir?: (path: string) => void;
  sessionId?: string;
  vscode?: VsCodeApi;
}

/** Conversation detail info card: environment, running tasks and checklist. */
export const SessionInfoPanel: React.FC<SessionInfoPanelProps> = ({
  workdir,
  worktree,
  tasks,
  isTaskListCollapsed,
  onToggleTaskList,
  backgroundTasks,
  isBackgroundTasksCollapsed,
  onToggleBackgroundTasks,
  onStopTask,
  onOpenAgentTranscript,
  onRevealWorkdir,
  sessionId,
  vscode,
}) => {
  const rootRef = useRef<HTMLElement>(null);
  const [wide, setWide] = useState(true);
  const [open, setOpen] = useState(true);
  const prevWideRef = useRef(true);
  const [envMenuOpen, setEnvMenuOpen] = useState(false);
  const [copiedWorkdir, setCopiedWorkdir] = useState(false);
  const envActionsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host =
      (rootRef.current?.closest(".chat-container") as HTMLElement | null) ??
      rootRef.current?.parentElement;
    if (!host) return;
    const sync = () => {
      const hostRect = host.getBoundingClientRect();
      if (hostRect.width <= 0) return;
      const column = host.querySelector(".messages-column");
      const columnRect = column?.getBoundingClientRect();
      if (columnRect && columnRect.width > 0) {
        // `.chat-container` also wraps the optional right dock; compare to the
        // actual chat content panel (left of the dock) instead of the whole
        // frame so an open dock cannot make a cramped Issue transcript look
        // "wide enough" for the card.
        const content = column
          ? (column.closest(".desktop-chat-main") as HTMLElement | null)
          : null;
        const boundaryRect = (content ?? host).getBoundingClientRect();
        const gap = boundaryRect.right - columnRect.right;
        setWide(gap >= SESSION_INFO_CARD_WIDTH + 18 + 16);
      } else {
        const content = host.querySelector<HTMLElement>(".desktop-chat-main");
        const width = content?.getBoundingClientRect().width ?? hostRect.width;
        setWide(sessionInfoWideForWidth(width));
      }
    };
    sync();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(sync) : null;
    observer?.observe(host);
    const content = host.querySelector<HTMLElement>(".desktop-chat-main");
    if (content) observer?.observe(content);
    const layout = host.closest(".desktop-layout");
    const mutation =
      layout && typeof MutationObserver !== "undefined"
        ? new MutationObserver(sync)
        : null;
    mutation?.observe(layout!, {
      attributes: true,
      attributeFilter: ["style", "data-sidebar-collapsed"],
    });
    window.addEventListener("resize", sync);
    return () => {
      observer?.disconnect();
      mutation?.disconnect();
      window.removeEventListener("resize", sync);
    };
  }, []);

  // Default: open as a card when wide, closed as a dropdown when narrow.
  // Crossing the breakpoint restores that default; the header icon remains.
  useEffect(() => {
    if (prevWideRef.current === wide) return;
    prevWideRef.current = wide;
    setOpen(wide);
  }, [wide]);

  useEffect(() => {
    // Wide mode is the persistent info card: clicking elsewhere must not fold
    // it away. Only the narrow dropdown dismisses from outside/Escape.
    if (wide || !open) return;
    const onMouseDown = (event: MouseEvent) => {
      // A transcript dialog is opened from the card and lives outside it.
      // Interacting with that dialog must not fold the card away underneath.
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest(".agent-transcript-overlay")
      ) {
        return;
      }
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [wide, open]);

  useEffect(() => {
    if (!envMenuOpen) return;
    const onMouseDown = (event: MouseEvent) => {
      if (!envActionsRef.current?.contains(event.target as Node)) {
        setEnvMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setEnvMenuOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [envMenuOpen]);

  useEffect(() => {
    if (!open) setEnvMenuOpen(false);
  }, [open]);

  const copyWorkdir = async () => {
    if (!workdir) return;
    try {
      await navigator.clipboard.writeText(workdir);
      setCopiedWorkdir(true);
      window.setTimeout(() => setCopiedWorkdir(false), 1600);
    } catch {
      // Clipboard permissions are not guaranteed in every host.
    }
    setEnvMenuOpen(false);
  };

  const workdirParts = workdir ? splitWorkdir(workdir) : null;

  return (
    <aside
      ref={rootRef}
      className={`session-info-panel${
        wide ? " session-info-panel--wide" : " session-info-panel--narrow"
      }${wide || open ? " session-info-panel--open" : ""}`}
      aria-label="会话信息"
      data-testid="session-info-panel"
    >
      <button
        type="button"
        className="session-info-trigger"
        aria-label="会话信息"
        title="会话信息"
        aria-expanded={wide || open}
        aria-controls="session-info-card"
        onClick={() => {
          if (!wide) setOpen((value) => !value);
        }}
        data-testid="session-info-trigger"
      >
        <i
          className="codicon codicon-list-unordered session-info-trigger-icon"
          aria-hidden="true"
        />
      </button>
      {wide || open ? (
        <div
          className={`session-info-card${
            envMenuOpen ? " session-info-card--menu-open" : ""
          }`}
          id="session-info-card"
          data-testid="session-info-card"
        >
          {workdirParts ? (
            <section className="session-info-environment">
              <div className="session-info-heading">
                <span>环境</span>
                {worktree ? (
                  <span
                    className="session-info-worktree-badge"
                    data-testid="session-info-worktree-badge"
                  >
                    worktree
                  </span>
                ) : null}
              </div>
              <div
                className={`session-info-workdir-row${
                  envMenuOpen ? " session-info-workdir-row--menu-open" : ""
                }`}
                title={workdir}
                data-testid="session-info-workdir"
              >
                <i className="codicon codicon-folder" aria-hidden="true" />
                <span className="session-info-workdir-name">
                  {workdirParts.name}
                </span>
                {workdirParts.parent ? (
                  <span className="session-info-workdir-parent">
                    · {workdirParts.parent}
                  </span>
                ) : null}
                <div
                  className="session-info-workdir-actions"
                  ref={envActionsRef}
                >
                  <button
                    type="button"
                    className="session-info-env-more"
                    aria-label="目录操作"
                    title="目录操作"
                    aria-haspopup="menu"
                    aria-expanded={envMenuOpen}
                    onClick={() => setEnvMenuOpen((value) => !value)}
                    data-testid="session-info-env-more"
                  >
                    <i className="codicon codicon-ellipsis" aria-hidden="true" />
                  </button>
                  {envMenuOpen ? (
                    <div
                      className="session-info-env-menu"
                      role="menu"
                      data-testid="session-info-env-menu"
                    >
                      {onRevealWorkdir ? (
                        <button
                          type="button"
                          role="menuitem"
                          className="session-info-env-menu-item"
                          onClick={() => {
                            if (!workdir) return;
                            setEnvMenuOpen(false);
                            onRevealWorkdir(workdir);
                          }}
                          data-testid="session-info-env-reveal"
                        >
                          <i
                            className="codicon codicon-folder-opened"
                            aria-hidden="true"
                          />
                          <span>在 Finder 中显示</span>
                        </button>
                      ) : null}
                      <button
                        type="button"
                        role="menuitem"
                        className="session-info-env-menu-item"
                        onClick={() => void copyWorkdir()}
                        data-testid="session-info-env-copy"
                      >
                        <i className="codicon codicon-copy" aria-hidden="true" />
                        <span>
                          {copiedWorkdir ? "已复制" : "复制文件夹路径"}
                        </span>
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
              {worktree ? (
                <div
                  className="session-info-worktree"
                  data-testid="session-info-worktree"
                >
                  {worktree.branch || worktree.name ? (
                    <span
                      className="session-info-worktree-branch"
                      title={
                        worktree.baseBranch
                          ? `${worktree.branch || worktree.name} · 基于 ${worktree.baseBranch}`
                          : worktree.branch || worktree.name
                      }
                    >
                      <i
                        className="codicon codicon-git-branch"
                        aria-hidden="true"
                      />
                      <span>{worktree.branch || worktree.name}</span>
                    </span>
                  ) : null}
                  {worktree.baseBranch ? (
                    <span
                      className="session-info-worktree-base"
                      title={`基于 ${worktree.baseBranch}`}
                      data-testid="session-info-worktree-base"
                    >
                      <span className="session-info-worktree-base-label">
                        {"基于 "}
                      </span>
                      <span className="session-info-worktree-base-name">
                        {worktree.baseBranch}
                      </span>
                    </span>
                  ) : null}
                  {worktree.repoRoot ? (
                    <span
                      className="session-info-worktree-source"
                      title={worktree.repoRoot}
                    >
                      <span className="session-info-worktree-source-label">
                        {"来自 "}
                      </span>
                      <span
                        className="session-info-worktree-source-path"
                        title={worktree.repoRoot}
                      >
                        <bdi dir="ltr">
                          {displayHomePath(worktree.repoRoot)}
                        </bdi>
                      </span>
                    </span>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}
          <SessionBackgroundTasks
            tasks={backgroundTasks}
            isCollapsed={isBackgroundTasksCollapsed}
            onToggleCollapse={onToggleBackgroundTasks}
            onStopTask={onStopTask}
            onOpenAgentTranscript={onOpenAgentTranscript}
            sessionId={sessionId}
            vscode={vscode}
          />
          <TaskList
            tasks={tasks}
            isCollapsed={isTaskListCollapsed}
            onToggleCollapse={onToggleTaskList}
          />
        </div>
      ) : null}
    </aside>
  );
};
