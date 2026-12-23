import type { Message as MessageType } from "@muse-work/agent";

/** Plain assistant text for a "copy reply" action. Tool calls and thinking
 * blocks are intentionally ignored. */
export function messageCopyText(message: Pick<MessageType, "blocks">): string {
  return (message.blocks ?? [])
    .filter((block) => block.type === "text")
    .map((block) => (block.type === "text" ? block.content || "" : ""))
    .join("\n\n")
    .trim();
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Shared feedback for copy actions (message + markdown code blocks). */
export function showCopyResultToast(ok: boolean): void {
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        command: "showToast",
        toast: {
          id: "copy-to-clipboard",
          message: ok ? "已复制到剪贴板" : "复制失败，请手动选择文本",
          autoDismissMs: 2000,
        },
      },
    }),
  );
}
