import React, { useEffect, useRef } from "react";
import { useMuseTheme } from "../../ui/theme";
import { highlightFence, langFromFence } from "../../utils/shikiHighlighter";
import {
  copyTextToClipboard,
  showCopyResultToast,
} from "../../utils/clipboard";

/**
 * Sanitized markdown HTML. Fenced code is colored after paint so the first
 * frame stays the plain block, then tokens replace it.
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

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    let cancelled = false;
    const dark = effective !== "light";
    const codes = [...root.querySelectorAll("pre > code")];
    void (async () => {
      for (const code of codes) {
        const token = code.className.match(/language-([\w#+.-]+)/)?.[1] ?? null;
        const inner = await highlightFence(code.textContent ?? "", langFromFence(token), dark);
        if (cancelled) return;
        if (inner && code.isConnected) code.innerHTML = inner;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [html, effective]);

  // Code blocks get a copy button. Mutating the sanitized HTML result is fine:
  // this component owns the DOM node and the effect re-runs when `html` changes.
  useEffect(() => {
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
