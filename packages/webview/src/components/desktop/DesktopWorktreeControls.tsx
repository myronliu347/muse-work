import React, { useState, useRef, useEffect, useCallback } from "react";
import "../../styles/DesktopApp.css";

export interface DesktopWorktreeControlsProps {
  branches: string[];
  /** Selected base branch. */
  branch: string;
  /** Whether the worktree mode is on. */
  worktreeChecked: boolean;
  onBranchChange: (branch: string) => void;
  onWorktreeChange: (checked: boolean) => void;
  /** Refresh the branch list when the picker is opened. */
  onRefresh?: () => void;
}

/**
 * Where a draft session will run: the current checkout ("本地") or a fresh
 * worktree. The mode lives in a quiet dropdown next to the folder picker; the
 * base-branch picker only appears in worktree mode, where its value actually
 * has an effect. An always-on branch picker next to a worktree checkbox read
 * like "switch branch" even though it only picks the base for a new worktree.
 */
export const DesktopWorktreeControls: React.FC<
  DesktopWorktreeControlsProps
> = ({
  branches,
  branch,
  worktreeChecked,
  onBranchChange,
  onWorktreeChange,
  onRefresh,
}) => {
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const modeButtonRef = useRef<HTMLButtonElement>(null);
  const branchButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!modeMenuOpen && !branchMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setModeMenuOpen(false);
        setBranchMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [modeMenuOpen, branchMenuOpen]);

  // The branch picker is unmounted in local mode. Drop its open state too so
  // re-entering worktree mode never pops the old menu back open.
  useEffect(() => {
    if (!worktreeChecked) setBranchMenuOpen(false);
  }, [worktreeChecked]);

  const handleSelectBranch = useCallback(
    (b: string) => {
      setBranchMenuOpen(false);
      onBranchChange(b);
    },
    [onBranchChange],
  );

  const handleSelectMode = useCallback(
    (next: boolean) => {
      setModeMenuOpen(false);
      setBranchMenuOpen(false);
      if (next !== worktreeChecked) onWorktreeChange(next);
      modeButtonRef.current?.focus();
    },
    [worktreeChecked, onWorktreeChange],
  );

  return (
    <div
      className="desktop-worktree-controls"
      data-testid="desktop-worktree-controls"
      ref={rootRef}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        if (branchMenuOpen) {
          e.stopPropagation();
          setBranchMenuOpen(false);
          branchButtonRef.current?.focus();
        } else if (modeMenuOpen) {
          e.stopPropagation();
          setModeMenuOpen(false);
          modeButtonRef.current?.focus();
        }
      }}
    >
      <div className="desktop-workdir-container">
        <button
          type="button"
          ref={modeButtonRef}
          className="desktop-workdir-trigger desktop-worktree-mode-selector"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={() => {
            if (!modeMenuOpen) onRefresh?.();
            setModeMenuOpen((o) => !o);
            setBranchMenuOpen(false);
          }}
          title="选择在哪里工作"
          data-testid="desktop-worktree-mode-selector"
          aria-haspopup="menu"
          aria-expanded={modeMenuOpen}
        >
          <span>{worktreeChecked ? "新建 worktree" : "本地"}</span>
          <span
            className={`codicon codicon-chevron-${modeMenuOpen ? "up" : "down"} desktop-workdir-caret`}
          ></span>
        </button>
        {modeMenuOpen && (
          <div
            className="desktop-workdir-menu desktop-workdir-menu--down desktop-worktree-mode-menu"
            role="menu"
            aria-label="在哪里工作"
            data-testid="desktop-worktree-mode-menu"
          >
            <button
              type="button"
              role="menuitemradio"
              aria-checked={!worktreeChecked}
              className={`desktop-worktree-mode-item${worktreeChecked ? "" : " is-selected"}`}
              data-testid="desktop-worktree-mode-local"
              onClick={() => handleSelectMode(false)}
            >
              <span
                className="codicon codicon-folder-opened"
                aria-hidden="true"
              ></span>
              <span className="desktop-worktree-mode-copy">
                <span className="desktop-worktree-mode-name">本地</span>
                <span className="desktop-worktree-mode-desc">
                  在当前目录直接修改
                </span>
              </span>
              {!worktreeChecked && (
                <span
                  className="codicon codicon-check desktop-worktree-mode-check"
                  aria-hidden="true"
                ></span>
              )}
            </button>
            <button
              type="button"
              role="menuitemradio"
              aria-checked={worktreeChecked}
              className={`desktop-worktree-mode-item${worktreeChecked ? " is-selected" : ""}`}
              data-testid="desktop-worktree-mode-worktree"
              title="发送时新建 worktree，在独立目录中修改，不影响当前目录"
              onClick={() => handleSelectMode(true)}
            >
              <span
                className="codicon codicon-git-branch"
                aria-hidden="true"
              ></span>
              <span className="desktop-worktree-mode-copy">
                <span className="desktop-worktree-mode-name">
                  新建 worktree
                </span>
                <span className="desktop-worktree-mode-desc">
                  发送时在独立目录中创建
                </span>
              </span>
              {worktreeChecked && (
                <span
                  className="codicon codicon-check desktop-worktree-mode-check"
                  aria-hidden="true"
                ></span>
              )}
            </button>
          </div>
        )}
      </div>

      {worktreeChecked ? (
        <div className="desktop-branch-picker">
          <div className="desktop-workdir-container">
            <button
              type="button"
              ref={branchButtonRef}
              className="desktop-workdir-trigger desktop-branch-trigger"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() =>
                setBranchMenuOpen((open) => {
                  if (!open) onRefresh?.();
                  return !open;
                })
              }
              title={`基准分支：${branch}`}
              data-testid="desktop-branch-selector"
              aria-haspopup="listbox"
              aria-expanded={branchMenuOpen}
            >
              <span className="codicon codicon-git-branch"></span>
              <span className="desktop-workdir-name">{branch}</span>
              <span
                className={`codicon codicon-chevron-${branchMenuOpen ? "up" : "down"} desktop-workdir-caret`}
              ></span>
            </button>
            {branchMenuOpen && (
              <div
                className="desktop-workdir-menu desktop-workdir-menu--down"
                role="listbox"
                data-testid="desktop-branch-menu"
              >
                {branches.map((b) => (
                  <div
                    key={b}
                    className={`desktop-workdir-menu-item${b === branch ? " desktop-branch-active" : ""}`}
                    role="option"
                    aria-selected={b === branch}
                    tabIndex={0}
                    onMouseDown={(e) => {
                      // Prevent the composer contenteditable from stealing the
                      // gesture (blur cancels click) so the pick actually sticks.
                      e.preventDefault();
                      e.stopPropagation();
                      handleSelectBranch(b);
                    }}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter" && e.key !== " ") return;
                      e.preventDefault();
                      handleSelectBranch(b);
                    }}
                    onClick={() => handleSelectBranch(b)}
                    title={b}
                    data-testid="desktop-branch-item"
                  >
                    <span className="codicon codicon-git-branch"></span>
                    <span className="desktop-workdir-menu-path">
                      <span className="desktop-workdir-menu-name">{b}</span>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <span
          className="desktop-current-branch"
          title={`当前分支：${branch}`}
          data-testid="desktop-current-branch"
        >
          <span className="codicon codicon-git-branch"></span>
          <span className="desktop-current-branch-name">{branch}</span>
        </span>
      )}
    </div>
  );
};

export default DesktopWorktreeControls;
