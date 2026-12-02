import { describe, it, expect, afterEach } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { ShellProcessReaper } from "../../src/managers/shellProcessReaper.js";

const POSIX = process.platform !== "win32";

function waitForExit(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve) => child.once("exit", (code) => resolve(code)));
}

function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 3000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return predicate();
}

/** A detached shell that leaves a long-lived child in its process group. */
async function spawnShellLeavingChild(): Promise<number> {
  const child = spawn("sh", ["-c", "sleep 30 & exit 0"], {
    detached: true,
    stdio: ["ignore", "ignore", "ignore"],
  });
  await waitForExit(child);
  const pgid = child.pid!;
  // The shell exits right after forking sleep; give the child a moment to be
  // reparented while keeping the group id.
  await waitUntil(() => groupAlive(pgid));
  return pgid;
}

describe.skipIf(!POSIX)("ShellProcessReaper", () => {
  const reapers: ShellProcessReaper[] = [];

  afterEach(() => {
    for (const reaper of reapers) {
      reaper.reap();
      reaper.dispose();
    }
    reapers.length = 0;
  });

  it("records a group whose shell exited with a child still inside", async () => {
    const pgid = await spawnShellLeavingChild();
    const reaper = new ShellProcessReaper();
    reapers.push(reaper);

    reaper.noteExitedShell({
      pgid,
      detached: true,
      originId: "tool-1",
      command: "sleep 30 &",
    });

    expect(reaper.getRecordedGroups()).toHaveLength(1);
    expect(reaper.getRecordedGroups()[0]).toMatchObject({
      pgid,
      originId: "tool-1",
    });

    // Clean up the stray sleep.
    process.kill(-pgid, "SIGKILL");
  });

  it("reaps a recorded group on destroy", async () => {
    const pgid = await spawnShellLeavingChild();
    const reaper = new ShellProcessReaper();
    reapers.push(reaper);

    reaper.noteExitedShell({
      pgid,
      detached: true,
      originId: "tool-2",
      command: "sleep 30 &",
    });
    expect(groupAlive(pgid)).toBe(true);

    reaper.reap();

    expect(await waitUntil(() => !groupAlive(pgid))).toBe(true);
    expect(reaper.getRecordedGroups()).toHaveLength(0);
  });

  it("does not record a shell that did not lead its own group", async () => {
    const pgid = await spawnShellLeavingChild();
    const reaper = new ShellProcessReaper();
    reapers.push(reaper);

    reaper.noteExitedShell({
      pgid,
      detached: false,
      originId: "tool-3",
      command: "sleep 30 &",
    });

    expect(reaper.getRecordedGroups()).toHaveLength(0);
    process.kill(-pgid, "SIGKILL");
  });

  it("never records the host's own group or an invalid pgid", () => {
    const reaper = new ShellProcessReaper();
    reapers.push(reaper);

    reaper.noteExitedShell({
      pgid: process.pid,
      detached: true,
      originId: "tool-4",
      command: "self",
    });
    reaper.noteExitedShell({
      pgid: 1,
      detached: true,
      originId: "tool-5",
      command: "init",
    });

    expect(reaper.getRecordedGroups()).toHaveLength(0);
  });
});
