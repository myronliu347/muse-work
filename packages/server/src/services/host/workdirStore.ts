import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getMuseHomeDir } from "@muse-work/provider";

export type HostWorkdirState = {
  workdir?: string;
  recentWorkdirs: string[];
};

/** Workdirs that should not enter the recent list. */
export function isTransientWorkdir(dir: string): boolean {
  const segments = dir.split(/[\\/]/).filter(Boolean);
  const stateDir = process.env.MUSE_HOME_DIR ?? ".muse-work";
  return segments.some(
    (seg, i) =>
      seg === stateDir ||
      (seg === ".wave" && segments[i + 1] === "worktrees"),
  );
}

export function getHostWorkdirStatePath(home = os.homedir()): string {
  return path.join(getMuseHomeDir(home), "workdirs.json");
}

export function loadHostWorkdirState(home = os.homedir()): HostWorkdirState {
  try {
    const raw = JSON.parse(
      fs.readFileSync(getHostWorkdirStatePath(home), "utf8"),
    ) as { workdir?: unknown; recentWorkdirs?: unknown };
    return {
      ...(typeof raw.workdir === "string" && raw.workdir
        ? { workdir: raw.workdir }
        : {}),
      recentWorkdirs: Array.isArray(raw.recentWorkdirs)
        ? raw.recentWorkdirs.filter(
            (p): p is string => typeof p === "string" && !isTransientWorkdir(p),
          )
        : [],
    };
  } catch {
    return { recentWorkdirs: [] };
  }
}

export function saveHostWorkdirState(
  home: string,
  state: HostWorkdirState,
): void {
  const file = getHostWorkdirStatePath(home);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    file,
    JSON.stringify(
      {
        ...(state.workdir ? { workdir: state.workdir } : {}),
        recentWorkdirs: state.recentWorkdirs,
      },
      null,
      2,
    ) + "\n",
    { encoding: "utf8", mode: 0o600 },
  );
}

export function rememberHostWorkdir(
  home: string,
  dir: string,
): HostWorkdirState {
  const state = loadHostWorkdirState(home);
  state.workdir = dir;
  if (!isTransientWorkdir(dir)) {
    state.recentWorkdirs = [
      dir,
      ...state.recentWorkdirs.filter((p) => p !== dir),
    ].slice(0, 10);
  }
  saveHostWorkdirState(home, state);
  return state;
}

export function removeRecentHostWorkdir(
  home: string,
  dir: string,
): HostWorkdirState {
  const state = loadHostWorkdirState(home);
  state.recentWorkdirs = state.recentWorkdirs.filter((p) => p !== dir);
  if (state.workdir === dir) {
    state.workdir = state.recentWorkdirs[0];
  }
  saveHostWorkdirState(home, state);
  return state;
}
