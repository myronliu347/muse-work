#!/usr/bin/env node
/**
 * Migrate ONLY legacy Issues with status "completed" into the new SQLite
 * Issue store (status "done"). Legacy cancelled and active Issues are ignored.
 *
 * Dry run by default. With --apply it backs up the target DB first, then
 * inserts the missing Issues and their old checklist items as Tasks in one
 * transaction. Safe to run again: any Issue id already in the new DB is skipped.
 *
 * Usage:
 *   node scripts/migrate-legacy-completed-issues.mjs --home ~/.dev-muse-work
 *   node scripts/migrate-legacy-completed-issues.mjs --home ~/.dev-muse-work --apply
 *
 * --home is the Muse data directory (the one containing db/).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const FALLBACK_CONCLUSION = "（旧版 Issue 已完成，迁移时没有记录完成结论）";
const VALID_TYPES = new Set(["bug", "feature", "research", "analysis", "review", "work"]);

function parseArgs(argv) {
  const flags = { apply: false, help: false, home: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--apply") flags.apply = true;
    else if (arg === "--help" || arg === "-h") flags.help = true;
    else if (arg === "--home") {
      const value = argv[i + 1];
      if (!value) throw new Error("--home requires a path");
      flags.home = value;
      i += 1;
    } else if (arg.startsWith("--home=")) flags.home = arg.slice("--home=".length);
    else throw new Error(`unknown argument: ${arg}`);
  }
  return flags;
}

export function defaultHome() {
  const parent = process.env.MUSE_HOME ?? os.homedir();
  return path.join(parent, process.env.MUSE_HOME_DIR ?? ".muse-work");
}

function readJsonRecords(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (Array.isArray(raw)) return raw;
  return Array.isArray(raw?.issues) ? raw.issues : [];
}

/**
 * Collect legacy records from the monthly archive, the old monolithic
 * index, and the old active index. Duplicate ids keep the newest updatedAt.
 */
export function collectLegacyCompleted(home) {
  const dbDir = path.join(home, "db");
  const records = new Map();
  const add = (record) => {
    if (!record || typeof record !== "object" || typeof record.id !== "string") return;
    if (!record.id.trim()) return;
    const prev = records.get(record.id);
    if (!prev || Number(record.updatedAt ?? 0) >= Number(prev.updatedAt ?? 0)) {
      records.set(record.id, record);
    }
  };

  const archiveDir = path.join(dbDir, "issues-closed");
  if (fs.existsSync(archiveDir)) {
    for (const name of fs.readdirSync(archiveDir).sort()) {
      if (!name.endsWith(".jsonl")) continue;
      for (const line of fs.readFileSync(path.join(archiveDir, name), "utf8").split("\n")) {
        if (!line.trim()) continue;
        try {
          add(JSON.parse(line));
        } catch {
          // A corrupt line is ignored; the other archived records still migrate.
        }
      }
    }
  }
  for (const name of ["issues.json", "issues-closed.json", "issues-closed.json.migrated"]) {
    try {
      for (const record of readJsonRecords(path.join(dbDir, name))) add(record);
    } catch {
      // A corrupt optional index must not stop the migration.
    }
  }

  const all = [...records.values()];
  return {
    all,
    completed: all.filter((record) => record.status === "completed"),
  };
}

function legacyItemStatus(value) {
  return typeof value === "string" && value ? value : "unknown";
}

/** Turn a legacy checklist item into new Task rows: done → complete, else blocked. */
export function legacyTaskStatus(issue, item, index) {
  const oldStatus = legacyItemStatus(item.status);
  const title = String(item.content ?? "").trim() || `旧版清单项 ${index + 1}`;
  if (oldStatus === "done") {
    return {
      id: `legacy-task:${issue.id}:${index}`,
      title,
      status: "complete",
      result: "旧版清单：已完成",
      reason: null,
    };
  }
  return {
    id: `legacy-task:${issue.id}:${index}`,
    title,
    status: "blocked",
    result: null,
    reason: `旧版清单状态：${oldStatus}（未完成）`,
  };
}

export function existingIssueIds(dbPath) {
  if (!fs.existsSync(dbPath)) return new Set();
  const db = new DatabaseSync(dbPath);
  try {
    const rows = db.prepare("SELECT id FROM issues").all();
    return new Set(rows.map((row) => String(row.id)));
  } finally {
    db.close();
  }
}

function sqlString(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function openSchema() {
  // Keep the migration on the exact same schema definition as the server.
  // Build first: pnpm -F @muse-work/server build
  return import("../packages/server/dist/services/issue/schema.js").then(
    (module) => module.createIssueSchema,
  );
}

export async function migrate({ home, apply }) {
  const dbDir = path.join(home, "db");
  const dbPath = path.join(dbDir, "issues.sqlite");
  const { completed } = collectLegacyCompleted(home);
  const existing = existingIssueIds(dbPath);
  const toImport = completed.filter((record) => !existing.has(record.id));
  const missingNotes = toImport.filter(
    (record) => !(typeof record.closeNote === "string" && record.closeNote.trim()),
  ).length;
  const itemCounts = { total: 0, done: 0, other: 0 };
  for (const record of toImport) {
    for (const item of Array.isArray(record.items) ? record.items : []) {
      itemCounts.total += 1;
      if (item?.status === "done") itemCounts.done += 1;
      else itemCounts.other += 1;
    }
  }

  const report = {
    home,
    dbPath,
    legacyCompleted: completed.length,
    alreadyPresent: completed.length - toImport.length,
    toImport: toImport.length,
    missingConclusion: missingNotes,
    tasks: itemCounts,
    applied: false,
    backup: null,
  };

  console.log(`Muse home: ${home}`);
  console.log(`Legacy completed Issues: ${completed.length}`);
  console.log(`Already in issues.sqlite (skipped): ${report.alreadyPresent}`);
  console.log(`To migrate: ${toImport.length}`);
  console.log(
    `Checklist: ${itemCounts.total} items (${itemCounts.done} done, ${itemCounts.other} pending/running)`,
  );
  if (missingNotes > 0) {
    console.log(`Completed without closeNote: ${missingNotes} (will use a clear placeholder conclusion)`);
  }
  if (!apply) {
    console.log("Dry run only. Re-run with --apply to write (a DB backup is made first).");
    return report;
  }
  if (toImport.length === 0) {
    console.log("Nothing to migrate.");
    return report;
  }

  fs.mkdirSync(dbDir, { recursive: true });
  const hadDb = fs.existsSync(dbPath);
  const createIssueSchema = await openSchema();
  const db = new DatabaseSync(dbPath);
  try {
    createIssueSchema(db);
    db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");

    if (hadDb) {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const backupDir = path.join(home, "backups", `issues-legacy-completed-${stamp}`);
      fs.mkdirSync(backupDir, { recursive: true });
      const backup = path.join(backupDir, "issues.sqlite");
      db.exec(`VACUUM INTO ${sqlString(backup)}`);
      report.backup = backup;
      console.log(`Backup: ${backup}`);
    }

    const insertIssue = db.prepare(
      `INSERT INTO issues
         (id, title, description, type, status, follow_mode, conclusion, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'done', 'assistant', ?, ?, ?)`,
    );
    const insertTask = db.prepare(
      `INSERT INTO tasks
         (id, issue_id, title, spec, deps_json, status, result, files_json, reason, created_at, updated_at)
       VALUES (?, ?, ?, '', '[]', ?, ?, NULL, ?, ?, ?)`,
    );
    const insertProgress = db.prepare(
      `INSERT INTO issue_progress (id, issue_id, kind, summary, detail, created_at)
       VALUES (?, ?, 'issue-status', ?, NULL, ?)`,
    );

    db.exec("BEGIN IMMEDIATE");
    try {
      for (const record of toImport) {
        const createdAt = Number.isFinite(Number(record.createdAt))
          ? Number(record.createdAt)
          : Date.now();
        const updatedAt = Number.isFinite(Number(record.updatedAt))
          ? Number(record.updatedAt)
          : createdAt;
        const title = String(record.title ?? "").trim() || "未命名旧版事项";
        const description = typeof record.description === "string" ? record.description : "";
        const type = VALID_TYPES.has(record.type) ? record.type : "work";
        const note = typeof record.closeNote === "string" ? record.closeNote.trim() : "";
        const conclusion = note || FALLBACK_CONCLUSION;

        insertIssue.run(record.id, title, description, type, conclusion, createdAt, updatedAt);
        insertProgress.run(
          `legacy-migrated:${record.id}`,
          record.id,
          "从旧版迁移：已完成",
          updatedAt,
        );

        const items = Array.isArray(record.items) ? record.items : [];
        items.forEach((item, index) => {
          if (!item || typeof item !== "object") return;
          const task = legacyTaskStatus(record, item, index);
          insertTask.run(
            task.id,
            record.id,
            task.title,
            task.status,
            task.result,
            task.reason,
            createdAt,
            updatedAt,
          );
        });
      }
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // The original error is more useful.
      }
      throw err;
    }
    report.applied = true;
    console.log(`Migrated ${toImport.length} Issues.`);
    if (itemCounts.total > 0) console.log(`Migrated ${itemCounts.total} checklist items as Tasks.`);
    return report;
  } finally {
    db.close();
  }
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  if (args.help) {
    console.log(
      "Usage: node scripts/migrate-legacy-completed-issues.mjs [--home <muse-data-dir>] [--apply]",
    );
    return;
  }
  const home = path.resolve(args.home ?? defaultHome());
  try {
    await migrate({ home, apply: args.apply });
  } catch (err) {
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
