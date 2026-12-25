/**
 * Git worktree helpers. New trees live under `~/.muse-work/worktrees/<name>`
 * (or the configured MUSE_HOME_DIR). Existing trees under
 * `<repo>/.muse-work/worktrees` or the legacy `<repo>/.wave/worktrees` are
 * reused. `.wave/worktrees` is kept for backwards compatibility.
 */

import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { getMuseHomeDir } from "@muse-work/provider";

const execFileAsync = promisify(execFile);

export type ServerWorktree = {
  path: string;
  name: string;
  branch: string;
  baseBranch: string;
  repoRoot: string;
};

export interface WorktreeSession extends ServerWorktree {
  isNew: boolean;
}

const VALID_SEGMENT = /^[a-zA-Z0-9._-]+$/;
const MAX_NAME_LEN = 64;

const ADJECTIVES = ["gentle", "swift", "calm", "bold", "bright", "quiet"];
const NOUNS = ["pike", "river", "cloud", "fox", "deer", "breeze"];

/** Random adjective-noun-number slug for worktree names. */
export function worktreeName(): string {
  const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)] ?? "calm";
  const noun = NOUNS[Math.floor(Math.random() * NOUNS.length)] ?? "river";
  const n = Math.floor(Math.random() * 900) + 100;
  return `${adj}-${noun}-${n}`;
}

export function getMuseWorktreesRoot(home = os.homedir()): string {
  return path.join(getMuseHomeDir(home), "worktrees");
}

/** Prefer an existing tree (home, then in-repo Muse, then legacy Wave). */
export function resolveWorktreePath(
  name: string,
  repoRoot: string,
  home = os.homedir(),
): string {
  const next = path.join(getMuseWorktreesRoot(home), name);
  const inRepoMuse = path.join(repoRoot, ".muse-work", "worktrees", name);
  const legacyWave = path.join(repoRoot, ".wave", "worktrees", name);
  if (fs.existsSync(next)) return next;
  if (fs.existsSync(inRepoMuse)) return inRepoMuse;
  if (fs.existsSync(legacyWave)) return legacyWave;
  return next;
}

export function validateWorktreeSlug(name: string): void {
  if (name.length > MAX_NAME_LEN) {
    throw new Error(
      `Invalid worktree name: "${name}" must be ${MAX_NAME_LEN} characters or fewer`,
    );
  }
  for (const segment of name.split("/")) {
    if (
      !segment ||
      segment === "." ||
      segment === ".." ||
      !VALID_SEGMENT.test(segment)
    ) {
      throw new Error(
        `Invalid worktree name: "${name}" segments must be non-empty [a-zA-Z0-9._-]`,
      );
    }
  }
}

function gitSync(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export function getGitMainRepoRoot(cwd: string): string {
  try {
    const porcelain = gitSync(cwd, ["worktree", "list", "--porcelain"]);
    const first = porcelain.split("\n").find((l) => l.startsWith("worktree "));
    if (first) return first.slice("worktree ".length).trim();
  } catch {
    // fall through
  }
  return gitSync(cwd, ["rev-parse", "--show-toplevel"]);
}

export function getDefaultRemoteBranch(cwd: string): string {
  try {
    const ref = gitSync(cwd, [
      "symbolic-ref",
      "--short",
      "refs/remotes/origin/HEAD",
    ]);
    if (ref) return ref;
  } catch {
    // fall through
  }
  for (const candidate of ["origin/main", "origin/master", "main", "master"]) {
    try {
      gitSync(cwd, ["rev-parse", "--verify", candidate]);
      return candidate;
    } catch {
      // try the next ref
    }
  }
  return "HEAD";
}

export async function createWorktree(
  name: string,
  cwd: string,
  options?: { baseBranch?: string; home?: string; branch?: string },
): Promise<WorktreeSession> {
  validateWorktreeSlug(name);
  const repoRoot = getGitMainRepoRoot(cwd);
  const worktreePath = resolveWorktreePath(name, repoRoot, options?.home);
  const branchName = options?.branch?.trim() || `worktree-${name}`;
  const resolvedBaseBranch = options?.baseBranch || getDefaultRemoteBranch(cwd);

  fs.mkdirSync(path.dirname(worktreePath), { recursive: true });

  if (fs.existsSync(worktreePath)) {
    return {
      name,
      path: worktreePath,
      branch: branchName,
      baseBranch: resolvedBaseBranch,
      repoRoot,
      isNew: false,
    };
  }

  try {
    await execFileAsync(
      "git",
      ["worktree", "add", "-b", branchName, worktreePath, resolvedBaseBranch],
      { cwd: repoRoot },
    );
  } catch (error: unknown) {
    const stderr =
      (error as { stderr?: Buffer | string }).stderr?.toString() || "";
    if (stderr.includes("already exists")) {
      await execFileAsync("git", ["worktree", "add", worktreePath, branchName], {
        cwd: repoRoot,
      });
    } else if (
      !options?.baseBranch &&
      (stderr.includes("not a valid object name") ||
        stderr.includes("unknown revision") ||
        stderr.includes("invalid reference"))
    ) {
      await execFileAsync("git", ["worktree", "add", "-b", branchName, worktreePath, "HEAD"], {
        cwd: repoRoot,
      });
    } else {
      throw new Error(
        `Failed to create worktree: ${(error as Error).message}\n${stderr}`,
      );
    }
  }

  return {
    name,
    path: worktreePath,
    branch: branchName,
    baseBranch: resolvedBaseBranch,
    repoRoot,
    isNew: true,
  };
}

export async function removeWorktree(session: {
  path: string;
  branch: string;
  repoRoot: string;
}): Promise<void> {
  try {
    await execFileAsync("git", ["worktree", "remove", "--force", session.path], {
      cwd: session.repoRoot,
    });
  } catch (error) {
    console.error(
      `Failed to remove worktree: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    await execFileAsync("git", ["branch", "-D", session.branch], {
      cwd: session.repoRoot,
    });
  } catch {
    // branch may already be gone
  }
}

/** Create a worktree for the assistant/Issue flows (no desktop required). */
export async function createServerWorktree(args: {
  home: string;
  workdir: string;
  baseBranch?: string;
  name?: string;
  branch?: string;
}): Promise<ServerWorktree> {
  const name = args.name ?? worktreeName();
  const created = await createWorktree(name, args.workdir, {
    baseBranch: args.baseBranch,
    ...(args.branch ? { branch: args.branch } : {}),
    home: args.home,
  });
  return {
    path: created.path,
    name: created.name,
    branch: created.branch,
    baseBranch: created.baseBranch,
    repoRoot: created.repoRoot,
  };
}
