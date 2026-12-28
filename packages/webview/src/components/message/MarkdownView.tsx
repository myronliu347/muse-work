import React, { useLayoutEffect, useRef } from "react";
import { useMuseTheme } from "../../ui/theme";
import {
  highlightFence,
  highlightFenceSync,
  langFromFence,
} from "../../utils/shikiHighlighter";
import {
  copyTextToClipboard,
  showCopyResultToast,
} from "../../utils/clipboard";

/** Highlighted inner HTML for a fenced block: theme + language + source. */
const highlightedFences = new Map<string, string>();
const HIGHLIGHT_CACHE_LIMIT = 200;

function fenceCacheKey(source: string, lang: string, dark: boolean): string {
  return `${dark ? "d" : "l"}\0${lang}\0${source}`;
}

function cacheHighlightedFence(key: string, inner: string): void {
  if (highlightedFences.size >= HIGHLIGHT_CACHE_LIMIT) {
    const oldest = highlightedFences.keys().next().value;
    if (oldest !== undefined) highlightedFences.delete(oldest);
  }
  highlightedFences.set(key, inner);
}

/**
 * Sanitized markdown HTML. Fenced code is colored before paint once Shiki is
 * loaded (and highlighted once it loads on the very first paint), with results
 * cached so streaming re-renders do not flash plain text on every chunk.
 */
export function MarkdownView({
  html,
  className,
  onClick,
  as = "div",
}: {
  html: string;
  className?: string;
  onClick?: (event: React.MouseEvent) => void;
  as?: "div" | "span";
}) {
  const ref = useRef<HTMLElement>(null);
  const { effective } = useMuseTheme();

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    let cancelled = false;
    const dark = effective !== "light";
    const codes = [...root.querySelectorAll("pre > code")];
    for (const code of codes) {
      const token = code.className.match(/language-([\w#+.-]+)/)?.[1] ?? null;
      const lang = langFromFence(token);
      if (!lang) continue;
      const source = code.textContent ?? "";
      const key = fenceCacheKey(source, lang, dark);
      const cached = highlightedFences.get(key);
      if (cached !== undefined) {
        code.innerHTML = cached;
        continue;
      }
      // Highlight before paint whenever Shiki is already loaded: streaming
      // re-renders replace this DOM on every chunk, and highlighting after
      // paint made the block flash between plain and colored on each update.
      const sync = highlightFenceSync(source, lang, dark);
      if (sync !== null) {
        cacheHighlightedFence(key, sync);
        code.innerHTML = sync;
        continue;
      }
      // First render before Shiki finishes loading: color once it resolves.
      // Cache even if this node was replaced by a streaming update.
      void highlightFence(source, lang, dark).then((inner) => {
        if (inner === null) return;
        cacheHighlightedFence(key, inner);
        if (!cancelled && code.isConnected) code.innerHTML = inner;
      });
    }
    return () => {
      cancelled = true;
    };
  }, [html, effective]);

  // Code blocks get a copy button. Mutating the sanitized HTML result is fine:
  // this component owns the DOM node and the effect re-runs when `html` changes.
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const cleanups: Array<() => void> = [];
    for (const pre of [...root.querySelectorAll<HTMLPreElement>("pre")]) {
      const code = pre.querySelector<HTMLElement>(":scope > code");
      if (!code || pre.querySelector(":scope > .code-copy-btn")) continue;
      pre.classList.add("has-code-copy");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "code-copy-btn";
      button.textContent = "复制";
      button.setAttribute("aria-label", "复制代码");
      button.title = "复制代码";
      const onClick = (event: MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        void copyTextToClipboard(code.textContent ?? "").then(
          showCopyResultToast,
        );
      };
      button.addEventListener("click", onClick);
      pre.appendChild(button);
      cleanups.push(() => {
        button.removeEventListener("click", onClick);
        button.remove();
      });
    }
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }, [html]);

  return React.createElement(as, {
    ref,
    className,
    onClick: (event: React.MouseEvent) => {
      onClick?.(event);
      if (event.defaultPrevented) return;
      const href = (event.target as Element | null)
        ?.closest?.("a")
        ?.getAttribute("href");
      // A relative markdown link must never navigate the app window: it
      // resolves against the webview document and would replace the whole SPA
      // with a missing file page (blank screen). http(s) keeps the host
      // behavior (the desktop shell opens it externally). Callers that know
      // where the link goes prevent the default before this fallback runs.
      if (href && !href.startsWith("#") && !/^https?:/i.test(href)) {
        event.preventDefault();
      }
    },
    dangerouslySetInnerHTML: { __html: html },
  });
}
