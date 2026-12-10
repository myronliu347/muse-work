import fs from "node:fs";
import path from "node:path";
import { pathEncoder } from "@muse-work/agent";
import { getMuseHomeDir } from "@muse-work/provider";
import type { SessionStore } from "./sessionStore.js";

/**
 * Memory dream only learns from the assistant's own conversations.
 *
 * The session store knows the live transcript id of every session, and the
 * assistant keeps one long-lived session. A `clear` (the daily 收工交接)
 * rotates that transcript: the old file stays on disk but loses its session
 * link, so its id is remembered in `museSessionIds` going forward and adopted
 * once at startup (`backfillAssistantTranscripts`).
 *
 * Everything else — hidden automation runs, ordinary chats that happen to use
 * the same workdir, deleted sessions — is not in the set and is never read.
 */

/** The note the daily handoff injects right after a clear: it opens every rotated segment. */
const HANDOFF_NOTE = "【收工交接】";
const SYSTEM_INJECT_OPEN = "<system-inject>";

export interface AssistantTranscriptSession {
  id: string;
  origin?: "user" | "automation" | "assistant";
  workdir: string;
  museSessionId?: string;
  museSessionIds?: string[];
}

/** Transcript file names owned by the assistant's own sessions. */
export function assistantTranscriptNames(
  sessions: Iterable<AssistantTranscriptSession>,
): Set<string> {
  const names = new Set<string>();
  for (const session of sessions) {
    if (session.origin !== "assistant") continue;
    names.add(`${session.id}.jsonl`);
    if (session.museSessionId) names.add(`${session.museSessionId}.jsonl`);
    for (const id of session.museSessionIds ?? []) names.add(`${id}.jsonl`);
  }
  return names;
}

/**
 * One-time adoption for segments rotated before history tracking existed.
 *
 * A segment created by `clear` starts with the handoff note, which tells it
 * apart from a user chat or an automation run. Only the head of the file is
 * read: the note is the first user message, so a 100 MB transcript costs one
 * small read. Idempotent — it only adds ids the session does not know yet.
 */
export function backfillAssistantTranscripts(input: {
  home: string;
  store: SessionStore;
}): void {
  const assistant = input.store
    .list()
    .find((session) => session.origin === "assistant");
  if (!assistant) return;
  const dir = path.join(
    getMuseHomeDir(input.home),
    "projects",
    pathEncoder.encodeSync(assistant.workdir),
  );
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return;
  }
  const known = new Set(assistant.museSessionIds ?? []);
  if (assistant.museSessionId) known.add(assistant.museSessionId);
  const adopted: string[] = [];
  for (const name of entries) {
    if (!name.endsWith(".jsonl")) continue;
    const id = name.slice(0, -".jsonl".length);
    if (known.has(id)) continue;
    if (opensWithHandoffNote(path.join(dir, name))) adopted.push(id);
  }
  if (adopted.length === 0) return;
  input.store.update(assistant.id, {
    museSessionIds: [...(assistant.museSessionIds ?? []), ...adopted].slice(-200),
  });
}

function opensWithHandoffNote(file: string): boolean {
  let head: string;
  try {
    const fd = fs.openSync(file, "r");
    try {
      const buffer = Buffer.alloc(64 * 1024);
      const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
      head = buffer.subarray(0, read).toString("utf-8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
  for (const line of head.split("\n")) {
    if (!line.trim()) continue;
    let record: { type?: string; role?: string; content?: unknown; blocks?: unknown };
    try {
      record = JSON.parse(line) as typeof record;
    } catch {
      // The head cut a long line. The note itself is capped at 16 KB, so a
      // line that big was not the note we are looking for.
      return false;
    }
    if (record.type === "metadata") continue;
    if (record.role !== "user") return false;
    const blocks = Array.isArray(record.blocks) ? record.blocks : [];
    for (const block of blocks) {
      if (!block || typeof block !== "object") continue;
      const candidate = block as { type?: string; content?: unknown };
      if (candidate.type === "text" && typeof candidate.content === "string") {
        return isHandoffNote(candidate.content);
      }
    }
    return typeof record.content === "string" && isHandoffNote(record.content);
  }
  return false;
}

function isHandoffNote(content: string): boolean {
  return content.startsWith(HANDOFF_NOTE) ||
    content.startsWith(`${SYSTEM_INJECT_OPEN}${HANDOFF_NOTE}`);
}
