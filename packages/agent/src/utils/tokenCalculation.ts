import type { Message, Usage } from "../types/index.js";
import { estimateTokens } from "./tokenEstimate.js";

/** The shape the usage scan needs: `usage` plus enough `blocks` to spot a compact. */
type UsageScanMessage = {
  usage?: Usage;
  blocks?: ReadonlyArray<{ type: string }>;
};

/**
 * Index of the last message carrying a `compact` block — this list's compaction
 * boundary (`-1` when it was never compacted).
 */
export function lastCompactBoundaryIndex(
  messages: ReadonlyArray<UsageScanMessage>,
): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].blocks?.some((block) => block.type === "compact")) {
      return i;
    }
  }
  return -1;
}

/**
 * Extract the latest total tokens from the last message with usage data.
 * Uses only `total_tokens` — OpenAI-compatible usage already includes cache
 * hits there, so adding cache fields would double-count (same semantics as
 * the auto-compaction threshold; keeps UI usage display aligned with it).
 *
 * The compaction boundary and everything before it never count: compaction is
 * appended after the history it folded, so that usage measures the context
 * *before* compaction. Reporting it kept the usage readout pinned at 100% and
 * made the next request compact again.
 *
 * @param messages - Array of messages to search
 * @returns Total tokens from the most recent usage data, or 0 if none found
 */
export function extractLatestTotalTokens(
  messages: Array<UsageScanMessage>,
): number {
  // The compact block's own message is the boundary: it and everything before
  // it predate the fold (its usage is what that compaction call measured).
  const boundary = lastCompactBoundaryIndex(messages);
  for (let i = messages.length - 1; i > boundary; i--) {
    const message = messages[i];
    if (message.usage) {
      return message.usage.total_tokens;
    }
  }

  return 0; // No usage data found after the boundary
}

/**
 * Estimate the full context size of a message list for pre-request
 * auto-compaction checks (aligned with Claude Code's tokenCountWithEstimation).
 *
 * Anchors on the most recent message carrying real usage (the last API
 * response): that response's total_tokens (OpenAI-compatible semantics —
 * already includes cache hits) plus a rough character-based estimate for
 * every message added after it. Falls back to a pure character estimate
 * when no usage anchor exists yet (e.g. the first request of a session).
 *
 * The anchor is only searched after the last compaction boundary: compaction
 * keeps the rounds it preserved (with their pre-compaction usage) in the list,
 * and anchoring on one of those returns the pre-compaction size, so the next
 * request compacts again.
 */
export function estimateContextTokens(messages: Message[]): number {
  const boundary = lastCompactBoundaryIndex(messages);
  for (let i = messages.length - 1; i > boundary; i--) {
    const usage = messages[i].usage;
    if (usage) {
      return (
        usage.total_tokens + roughTokenCountForMessages(messages.slice(i + 1))
      );
    }
  }
  return roughTokenCountForMessages(messages.slice(boundary + 1));
}

/**
 * Rough per-message token estimate over all message blocks.
 * Used to estimate the messages added since the last usage-bearing response.
 * Image blocks are ignored (images are stripped before compaction) and file
 * history snapshots live on disk, so their content is not in the context.
 */
export function roughTokenCountForMessages(messages: Message[]): number {
  let total = 0;
  for (const message of messages) {
    for (const block of message.blocks) {
      switch (block.type) {
        case "text":
        case "reasoning":
        case "error":
        case "compact":
          total += estimateTokens(block.content);
          break;
        case "tool":
          if (block.parameters) {
            total += estimateTokens(block.parameters, "json");
          }
          if (block.result) {
            total += estimateTokens(block.result);
          }
          break;
        case "task_notification":
          total += estimateTokens(block.summary);
          break;
        case "image":
        case "file_history":
          break;
      }
    }
  }
  return total;
}
