/** Path display helpers for the file panel toolbar. */

/** Host home directory; lets every path label shorten it to `~` without
 *  threading the value through every component. */
let displayHomeDir: string | undefined;

export function setDisplayHomeDir(home?: string): void {
  displayHomeDir = home;
}

export function getDisplayHomeDir(): string | undefined {
  return displayHomeDir;
}

/** Middle-ellipsis so the file name stays visible when the path is long. */
export function middleEllipsis(text: string, max = 48): string {
  if (text.length <= max) return text;
  const fileName = text.slice(text.lastIndexOf("/") + 1);
  const headMax = max - fileName.length - 1;
  if (headMax > 8) return `${text.slice(0, headMax)}…${fileName}`;
  const head = Math.ceil((max - 1) / 2);
  return `${text.slice(0, head)}…${text.slice(-(max - 1 - head))}`;
}

/**
 * Prefer a path relative to workdir when the file is under it;
 * otherwise return the absolute path.
 */
/** Show a path under the home directory as `~/…`. */
export function displayHomePath(
  path: string,
  home: string | undefined = displayHomeDir,
): string {
  if (!path) return path;
  const file = path.replace(/\\/g, "/");
  const root = home?.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!root || root === "/") return file;
  if (file === root) return "~";
  if (file.startsWith(`${root}/`)) return `~${file.slice(root.length)}`;
  return file;
}

/** Expand a leading `~/` back to the host home path for direct file URLs. */
export function expandHomePath(
  path: string,
  home: string | undefined = displayHomeDir,
): string {
  if (!path || !home) return path;
  const normalized = path.replace(/\\/g, "/");
  if (normalized !== "~" && !normalized.startsWith("~/")) return path;
  const root = home.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!root) return path;
  return normalized === "~" ? root : `${root === "/" ? "" : root}/${normalized.slice(2)}`;
}

/** Replace home-directory occurrences inside free-form UI text with `~`. */
export function displayHomeInText(
  text: string,
  home: string | undefined = displayHomeDir,
): string {
  if (!text) return text;
  const root = home?.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!root || root === "/") return text;
  const escape = (part: string) =>
    part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const prefix = root.startsWith("/") ? "[/\\\\]" : "";
  const body = root
    .split("/")
    .filter(Boolean)
    .map(escape)
    .join("[/\\\\]");
  const pattern = new RegExp(
    `(?<![A-Za-z0-9_./\\\\-])${prefix}${body}(?=$|[/\\\\\\s:：，。)"'\\]])`,
    "g",
  );
  return text.replace(pattern, "~");
}

export function displayFilePath(
  absPath: string,
  workdir?: string,
  home?: string,
): string {
  if (!workdir) return displayHomePath(absPath, home);
  const wd = workdir.replace(/\\/g, "/").replace(/\/+$/, "");
  const file = absPath.replace(/\\/g, "/");
  if (file === wd) return ".";
  if (file.startsWith(wd + "/")) return file.slice(wd.length + 1);
  return displayHomePath(absPath, home);
}

/** One segment in the file panel's breadcrumb path. */
export type FilePathCrumb = {
  label: string;
  /** Full path prefix behind this crumb (hover text; also serves for "…"). */
  title: string;
  /** Absolute path this crumb points at; absent on the collapsed "…" crumb. */
  absPath?: string;
};

/**
 * Breadcrumb budget in characters. A longer path drops leading segments into a
 * single "…" crumb so the file name always stays in view; folder names that are
 * still too long are ellipsized by CSS.
 */
const FILE_PATH_CRUMB_MAX_CHARS = 64;

/**
 * Split a file path into breadcrumb segments, relative to `workdir` when the
 * file is under it and absolute otherwise. Keeps at least the trailing folder
 * plus the file name; everything dropped early collapses into "…".
 */
export function filePathCrumbs(
  absPath: string,
  workdir?: string,
  home?: string,
  /** Override for callers that measure real available width instead. */
  maxChars = FILE_PATH_CRUMB_MAX_CHARS,
): FilePathCrumb[] {
  const display = displayFilePath(absPath, workdir, home).replace(/\\/g, "/");
  const segments = display.split("/").filter(Boolean);
  if (segments.length === 0) {
    return [{ label: display || absPath, title: absPath, absPath }];
  }

  const abs = absPath.replace(/\\/g, "/");
  const absSegments = abs.split("/").filter(Boolean);
  // displayFilePath drops the workdir prefix, so the tail lengths line up.
  const offset = Math.max(0, absSegments.length - segments.length);
  const root = abs.startsWith("/") ? "/" : "";
  const absAt = (end: number): string =>
    `${root}${absSegments.slice(0, end).join("/")}`;
  const titleFor = (end: number): string => segments.slice(0, end).join("/");

  const fullCrumbs = (): FilePathCrumb[] =>
    segments.map((label, i) => ({
      label,
      title: titleFor(i + 1),
      absPath: absAt(offset + i + 1),
    }));

  // Over budget: keep the first segment and the last two (parent + file), and
  // collapse only the middle of the path. Names themselves are never elided.
  if (display.length <= maxChars || segments.length <= 3) {
    return fullCrumbs();
  }
  const tailStart = segments.length - Math.min(2, segments.length - 1);
  return [
    {
      label: segments[0],
      title: titleFor(1),
      absPath: absAt(offset + 1),
    },
    { label: "…", title: segments.slice(1, tailStart).join("/") },
    ...segments.slice(tailStart).map((label, i) => ({
      label,
      title: titleFor(tailStart + i + 1),
      absPath: absAt(offset + tailStart + i + 1),
    })),
  ];
}

/** Parent directory of a normalized absolute path ("/" stays "/"). */
export function parentDirPath(path: string): string {
  const norm = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const cut = norm.lastIndexOf("/");
  if (cut < 0) return "";
  if (cut === 0) return "/";
  return norm.slice(0, cut);
}

/**
 * Key for the file-tree listing cache: workdir-relative when the dir is inside
 * the workdir, otherwise the absolute path (the host lists those directly).
 */
export function workspaceDirKey(dirAbs: string, workdir?: string): string {
  const abs = dirAbs.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
  const wd = workdir?.replace(/\\/g, "/").replace(/\/+$/, "");
  if (wd && abs === wd) return "";
  if (wd && abs.startsWith(`${wd}/`)) return abs.slice(wd.length + 1);
  return abs;
}

/**
 * Markdown/HTML hrefs percent-encode non-ASCII names (`认证指引.md` →
 * `%E8%AE%A4…md`). Decode so openFile hits the real path. Leaves the string
 * unchanged when it is not encoded or is malformed.
 */
export function decodeFileHref(href: string): string {
  if (!href || !/%[0-9A-Fa-f]{2}/.test(href)) return href;
  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
}

/**
 * Join a git-relative path with workdir for host openFile (needs absolute).
 * `~/…` stays intact: the host expands it against the home directory. Joining
 * it here turns `~/Documents/a.html` into `<workdir>/~/Documents/a.html`.
 */
export function resolveWorkspaceFilePath(
  filePath: string,
  workdir?: string,
): string {
  if (!filePath) return filePath;
  const normalized = filePath.replace(/\\/g, "/");
  if (normalized === "~" || normalized.startsWith("~/")) return normalized;
  if (/^([a-zA-Z]:\/|\/)/.test(normalized)) return filePath;
  if (!workdir) return filePath;
  const wd = workdir.replace(/\\/g, "/").replace(/\/+$/, "");
  const rel = normalized.replace(/^\.\/+/, "").replace(/^\/+/, "");
  return `${wd}/${rel}`;
}

/**
 * Short display name for a file: the basename, extended with one parent
 * directory at a time when several files in the same group share the label,
 * so names stay unique without showing the full path.
 *
 * `paths` is the full set of paths rendered together (e.g. one turn's
 * snapshots); `path` is the one to label. Returns e.g. "ChatApp.tsx" or
 * "components/ChatApp.tsx" when another ChatApp.tsx exists.
 */
export function displayFileName(path: string, paths: string[]): string {
  if (!path) return path;
  const norm = path.replace(/\\/g, "/");
  const segs = norm.split("/").filter(Boolean);
  for (let depth = 1; depth <= segs.length; depth++) {
    const candidate = segs.slice(-depth).join("/");
    const peers = paths.filter((p) => {
      if (p === path) return false;
      return (
        p.replace(/\\/g, "/").split("/").filter(Boolean).slice(-depth).join("/") ===
        candidate
      );
    });
    if (peers.length === 0) return candidate;
  }
  return norm;
}
