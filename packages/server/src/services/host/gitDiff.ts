/**
 * Local read-only workspace git-diff for the desktop diff panel.
 */

import { execFile } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { promisify } from "util";
import { getDefaultRemoteBranch } from "../gitWorktree.js";

const execFileAsync = promisify(execFile);

export type WorkspaceFileStatus =
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "untracked";

export interface WorkspaceDiffFile {
  path: string;
  status: WorkspaceFileStatus;
  oldPath?: string;
  additions: number;
  deletions: number;
  hunks: string;
  truncated: boolean;
  binary: boolean;
}

export type WorkspaceDiffResult =
  | { kind: "not-a-repo" }
  | { kind: "error"; message: string }
  | { kind: "ok"; files: WorkspaceDiffFile[]; baseRef?: string };

export interface GitCommitSummary {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  date: string;
}

export type ListCommitsResult =
  | { kind: "not-a-repo" }
  | { kind: "ok"; commits: GitCommitSummary[] };

/** Well-known hash of the empty tree; used to diff a root commit. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const RECENT_COMMIT_LIMIT = 50;

export const MAX_DIFF_LINES = 2000;
const MAX_UNTRACKED_BYTES = 2 * 1024 * 1024;
const GIT_BUFFER = 16 * 1024 * 1024;

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
    encoding: "utf-8",
    maxBuffer: GIT_BUFFER,
  });
  return stdout;
}

interface StatusEntry {
  path: string;
  oldPath?: string;
  status: WorkspaceFileStatus;
}

function parseNameStatusZ(z: string): StatusEntry[] {
  const parts = z.split("\0");
  const entries: StatusEntry[] = [];
  for (let i = 0; i < parts.length; i++) {
    const token = parts[i];
    if (!token) continue;
    const code = token[0];
    if (code === "R" || code === "C") {
      const oldPath = parts[++i] ?? "";
      const filePath = parts[++i] ?? "";
      if (!filePath) continue;
      entries.push({ path: filePath, oldPath, status: "renamed" });
      continue;
    }
    const filePath = parts[++i] ?? "";
    if (!filePath) continue;
    const status: WorkspaceFileStatus =
      code === "A" ? "added" : code === "D" ? "deleted" : "modified";
    entries.push({ path: filePath, status });
  }
  return entries;
}

/** Reject option-like or whitespace revisions before they reach git. */
function isSafeRev(rev: string): boolean {
  return rev.length > 0 && rev.length <= 200 && !rev.startsWith("-") && !/[\0\s]/.test(rev);
}

/** Branch names and commit ids. Ranges and pathspecs stay out of the base ref. */
function isBranchRef(rev: string): boolean {
  return isSafeRev(rev) && !rev.includes("..") && !/[\^~:?*[\\]/.test(rev);
}

function parsePorcelain(z: string): StatusEntry[] {
  const entries: StatusEntry[] = [];
  const parts = z.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (!rec) continue;
    const x = rec[0];
    const y = rec[1];
    const p = rec.slice(3);
    if (x === "R" || y === "R" || x === "C" || y === "C") {
      const oldPath = parts[++i] ?? "";
      entries.push({ path: p, oldPath, status: "renamed" });
      continue;
    }
    const status: WorkspaceFileStatus =
      x === "?"
        ? "untracked"
        : x === "A" || y === "A"
          ? "added"
          : x === "D" || y === "D"
            ? "deleted"
            : "modified";
    entries.push({ path: p, status });
  }
  return entries;
}

function truncateHunks(hunks: string): { hunks: string; truncated: boolean } {
  const lines = hunks.split("\n");
  if (lines.length <= MAX_DIFF_LINES) return { hunks, truncated: false };
  return { hunks: lines.slice(0, MAX_DIFF_LINES).join("\n"), truncated: true };
}

async function diffForTracked(
  repoRoot: string,
  base: string[],
  entry: StatusEntry,
): Promise<WorkspaceDiffFile> {
  const num = await git(repoRoot, [
    "diff",
    ...base,
    "--numstat",
    "--",
    entry.path,
  ]).catch(() => "");
  const m = num.split("\n")[0]?.match(/^(\d+|-)\t(\d+|-)\t/);
  const binary = m ? m[1] === "-" : false;
  const additions = m && m[1] !== "-" ? parseInt(m[1], 10) : 0;
  const deletions = m && m[2] !== "-" ? parseInt(m[2], 10) : 0;

  let hunks = "";
  let truncated = false;
  if (!binary) {
    const patch = await git(repoRoot, ["diff", ...base, "--", entry.path]).catch(
      () => "",
    );
    const at = patch.indexOf("@@");
    const body = at === -1 ? "" : patch.slice(at).trimEnd();
    ({ hunks, truncated } = truncateHunks(body));
  }
  return {
    path: entry.path,
    status: entry.status,
    oldPath: entry.oldPath,
    additions,
    deletions,
    hunks,
    truncated,
    binary,
  };
}

const UNREADABLE: Omit<WorkspaceDiffFile, "path" | "status"> = {
  additions: 0,
  deletions: 0,
  hunks: "",
  truncated: false,
  binary: true,
};

async function diffForUntracked(
  repoRoot: string,
  entry: StatusEntry,
): Promise<WorkspaceDiffFile> {
  const full = path.join(repoRoot, entry.path);
  try {
    const st = await fs.promises.stat(full);
    if (!st.isFile() || st.size > MAX_UNTRACKED_BYTES) {
      return { path: entry.path, status: "untracked", ...UNREADABLE };
    }
    const buf = await fs.promises.readFile(full);
    if (buf.subarray(0, 8192).includes(0)) {
      return { path: entry.path, status: "untracked", ...UNREADABLE };
    }
    const lines = buf.toString("utf-8").split("\n");
    if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    const truncated = lines.length > MAX_DIFF_LINES;
    const shown = truncated ? lines.slice(0, MAX_DIFF_LINES) : lines;
    return {
      path: entry.path,
      status: "untracked",
      additions: lines.length,
      deletions: 0,
      hunks: shown.map((l) => `+${l}`).join("\n"),
      truncated,
      binary: false,
    };
  } catch {
    return { path: entry.path, status: "untracked", ...UNREADABLE };
  }
}

export async function getWorkspaceDiff(cwd: string): Promise<WorkspaceDiffResult> {
  try {
    await git(cwd, ["rev-parse", "--is-inside-work-tree"]);
  } catch {
    return { kind: "not-a-repo" };
  }

  const root =
    (await git(cwd, ["rev-parse", "--show-toplevel"]).catch(() => "")).trim() ||
    cwd;

  const hasHead = await git(cwd, ["rev-parse", "--verify", "HEAD"]).then(
    () => true,
    () => false,
  );
  const base = hasHead ? ["HEAD"] : ["--cached"];

  const status = await git(cwd, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
  ]).catch(() => "");
  const entries = parsePorcelain(status);

  const files: WorkspaceDiffFile[] = [];
  for (const entry of entries) {
    files.push(
      entry.status === "untracked"
        ? await diffForUntracked(root, entry)
        : await diffForTracked(root, base, entry),
    );
  }
  return { kind: "ok", files };
}

async function firstResolvableRef(
  cwd: string,
  refs: Array<string | undefined>,
): Promise<string | null> {
  const seen = new Set<string>();
  for (const ref of refs) {
    if (!ref || seen.has(ref) || !isBranchRef(ref)) continue;
    seen.add(ref);
    try {
      await git(cwd, [
        "rev-parse",
        "--verify",
        "--end-of-options",
        `${ref}^{commit}`,
      ]);
      return ref;
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

/**
 * Where the current branch was cut from. `git worktree add -b` and
 * `git checkout -b <name> <start>` record `branch: Created from <start>`.
 * A bare `checkout -b` records `Created from HEAD`; the reflog sha is that
 * start commit.
 */
async function resolveCreatedFrom(
  cwd: string,
): Promise<{ ref?: string; sha?: string } | null> {
  let branch = "";
  try {
    branch = (await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  } catch {
    return null;
  }
  if (!branch || branch === "HEAD" || !isBranchRef(branch)) return null;

  let log = "";
  try {
    log = await git(cwd, ["reflog", "show", "--format=%H%x1f%gs", branch]);
  } catch {
    return null;
  }
  const oldest = log.split("\n").filter(Boolean).at(-1);
  if (!oldest) return null;
  const [sha, subject] = oldest.split("\x1f");
  const from = subject?.match(/^branch: Created from (.+)$/)?.[1]?.trim();
  const startSha = sha && isBranchRef(sha) ? sha : undefined;
  if (from && from !== "HEAD" && isBranchRef(from)) {
    return { ref: from, sha: startSha };
  }
  return startSha ? { sha: startSha } : null;
}

async function resolveBranchBase(
  cwd: string,
  preferred?: string,
): Promise<string | null> {
  let current = "";
  try {
    current = (await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  } catch {
    current = "";
  }
  const created = await resolveCreatedFrom(cwd);
  const named = await firstResolvableRef(cwd, [created?.ref]);
  if (named) return named;
  // `checkout -b` records "Created from HEAD". That commit is the cut point;
  // don't replace it with the repo's default branch.
  if (created?.sha) {
    const sha = await firstResolvableRef(cwd, [created.sha]);
    if (sha) return sha;
  }
  const recorded =
    preferred && preferred !== "HEAD" && preferred !== current
      ? preferred
      : undefined;
  return firstResolvableRef(cwd, [
    recorded,
    getDefaultRemoteBranch(cwd),
    "origin/main",
    "origin/master",
    "main",
    "master",
  ]);
}

/**
 * Worktree vs the fork point with the branch this one was cut from
 * (committed + uncommitted). `preferred` is the session's recorded base,
 * used when the branch reflog no longer has the start point.
 */
export async function getBranchDiff(
  cwd: string,
  options?: { baseBranch?: string },
): Promise<WorkspaceDiffResult> {
  try {
    await git(cwd, ["rev-parse", "--is-inside-work-tree"]);
  } catch {
    return { kind: "not-a-repo" };
  }

  const root =
    (await git(cwd, ["rev-parse", "--show-toplevel"]).catch(() => "")).trim() ||
    cwd;
  const baseRef = await resolveBranchBase(cwd, options?.baseBranch);
  if (!baseRef) return { kind: "error", message: "找不到基准分支" };

  let mergeBase = "";
  try {
    mergeBase = (await git(cwd, ["merge-base", "HEAD", baseRef])).trim();
  } catch {
    return { kind: "error", message: "找不到基准分支" };
  }
  if (!isSafeRev(mergeBase)) return { kind: "error", message: "找不到基准分支" };

  const diffBase = ["-M", mergeBase];
  let nameStatus = "";
  try {
    nameStatus = await git(root, ["diff", "--name-status", "-z", ...diffBase]);
  } catch (err) {
    return {
      kind: "error",
      message: err instanceof Error ? err.message : "无法读取差异",
    };
  }

  const entries = parseNameStatusZ(nameStatus);
  const status = await git(root, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
  ]).catch(() => "");
  for (const entry of parsePorcelain(status)) {
    if (entry.status === "untracked") entries.push(entry);
  }

  const files: WorkspaceDiffFile[] = [];
  for (const entry of entries) {
    files.push(
      entry.status === "untracked"
        ? await diffForUntracked(root, entry)
        : await diffForTracked(root, diffBase, entry),
    );
  }
  return { kind: "ok", files, baseRef: shortBranchName(baseRef) };
}

function shortBranchName(ref: string): string {
  return ref.replace(/^refs\/remotes\//, "").replace(/^refs\/heads\//, "");
}

export async function listRecentCommits(
  cwd: string,
  limit = RECENT_COMMIT_LIMIT,
): Promise<ListCommitsResult> {
  try {
    await git(cwd, ["rev-parse", "--is-inside-work-tree"]);
  } catch {
    return { kind: "not-a-repo" };
  }

  const n = Math.min(Math.max(Math.floor(limit), 1), 100);
  let out = "";
  try {
    out = await git(cwd, [
      "log",
      "-z",
      "-n",
      String(n),
      "--pretty=format:%H%x1f%h%x1f%s%x1f%an%x1f%cI",
    ]);
  } catch {
    return { kind: "ok", commits: [] };
  }

  const commits: GitCommitSummary[] = [];
  for (const rec of out.split("\0")) {
    if (!rec) continue;
    const [hash, shortHash, subject, author, date] = rec.split("\x1f");
    if (!hash || !shortHash) continue;
    commits.push({
      hash,
      shortHash,
      subject: subject ?? "",
      author: author ?? "",
      date: date ?? "",
    });
  }
  return { kind: "ok", commits };
}

/** One commit's own patch against its parent. Root commits diff the empty tree. */
export async function getCommitDiff(
  cwd: string,
  rev: string,
): Promise<WorkspaceDiffResult> {
  try {
    await git(cwd, ["rev-parse", "--is-inside-work-tree"]);
  } catch {
    return { kind: "not-a-repo" };
  }
  if (!isSafeRev(rev)) return { kind: "error", message: "找不到该提交" };

  const root =
    (await git(cwd, ["rev-parse", "--show-toplevel"]).catch(() => "")).trim() ||
    cwd;

  let resolved: string;
  try {
    resolved = (
      await git(cwd, [
        "rev-parse",
        "--verify",
        "--end-of-options",
        `${rev}^{commit}`,
      ])
    ).trim();
  } catch {
    return { kind: "error", message: "找不到该提交" };
  }

  let parent = resolved;
  try {
    parent = (
      await git(cwd, ["rev-parse", "--verify", "--end-of-options", `${resolved}^`])
    ).trim();
  } catch {
    parent = EMPTY_TREE;
  }
  const diffBase = ["-M", parent, resolved];

  let nameStatus = "";
  try {
    nameStatus = await git(root, ["diff", "--name-status", "-z", ...diffBase]);
  } catch (err) {
    return {
      kind: "error",
      message: err instanceof Error ? err.message : "无法读取差异",
    };
  }

  const entries = parseNameStatusZ(nameStatus);
  const files: WorkspaceDiffFile[] = [];
  for (const entry of entries) {
    files.push(await diffForTracked(root, diffBase, entry));
  }
  return { kind: "ok", files };
}

export type RevertWorkspaceDiffResult =
  | { ok: true }
  | { ok: false; error: string };

function resolveInsideRepo(repoRoot: string, rel: string): string | null {
  const root = path.resolve(repoRoot);
  const abs = path.resolve(root, rel);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (abs !== root && !abs.startsWith(prefix)) return null;
  return abs;
}

const MAX_SIDE_BYTES = 2 * 1024 * 1024;

export type DiffFileSides =
  | { oldContent: string; newContent: string }
  | { error: string };

function safeRepoRelative(rel: string): string | null {
  if (!rel || rel.includes("\0")) return null;
  const normalized = path.posix
    .normalize(rel.replace(/\\/g, "/"))
    .replace(/^\/+/, "");
  if (
    !normalized ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../")
  ) {
    return null;
  }
  return normalized;
}

function isDiffRev(rev: string): boolean {
  return isSafeRev(rev) && !rev.includes(":") && !rev.includes("..");
}

async function readGitBlob(
  repoRoot: string,
  rev: string,
  rel: string,
): Promise<string | null> {
  if (!isDiffRev(rev)) return null;
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-C", repoRoot, "show", "--end-of-options", `${rev}:${rel}`],
      { encoding: "utf-8", maxBuffer: GIT_BUFFER },
    );
    return stdout;
  } catch {
    return null;
  }
}

async function readWorktreeText(
  repoRoot: string,
  rel: string,
): Promise<string | null> {
  const abs = resolveInsideRepo(repoRoot, rel);
  if (!abs) return null;
  try {
    const st = await fs.promises.stat(abs);
    if (!st.isFile() || st.size > MAX_SIDE_BYTES) return null;
    const buf = await fs.promises.readFile(abs);
    if (buf.subarray(0, 8192).includes(0)) return null;
    return buf.toString("utf8");
  } catch {
    return null;
  }
}

/** Full old/new text so a collapsed diff gap can be expanded. */
export async function readDiffFileSides(
  cwd: string,
  input: {
    path: string;
    oldPath?: string;
    oldRev: string;
    newRev?: string;
    snapshotPath?: string;
  },
): Promise<DiffFileSides> {
  try {
    await git(cwd, ["rev-parse", "--is-inside-work-tree"]);
  } catch {
    return { error: "非 git 仓库" };
  }
  const root =
    (await git(cwd, ["rev-parse", "--show-toplevel"]).catch(() => "")).trim() ||
    cwd;
  const newRel = safeRepoRelative(path.isAbsolute(input.path) ? path.relative(root, input.path) : input.path);
  const oldRel = safeRepoRelative(input.oldPath || (path.isAbsolute(input.path) ? path.relative(root, input.path) : input.path));
  if (!newRel) return { error: "路径无效" };

  if (input.snapshotPath) {
    const snap = await readSnapshotText(input.snapshotPath);
    if (snap == null) return { error: "无法读取修改前的内容" };
    const next = (await readWorktreeText(root, newRel)) ?? "";
    if (snap.length > MAX_SIDE_BYTES || next.length > MAX_SIDE_BYTES) {
      return { error: "文件过大，无法展开" };
    }
    return { oldContent: snap, newContent: next };
  }

  if (!oldRel) return { error: "路径无效" };
  if (!isDiffRev(input.oldRev)) return { error: "版本无效" };
  if (input.newRev !== undefined && !isDiffRev(input.newRev)) {
    return { error: "版本无效" };
  }

  const oldContent = (await readGitBlob(root, input.oldRev, oldRel)) ?? "";
  const newContent =
    input.newRev !== undefined
      ? ((await readGitBlob(root, input.newRev, newRel)) ?? "")
      : ((await readWorktreeText(root, newRel)) ?? "");
  if (
    oldContent.length > MAX_SIDE_BYTES ||
    newContent.length > MAX_SIDE_BYTES
  ) {
    return { error: "文件过大，无法展开" };
  }
  return { oldContent, newContent };
}

function snapshotRoot(): string {
  const name = process.env.MUSE_HOME_DIR ?? ".muse-work";
  return path.join(os.homedir(), name, "file-history");
}

async function readSnapshotText(filePath: string): Promise<string | null> {
  const root = path.resolve(snapshotRoot());
  const abs = path.resolve(filePath);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (abs !== root && !abs.startsWith(prefix)) return null;
  try {
    const st = await fs.promises.stat(abs);
    if (!st.isFile() || st.size > MAX_SIDE_BYTES) return null;
    const buf = await fs.promises.readFile(abs);
    if (buf.subarray(0, 8192).includes(0)) return null;
    return buf.toString("utf8");
  } catch {
    return null;
  }
}

export async function revertWorkspaceDiff(
  cwd: string,
  paths?: string[],
): Promise<RevertWorkspaceDiffResult> {
  try {
    await git(cwd, ["rev-parse", "--is-inside-work-tree"]);
  } catch {
    return { ok: false, error: "非 git 仓库" };
  }

  const root =
    (await git(cwd, ["rev-parse", "--show-toplevel"]).catch(() => "")).trim() ||
    cwd;

  let status: string;
  try {
    status = await git(root, [
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
    ]);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  let entries = parsePorcelain(status);

  if (paths !== undefined) {
    for (const p of paths) {
      if (!resolveInsideRepo(root, p)) {
        return { ok: false, error: `非法路径：${p}` };
      }
    }
    const want = new Set(paths);
    entries = entries.filter((e) => want.has(e.path));
  }

  if (entries.length === 0) return { ok: true };

  const hasHead = await git(root, ["rev-parse", "--verify", "HEAD"]).then(
    () => true,
    () => false,
  );

  const trackedArgs: string[] = [];
  for (const entry of entries) {
    if (entry.status === "untracked") {
      const abs = resolveInsideRepo(root, entry.path);
      if (!abs) return { ok: false, error: `非法路径：${entry.path}` };
      try {
        await fs.promises.rm(abs, { recursive: true, force: true });
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
      continue;
    }
    const abs = resolveInsideRepo(root, entry.path);
    if (!abs) return { ok: false, error: `非法路径：${entry.path}` };
    trackedArgs.push(entry.path);
    if (entry.oldPath) {
      const oldAbs = resolveInsideRepo(root, entry.oldPath);
      if (!oldAbs) return { ok: false, error: `非法路径：${entry.oldPath}` };
      trackedArgs.push(entry.oldPath);
    }
  }

  if (trackedArgs.length > 0) {
    const restore = hasHead
      ? ["restore", "--source=HEAD", "--staged", "--worktree", "--", ...trackedArgs]
      : ["restore", "--staged", "--worktree", "--", ...trackedArgs];
    try {
      await git(root, restore);
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return { ok: true };
}
