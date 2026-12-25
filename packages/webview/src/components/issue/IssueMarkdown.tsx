import DOMPurify from "dompurify";
import { marked } from "marked";
import { MarkdownView } from "../message/MarkdownView";

/** The small markdown subset used by Issue descriptions, questions and notes. */
export function issueMarkdown(text: string): string {
  const html = marked.parse(text, { gfm: true, breaks: true });
  return DOMPurify.sanitize(typeof html === "string" ? html : "", {
    ALLOWED_TAGS: [
      "p",
      "br",
      "strong",
      "b",
      "em",
      "i",
      "code",
      "pre",
      "ul",
      "ol",
      "li",
      "a",
      "h1",
      "h2",
      "h3",
      "h4",
      "blockquote",
      "hr",
      "table",
      "thead",
      "tbody",
      "tr",
      "th",
      "td",
      "del",
    ],
    ALLOWED_ATTR: ["href", "class"],
  });
}

export function IssueMarkdown({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  return (
    <MarkdownView
      className={className ? `issue-md ${className}` : "issue-md"}
      html={issueMarkdown(text)}
    />
  );
}
