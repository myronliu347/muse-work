import path from "node:path";
import type { IssueStore } from "./store.js";

export type ArtifactProgressInput = {
  issueId: string;
  taskId: string;
  dispatchId?: string;
  files: readonly string[];
};

/**
 * A Task completion is a single delivery event, so all files delivered by that
 * completion share one `artifact-added` progress node instead of one per file.
 */
export function addArtifactProgress(
  store: Pick<IssueStore, "addProgress">,
  input: ArtifactProgressInput,
): void {
  if (input.files.length === 0) return;
  const names = input.files.map((filePath) => path.basename(filePath) || filePath);
  store.addProgress({
    issueId: input.issueId,
    kind: "artifact-added",
    summary:
      names.length === 1
        ? `交付：${names[0]}`
        : `交付 ${names.length} 个文件：${names.join("、")}`,
    detail: input.files.join("\n"),
    taskId: input.taskId,
    ...(input.dispatchId ? { dispatchId: input.dispatchId } : {}),
  });
}
