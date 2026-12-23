/** @vitest-environment jsdom */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FileChip } from "../../src/components/shared/FileChip";

afterEach(cleanup);

describe("FileChip", () => {
  it("renders a missing chip as a clickable explanation, not an inert span", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(
      <FileChip
        path="/work/bright-fox-846/logs/08-light-main-main.png"
        closed
        onOpen={onOpen}
      />,
    );

    const chip = screen.getByRole("button", { name: /文件已失效/ });
    expect(chip).toHaveTextContent("已失效");
    expect(chip.querySelector(".codicon-warning")).toBeTruthy();
    await user.click(chip);
    expect(onOpen).toHaveBeenCalledWith(
      "/work/bright-fox-846/logs/08-light-main-main.png",
    );
  });

  it("keeps a normal chip's open label", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(<FileChip path="/work/shot.png" onOpen={onOpen} />);
    const chip = screen.getByRole("button", { name: "预览 shot.png" });
    await user.click(chip);
    expect(onOpen).toHaveBeenCalledWith("/work/shot.png");
  });
});
