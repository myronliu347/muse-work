/** @vitest-environment jsdom */
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { MarkdownView } from "../../src/components/message/MarkdownView";
import { highlightFence, langFromFence } from "../../src/utils/shikiHighlighter";

afterEach(cleanup);

function fenceHtml(code: string): string {
  return `<pre><code class="language-ts">${code}</code></pre>`;
}

describe("MarkdownView fenced code", () => {
  it("paints highlighted code synchronously on streaming updates", async () => {
    // Warm the shared highlighter so the synchronous path is available.
    await highlightFence("const a = 1;", langFromFence("ts"), true);

    const { container, rerender } = render(
      <MarkdownView html={fenceHtml("const a")} />,
    );
    const code = () => container.querySelector("pre > code")!;

    expect(code().innerHTML).toContain('style="color:');

    // Each chunk replaces the sanitized HTML; no plain-text frame should be
    // painted between the update and its highlighted spans.
    for (const source of [
      "const a = 1;",
      "const a = 1;\nconst b = 2;",
      "const a = 1;\nconst b = 2;\nconst c = 3;",
    ]) {
      rerender(<MarkdownView html={fenceHtml(source)} />);
      expect(code().innerHTML).toContain('style="color:');
      expect(code().textContent).toBe(source);
    }
  });
});
