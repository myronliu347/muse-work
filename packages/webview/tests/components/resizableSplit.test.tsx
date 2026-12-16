/** @vitest-environment jsdom */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { ResizableSplit } from "../../src/components/shared/ResizableSplit";

describe("ResizableSplit", () => {
  it("renders both columns and a labelled separator", () => {
    render(
      <ResizableSplit
        side="end"
        width={240}
        minWidth={180}
        maxWidth={420}
        onWidthChange={vi.fn()}
        className="test-group"
        groupTestId="split-group"
        separatorTestId="split-separator"
        separatorLabel="调整宽度"
        sideContent={<div data-testid="side">side</div>}
      >
        <div data-testid="content">content</div>
      </ResizableSplit>,
    );

    expect(screen.getByTestId("split-group")).toHaveAttribute("data-group");
    expect(screen.getByTestId("side")).toBeInTheDocument();
    expect(screen.getByTestId("content")).toBeInTheDocument();
    expect(screen.getByTestId("split-separator")).toHaveAttribute(
      "role",
      "separator",
    );
    expect(screen.getByTestId("split-separator")).toHaveAttribute(
      "aria-label",
      "调整宽度",
    );
  });

  it("hides the splitter while keeping both panels mounted", () => {
    render(
      <ResizableSplit
        side="end"
        width={0}
        minWidth={0}
        onWidthChange={vi.fn()}
        separatorTestId="split-separator"
        separatorHidden
        sideContent={<div data-testid="side">side</div>}
      >
        <div data-testid="content">content</div>
      </ResizableSplit>,
    );

    expect(screen.getByTestId("split-separator")).toHaveStyle({
      display: "none",
    });
    expect(screen.getByTestId("side")).toBeInTheDocument();
    expect(screen.getByTestId("content")).toBeInTheDocument();
  });
});
