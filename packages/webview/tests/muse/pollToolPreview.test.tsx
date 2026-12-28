/** @vitest-environment jsdom */
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToolActivity } from "../../src/components/message/messageBlocks";
import type { ToolBlock, VsCodeApi } from "../../src/types";

afterEach(cleanup);

function pollBlock(overrides: Partial<ToolBlock> = {}): ToolBlock {
  return {
    id: "t1",
    type: "tool",
    name: "Poll",
    parameters: JSON.stringify({ id: "repl-3" }),
    stage: "end",
    success: true,
    result: "line one\nline two",
    shortResult: "repl-3 done",
    ...overrides,
  } as ToolBlock;
}

function renderPoll(toolBlock: ToolBlock) {
  render(
    <>
      {renderToolActivity({
        toolBlock,
        index: 0,
        vscode: {} as VsCodeApi,
        onOpenFile: () => {},
      })}
    </>,
  );
}

describe("Poll tool rendering", () => {
  it("shows the dispatched id and the full script output, not just the receipt", () => {
    renderPoll(pollBlock());
    expect(screen.getByTestId("tool-name").textContent).toBe(
      "查看脚本结果 repl-3",
    );
    fireEvent.click(screen.getByTestId("tool-detail-toggle"));
    const output = screen.getByTestId("poll-output").textContent ?? "";
    expect(output).toContain("line one");
    expect(output).toContain("line two");
    expect(output).not.toContain("repl-3 done");
  });

  it("shows the still-running status text", () => {
    renderPoll(
      pollBlock({
        result: "Script repl-3 is still running.",
        shortResult: "repl-3 running",
      }),
    );
    fireEvent.click(screen.getByTestId("tool-detail-toggle"));
    expect(screen.getByTestId("poll-output").textContent).toContain(
      "still running",
    );
  });

  it("shows a failed poll's output and error", () => {
    renderPoll(
      pollBlock({
        success: false,
        result: "partial output",
        error: "script failed",
      }),
    );
    fireEvent.click(screen.getByTestId("tool-detail-toggle"));
    expect(screen.getByTestId("poll-output").textContent).toContain(
      "partial output",
    );
    expect(screen.getByTestId("poll-error").textContent).toBe("script failed");
  });
});
