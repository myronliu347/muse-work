import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { marked } from "marked";
import DOMPurify from "dompurify";
import type { FileViewState } from "../../types";
import { useMuseTheme } from "../../ui/theme";
import {
  displayFilePath,
  displayHomeInText,
  decodeFileHref,
} from "../../utils/filePathDisplay";
import { highlightCode } from "../../utils/shikiHighlighter";
import {
  findMatches,
  wrapLineMatches,
  type LineMatch,
} from "../../utils/fileSearch";
import { MarkdownView } from "../message/MarkdownView";
import { MermaidRenderer } from "../message/MermaidRenderer";
import { bodyPortal } from "../../utils/bodyPortal";
import {
  encodeFileSelectionClipboard,
  FILE_SELECTION_CLIPBOARD_MIME,
  lineRangeFromFilePreviewSelection,
} from "../../utils/filePanelDnD";

const HIGHLIGHT_LINE_HEIGHT = 20;

export type FileSelectionChatTarget = {
  filePath: string;
  fileName: string;
  startLine: number;
  endLine: number;
};

type SelectionOffer = FileSelectionChatTarget & {
  top: number;
  left: number;
};

const ADD_SELECTION_MOD =
  typeof navigator !== "undefined" &&
  /mac|iphone|ipad|ipod/i.test(navigator.platform);
const ADD_BUTTON_HEIGHT = 28;
const ADD_BUTTON_GAP = 6;

/** 按钮贴在选区第一行上方，左缘对齐代码，不跟整段选区的外框走。 */
function placeSelectionButton(
  line: HTMLElement,
  pane: HTMLElement,
): { top: number; left: number } {
  const lineRect = line.getBoundingClientRect();
  const code = line.querySelector(".file-pane-line-code");
  const codeRect =
    code instanceof HTMLElement ? code.getBoundingClientRect() : lineRect;
  const paneRect = pane.getBoundingClientRect();
  let top = lineRect.top - ADD_BUTTON_HEIGHT - ADD_BUTTON_GAP;
  const minTop = paneRect.top + 4;
  if (top < minTop) top = minTop;
  const left = Math.min(
    Math.max(codeRect.left, paneRect.left + 8),
    Math.max(paneRect.left + 8, paneRect.right - 8),
  );
  return { top, left };
}

function isAddSelectionShortcut(event: KeyboardEvent): boolean {
  if (event.altKey || event.shiftKey || event.isComposing) return false;
  if (event.key.toLowerCase() !== "l") return false;
  if (ADD_SELECTION_MOD) return event.metaKey && !event.ctrlKey;
  return event.ctrlKey && !event.metaKey;
}

const isMarkdownPath = (path: string) =>
  /\.(md|markdown|mdown|mkd)$/i.test(path);

const sanitizeFileMarkdown = (html: string): string => {
  const clean = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: [
      "p",
      "br",
      "strong",
      "b",
      "em",
      "i",
      "code",
      "pre",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "ul",
      "ol",
      "li",
      "a",
      "blockquote",
      "hr",
      "img",
      "span",
      "svg",
      "g",
      "path",
      "rect",
      "circle",
      "ellipse",
      "line",
      "polyline",
      "polygon",
      "text",
      "tspan",
      "defs",
      "title",
      "desc",
      "use",
      "symbol",
      "marker",
      "linearGradient",
      "radialGradient",
      "stop",
      "clipPath",
      "image",
      "table",
      "thead",
      "tbody",
      "tr",
      "th",
      "td",
      "del",
      "input",
    ],
    ALLOWED_ATTR: [
      "href",
      "title",
      "align",
      "type",
      "checked",
      "disabled",
      "class",
      "src",
      "alt",
      "viewBox",
      "xmlns",
      "width",
      "height",
      "fill",
      "stroke",
      "stroke-width",
      "stroke-linecap",
      "stroke-linejoin",
      "d",
      "cx",
      "cy",
      "r",
      "rx",
      "ry",
      "x",
      "y",
      "x1",
      "y1",
      "x2",
      "y2",
      "points",
      "transform",
      "opacity",
      "fill-opacity",
      "stroke-opacity",
      "font-size",
      "font-family",
      "text-anchor",
      "preserveAspectRatio",
      "id",
      "offset",
      "stop-color",
      "marker-end",
      "marker-start",
      "href",
    ],
    ALLOW_DATA_ATTR: false,
  });
  return typeof clean === "string" ? clean : "";
};

type FrontMatterEntry = { key: string; value: string };

const FRONT_MATTER = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** Split a leading YAML front matter block off a markdown note. Treat it as
 * front matter only when there is at least one `key: value` line, so a pair
 * of horizontal rules in ordinary prose stays markdown. */
function splitFrontMatter(content: string): {
  entries: FrontMatterEntry[];
  body: string;
} | null {
  const match = FRONT_MATTER.exec(content);
  if (!match) return null;
  const entries: FrontMatterEntry[] = [];
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    let value = line.slice(colon + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    if (key) entries.push({ key, value });
  }
  if (entries.length === 0) return null;
  return { entries, body: content.slice(match[0].length) };
}

function escapeFrontMatter(text: string): string {
  return text.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function renderFrontMatter(entries: FrontMatterEntry[]): string {
  const rows = entries
    .map(
      (entry) =>
        `<tr><th>${escapeFrontMatter(entry.key)}</th><td>${escapeFrontMatter(entry.value)}</td></tr>`,
    )
    .join("");
  return `<table class="file-frontmatter"><tbody>${rows}</tbody></table>`;
}

const renderFileMarkdown = (content: string): string => {
  const frontMatter = splitFrontMatter(content);
  const source = frontMatter?.body ?? content;
  const raw = marked.parse(source, { gfm: true, breaks: true });
  const html = sanitizeFileMarkdown(typeof raw === "string" ? raw : source);
  return frontMatter ? renderFrontMatter(frontMatter.entries) + html : html;
};

type MarkdownPart =
  | { type: "html"; content: string }
  | { type: "mermaid"; content: string; id: string };

/** Pull fenced mermaid blocks out so the preview can draw them. */
const splitMermaid = (content: string): MarkdownPart[] => {
  const re = /```[ \t]*mermaid[ \t]*\r?\n([\s\S]*?)\r?\n```/g;
  const parts: MarkdownPart[] = [];
  let last = 0;
  let index = 0;
  for (const match of content.matchAll(re)) {
    const at = match.index ?? 0;
    const before = content.slice(last, at);
    if (before.trim()) parts.push({ type: "html", content: before });
    const body = (match[1] ?? "").trim();
    if (body) {
      parts.push({ type: "mermaid", content: body, id: `file-mermaid-${index++}` });
    }
    last = at + match[0].length;
  }
  const after = content.slice(last);
  if (after.trim()) parts.push({ type: "html", content: after });
  if (parts.length === 0 && content.trim()) parts.push({ type: "html", content });
  return parts;
};

/**
 * Resolve a markdown-relative href against the file's own directory.
 * Absolute paths pass through unchanged.
 */
const resolveFileHref = (filePath: string, href: string): string => {
  if (/^[\\/]|^[a-zA-Z]:/.test(href)) return href;
  const parts = filePath.replace(/\\/g, "/").split("/");
  parts.pop();
  for (const seg of href.replace(/\\/g, "/").split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
};

export type FilePreviewProps = {
  fileView: FileViewState;
  workdir?: string;
  onRevealInFinder?: (path: string) => void;
  markdownMode?: "preview" | "source";
  onOpenFile?: (path: string) => void;
  onOpenExternal?: (url: string) => void;
  /** Whether the find-in-file bar is open (owned by the parent pane). */
  searchOpen?: boolean;
  onCloseSearch?: () => void;
  /** Preserved scroll offset for this file, restored when the tab re-activates. */
  savedScrollTop?: number;
  /** Reports scroll changes so the parent can persist per-file positions. */
  onScrollChange?: (scrollTop: number) => void;
  /** Insert the current line range into the composer that is in use. */
  onAddSelectionToChat?: (selection: FileSelectionChatTarget) => void;
};

export const FilePreview: React.FC<FilePreviewProps> = ({
  fileView,
  workdir,
  onRevealInFinder,
  markdownMode = "preview",
  onOpenFile,
  onOpenExternal,
  searchOpen = false,
  onCloseSearch,
  savedScrollTop,
  onScrollChange,
  onAddSelectionToChat,
}) => {
  const { effective } = useMuseTheme();
  const dark = effective === "dark";
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const offerRef = useRef<SelectionOffer | null>(null);
  const hiddenOfferKeyRef = useRef<string | null>(null);
  const draggingRef = useRef(false);
  const [offer, setOffer] = useState<SelectionOffer | null>(null);
  offerRef.current = offer;
  const [lines, setLines] = useState<string[] | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [currentMatch, setCurrentMatch] = useState(0);
  const relativePath = useMemo(
    () => displayFilePath(fileView.path, workdir),
    [fileView.path, workdir],
  );
  const markdown = fileView.content ? isMarkdownPath(fileView.path) : false;
  const showSource = markdown && markdownMode === "source";
  const showCode =
    !!fileView.content &&
    !fileView.error &&
    !fileView.unsupported &&
    (!markdown || showSource);

  // Plain text lines, aligned with the shiki-highlighted `lines` fragments.
  const plainLines = useMemo(
    () => (fileView.content ?? "").replace(/\n$/, "").split("\n"),
    [fileView.content],
  );
  const matches = useMemo(
    () => findMatches(plainLines, searchQuery.trim()),
    [plainLines, searchQuery],
  );
  const matchesByLine = useMemo(() => {
    const map = new Map<number, LineMatch[]>();
    for (const m of matches) {
      const arr = map.get(m.lineIndex) ?? [];
      arr.push({ start: m.startCol, end: m.endCol });
      map.set(m.lineIndex, arr);
    }
    return map;
  }, [matches]);

  // Reset the search when the file changes.
  useEffect(() => {
    setSearchQuery("");
    setCurrentMatch(0);
  }, [fileView.path]);

  useEffect(() => {
    setCurrentMatch(0);
  }, [searchQuery]);

  // Closing the bar clears the query so stale highlights disappear.
  useEffect(() => {
    if (!searchOpen) setSearchQuery("");
  }, [searchOpen]);

  // Report scroll so the pane can keep per-tab positions. Re-attach when the
  // rendered branch changes which container carries the scroll ref.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !onScrollChange) return;
    const onScroll = () => onScrollChange(el.scrollTop);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [
    onScrollChange,
    fileView.path,
    fileView.error,
    fileView.unsupported,
    fileView.imageBase64,
    showCode,
    markdown,
  ]);

  // Per-tab scroll memory: when this tab re-activates, restore its saved
  // offset once the new file's content actually renders (highlighted lines
  // land asynchronously; the rAF loop waits for them). An explicit startLine
  // jump always wins over the saved position.
  const lastRestoredPathRef = useRef<string | null>(null);
  useEffect(() => {
    if (lastRestoredPathRef.current === fileView.path) return;
    if (fileView.startLine !== undefined) return;
    const saved = savedScrollTop;
    if (saved === undefined || saved <= 0) return;
    const el = scrollRef.current;
    if (!el) return;
    let raf = 0;
    const tick = () => {
      if (!el.isConnected) return;
      const ready = markdown
        ? !!el.querySelector(".file-pane-markdown")
        : el.querySelectorAll(".file-pane-line").length > 0;
      if (!ready) {
        raf = requestAnimationFrame(tick);
        return;
      }
      lastRestoredPathRef.current = fileView.path;
      const max = el.scrollHeight - el.clientHeight;
      if (max > 0) el.scrollTop = Math.min(saved, max);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [fileView.path, fileView.startLine, savedScrollTop, markdown]);

  useEffect(() => {
    if (searchOpen && searchInputRef.current) {
      searchInputRef.current.focus();
      searchInputRef.current.select();
    }
  }, [searchOpen]);

  const total = matches.length;
  const activeIndex =
    total === 0 ? -1 : Math.min(currentMatch, total - 1);

  // Keep the current match visible when navigating.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || activeIndex < 0 || !lines) return;
    const lineIndex = matches[activeIndex].lineIndex;
    el.scrollTop = Math.max(
      0,
      lineIndex * HIGHLIGHT_LINE_HEIGHT - HIGHLIGHT_LINE_HEIGHT * 1.5,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIndex, fileView.path]);

  useEffect(() => {
    if (!showCode || !fileView.content) {
      setLines(null);
      return;
    }
    let cancelled = false;
    void highlightCode(fileView.content, fileView.path, dark).then((next) => {
      if (!cancelled) setLines(next);
    });
    return () => {
      cancelled = true;
    };
  }, [showCode, fileView.content, fileView.path, dark]);

  useEffect(() => {
    const start = fileView.startLine;
    const el = scrollRef.current;
    if (!start || !el || !lines) return;
    el.scrollTop = Math.max(
      0,
      (start - 1) * HIGHLIGHT_LINE_HEIGHT - HIGHLIGHT_LINE_HEIGHT * 1.5,
    );
  }, [fileView.path, fileView.startLine, lines]);

  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !showCode) return;
    const onCopy = (e: ClipboardEvent) => {
      const codeRoot = root.querySelector(".file-pane-code");
      if (!(codeRoot instanceof HTMLElement)) return;
      const range = lineRangeFromFilePreviewSelection(codeRoot);
      if (!range) return;
      e.clipboardData?.setData("text/plain", range.text);
      if (range.startLine === range.endLine) {
        // Single-line copy: plain text only, no selection tag payload.
        e.preventDefault();
        return;
      }
      const fileName =
        fileView.path.replace(/\\/g, "/").split("/").pop() || fileView.path;
      const payload = {
        filePath: fileView.path,
        fileName,
        startLine: range.startLine,
        endLine: range.endLine,
        text: range.text,
      };
      e.clipboardData?.setData(
        FILE_SELECTION_CLIPBOARD_MIME,
        encodeFileSelectionClipboard(payload),
      );
      e.preventDefault();
    };
    root.addEventListener("copy", onCopy);
    return () => root.removeEventListener("copy", onCopy);
  }, [showCode, fileView.path]);

  const syncSelectionOffer = useCallback(() => {
    if (!onAddSelectionToChat || !showCode) {
      setOffer(null);
      return;
    }
    const root = scrollRef.current?.querySelector(".file-pane-code");
    if (!(root instanceof HTMLElement)) {
      setOffer(null);
      return;
    }
    const range = lineRangeFromFilePreviewSelection(root);
    if (!range) {
      hiddenOfferKeyRef.current = null;
      if (offerRef.current) setOffer(null);
      return;
    }
    const key = `${fileView.path}:${range.startLine}-${range.endLine}`;
    if (hiddenOfferKeyRef.current === key) {
      if (offerRef.current) setOffer(null);
      return;
    }
    const pane = scrollRef.current;
    let anchor: HTMLElement | null = null;
    const selected = window.getSelection();
    const domRange =
      selected && selected.rangeCount > 0 ? selected.getRangeAt(0) : null;
    if (domRange && pane) {
      for (const node of root.querySelectorAll(".file-pane-line")) {
        if (!(node instanceof HTMLElement)) continue;
        try {
          if (domRange.intersectsNode(node)) {
            anchor = node;
            break;
          }
        } catch {
          /* detached */
        }
      }
    }
    if (!anchor || !pane) {
      if (offerRef.current) setOffer(null);
      return;
    }
    const place = placeSelectionButton(anchor, pane);
    const fileName =
      fileView.path.replace(/\\/g, "/").split("/").pop() || fileView.path;
    const next: SelectionOffer = {
      filePath: fileView.path,
      fileName,
      startLine: range.startLine,
      endLine: range.endLine,
      top: place.top,
      left: place.left,
    };
    const prev = offerRef.current;
    if (
      prev &&
      prev.filePath === next.filePath &&
      prev.startLine === next.startLine &&
      prev.endLine === next.endLine &&
      prev.top === next.top &&
      prev.left === next.left
    ) {
      return;
    }
    setOffer(next);
  }, [fileView.path, onAddSelectionToChat, showCode]);

  useEffect(() => {
    if (!onAddSelectionToChat || !showCode) return;
    const onMouseDown = (event: MouseEvent) => {
      draggingRef.current = true;
      const code = scrollRef.current?.querySelector(".file-pane-code");
      if (
        code instanceof HTMLElement &&
        event.target instanceof Node &&
        code.contains(event.target)
      ) {
        setOffer(null);
      }
    };
    const onMouseUp = () => {
      draggingRef.current = false;
      syncSelectionOffer();
    };
    const onSelect = () => {
      if (draggingRef.current) return;
      syncSelectionOffer();
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("mouseup", onMouseUp);
    document.addEventListener("selectionchange", onSelect);
    const scroller = scrollRef.current;
    scroller?.addEventListener("scroll", onSelect);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("mouseup", onMouseUp);
      document.removeEventListener("selectionchange", onSelect);
      scroller?.removeEventListener("scroll", onSelect);
    };
  }, [onAddSelectionToChat, showCode, syncSelectionOffer]);

  const addSelectionToChat = useCallback(() => {
    const current = offerRef.current;
    if (!current || !onAddSelectionToChat) return;
    hiddenOfferKeyRef.current = `${current.filePath}:${current.startLine}-${current.endLine}`;
    onAddSelectionToChat({
      filePath: current.filePath,
      fileName: current.fileName,
      startLine: current.startLine,
      endLine: current.endLine,
    });
    setOffer(null);
  }, [onAddSelectionToChat]);

  useEffect(() => {
    if (!offer) return;
    const onKey = (event: KeyboardEvent) => {
      if (!isAddSelectionShortcut(event)) return;
      event.preventDefault();
      addSelectionToChat();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [offer, addSelectionToChat]);

  if (fileView.error) {
    return (
      <div className="file-pane-status" ref={scrollRef}>
        <i className="codicon codicon-error file-pane-status-icon" />
        <span>{displayHomeInText(fileView.error)}</span>
      </div>
    );
  }

  if (fileView.unsupported) {
    const label =
      fileView.unsupported === "too-large"
        ? "文件超过 2MB，暂不支持在面板中预览"
        : "二进制文件暂不支持在面板中预览";
    return (
      <div className="file-pane-unsupported" data-testid="file-unsupported">
        <i className="codicon codicon-file-binary" style={{ fontSize: 28 }} />
        <span>{label}</span>
        {fileView.host === "local" && onRevealInFinder && (
          <button
            className="preview-pane-button"
            data-testid="file-reveal-finder"
            type="button"
            onClick={() => onRevealInFinder(fileView.path)}
          >
            在 Finder 中显示
          </button>
        )}
      </div>
    );
  }

  if (fileView.imageBase64) {
    return (
      <div className="file-pane-preview-body" ref={scrollRef}>
        <img
          className="file-pane-image"
          src={fileView.imageBase64}
          alt={relativePath || fileView.path}
        />
      </div>
    );
  }

  if (fileView.content === undefined) {
    return (
      <div className="desktop-panel-placeholder">
        <i className="codicon codicon-loading codicon-modifier-spin" />
        <span>正在读取文件…</span>
      </div>
    );
  }

  // Relative markdown links open the target file in the panel (resolved
  // against the workdir); external URLs go to the system browser. `#` anchors
  // keep their default in-page jump.
  const handleMarkdownClick = (e: React.MouseEvent) => {
    const anchor = (e.target as Element | null)?.closest?.("a");
    const href = anchor?.getAttribute("href");
    if (!href || href.startsWith("#")) return;
    e.preventDefault();
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//")) {
      onOpenExternal?.(href);
      return;
    }
    const raw = decodeFileHref(href.split("#")[0]);
    if (raw) onOpenFile?.(resolveFileHref(fileView.path, raw));
  };

  const stepMatch = (delta: 1 | -1) => {
    if (total === 0) return;
    setCurrentMatch((prev) => (prev + delta + total) % total);
  };

  return (
    <div className="file-pane-preview">
      {searchOpen && showCode && onCloseSearch && (
        <div className="file-pane-search" data-testid="file-search-bar">
          <input
            ref={searchInputRef}
            type="text"
            className="file-pane-search-input"
            data-testid="file-search-input"
            placeholder="在文件中查找"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                stepMatch(e.shiftKey ? -1 : 1);
              } else if (e.key === "Escape") {
                e.preventDefault();
                onCloseSearch();
              }
            }}
          />
          <span
            className="file-pane-search-count"
            data-testid="file-search-count"
          >
            {total === 0 ? "0/0" : `${activeIndex + 1}/${total}`}
          </span>
          <div className="file-pane-search-actions">
            <button
              type="button"
              className="file-pane-search-btn"
              data-testid="file-search-prev"
              title="上一处 (Shift+Enter)"
              aria-label="上一处"
              disabled={total === 0}
              onClick={() => stepMatch(-1)}
            >
              <i className="codicon codicon-chevron-up" aria-hidden />
            </button>
            <button
              type="button"
              className="file-pane-search-btn"
              data-testid="file-search-next"
              title="下一处 (Enter)"
              aria-label="下一处"
              disabled={total === 0}
              onClick={() => stepMatch(1)}
            >
              <i className="codicon codicon-chevron-down" aria-hidden />
            </button>
            <button
              type="button"
              className="file-pane-search-btn"
              data-testid="file-search-close"
              title="关闭 (Esc)"
              aria-label="关闭"
              onClick={onCloseSearch}
            >
              <i className="codicon codicon-close" aria-hidden />
            </button>
          </div>
        </div>
      )}
      <div className="file-pane-preview-body" ref={scrollRef}>
      {markdown && markdownMode === "preview" && (
        <div
          className="message-content markdown-content file-pane-markdown"
          onClick={handleMarkdownClick}
        >
          {splitMermaid(fileView.content).map((part, index) =>
            part.type === "mermaid" ? (
              <MermaidRenderer key={part.id} content={part.content} />
            ) : (
              <MarkdownView
                key={`html-${index}`}
                html={renderFileMarkdown(part.content)}
              />
            ),
          )}
        </div>
      )}
      {showCode && lines && (
        <div className="file-pane-code">
          {fileView.truncated && fileView.totalLines !== undefined && (
            <div className="file-pane-truncated-hint">
              文件共 {fileView.totalLines} 行，仅显示前 {lines.length} 行
            </div>
          )}
          {lines.map((line, i) => {
            const lineNo = i + 1;
            const rangeEnd = fileView.endLine ?? fileView.startLine;
            const active =
              fileView.startLine !== undefined &&
              rangeEnd !== undefined &&
              lineNo >= fileView.startLine &&
              lineNo <= rangeEnd;
            const activeMatch =
              activeIndex >= 0 &&
              matches[activeIndex].lineIndex === i
                ? {
                    start: matches[activeIndex].startCol,
                    end: matches[activeIndex].endCol,
                  }
                : undefined;
            const html = wrapLineMatches(
              line,
              plainLines[i] ?? "",
              matchesByLine.get(i) ?? [],
              activeMatch,
            );
            return (
              <div
                key={i}
                className={`file-pane-line${active ? " file-pane-line--active" : ""}`}
              >
                <span className="file-pane-line-no">{lineNo}</span>
                <span
                  className="file-pane-line-code"
                  dangerouslySetInnerHTML={{ __html: html || "&nbsp;" }}
                />
              </div>
            );
          })}
          {fileView.truncated && fileView.totalLines === undefined && (
            <div className="file-pane-truncated-hint">
              文件较大，内容已截断
            </div>
          )}
        </div>
      )}
      {showCode && !lines && (
        <div className="desktop-panel-placeholder">
          <i className="codicon codicon-loading codicon-modifier-spin" />
          <span>正在高亮…</span>
        </div>
      )}
      </div>
      {offer && onAddSelectionToChat
        ? bodyPortal(
            <button
              type="button"
              className="file-selection-add"
              data-testid="file-selection-add"
              style={{ top: offer.top, left: offer.left }}
              onMouseDown={(event) => event.preventDefault()}
              onClick={addSelectionToChat}
            >
              添加到聊天
              <kbd>{ADD_SELECTION_MOD ? "⌘L" : "Ctrl+L"}</kbd>
            </button>,
          )
        : null}
    </div>
  );
};

export default FilePreview;
