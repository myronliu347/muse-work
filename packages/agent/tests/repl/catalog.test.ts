import { describe, it, expect } from "vitest";
import {
  buildReplCatalogAnnouncement,
  collectReplCatalogHash,
} from "../../src/repl/catalog.js";
import type { Message } from "../../src/types/messaging.js";

function metaMessage(content: string): Message {
  return {
    id: "m1",
    role: "user",
    timestamp: new Date().toISOString(),
    isMeta: true,
    blocks: [{ type: "text", content }],
  } as Message;
}

const pool = [
  { name: "Read", description: "Read a file" },
  { name: "mcp__srv__search", description: "Search the index" },
];

describe("Repl catalog announcement", () => {
  it("renders the pool with a marker", () => {
    const text = buildReplCatalogAnnouncement(pool, null)!;

    expect(text).toContain("<!-- repl-catalog h=");
    expect(text).toContain("tools.<name>");
    expect(text).toContain("- Read: Read a file");
    expect(text).toContain("- mcp__srv__search: Search the index");
  });

  it("stays quiet when the announced hash matches", () => {
    const first = buildReplCatalogAnnouncement(pool, null)!;
    const hash = collectReplCatalogHash([metaMessage(first)])!;

    expect(buildReplCatalogAnnouncement(pool, hash)).toBeNull();
  });

  it("announces again when the pool changes", () => {
    const first = buildReplCatalogAnnouncement(pool, null)!;
    const hash = collectReplCatalogHash([metaMessage(first)])!;
    const changed = buildReplCatalogAnnouncement(
      [...pool, { name: "Bash", description: "Run a command" }],
      hash,
    )!;

    expect(changed).toContain("Bash");
    expect(changed).not.toBe(first);
  });

  it("ignores non-meta messages", () => {
    const text = buildReplCatalogAnnouncement(pool, null)!;
    const plain = { ...metaMessage(text), isMeta: false } as Message;

    expect(collectReplCatalogHash([plain])).toBeNull();
  });
});
