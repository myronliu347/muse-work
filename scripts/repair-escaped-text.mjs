#!/usr/bin/env node
/**
 * Repair prose written through a shell with `JSON.stringify()`, which leaves
 * literal `\n` / `\r` / `\t` instead of real whitespace.
 *
 * Only values with no real newline are touched, so existing Markdown and code
 * blocks with real newlines are left alone. Dry run by default.
 *
 * Usage:
 *   node scripts/repair-escaped-text.mjs [--home ~/.muse-work]
 *   node scripts/repair-escaped-text.mjs [--home ~/.muse-work] --apply
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const COLUMNS = [
  ["issues", ["description", "conclusion", "cancel_reason", "wait_reason"]],
  ["tasks", ["spec", "result", "reason"]],
  ["dispatches", ["spec_snapshot", "result", "reason"]],
  ["issue_progress", ["summary", "detail"]],
  ["dispatch_messages", ["text"]],
  ["dispatch_questions", ["text", "answer"]],
  ["issue_deliverables", ["note"]],
];

function parseArgs(argv) {
  const flags = { apply: false, help: false, home: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--apply") flags.apply = true;
    else if (arg === "--help" || arg === "-h") flags.help = true;
    else if (arg === "--home") flags.home = argv[++i];
    else if (arg.startsWith("--home=")) flags.home = arg.slice("--home=".length);
    else if (arg !== "--") throw new Error(`unknown argument: ${arg}`);
  }
  if (flags.home === undefined && argv.includes("--home")) {
    throw new Error("--home requires a path");
  }
  return flags;
}

export function decodeEscapedText(value) {
  if (
    typeof value !== "string" ||
    value.includes("\n") ||
    !/\\[nrt]/.test(value)
  ) {
    return value;
  }
  return value
    .replace(/\\r\\n/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\n")
    .replace(/\\t/g, "\t");
}

export function repairEscapedText(db, { apply = false } = {}) {
  const stats = [];
  const updates = [];
  for (const [table, columns] of COLUMNS) {
    const exists = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table);
    if (!exists) continue;
    for (const column of columns) {
      const rows = db
        .prepare(`SELECT id, "${column}" AS value FROM "${table}" WHERE "${column}" IS NOT NULL`)
        .all();
      let count = 0;
      for (const row of rows) {
        const next = decodeEscapedText(row.value);
        if (next === row.value) continue;
        count += 1;
        updates.push({ table, column, id: row.id, value: next });
      }
      if (count > 0) stats.push({ table, column, count });
    }
  }
  if (apply && updates.length > 0) {
    db.exec("BEGIN");
    try {
      for (const item of updates) {
        db.prepare(
          `UPDATE "${item.table}" SET "${item.column}" = ? WHERE id = ?`,
        ).run(item.value, item.id);
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
  return { stats, total: updates.length, updates };
}

export function defaultHome() {
  const parent = process.env.MUSE_HOME ?? os.homedir();
  return path.join(parent, process.env.MUSE_HOME_DIR ?? ".muse-work");
}

function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    console.log("Usage: node scripts/repair-escaped-text.mjs [--home DIR] [--apply]");
    return;
  }
  const dbPath = path.join(flags.home ?? defaultHome(), "db", "issues.sqlite");
  if (!fs.existsSync(dbPath)) throw new Error(`DB not found: ${dbPath}`);
  const db = new DatabaseSync(dbPath);
  const result = repairEscapedText(db, { apply: flags.apply });
  for (const item of result.stats) {
    console.log(`${item.table}.${item.column}: ${item.count}`);
  }
  console.log(
    `${flags.apply ? "repaired" : "would repair"} ${result.total} value(s) in ${dbPath}`,
  );
  if (flags.apply && result.total > 0) {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }
  db.close();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main();
}
