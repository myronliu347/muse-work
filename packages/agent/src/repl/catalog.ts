/**
 * The pooled-tool catalog, announced in the conversation rather than baked into
 * the `Repl` tool description.
 *
 * Code Mode's pool is not constant: MCP servers connect and disconnect, and the
 * `tools[]` prefix is cached. The `Repl` description therefore stays a constant;
 * the list is a meta message at the tail, with a hash marker so the same pool is
 * not announced again every turn. State lives in the history, so compaction or
 * a restart degrades to "announce once more".
 */
import { createHash } from "node:crypto";
import type { Message } from "../types/messaging.js";

export const REPL_CATALOG_MARKER_PREFIX = "<!-- repl-catalog ";
export const REPL_CATALOG_MARKER_SUFFIX = " -->";

const MAX_DESCRIPTION_CHARS = 200;
const MAX_BODY_CHARS = 8_000;

export interface ReplCatalogEntry {
  name: string;
  description: string;
}

function hashPool(pool: ReplCatalogEntry[]): string {
  const body = pool
    .map((entry) => `${entry.name}\u0000${entry.description}`)
    .sort()
    .join("\u0001");
  return createHash("sha256").update(body).digest("hex").slice(0, 16);
}

function oneLine(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= MAX_DESCRIPTION_CHARS
    ? line
    : `${line.slice(0, MAX_DESCRIPTION_CHARS - 1)}…`;
}

export function collectReplCatalogHash(messages: Message[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.isMeta !== true) continue;
    for (const block of message.blocks) {
      if (block.type !== "text") continue;
      const start = block.content.indexOf(REPL_CATALOG_MARKER_PREFIX);
      if (start < 0) continue;
      const end = block.content.indexOf(
        REPL_CATALOG_MARKER_SUFFIX,
        start + REPL_CATALOG_MARKER_PREFIX.length,
      );
      if (end < 0) continue;
      const match = block.content
        .slice(start + REPL_CATALOG_MARKER_PREFIX.length, end)
        .match(/h=([0-9a-f]+)/);
      if (match) return match[1];
    }
  }
  return null;
}

/**
 * The announcement for this pool, or null when the last announced hash matches.
 * `previousHash` comes from {@link collectReplCatalogHash}.
 */
export function buildReplCatalogAnnouncement(
  pool: ReplCatalogEntry[],
  previousHash: string | null,
): string | null {
  if (pool.length === 0) return null;
  const hash = hashPool(pool);
  if (hash === previousHash) return null;

  const lines = pool.map((entry) => {
    const description = oneLine(entry.description);
    return description ? `- ${entry.name}: ${description}` : `- ${entry.name}`;
  });
  const header =
    "Tools available inside the Repl (call them as `tools.<name>`, or as the bare global when the name is an identifier):";
  let body = `${header}\n${lines.join("\n")}`;
  if (body.length > MAX_BODY_CHARS) {
    body = `${body.slice(0, MAX_BODY_CHARS)}\n… (catalog truncated; \`tools.list()\` has every name)`;
  }
  return `${REPL_CATALOG_MARKER_PREFIX}h=${hash}${REPL_CATALOG_MARKER_SUFFIX}\n${body}`;
}
