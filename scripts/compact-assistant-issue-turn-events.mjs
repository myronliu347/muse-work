#!/usr/bin/env node
/**
 * One-off repair: collapse repeated issue-turn events in the assistant chat log.
 *
 * An expired login used to make the issue dispatcher re-dispatch a failed turn
 * forever. Every settle appended one identical `issue-turn` line. Tens of
 * thousands of those pushed the real conversation out of the first page, and
 * the assistant page only loads older lines when its log can scroll — so the
 * chat history looked empty.
 *
 * Consecutive `issue-turn` lines with the same issue / done / total are the
 * same thing happening again; only the newest one is kept. Everything else is
 * left untouched. Safe by default: without `--apply` it only reports.
 *
 * With `--apply` it copies the whole assistant-messages directory to
 * `<home>/backups/assistant-messages-compact-<timestamp>/` first, then rewrites
 * the affected slice files atomically. The running server reads the slices on
 * every page request, so no restart is required.
 *
 * Usage:
 *   node scripts/compact-assistant-issue-turn-events.mjs                 # dry run
 *   node scripts/compact-assistant-issue-turn-events.mjs --apply         # rewrite
 *   node scripts/compact-assistant-issue-turn-events.mjs --home /path/to/.muse-work
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const apply = flag("--apply");
const home = path.resolve(
  option("--home", path.join(os.homedir(), ".muse-work")),
);
const dir = path.join(home, "db", "assistant-messages");

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(1);
}

if (!fs.existsSync(dir)) fail(`assistant messages dir not found at ${dir}`);

const names = fs
  .readdirSync(dir)
  .filter((name) => /^\d{6}\.jsonl$/.test(name))
  .sort();

function issueTurnKey(record) {
  const event = record?.event;
  if (!event || event.kind !== "issue-turn") return null;
  return `${event.issueId}\u0000${event.done}\u0000${event.total}`;
}

let previousKey = null;
let removed = 0;
let firstRemovedAt = null;
let lastRemovedAt = null;
/** @type {Array<{name:string, filePath:string, next:string, removedHere:number, before:number, after:number}>} */
const plans = [];

for (const name of names) {
  const filePath = path.join(dir, name);
  const content = fs.readFileSync(filePath, "utf8");
  const lines = content.split("\n");
  const kept = [];
  let removedHere = 0;

  for (const raw of lines) {
    if (!raw.trim()) {
      kept.push(raw);
      continue;
    }
    let record;
    try {
      record = JSON.parse(raw);
    } catch {
      // Don't touch a line we can't understand; it also breaks the run.
      kept.push(raw);
      previousKey = null;
      continue;
    }
    const key = issueTurnKey(record);
    if (key !== null && key === previousKey) {
      removed += 1;
      removedHere += 1;
      const at = typeof record.at === "number" ? record.at : null;
      if (at !== null) {
        if (firstRemovedAt === null) firstRemovedAt = at;
        lastRemovedAt = at;
      }
      continue;
    }
    previousKey = key;
    kept.push(raw);
  }

  if (removedHere > 0) {
    plans.push({
      name,
      filePath,
      next: kept.join("\n"),
      removedHere,
      before: lines.length - 1,
      after: kept.length - 1,
    });
  }
}

if (removed === 0) {
  console.log("No repeated issue-turn events found. Nothing to do.");
  process.exit(0);
}

console.log(
  `Found ${removed} consecutive duplicate issue-turn events in ${plans.length} slice(s).`,
);
for (const plan of plans) {
  console.log(
    `  ${plan.name}: ${plan.removedHere} removed (${plan.before} -> ${plan.after} lines)`,
  );
}
if (firstRemovedAt !== null && lastRemovedAt !== null) {
  console.log(
    `  span: ${new Date(firstRemovedAt).toISOString()} .. ${new Date(lastRemovedAt).toISOString()}`,
  );
}

if (!apply) {
  console.log("Dry run only. Re-run with --apply to rewrite (a backup is made first).");
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const backupDir = path.join(
  home,
  "backups",
  `assistant-messages-compact-${stamp}`,
);
fs.mkdirSync(path.dirname(backupDir), { recursive: true });
fs.cpSync(dir, backupDir, { recursive: true });
console.log(`Backup: ${backupDir}`);

for (const plan of plans) {
  const temp = `${plan.filePath}.tmp-${process.pid}`;
  fs.writeFileSync(temp, plan.next, { mode: fs.statSync(plan.filePath).mode });
  fs.renameSync(temp, plan.filePath);
  console.log(`Rewrote ${plan.name}`);
}

console.log("Done.");
