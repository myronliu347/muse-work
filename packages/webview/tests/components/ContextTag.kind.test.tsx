/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { ContextTag, type ContextTagKind } from "../../src/components/shared/ContextTag";

afterEach(cleanup);

const KINDS: Array<[ContextTagKind, string]> = [
  ["file", "codicon-file"],
  ["folder", "codicon-folder"],
  ["image", "codicon-file-media"],
  ["selection", "codicon-file-code"],
];

describe("ContextTag kind icons", () => {
  it.each(KINDS)("renders a %s chip with its type icon", (kind, icon) => {
    const { container } = render(
      <ContextTag name="demo" path="demo" kind={kind} />,
    );
    const tag = container.querySelector(".context-tag")!;
    expect(tag).toHaveAttribute("data-kind", kind);
    expect(tag.querySelector(".context-tag-icon")).toHaveClass(
      "codicon",
      icon,
    );
    expect(tag.querySelector(".tag-at")).toBeNull();
  });

  it("uses the issue type glyph for issue chips", () => {
    const { container, rerender } = render(
      <ContextTag name="分析 wave-sandbox 项目结构" path="i1" kind="issue" issueType="analysis" />,
    );
    expect(container.querySelector(".issue-type-icon")).toHaveAttribute(
      "data-testid",
      "issue-type-analysis",
    );
    expect(container.querySelector(".context-tag-icon .issue-type-icon")).toBeTruthy();
    rerender(
      <ContextTag name="未分类" path="i2" kind="issue" />,
    );
    expect(container.querySelector(".issue-type-icon")).toHaveAttribute(
      "data-testid",
      "issue-type-work",
    );
  });

  it("keeps the plain @ glyph when no kind is passed (transcript chips)", () => {
    const { container } = render(
      <ContextTag name="README.md" path="README.md" />,
    );
    const tag = container.querySelector(".context-tag")!;
    expect(tag.querySelector(".tag-at")).toHaveTextContent("@");
    expect(tag.querySelector(".context-tag-icon")).toBeNull();
  });
});
