import fs from "node:fs";
import path from "node:path";

export type WebDirPickerLocation = {
  root: string;
  dir: string;
};

function isWithin(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function realpathOrNull(dir: string): string | null {
  try {
    return fs.realpathSync(dir);
  } catch {
    return null;
  }
}

/**
 * Web directory selection is intentionally narrower than the desktop native
 * dialog: new directories can only be browsed under ~/Documents. If that
 * folder does not exist, fall back to the home directory instead of failing
 * the picker outright.
 */
export function getWebDirPickerRoot(home: string): string {
  const documents = path.resolve(home, "Documents");
  try {
    if (fs.statSync(documents).isDirectory()) return documents;
  } catch {
    // fall through
  }
  return path.resolve(home);
}

export function resolveWebDirPickerLocation(
  home: string,
  raw: string,
): WebDirPickerLocation {
  const root = getWebDirPickerRoot(home);
  const input = raw
    ? raw.startsWith("~/")
      ? path.join(home, raw.slice(2))
      : raw
    : root;
  const dir = path.resolve(input);
  if (!isWithin(root, dir)) return { root, dir: root };
  const realRoot = realpathOrNull(root);
  const realDir = realpathOrNull(dir);
  if (realRoot && realDir && !isWithin(realRoot, realDir)) {
    return { root, dir: root };
  }
  return { root, dir };
}

/** Reject entries that are symlinks escaping the Documents root. */
export function isWebDirEntryAllowed(root: string, entryPath: string): boolean {
  const dir = path.resolve(entryPath);
  if (!isWithin(root, dir)) return false;
  const realRoot = realpathOrNull(root);
  const realDir = realpathOrNull(dir);
  return Boolean(realRoot && realDir && isWithin(realRoot, realDir));
}
