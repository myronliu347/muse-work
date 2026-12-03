/** @vitest-environment jsdom */
import React from "react";
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { ReplToolPreview } from "../../src/components/message/ReplToolPreview";
import type { ToolBlock } from "../../src/types";

afterEach(cleanup);

function block(overrides: Partial<ToolBlock>): ToolBlock {
  return {
    id: "t1",
    type: "tool",
    name: "Repl",
    parameters: JSON.stringify({
      description: "read two files",
      code: "return await tools.Read({ file_path: '/repo/a.ts' });",
    }),
    stage: "end",
    result: "file body",
    ...overrides,
  } as ToolBlock;
}

describe("ReplToolPreview", () => {
  it("shows the model's script and its output", () => {
    render(<ReplToolPreview toolBlock={block({})} />);

    expect(screen.getByTestId("repl-description").textContent).toContain(
      "read two files",
    );
    expect(screen.getByTestId("repl-code").textContent).toContain(
      "tools.Read",
    );
    expect(screen.getByTestId("repl-output").textContent).toContain(
      "file body",
    );
  });

  it("falls back to compact params while the arguments are still streaming", () => {
    render(
      <ReplToolPreview
        toolBlock={block({
          parameters: '{"code":"return aw',
          compactParams: "return aw",
          result: "",
        })}
      />,
    );

    expect(screen.getByTestId("repl-code").textContent).toContain("return aw");
  });

  it("shows a failed script's error", () => {
    render(
      <ReplToolPreview
        toolBlock={block({
          success: false,
          error: "denied by rule",
          result: "",
        })}
      />,
    );

    expect(screen.getByTestId("repl-error").textContent).toContain(
      "denied by rule",
    );
  });
});
