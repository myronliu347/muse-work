import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const roots = new Map<Element, Root>();

/** Mount a React tree into a contenteditable chip host (not the app root). */
export function renderInEditorHost(host: Element, node: ReactNode): Root {
  let root = roots.get(host);
  if (!root) {
    root = createRoot(host);
    roots.set(host, root);
  }
  root.render(node);
  return root;
}

/**
 * React's `root.unmount()` flushes synchronously. Chip roots are torn down from
 * effect bodies and cleanup functions, where the parent root is still
 * committing; unmounting there makes React warn about a render-phase unmount
 * race. Drop the registry entry now and unmount on a microtask, after the
 * commit. The host keeps its own children until then, so the deferred unmount
 * can still remove them (the host element itself may already be detached).
 */
function unmountRootsAfterCommit(entries: Array<[Element, Root]>): void {
  if (entries.length === 0) return;
  for (const [host] of entries) roots.delete(host);
  queueMicrotask(() => {
    for (const [, root] of entries) root.unmount();
  });
}

export function unmountEditorHost(host: Element): void {
  const root = roots.get(host);
  if (!root) return;
  unmountRootsAfterCommit([[host, root]]);
}

/** Unmount chip roots after the current commit so portaled tooltips do not leak. */
export function unmountEditorHostsIn(container: ParentNode): void {
  unmountRootsAfterCommit(
    [...roots].filter(([host]) => host === container || container.contains(host)),
  );
}

/** Backspace / browser edits can detach chips without going through our wipe helpers. */
export function unmountDisconnectedEditorHosts(): void {
  unmountRootsAfterCommit([...roots].filter(([host]) => !host.isConnected));
}
