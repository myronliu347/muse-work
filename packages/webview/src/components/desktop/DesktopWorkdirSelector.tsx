import React, { useState, useRef, useEffect, useCallback } from "react";
import { displayHomePath } from "../../utils/filePathDisplay";
import "../../styles/DesktopApp.css";

export interface DesktopWorkdirSelectorProps {
  workdir?: string;
  recentWorkdirs: string[];
  /** Current host; scopes recent workdir lookups. */
  host?: string;
  onSelectWorkdir: () => void;
  /** `host` scopes the recents lookup to a specific host (defaults to the current one). */
  onSelectRecentWorkdir: (path: string, host?: string) => void;
  onRemoveRecentWorkdir: (path: string, host?: string) => void;
  /** Composer sits at the bottom so the menu opens up. Toolbar/editor rows open down. */
  menuPlacement?: "up" | "down";
  /** Ghost: text-like trigger for metadata rows (Cursor editor chrome). */
  variant?: "default" | "ghost";
  testId?: string;
}

function displayDirParts(dir: string): { base: string; parent: string } {
  const display = displayHomePath(dir);
  if (display === "~") return { base: "~", parent: "" };
  const segments = display.split("/").filter(Boolean);
  const base = segments.pop() ?? display;
  if (display.startsWith("~/")) {
    const rest = segments.slice(1);
    return { base, parent: rest.length > 0 ? `~/${rest.join("/")}` : "~" };
  }
  return {
    base,
    parent: `${display.startsWith("/") ? "/" : ""}${segments.join("/")}`,
  };
}

/**
 * Workdir dropdown shown under the message input (desktop host,
 * new-session state only). Relative container holds the trigger + an
 * absolutely positioned menu. The menu expands UPWARD (bottom:100%) because
 * the input sits at the bottom of the viewport. Clicking outside closes it.
 */
export const DesktopWorkdirSelector: React.FC<DesktopWorkdirSelectorProps> = ({
  workdir,
  recentWorkdirs,
  host,
  onSelectWorkdir,
  onSelectRecentWorkdir,
  onRemoveRecentWorkdir,
  menuPlacement = "up",
  variant = "default",
  testId = "desktop-workdir",
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [menuOpen]);

  const dirName = workdir
    ? workdir.split(/[\\/]/).filter(Boolean).pop() || workdir
    : "选择工作目录…";

  const handleBrowse = useCallback(() => {
    setMenuOpen(false);
    onSelectWorkdir();
  }, [onSelectWorkdir]);

  const handleSelectRecent = useCallback(
    (path: string) => {
      setMenuOpen(false);
      onSelectRecentWorkdir(path, host);
    },
    [host, onSelectRecentWorkdir],
  );

  const handleRemoveRecent = useCallback(
    (e: React.MouseEvent, path: string) => {
      e.stopPropagation();
      onRemoveRecentWorkdir(path, host);
    },
    [host, onRemoveRecentWorkdir],
  );

  return (
    <div className="desktop-workdir-container" ref={menuRef}>
      <div
        className={`desktop-workdir-trigger${variant === "ghost" ? " desktop-workdir-trigger--ghost" : ""}`}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={() => setMenuOpen((o) => !o)}
        title={workdir ? displayHomePath(workdir) : "选择工作目录…"}
        data-testid={testId}
        aria-expanded={menuOpen}
        role="button"
      >
        <span className="codicon codicon-folder-opened"></span>
        <span className="desktop-workdir-name">{dirName}</span>
        <span className="codicon codicon-chevron-down desktop-workdir-caret"></span>
      </div>
      {menuOpen && (
        <div
          className={`desktop-workdir-menu${menuPlacement === "down" ? " desktop-workdir-menu--down" : ""}`}
          role="listbox"
          data-testid="desktop-workdir-menu"
        >
          {recentWorkdirs.length > 0 && (
            <div className="desktop-workdir-menu-label">最近打开</div>
          )}
          {recentWorkdirs.map((dir) => {
            const { base, parent } = displayDirParts(dir);
            return (
              <div
                key={dir}
                className="desktop-workdir-menu-item"
                role="option"
                onClick={() => handleSelectRecent(dir)}
                title={displayHomePath(dir)}
                data-testid="desktop-workdir-recent-item"
              >
                <span className="codicon codicon-folder"></span>
                <span className="desktop-workdir-menu-path">
                  <span className="desktop-workdir-menu-name">{base}</span>
                  {parent && (
                    <span className="desktop-workdir-menu-parent">
                      {parent}
                    </span>
                  )}
                </span>
                <button
                  className="desktop-workdir-menu-remove"
                  title="从列表移除"
                  onClick={(e) => handleRemoveRecent(e, dir)}
                  data-testid="desktop-workdir-recent-remove"
                >
                  <span className="codicon codicon-close"></span>
                </button>
              </div>
            );
          })}
          <div className="desktop-workdir-menu-separator" />
          <div
            className="desktop-workdir-menu-item"
            role="option"
            onClick={handleBrowse}
            data-testid="desktop-workdir-browse"
          >
            <span className="codicon codicon-folder-opened"></span>
            <span>浏览…</span>
          </div>
        </div>
      )}
    </div>
  );
};

export default DesktopWorkdirSelector;
