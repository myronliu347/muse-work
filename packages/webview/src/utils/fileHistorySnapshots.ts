/**
 * file_history snapshot helpers shared by the message-list card and the diff
 * pane's "最近一次修改" mode.
 */

export interface FileSnapshotLike {
  filePath?: string;
  timestamp?: number;
}

/**
 * One turn often edits the same file several times; the SDK records a
 * snapshot per edit. For display we keep only the OLDEST snapshot per file:
 * the enrich diff is computed against the file's CURRENT disk content, so the
 * oldest snapshot (pre-first-edit content) yields the whole turn's diff, while
 * newer snapshots would only show the delta since that edit.
 */
export function dedupeSnapshotsByFile<T extends FileSnapshotLike>(
  snapshots: T[],
): T[] {
  const oldest = new Map<string, T>();
  for (const snap of snapshots) {
    if (!snap.filePath) continue;
    const existing = oldest.get(snap.filePath);
    if (!existing || (snap.timestamp ?? 0) <= (existing.timestamp ?? 0)) {
      oldest.set(snap.filePath, snap);
    }
  }
  return [...oldest.values()];
}

type TurnSnapshot = FileSnapshotLike & {
  snapshotPath?: string;
  additions?: number;
  deletions?: number;
  hunks?: string;
};

type TurnMessage = {
  id?: string;
  role?: string;
  isMeta?: boolean;
  blocks?: ReadonlyArray<{
    type?: string;
    snapshots?: ReadonlyArray<TurnSnapshot>;
  }>;
};

/**
 * The single "最新一轮改动" source for the message-list card, the diff pane's
 * 最近一次修改 and the Issue detail's 本轮改动.
 *
 * It deliberately keeps every snapshot path, including files outside the
 * worktree (/tmp reports, generated artifacts): the turn itself records them
 * as changed files. The three surfaces must render the same set.
 */
export function recentTurnSnapshots(messages: readonly TurnMessage[]): {
  snapshots: TurnSnapshot[];
  messageIds: string[];
} {
  const snapshots: TurnSnapshot[] = [];
  const messageIds: string[] = [];
  let inTurn = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role === "user" && !message.isMeta) break;
    if (message.role !== "assistant") continue;
    inTurn = true;
    if (message.id) messageIds.push(message.id);
    const block = message.blocks?.find((item) => item.type === "file_history");
    if (block?.snapshots) snapshots.push(...block.snapshots);
  }
  if (!inTurn) return { snapshots: [], messageIds: [] };
  return {
    snapshots: dedupeSnapshotsByFile(snapshots).filter((snapshot) =>
      Boolean(snapshot.filePath),
    ),
    messageIds,
  };
}

/** Files changed in the newest turn, in the shape the diff pane renders. */
export function recentTurnDiffFiles(messages: readonly TurnMessage[]) {
  return recentTurnSnapshots(messages).snapshots.map((snapshot) => ({
    path: snapshot.filePath!,
    status: "modified" as const,
    additions: snapshot.additions ?? 0,
    deletions: snapshot.deletions ?? 0,
    hunks: snapshot.hunks ?? "",
    truncated: false,
    binary: false,
    ...(snapshot.snapshotPath ? { snapshotPath: snapshot.snapshotPath } : {}),
  }));
}

type ReadyTranscript<T> = {
  sessionId: string;
  status: "ready";
  messages: readonly T[];
};

/**
 * Messages for the dock's current issue. Switching the left tab back to the
 * bot hides the issue column, but the issue itself did not change, so the
 * diff must keep reading this session instead of the now-empty column.
 */
export function messagesForDockIssue<T>(input: {
  sessionId: string | undefined;
  liveSessionId?: string;
  liveMessages: readonly T[];
  shownSessionId?: string;
  shownMessages: readonly T[];
  cached: { sessionId: string; status: string; messages?: readonly T[] } | null;
}): readonly T[] {
  const sessionId = input.sessionId;
  if (!sessionId) return [];
  if (input.liveSessionId === sessionId && input.liveMessages.length > 0) {
    return input.liveMessages;
  }
  if (input.cached?.status === "ready" && input.cached.sessionId === sessionId) {
    return (input.cached as ReadyTranscript<T>).messages;
  }
  if (input.shownSessionId === sessionId && input.shownMessages.length > 0) {
    return input.shownMessages;
  }
  return [];
}
