/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  renderChatApp,
  screen,
  waitFor,
  fireEvent,
  act,
  sendCommand,
  fireInput,
} from "./test-utils";

/**
 * Helper: set contenteditable text, set up selection inside a text node at end,
 * and fire input event.
 *
 * jsdom's Selection API works, but handleSlashCommandSelect/handleFileSelect
 * check `textNode.nodeType === Node.TEXT_NODE` — if selection is on the div
 * itself (nodeType=1), they skip. So we must ensure selection is inside a
 * Text node.
 */
async function typeInInput(text: string) {
  const input = screen.getByTestId("message-input");
  const existing = input.textContent || "";
  const fullText = existing + text;
  input.textContent = fullText;

  // Set selection at end of the text node (not on the div)
  const range = document.createRange();
  if (input.firstChild && input.firstChild.nodeType === Node.TEXT_NODE) {
    const textNode = input.firstChild;
    range.setStart(textNode, textNode.textContent!.length);
    range.collapse(true);
  } else {
    range.selectNodeContents(input);
    range.collapse(false);
  }
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);

  await fireInput(input, { data: text, inputType: "insertText" });
}

describe("Slash Commands", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("filters slash commands by name as more text is typed after /", async () => {
    const { vscode } = renderChatApp();
    const input = screen.getByTestId("message-input");
    input.focus();

    await typeInInput("/");
    await waitFor(
      () => {
        expect(vscode.postMessage).toHaveBeenCalledWith(
          expect.objectContaining({ command: "requestSlashCommands" }),
        );
      },
      { timeout: 3000 },
    );

    sendCommand("slashCommandsResponse", {
      commands: [
        { id: "init", name: "init", description: "Initialize repository" },
        { id: "help", name: "help", description: "Show help" },
        { id: "clear", name: "clear", description: "Clear session" },
      ],
    });

    // "/" 时展示全部命令
    await waitFor(() => {
      expect(screen.getByTestId("slash-commands-popup")).toBeInTheDocument();
    });
    // 7 local session commands + init/help (the backend's duplicate `clear`
    // is replaced by the local definition).
    expect(screen.getAllByTestId(/slash-command-/)).toHaveLength(9);
    // 继续输入 "in" → 只保留 name 匹配的命令
    await typeInInput("in");
    await waitFor(() => {
      expect(screen.queryByTestId("slash-command-help")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("slash-command-init")).toBeInTheDocument();
    expect(screen.queryByTestId("slash-command-clear")).not.toBeInTheDocument();

    // 输入不匹配的字符 → 弹窗隐藏
    await typeInInput("zzz");
    await waitFor(() => {
      expect(
        screen.queryByTestId("slash-commands-popup"),
      ).not.toBeInTheDocument();
    });

    // Local session commands are always present — even without a fresh SDK
    // command response — and 添加文件 posts the native file picker action.
    input.textContent = "";
    await typeInInput("/");
    await waitFor(() => {
      expect(screen.getByTestId("slash-commands-popup")).toBeInTheDocument();
    });
    for (const id of [
      "compact",
      "clear",
      "rewind",
      "mcp",
      "status",
      "workflows",
      "file",
    ]) {
      expect(screen.getByTestId(`slash-command-${id}`)).toBeInTheDocument();
    }
    expect(screen.getByTestId("slash-command-file")).toHaveTextContent(
      "添加文件",
    );

    vscode.postMessage.mockClear();
    fireEvent.mouseDown(screen.getByTestId("slash-command-file"));
    await waitFor(() => {
      expect(vscode.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ command: "desktopSelectFiles" }),
      );
    });
    expect(
      screen.queryByTestId("slash-commands-popup"),
    ).not.toBeInTheDocument();
  });


});
