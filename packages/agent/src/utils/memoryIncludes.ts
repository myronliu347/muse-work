import * as fs from "node:fs/promises";
import * as path from "node:path";
import { homedir } from "node:os";
import { logger } from "./globalLogger.js";

/**
 * Trust tier of the memory file whose `@include` references are being
 * expanded. Only the project tier is scoped — see `isOutsideWorkdir`.
 */
export type MemoryIncludeTier = "user" | "project" | "local";

/** Hard cap on `@include` recursion; the memory file itself is depth 0. */
export const MAX_MEMORY_INCLUDE_DEPTH = 5;

/** A single `@include` target larger than this is skipped, not injected. */
export const MAX_MEMORY_INCLUDE_BYTES = 64 * 1024;

/**
 * Total `@include` content one memory load may inject. The per-file cap alone
 * still lets a memory file point at a dozen 60 KB files; this bounds the whole
 * expansion instead. Everything past it is skipped with a note.
 */
export const MAX_MEMORY_INCLUDE_TOTAL_BYTES = 512 * 1024;

/**
 * Extensions an `@include` may point at (the same set Claude Code accepts as
 * `TEXT_FILE_EXTENSIONS`). Anything else — images, PDFs, binaries, and paths
 * without an extension — is skipped so memory cannot be used to slurp bytes
 * into the context window.
 */
const TEXT_FILE_EXTENSIONS = new Set([
  // Markdown and text
  ".md",
  ".txt",
  ".text",
  // Data formats
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".xml",
  ".csv",
  // Web
  ".html",
  ".htm",
  ".css",
  ".scss",
  ".sass",
  ".less",
  // JavaScript/TypeScript
  ".js",
  ".ts",
  ".tsx",
  ".jsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
  // Python
  ".py",
  ".pyi",
  ".pyw",
  // Ruby
  ".rb",
  ".erb",
  ".rake",
  // Go
  ".go",
  // Rust
  ".rs",
  // Java/Kotlin/Scala
  ".java",
  ".kt",
  ".kts",
  ".scala",
  // C/C++
  ".c",
  ".cpp",
  ".cc",
  ".cxx",
  ".h",
  ".hpp",
  ".hxx",
  // C#
  ".cs",
  // Swift
  ".swift",
  // Shell
  ".sh",
  ".bash",
  ".zsh",
  ".fish",
  ".ps1",
  ".bat",
  ".cmd",
  // Config
  ".env",
  ".ini",
  ".cfg",
  ".conf",
  ".config",
  ".properties",
  // Database
  ".sql",
  ".graphql",
  ".gql",
  // Protocol
  ".proto",
  // Frontend frameworks
  ".vue",
  ".svelte",
  ".astro",
  // Templating
  ".ejs",
  ".hbs",
  ".pug",
  ".jade",
  // Other languages
  ".php",
  ".pl",
  ".pm",
  ".lua",
  ".r",
  ".R",
  ".dart",
  ".ex",
  ".exs",
  ".erl",
  ".hrl",
  ".clj",
  ".cljs",
  ".cljc",
  ".edn",
  ".hs",
  ".lhs",
  ".elm",
  ".ml",
  ".mli",
  ".f",
  ".f90",
  ".f95",
  ".for",
  // Build files
  ".cmake",
  ".make",
  ".makefile",
  ".gradle",
  ".sbt",
  // Documentation
  ".rst",
  ".adoc",
  ".asciidoc",
  ".org",
  ".tex",
  ".latex",
  // Lock files (often text-based)
  ".lock",
  // Misc
  ".log",
  ".diff",
  ".patch",
]);

/** One `@path` occurrence: the span in the content plus the raw path text. */
type IncludeReference = { start: number; end: number; rawPath: string };

/**
 * Scope shared by every memory file expanded in one memory load (the project,
 * user and personal layers of one combined read). Sharing it is what makes
 * "each file expands at most once" and the total byte budget hold across the
 * whole load instead of per layer.
 */
type MemoryIncludeLoad = {
  /** Real paths that already expanded in this load. */
  seen: Set<string>;
  /** Bytes of included file content injected so far in this load. */
  expandedBytes: number;
};

/** One memory file's expansion context: the shared load scope plus its tier. */
type MemoryIncludeState = {
  tier: MemoryIncludeTier;
  /**
   * Boundary for the `project` tier, and a fallback base for the source marker.
   * `null` for the user-level file, which belongs to no project.
   */
  workdir: string | null;
  load: MemoryIncludeLoad;
  /** Memoized `realpath(workdir)` — the trust check runs on real paths. */
  workdirRealPath?: string;
};

/**
 * Outcome of reading one memory layer off disk, before any `@include`
 * expansion. `missing` is a layer that simply has no file; `error` is a read
 * that failed (already logged) and must not be cached, so the next read
 * retries instead of pinning an empty memory.
 */
type MemorySource =
  | { kind: "content"; content: string; filePath: string }
  | { kind: "missing" }
  | { kind: "error" };

export function createMemoryIncludeLoad(): MemoryIncludeLoad {
  return { seen: new Set<string>(), expandedBytes: 0 };
}

export function createMemoryIncludeState(
  tier: MemoryIncludeTier,
  workdir: string | null,
  load: MemoryIncludeLoad,
): MemoryIncludeState {
  return { tier, workdir, load };
}

/** `fs.realpath`, or `null` when the path cannot be canonicalized. */
async function canonicalPathOrNull(targetPath: string): Promise<string | null> {
  try {
    return await fs.realpath(targetPath);
  } catch {
    return null;
  }
}

/** A line of the memory file, with its blockquote markers counted out. */
type MarkdownLine = {
  /** Offset of the line's first character. */
  start: number;
  /** Offset just past the line's last character (before the newline). */
  end: number;
  /** The line with leading `>` markers stripped, for block-level lookahead. */
  prose: string;
};

/** A line opening or continuing an indented code block (≥4 spaces or a tab). */
const INDENTED_CODE_LINE = /^(?: {4}|\t)/;

function splitMarkdownLines(content: string): MarkdownLine[] {
  const lines: MarkdownLine[] = [];
  let start = 0;
  for (;;) {
    const newlineIndex = content.indexOf("\n", start);
    const end = newlineIndex === -1 ? content.length : newlineIndex;
    lines.push({
      start,
      end,
      prose: stripBlockquoteMarkers(content.slice(start, end)),
    });
    if (newlineIndex === -1) return lines;
    start = newlineIndex + 1;
  }
}

/**
 * Remove blockquote markers (`>` plus one optional space), repeating so a
 * nested `> > ` quote unwraps too. Once stripped, a fence inside a quote looks
 * exactly like a top-level one — a quoted `> ``` ` block is still code.
 */
function stripBlockquoteMarkers(line: string): string {
  let rest = line;
  for (;;) {
    const marker = /^ {0,3}> ?/.exec(rest);
    if (!marker) return rest;
    rest = rest.slice(marker[0].length);
  }
}

/**
 * Mark the character spans an `@` reference must not be read from: fenced code
 * blocks, indented code blocks, HTML comments, and inline code spans.
 *
 * This is the dependency-free stand-in for Claude Code's `marked` lexer — our
 * memory files are plain markdown, so masking the span kinds the spec names is
 * enough. Unclosed `<!--` is deliberately left alone (a typo must not swallow
 * the rest of the file).
 */
function maskNonProseRegions(content: string): Uint8Array {
  const excluded = new Uint8Array(content.length);
  const lines = splitMarkdownLines(content);

  // Fenced code blocks: an opening line starts with ``` or ~~~ (optionally
  // indented, optionally with an info string); it closes on a line holding
  // nothing but the same character and at least as long a run.
  let fenceChar: string | null = null;
  let fenceLength = 0;

  // Indented code blocks: a run of lines indented by ≥4 spaces or a tab. Per
  // CommonMark such a block cannot interrupt a paragraph, so it opens only
  // after a blank line (or at the start of the file). That condition is also
  // what keeps a list item's 4-space continuation line — a `@path` somebody
  // really wants expanded — out of the mask.
  let inIndentedCode = false;
  let previousLineBlank = true;

  for (const line of lines) {
    const { prose } = line;
    const blank = prose.trim().length === 0;

    if (fenceChar !== null) {
      excluded.fill(1, line.start, line.end);
      const close = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(prose);
      if (
        close &&
        close[1][0] === fenceChar &&
        close[1].length >= fenceLength
      ) {
        fenceChar = null;
      }
      continue;
    }

    if (inIndentedCode && (blank || INDENTED_CODE_LINE.test(prose))) {
      excluded.fill(1, line.start, line.end);
      previousLineBlank = blank;
      continue;
    }
    inIndentedCode = false;

    if (!blank && previousLineBlank && INDENTED_CODE_LINE.test(prose)) {
      inIndentedCode = true;
      excluded.fill(1, line.start, line.end);
      previousLineBlank = false;
      continue;
    }

    const open = /^[ \t]*(`{3,}|~{3,})/.exec(prose);
    if (open) {
      fenceChar = open[1][0];
      fenceLength = open[1].length;
      excluded.fill(1, line.start, line.end);
      previousLineBlank = false;
      continue;
    }

    previousLineBlank = blank;
  }

  const commentPattern = /<!--[\s\S]*?-->/g;
  let comment: RegExpExecArray | null;
  while ((comment = commentPattern.exec(content)) !== null) {
    excluded.fill(1, comment.index, comment.index + comment[0].length);
  }

  for (const line of lines) {
    maskInlineCodeSpans(content, line.start, line.end, excluded);
  }

  return excluded;
}

/** Mask `` `…` `` spans within one line (a run closes on an equally long run). */
function maskInlineCodeSpans(
  content: string,
  start: number,
  end: number,
  excluded: Uint8Array,
): void {
  let index = start;
  while (index < end) {
    if (excluded[index] !== 0 || content[index] !== "`") {
      index += 1;
      continue;
    }
    let openingLength = 0;
    while (
      index + openingLength < end &&
      content[index + openingLength] === "`"
    ) {
      openingLength += 1;
    }
    let closingIndex = -1;
    let cursor = index + openingLength;
    while (cursor < end) {
      if (excluded[cursor] !== 0 || content[cursor] !== "`") {
        cursor += 1;
        continue;
      }
      let closingLength = 0;
      while (
        cursor + closingLength < end &&
        content[cursor + closingLength] === "`"
      ) {
        closingLength += 1;
      }
      if (closingLength === openingLength) {
        closingIndex = cursor;
        break;
      }
      cursor += closingLength;
    }
    if (closingIndex === -1) {
      index += openingLength;
      continue;
    }
    const spanEnd = closingIndex + openingLength;
    excluded.fill(1, index, spanEnd);
    index = spanEnd;
  }
}

/**
 * Collect every `@path` reference that sits in prose. `@` must start the line
 * or follow whitespace, so `foo@bar.com` never triggers.
 */
function findIncludeReferences(content: string): IncludeReference[] {
  const excluded = maskNonProseRegions(content);
  const references: IncludeReference[] = [];
  const pattern = /(?:^|\s)@((?:[^\s\\]|\\ )+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(content)) !== null) {
    const start = match.index + match[0].length - match[1].length - 1;
    const end = match.index + match[0].length;
    let masked = false;
    for (let i = start; i < end; i += 1) {
      if (excluded[i] !== 0) {
        masked = true;
        break;
      }
    }
    if (masked) continue;
    references.push({ start, end, rawPath: match[1] });
  }
  return references;
}

/** What a raw `@…` token turned out to be. */
type IncludeTargetResolution =
  /** A path worth resolving (`@path`, `@./path`, `@~/path`, `@/abs`). */
  | { kind: "path"; targetPath: string }
  /** Only an anchor was left once `#fragment` was dropped (`@#setup`). */
  | { kind: "empty" }
  /** Not a path at all (`@%TEMP%`, `@*`, …) — the token stays prose. */
  | { kind: "prose" };

/**
 * Turn the raw text after `@` into an absolute path, or report why it is not
 * one. `#heading` is an anchor (dropped), `\ ` is an escaped space, and a bare
 * `@path` is relative to the memory file like `@./path`.
 */
function resolveIncludePath(
  rawPath: string,
  filePath: string,
): IncludeTargetResolution {
  const anchorIndex = rawPath.indexOf("#");
  let target = anchorIndex === -1 ? rawPath : rawPath.slice(0, anchorIndex);
  target = target.replace(/\\ /g, " ");
  if (target.length === 0) return { kind: "empty" };

  if (target === "~") return { kind: "path", targetPath: homedir() };
  if (target.startsWith("~/")) {
    return { kind: "path", targetPath: path.join(homedir(), target.slice(2)) };
  }

  const baseDir = path.dirname(filePath);
  if (path.isAbsolute(target)) {
    return { kind: "path", targetPath: path.resolve(target) };
  }
  if (target.startsWith("./") || target.startsWith("../")) {
    return { kind: "path", targetPath: path.resolve(baseDir, target) };
  }
  // Anything else starting with a path-ish character is a bare relative path;
  // `@#`, `@%`, `@*` and friends stay prose.
  if (/^[a-zA-Z0-9._-]/.test(target)) {
    return { kind: "path", targetPath: path.resolve(baseDir, target) };
  }
  return { kind: "prose" };
}

function isInsideDirectory(baseDir: string, targetPath: string): boolean {
  const relative = path.relative(baseDir, targetPath);
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
}

/**
 * Whether `targetPath` is outside the trusted area for this memory file.
 *
 * Only the project tier is scoped: `<workdir>/AGENTS.md` is committed to the
 * repository and may have been written by somebody else, so it must not be
 * able to point the agent at this machine's private files. User memory
 * (`~/.muse-work/AGENTS.md`) and the personal `AGENTS.local.md` are private to this
 * user and may reference anything.
 */
async function isOutsideWorkdir(
  targetPath: string,
  state: MemoryIncludeState,
): Promise<boolean> {
  if (state.tier !== "project" || state.workdir === null) return false;
  if (state.workdirRealPath === undefined) {
    // A workdir that cannot be canonicalized (deleted, unreadable) falls back
    // to the lexical path so the confinement check still runs — it must not be
    // skipped just because the boundary itself became unresolvable.
    state.workdirRealPath =
      (await canonicalPathOrNull(state.workdir)) ?? path.resolve(state.workdir);
  }
  // Compare real paths on both sides: a symlinked workdir (`/tmp` on macOS is
  // `/private/tmp`) would otherwise make every existing include look outside.
  const canonicalTarget =
    (await canonicalPathOrNull(targetPath)) ?? targetPath;
  return !isInsideDirectory(state.workdirRealPath, canonicalTarget);
}

/**
 * Render an include target for the source marker: relative to the including
 * file's directory when possible, then to the workdir, then to `~`, and
 * absolute as the last resort. Forward slashes keep the marker identical
 * across platforms.
 */
function toIncludeDisplayPath(
  targetPath: string,
  filePath: string,
  state: MemoryIncludeState,
): string {
  const bases: { base: string; prefix: string }[] = [
    { base: path.dirname(filePath), prefix: "" },
  ];
  if (state.workdir !== null) bases.push({ base: state.workdir, prefix: "" });
  bases.push({ base: homedir(), prefix: "~/" });

  for (const { base, prefix } of bases) {
    const relative = path.relative(base, targetPath);
    if (relative.length === 0) continue;
    if (relative.startsWith("..") || path.isAbsolute(relative)) continue;
    return prefix + relative.split(path.sep).join("/");
  }
  return targetPath;
}

type IncludeTargetResult =
  | { kind: "included"; content: string }
  | { kind: "skipped"; reason: string }
  | { kind: "duplicate" };

/**
 * Check, read and recursively expand one `@include` target. Every rejection
 * carries a reason so the caller can leave a visible note; a failure here can
 * never drop the rest of the memory file.
 */
async function expandIncludeTarget(
  targetPath: string,
  state: MemoryIncludeState,
  depth: number,
): Promise<IncludeTargetResult> {
  if (depth > MAX_MEMORY_INCLUDE_DEPTH) {
    return { kind: "skipped", reason: "max depth reached" };
  }

  // Checked before touching the disk (so `@~/x` reports `outside workdir` even
  // when the target does not exist) and again on the real path below (so a
  // symlink cannot smuggle the project tier out of the workdir).
  if (await isOutsideWorkdir(path.resolve(targetPath), state)) {
    return { kind: "skipped", reason: "outside workdir" };
  }

  let realPath: string;
  try {
    realPath = await fs.realpath(targetPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return {
      kind: "skipped",
      reason:
        code === "ENOENT" || code === "ENOTDIR" ? "not found" : "read failed",
    };
  }

  if (await isOutsideWorkdir(realPath, state)) {
    return { kind: "skipped", reason: "outside workdir" };
  }

  // Only a target that actually expanded counts as seen: a reference that
  // failed has to leave its own note every time it appears, not go silent on
  // the second occurrence.
  if (state.load.seen.has(realPath)) return { kind: "duplicate" };

  if (!TEXT_FILE_EXTENSIONS.has(path.extname(realPath).toLowerCase())) {
    return { kind: "skipped", reason: "not a text file" };
  }

  let size: number;
  let isDirectory: boolean;
  try {
    const stats = await fs.stat(realPath);
    size = stats.size;
    isDirectory = stats.isDirectory();
  } catch {
    return { kind: "skipped", reason: "read failed" };
  }
  if (isDirectory) return { kind: "skipped", reason: "not a file" };
  if (size > MAX_MEMORY_INCLUDE_BYTES) {
    return { kind: "skipped", reason: "too large" };
  }
  if (state.load.expandedBytes + size > MAX_MEMORY_INCLUDE_TOTAL_BYTES) {
    return { kind: "skipped", reason: "total size limit reached" };
  }

  let raw: string;
  try {
    raw = await fs.readFile(realPath, "utf-8");
  } catch {
    return { kind: "skipped", reason: "read failed" };
  }

  // Marked before recursing, so a file that (directly or through a chain)
  // includes itself stops instead of looping.
  state.load.seen.add(realPath);
  state.load.expandedBytes += size;

  return {
    kind: "included",
    content: await expandMemoryIncludes(raw, realPath, state, depth),
  };
}

/**
 * Expand the `@include` references of one memory file.
 *
 * Every successfully resolved reference is appended as its own block after the
 * including file's content (never substituted in place — the prose stays
 * readable), with a `<!-- @include: path -->` marker naming its source. A
 * reference that cannot be expanded is replaced *in place* by a one-line
 * `<!-- @include skipped: path — reason -->` note.
 *
 * `depth` is the depth of `filePath` itself: the memory file is 0, a file it
 * includes is 1, and so on up to `MAX_MEMORY_INCLUDE_DEPTH`.
 */
export async function expandMemoryIncludes(
  content: string,
  filePath: string,
  state: MemoryIncludeState,
  depth = 0,
): Promise<string> {
  const references = findIncludeReferences(content);
  if (references.length === 0) return content;

  if (depth === 0) {
    // The memory file itself counts as processed, so a file that (directly or
    // through a chain) includes itself stops instead of looping.
    const selfPath = await canonicalPathOrNull(filePath);
    if (selfPath !== null) state.load.seen.add(selfPath);
  }

  const notes: { start: number; end: number; text: string }[] = [];
  let blocks = "";
  let included = 0;
  let skipped = 0;

  for (const reference of references) {
    const resolution = resolveIncludePath(reference.rawPath, filePath);
    if (resolution.kind === "prose") continue;
    if (resolution.kind === "empty") {
      // An anchor-only reference (`@#setup`) points nowhere: say so instead of
      // dropping it silently, then leave the rest of the file alone.
      skipped += 1;
      notes.push({
        start: reference.start,
        end: reference.end,
        text: `<!-- @include skipped: @${reference.rawPath} — empty path -->`,
      });
      continue;
    }

    const targetPath = resolution.targetPath;
    const result = await expandIncludeTarget(targetPath, state, depth + 1);
    if (result.kind === "included") {
      included += 1;
      const displayPath = toIncludeDisplayPath(targetPath, filePath, state);
      blocks += `\n\n<!-- @include: ${displayPath} -->\n\n${result.content.trim()}`;
      continue;
    }
    if (result.kind === "duplicate") continue;

    skipped += 1;
    const displayPath = toIncludeDisplayPath(targetPath, filePath, state);
    notes.push({
      start: reference.start,
      end: reference.end,
      text: `<!-- @include skipped: ${displayPath} — ${result.reason} -->`,
    });
  }

  // Apply the in-place notes back to front so earlier offsets stay valid.
  let expanded = content;
  for (let i = notes.length - 1; i >= 0; i -= 1) {
    const note = notes[i];
    expanded =
      expanded.slice(0, note.start) + note.text + expanded.slice(note.end);
  }

  if (included > 0) {
    logger.debug("Expanded memory @include references", {
      filePath,
      tier: state.tier,
      included,
      skipped,
    });
    return expanded + blocks;
  }
  return expanded;
}

