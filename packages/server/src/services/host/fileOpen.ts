import fs from "node:fs";
import path from "node:path";
import { findFilesByPathQuery } from "./fileSearch.js";
import {
  readLocalFileForPanel,
  type FilePanelView,
} from "./filePanel.js";

export type OpenFileResult =
  | { kind: "file"; fileView: FilePanelView }
  | { kind: "quick-open"; query: string; path: string }
  | { kind: "not-found"; message: string; fileView: FilePanelView };

/** Markdown hrefs percent-encode CJK names; restore the on-disk path. */
function decodeUriPath(filePath: string): string {
  if (!/%[0-9A-Fa-f]{2}/.test(filePath)) return filePath;
  try {
    return decodeURIComponent(filePath);
  } catch {
    return filePath;
  }
}

/** Query used to search the workdir when a clicked path is not on disk. */
function pathQueryForMissingOpen(
  workdir: string | undefined,
  requested: string,
  absPath: string,
): string {
  const trimmed = requested.replace(/\\/g, "/").replace(/^\.\//, "").trim();
  if (trimmed.startsWith("~/")) return path.basename(trimmed);
  if (!path.isAbsolute(requested)) return trimmed;
  if (workdir) {
    const rel = path.relative(workdir, absPath);
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      return rel.replace(/\\/g, "/");
    }
  }
  return path.basename(absPath);
}

/**
 * True when a clicked path would open a file or the quick-open list.
 * A path that misses on disk and has no workdir hit stays plain text.
 */
export function clickedFileWillOpen(
  workdir: string | undefined,
  requested: string,
  home: string,
): boolean {
  const filePath = decodeUriPath(requested);
  if (!filePath) return false;
  const expanded = filePath.startsWith("~/")
    ? path.join(home, filePath.slice(2))
    : filePath;
  const absPath =
    workdir && !path.isAbsolute(expanded)
      ? path.resolve(workdir, expanded)
      : expanded;
  if (fs.existsSync(absPath)) return true;
  const searchQuery = pathQueryForMissingOpen(workdir, filePath, absPath);
  const hits = workdir ? findFilesByPathQuery(workdir, searchQuery) : [];
  return hits.length > 0;
}

export async function openFileInWorkspace(opts: {
  workdir: string;
  path: string;
  home: string;
  startLine?: number;
  endLine?: number;
}): Promise<OpenFileResult> {
  const filePath = decodeUriPath(opts.path);
  const workdir = opts.workdir;
  const expanded = filePath.startsWith("~/")
    ? path.join(opts.home, filePath.slice(2))
    : filePath;
  const absPath =
    workdir && !path.isAbsolute(expanded)
      ? path.resolve(workdir, expanded)
      : expanded;

  const read = async (resolvedAbs: string): Promise<OpenFileResult> => ({
    kind: "file",
    fileView: await readLocalFileForPanel(resolvedAbs, {
      startLine: opts.startLine,
      endLine: opts.endLine,
      workdir: workdir || path.dirname(resolvedAbs),
    }),
  });

  if (fs.existsSync(absPath)) {
    return read(absPath);
  }

  const searchQuery = pathQueryForMissingOpen(workdir, filePath, absPath);
  const hits = workdir ? findFilesByPathQuery(workdir, searchQuery) : [];
  if (hits.length === 1) {
    return read(hits[0]!.path);
  }
  if (hits.length > 1) {
    return { kind: "quick-open", query: searchQuery, path: filePath };
  }

  const message = `文件不存在：${absPath}`;
  return {
    kind: "not-found",
    message,
    fileView: { path: filePath, host: "local", error: message },
  };
}
