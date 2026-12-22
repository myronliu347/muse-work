import { renderChatApp, renderDraftChatApp, screen, fireEvent, act, waitFor, sendCommand } from "./test-utils";
import { describe, it, expect, beforeEach, vi } from "vitest";

describe("Input toolbar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders the permission mode selector and send button in the toolbar", () => {
    renderDraftChatApp();

    expect(screen.getByLabelText("权限模式")).toBeInTheDocument();
    expect(screen.getByTestId("send-btn")).toHaveAttribute("aria-label", "发送");
  });

  it("opens the command palette from the + button; 文件 opens the native picker", async () => {
    const { vscode } = renderChatApp();

    const plusBtn = screen.getByTestId("add-local-file-btn");
    expect(plusBtn).toHaveAttribute("aria-label", "快捷指令");

    vscode.postMessage.mockClear();
    act(() => {
      fireEvent.click(plusBtn);
    });
    await waitFor(() => {
      expect(screen.getByTestId("slash-commands-popup")).toBeInTheDocument();
    });
    expect(vscode.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ command: "desktopSelectFiles" }),
    );

    fireEvent.mouseDown(screen.getByTestId("slash-command-file"));
    await waitFor(() => {
      expect(vscode.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ command: "desktopSelectFiles" }),
      );
    });
  });
  it("draft new-session palette only shows 添加 and 技能", async () => {
    renderDraftChatApp();

    fireEvent.click(screen.getByTestId("add-local-file-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("slash-commands-popup")).toBeInTheDocument();
    });

    expect(screen.getByTestId("slash-command-file")).toBeInTheDocument();
    expect(
      screen.queryByTestId("slash-command-compact"),
    ).not.toBeInTheDocument();

    sendCommand("slashCommandsResponse", {
      commands: [{ id: "ask", name: "ask", description: "Ask the codebase" }],
    });
    await waitFor(() => {
      expect(screen.getByTestId("slash-command-ask")).toBeInTheDocument();
    });
    expect(
      screen.queryByTestId("slash-command-status"),
    ).not.toBeInTheDocument();
  });
});
