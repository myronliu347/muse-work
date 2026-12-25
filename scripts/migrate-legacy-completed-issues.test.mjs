import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createIssueSchema } from "../packages/server/dist/services/issue/schema.js";
import { migrate, legacyTaskStatus } from "./migrate-legacy-completed-issues.mjs";

function homeWithLegacyData() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-legacy-issues-"));
  const dbDir = path.join(home, "db");
  fs.mkdirSync(path.join(dbDir, "issues-closed"), { recursive: true });
  fs.writeFileSync(
    path.join(dbDir, "issues-closed", "2026-12.jsonl"),
    [
      {
        id: "old1",
        title: "旧完成",
        description: "desc",
        type: "bug",
        status: "completed",
        createdAt: 100,
        updatedAt: 200,
        closeNote: "完成了",
      },
      {
        id: "old2",
        title: "取消的不迁",
        status: "cancelled",
        createdAt: 100,
        updatedAt: 200,
        closeNote: "取消",
      },
      {
        id: "old3",
        title: "无结论",
        status: "completed",
        createdAt: 100,
        updatedAt: 300,
      },
      {
        id: "old4",
        title: "有清单",
        description: "",
        type: "work",
        status: "completed",
        createdAt: 100,
        updatedAt: 300,
        closeNote: "完成",
        items: [
          { id: "i1", content: "done item", status: "done" },
          { id: "i2", content: "pending item", status: "pending" },
        ],
      },
    ].map((row) => JSON.stringify(row)).join("\n") + "\n",
  );
  // Newer duplicate from the legacy index wins over the archived version.
  fs.writeFileSync(
    path.join(dbDir, "issues-closed.json.migrated"),
    JSON.stringify({
      version: 1,
      issues: [{ id: "old1", title: "旧完成（新）", status: "completed", updatedAt: 250 }],
    }),
  );
  const db = new DatabaseSync(path.join(dbDir, "issues.sqlite"));
  createIssueSchema(db);
  db.close();
  return home;
}

test("migrates only completed issues and maps checklist items to Tasks", async () => {
  const home = homeWithLegacyData();
  const dry = await migrate({ home, apply: false });
  assert.equal(dry.legacyCompleted, 3);
  assert.equal(dry.toImport, 3);
  assert.equal(dry.applied, false);

  const applied = await migrate({ home, apply: true });
  assert.equal(applied.applied, true);
  assert.ok(applied.backup && fs.existsSync(applied.backup));

  const db = new DatabaseSync(path.join(home, "db", "issues.sqlite"));
  const issues = db.prepare("SELECT id, title, status, conclusion FROM issues ORDER BY id").all();
  assert.equal(issues.length, 3);
  assert.deepEqual(issues.map((row) => row.id), ["old1", "old3", "old4"]);
  assert.equal(issues.find((row) => row.id === "old1")?.title, "旧完成（新）");
  assert.ok(issues.every((row) => row.status === "done"));
  assert.equal(issues.find((row) => row.id === "old3")?.conclusion.includes("没有记录完成结论"), true);

  const tasks = db.prepare("SELECT id, status, result, reason FROM tasks ORDER BY id").all();
  assert.equal(tasks.length, 2);
  assert.deepEqual(tasks.map((row) => row.status), ["complete", "blocked"]);
  assert.equal(tasks[0].result, "旧版清单：已完成");
  assert.match(tasks[1].reason, /pending/);
  db.close();

  const again = await migrate({ home, apply: true });
  assert.equal(again.alreadyPresent, 3);
  assert.equal(again.toImport, 0);
  assert.equal(again.applied, false);
});

test("legacyTaskStatus keeps unknown checklist states visible as blocked", () => {
  const task = legacyTaskStatus({ id: "i" }, { content: " x ", status: "running" }, 0);
  assert.equal(task.status, "blocked");
  assert.match(task.reason, /running/);
});
