import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FileIcon } from "./FileIcon";
import {
  displayHomePath,
  filePathCrumbs,
  parentDirPath,
  workspaceDirKey,
} from "../../utils/filePathDisplay";
import { bodyPortal } from "../../utils/bodyPortal";
import type { FileTreeDirEntry } from "../../types";

export type FilePathBarProps = {
  path: string;
  workdir?: string;
  /** Directory listings keyed by workdir-relative (or absolute) path. */
  childrenCache?: Record<string, FileTreeDirEntry[]>;
  /** Fetch listings for dirs that are not in the cache yet. */
  onRequestDirs?: (dirs: string[]) => void;
  /** Open a file picked from a crumb menu. */
  onOpenFile?: (path: string) => void;
};

type CrumbMenu = {
  /** Crumb that opened the menu (so clicking it again closes it). */
  index: number;
  /** Cache key of the tree's root directory (the clicked crumb's parent). */
  dir: string;
  /** Absolute path of the row to highlight (the clicked crumb). */
  highlight?: string;
  left: number;
  top?: number;
  bottom?: number;
  maxHeight: number;
};

type MenuRow =
  | { kind: "entry"; entry: FileTreeDirEntry; depth: number }
  | { kind: "loading"; key: string; depth: number };

const MENU_WIDTH = 320;
const MENU_MAX_HEIGHT = 320;
const MENU_MIN_HEIGHT = 120;
const MENU_GAP = 12;
/** Guard against rendering tens of thousands of rows for a huge directory. */
const MENU_MAX_ROWS = 500;
/** Indentation per tree level. */
const MENU_INDENT = 14;

/**
 * Editor-style breadcrumb for the open file: one crumb per path segment, the
 * file name last and highlighted. Clicking a crumb opens a tree of its parent
 * directory with the crumb's folder expanded down to the open file, so the
 * hierarchy stays visible while navigating.
 */
export const FilePathBar: React.FC<FilePathBarProps> = ({
  path,
  workdir,
  childrenCache,
  onRequestDirs,
  onOpenFile,
}) => {
  const fullCrumbs = useMemo(
    () => filePathCrumbs(path, workdir, undefined, Number.POSITIVE_INFINITY),
    [path, workdir],
  );
  // The old rule collapsed at 64 characters, even when the bar was wide.
  // Measure the real content against the real available width instead.
  const [collapsedForWidth, setCollapsedForWidth] = useState(false);
  const crumbs = collapsedForWidth
    ? filePathCrumbs(path, workdir)
    : fullCrumbs;
  const name = path.split(/[/\\]/).pop() || path;
  const [menu, setMenu] = useState<CrumbMenu | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const barRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const requestedDirsRef = useRef<Set<string>>(new Set());

  const interactive = Boolean(workdir && onRequestDirs && onOpenFile);

  useLayoutEffect(() => {
    const bar = barRef.current;
    const probe = measureRef.current;
    if (!bar || !probe) return;
    const update = () => {
      const fits = probe.scrollWidth <= bar.clientWidth;
      setCollapsedForWidth((prev) => (prev === !fits ? prev : !fits));
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(bar);
    observer.observe(probe);
    return () => observer.disconnect();
  }, [path, workdir]);

  const ensureListing = useCallback(
    (dir: string) => {
      if (childrenCache?.[dir] !== undefined) return;
      if (requestedDirsRef.current.has(dir)) return;
      requestedDirsRef.current.add(dir);
      onRequestDirs?.([dir]);
    },
    [childrenCache, onRequestDirs],
  );

  const openMenu = (
    index: number,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => {
    if (menu?.index === index) {
      setMenu(null);
      return;
    }
    const crumb = crumbs[index];
    if (!crumb?.absPath) return;
    const isFileCrumb = index === crumbs.length - 1;
    // Root the tree at the parent level; the clicked folder expands below it.
    const dir = workspaceDirKey(parentDirPath(crumb.absPath), workdir);
    ensureListing(dir);

    // Expand the clicked folder and every folder between it and the open file,
    // so the tree shows the full hierarchy down to the current file.
    const nextExpanded = new Set<string>();
    if (!isFileCrumb) {
      for (let i = index; i < crumbs.length - 1; i += 1) {
        const ancestor = crumbs[i];
        if (!ancestor.absPath) continue;
        const key = workspaceDirKey(ancestor.absPath, workdir);
        nextExpanded.add(key);
        ensureListing(key);
      }
    }
    setExpanded(nextExpanded);

    const rect = event.currentTarget.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom - MENU_GAP;
    const spaceAbove = rect.top - MENU_GAP;
    const openUp = spaceBelow < 200 && spaceAbove > spaceBelow;
    setMenu({
      index,
      dir,
      highlight: crumb.absPath,
      left: Math.max(
        8,
        Math.min(rect.left, window.innerWidth - MENU_WIDTH - 8),
      ),
      top: openUp ? undefined : rect.bottom + 4,
      bottom: openUp ? window.innerHeight - rect.top + 4 : undefined,
      maxHeight: Math.max(
        MENU_MIN_HEIGHT,
        Math.min(MENU_MAX_HEIGHT, openUp ? spaceAbove : spaceBelow),
      ),
    });
  };

  const toggleDir = (key: string, open: boolean) => {
    if (!open) ensureListing(key);
    setExpanded((prev) => {
      const next = new Set(prev);
      if (open) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const pickFile = (entry: FileTreeDirEntry) => {
    onOpenFile?.(entry.path);
    setMenu(null);
  };

  // A different file (including one opened from the menu) closes the menu.
  useEffect(() => {
    setMenu(null);
    setExpanded(new Set());
    requestedDirsRef.current.clear();
  }, [path]);

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target)) return;
      if (barRef.current?.contains(target)) return;
      setMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(null);
    };
    const close = () => setMenu(null);
    // The menu's own list scrolls; only a scroll outside it invalidates the
    // anchor (capture phase sees scrolls from every scrollable descendant).
    const onScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      setMenu(null);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [menu]);

  const { rows: menuRows, capped } = useMemo(() => {
    const rows: MenuRow[] = [];
    let capped = false;
    if (!menu) return { rows, capped };
    const walk = (dirKey: string, depth: number): void => {
      if (capped) return;
      const entries = childrenCache?.[dirKey];
      if (entries === undefined) {
        rows.push({ kind: "loading", key: dirKey, depth });
        return;
      }
      for (const entry of entries) {
        if (rows.length >= MENU_MAX_ROWS) {
          capped = true;
          return;
        }
        rows.push({ kind: "entry", entry, depth });
        if (!entry.isDirectory) continue;
        const key = workspaceDirKey(entry.path, workdir);
        if (expanded.has(key)) walk(key, depth + 1);
      }
    };
    walk(menu.dir, 0);
    return { rows, capped };
  }, [menu, childrenCache, expanded, workdir]);

  return (
    <div
      ref={barRef}
      className="file-path-bar"
      data-testid="file-path-bar"
      title={displayHomePath(path)}
    >
      {crumbs.map((crumb, i) => {
        const isFile = i === crumbs.length - 1;
        const clickable = interactive && Boolean(crumb.absPath);
        const open = menu?.index === i;
        const content = (
          <>
            {isFile && <FileIcon name={name} className="file-icon" />}
            <span className="file-path-crumb-label" title={crumb.title}>
              {crumb.label}
            </span>
          </>
        );
        const className = `file-path-crumb-btn${isFile ? " file-path-crumb--file" : ""}`;
        return (
          <span
            key={`${crumb.title}:${crumb.label}`}
            className="file-path-crumb"
          >
            {i > 0 && (
              <i
                className="codicon codicon-chevron-right file-path-crumb-sep"
                aria-hidden
              />
            )}
            {clickable ? (
              <button
                type="button"
                className={`${className}${open ? " is-open" : ""}`}
                data-testid={
                  isFile ? "file-path-crumb-file" : "file-path-crumb"
                }
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={(event) => openMenu(i, event)}
              >
                {content}
              </button>
            ) : (
              <span
                className={className}
                data-testid={
                  isFile ? "file-path-crumb-file" : "file-path-crumb"
                }
              >
                {content}
              </span>
            )}
          </span>
        );
      })}
      <div ref={measureRef} className="file-path-measure" aria-hidden="true">
        {fullCrumbs.map((crumb, i) => (
          <span key={`measure:${crumb.title}:${crumb.label}`} className="file-path-crumb">
            {i > 0 && (
              <i
                className="codicon codicon-chevron-right file-path-crumb-sep"
                aria-hidden
              />
            )}
            <span
              className={`file-path-crumb-btn${
                i === fullCrumbs.length - 1 ? " file-path-crumb--file" : ""
              }`}
            >
              {i === fullCrumbs.length - 1 && (
                <FileIcon name={name} className="file-icon" />
              )}
              <span className="file-path-crumb-label">{crumb.label}</span>
            </span>
          </span>
        ))}
      </div>
      {menu &&
        bodyPortal(
          <div
            ref={menuRef}
            className="file-path-menu"
            style={{
              left: menu.left,
              top: menu.top,
              bottom: menu.bottom,
              width: MENU_WIDTH,
              maxHeight: menu.maxHeight,
            }}
            role="menu"
            data-testid="file-path-menu"
          >
            {menuRows.length === 0 ? (
              <div className="file-path-menu-empty">空目录</div>
            ) : (
              menuRows.map((row) => {
                if (row.kind === "loading") {
                  return (
                    <div
                      key={`loading:${row.key}`}
                      className="file-path-menu-empty"
                      style={{
                        paddingLeft: 6 + row.depth * MENU_INDENT,
                      }}
                    >
                      加载中…
                    </div>
                  );
                }
                const entry = row.entry;
                const key = workspaceDirKey(entry.path, workdir);
                const open = entry.isDirectory && expanded.has(key);
                return (
                  <button
                    key={entry.path}
                    type="button"
                    role="menuitem"
                    aria-expanded={entry.isDirectory ? open : undefined}
                    className={`file-path-menu-row${
                      menu.highlight === entry.path.replace(/\\/g, "/")
                        ? " is-current"
                        : ""
                    }`}
                    style={{ paddingLeft: 6 + row.depth * MENU_INDENT }}
                    data-testid="file-path-menu-item"
                    onClick={() =>
                      entry.isDirectory
                        ? toggleDir(key, open)
                        : pickFile(entry)
                    }
                  >
                    {entry.isDirectory ? (
                      <i
                        className={`codicon ${
                          open
                            ? "codicon-chevron-down"
                            : "codicon-chevron-right"
                        } file-path-menu-chevron`}
                        aria-hidden
                      />
                    ) : (
                      <span
                        className="file-path-menu-chevron-slot"
                        aria-hidden
                      />
                    )}
                    <FileIcon
                      name={entry.name}
                      isDirectory={entry.isDirectory}
                      className="file-path-menu-icon"
                    />
                    <span className="file-path-menu-name">{entry.name}</span>
                  </button>
                );
              })
            )}
            {capped && (
              <div className="file-path-menu-empty">
                仅显示前 {MENU_MAX_ROWS} 行
              </div>
            )}
          </div>,
        )}
    </div>
  );
};

export default FilePathBar;
