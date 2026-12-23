/** @vitest-environment jsdom */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MessageInput } from "../../src/components/chat/MessageInput";
import { convertToMarkdown } from "../../src/utils/messageUtils";
import { MuseTheme } from "../../src/ui/theme";
import type { VsCodeApi } from "../../src/types";

const vscode = {
  postMessage: () => {},
  getState: () => null,
  setState: () => {},
} as unknown as VsCodeApi;

/** Put `text` in the editable and place the caret at its end, then notify. */
function typeMention(text: string): HTMLElement {
  const input = screen.getByTestId("message-input");
  input.focus();
  input.textContent = text;
  const textNode = input.firstChild;
  expect(textNode).toBeTruthy();
  const selection = window.getSelection();
  const range = document.createRange();
  range.setStart(textNode as Text, (textNode?.textContent ?? "").length);
  range.collapse(true);
  selection?.removeAllRanges();
  selection?.addRange(range);
  fireEvent.input(input);
  return input;
}

describe("MessageInput issue mention", () => {
  it("serializes an issue chip from its data attributes", () => {
    const host = document.createElement("div");
    const chip = document.createElement("span");
    chip.className = "context-tag-container";
    chip.setAttribute("data-issue-id", "abc123");
    chip.setAttribute("data-name", "登录失败");
    chip.textContent = "ignored";
    host.append(document.createTextNode("接着 "), chip);
    expect(convertToMarkdown(host).markdown).toBe("接着 [@issue:abc123 登录失败]");
  });

  it("inserts the chosen issue when @ is open", async () => {
    const onSendMessage = vi.fn();
    render(
      <MuseTheme>
        <MessageInput
          mentionIssues={[{ id: "abc123", title: "登录失败", type: "analysis" }]}
          onSendMessage={onSendMessage}
          isStreaming={false}
          onAbortMessage={() => {}}
          vscode={vscode}
        />
      </MuseTheme>,
    );

    const input = typeMention("@登");

    const row = await screen.findByTestId("suggestion-issue-abc123");
    fireEvent.click(row);
    expect(input.querySelector("[data-issue-id='abc123']")).toBeTruthy();
    expect(
      input.querySelector(".issue-type-icon[data-testid='issue-type-analysis']"),
    ).toBeTruthy();

    fireEvent.keyDown(input, { key: "Enter", shiftKey: false });
    expect(onSendMessage).toHaveBeenCalledWith(
      "[@issue:abc123 登录失败]",
      undefined,
    );
  });

  it("clicking an issue chip opens its issue detail", async () => {
    const onOpenIssue = vi.fn();
    render(
      <MuseTheme>
        <MessageInput
          mentionIssues={[{ id: "abc123", title: "登录失败", type: "analysis" }]}
          onOpenIssue={onOpenIssue}
          onSendMessage={() => {}}
          isStreaming={false}
          onAbortMessage={() => {}}
          vscode={vscode}
        />
      </MuseTheme>,
    );

    const input = typeMention("@登");
    fireEvent.click(await screen.findByTestId("suggestion-issue-abc123"));
    const chip = input.querySelector(".context-tag") as HTMLElement;
    expect(chip).toBeTruthy();
    expect(chip).toHaveClass("clickable");
    fireEvent.click(chip);
    expect(onOpenIssue).toHaveBeenCalledWith("abc123");
  });

  it("does not ask the host for files when only issues are allowed", async () => {
    const postMessage = vi.fn();
    const issueOnlyHost = {
      ...vscode,
      postMessage,
    } as unknown as VsCodeApi;
    render(
      <MuseTheme>
        <MessageInput
          mentionIssues={[{ id: "abc123", title: "登录失败" }]}
          mentionIssuesOnly
          onSendMessage={() => {}}
          isStreaming={false}
          onAbortMessage={() => {}}
          vscode={issueOnlyHost}
        />
      </MuseTheme>,
    );

    typeMention("@登");

    expect(await screen.findByTestId("suggestion-issue-abc123")).toBeTruthy();
    expect(postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ command: "requestFileSuggestions" }),
    );
  });

  it("uses issue wording when an issue-only search has no match", async () => {
    render(
      <MuseTheme>
        <MessageInput
          mentionIssues={[{ id: "abc123", title: "登录失败" }]}
          mentionIssuesOnly
          onSendMessage={() => {}}
          isStreaming={false}
          onAbortMessage={() => {}}
          vscode={vscode}
        />
      </MuseTheme>,
    );

    typeMention("@zzz");

    expect(await screen.findByText("未找到匹配的 Issue")).toBeTruthy();
    expect(screen.queryByText("未找到匹配的文件")).toBeNull();
  });
});
