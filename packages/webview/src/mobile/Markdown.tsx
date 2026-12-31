import React, { useMemo } from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";

export function Markdown({ text }: { text: string }) {
  const html = useMemo(() => {
    const raw = marked.parse(text, { gfm: true, breaks: true });
    return DOMPurify.sanitize(typeof raw === "string" ? raw : "", {
      FORBID_TAGS: [
        "style",
        "form",
        "input",
        "button",
        "iframe",
        "object",
        "embed",
      ],
      FORBID_ATTR: ["style"],
    });
  }, [text]);

  function handleClick(event: React.MouseEvent<HTMLDivElement>) {
    const anchor = (event.target as Element | null)?.closest?.("a");
    if (!anchor) return;
    const href = anchor.getAttribute("href") ?? "";
    event.preventDefault();
    if (/^https?:\/\//i.test(href)) {
      window.open(href, "_blank", "noopener,noreferrer");
    }
  }

  return (
    <div
      className="md"
      onClick={handleClick}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
