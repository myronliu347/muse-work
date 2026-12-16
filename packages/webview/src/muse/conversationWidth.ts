/**
 * Persisted conversation-column widths.
 *
 * The dock is a dock, not the thing whose size the user cares about: when the
 * dock is open the conversation keeps its pixel width and the dock absorbs
 * window resizes. We therefore persist that conversation width. Muse Bot and
 * Issue sessions share one width; ordinary sessions use another so the two
 * surfaces can be sized independently.
 */

export type ConversationWidthScope = "assistant" | "session";

const STORAGE_KEY = "muse.desktopConversationWidths";

type StoredWidths = Partial<Record<ConversationWidthScope, number>>;

const listeners = new Set<() => void>();
let current: StoredWidths | undefined;

function parseWidth(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return Math.round(value);
}

function read(): StoredWidths {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const record = parsed as Record<string, unknown>;
    const widths: StoredWidths = {};
    const assistant = parseWidth(record.assistant);
    const session = parseWidth(record.session);
    if (assistant !== null) widths.assistant = assistant;
    if (session !== null) widths.session = session;
    return widths;
  } catch {
    return {};
  }
}

function snapshot(): StoredWidths {
  if (current === undefined) current = read();
  return current;
}

function emit(): void {
  for (const listener of listeners) listener();
}

export function getConversationWidth(
  scope: ConversationWidthScope,
): number | null {
  return snapshot()[scope] ?? null;
}

export function setConversationWidth(
  scope: ConversationWidthScope,
  width: number,
): void {
  const next = parseWidth(width);
  if (next === null) return;
  const widths = snapshot();
  if (widths[scope] === next) return;
  current = { ...widths, [scope]: next };
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    /* private mode / blocked storage */
  }
  emit();
}

export function subscribeConversationWidths(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test helper: forget persisted conversation widths. */
export function resetConversationWidths(): void {
  current = {};
  try {
    globalThis.localStorage?.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
  emit();
}
