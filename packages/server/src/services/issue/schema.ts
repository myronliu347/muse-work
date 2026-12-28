import type { DatabaseSync } from "node:sqlite";

export function createIssueSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS issues (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      type TEXT NOT NULL DEFAULT 'work'
        CHECK (type IN ('bug','feature','research','analysis','review','work')),
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','working','waiting','needs_you','done','canceled')),
      follow_mode TEXT NOT NULL DEFAULT 'assistant'
        CHECK (follow_mode IN ('assistant','manual')),
      follow_session_id TEXT,
      question_json TEXT CHECK (question_json IS NULL OR json_valid(question_json)),
      answer TEXT,
      wait_reason TEXT,
      conclusion TEXT,
      cancel_reason TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS issues_follow_session_uindex
      ON issues(follow_session_id) WHERE follow_session_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      spec TEXT NOT NULL DEFAULT '',
      deps_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(deps_json)),
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','ready','dispatched','failed','complete','blocked')),
      result TEXT,
      files_json TEXT CHECK (files_json IS NULL OR json_valid(files_json)),
      reason TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS tasks_issue_idx ON tasks(issue_id);
    CREATE INDEX IF NOT EXISTS tasks_status_idx ON tasks(status);

    CREATE TABLE IF NOT EXISTS issue_deliverables (
      id TEXT PRIMARY KEY,
      issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      path TEXT NOT NULL,
      note TEXT,
      created_at INTEGER NOT NULL,
      UNIQUE(issue_id, path)
    );
    CREATE INDEX IF NOT EXISTS issue_deliverables_issue_idx
      ON issue_deliverables(issue_id, created_at);

    CREATE TABLE IF NOT EXISTS issue_workers (
      session_id TEXT PRIMARY KEY,
      issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      workdir TEXT NOT NULL,
      worktree_json TEXT CHECK (worktree_json IS NULL OR json_valid(worktree_json)),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS issue_workers_issue_idx ON issue_workers(issue_id);

    CREATE TABLE IF NOT EXISTS dispatches (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      worker_id TEXT NOT NULL REFERENCES issue_workers(session_id),
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','dispatched','completed','failed')),
      spec_snapshot TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_activity_at INTEGER NOT NULL,
      dispatched_at INTEGER,
      ended_at INTEGER,
      result TEXT,
      reason TEXT
    );
    CREATE INDEX IF NOT EXISTS dispatches_task_idx ON dispatches(task_id);
    CREATE INDEX IF NOT EXISTS dispatches_worker_idx ON dispatches(worker_id);
    CREATE UNIQUE INDEX IF NOT EXISTS dispatches_active_task_uindex
      ON dispatches(task_id) WHERE status IN ('pending','dispatched');
    CREATE UNIQUE INDEX IF NOT EXISTS dispatches_active_worker_uindex
      ON dispatches(worker_id) WHERE status IN ('pending','dispatched');

    CREATE TABLE IF NOT EXISTS issue_progress (
      id TEXT PRIMARY KEY,
      issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      summary TEXT NOT NULL,
      detail TEXT,
      task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
      dispatch_id TEXT REFERENCES dispatches(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS issue_progress_issue_idx ON issue_progress(issue_id, created_at);
    CREATE INDEX IF NOT EXISTS issue_progress_dispatch_idx ON issue_progress(dispatch_id);

    CREATE TABLE IF NOT EXISTS dispatch_messages (
      id TEXT PRIMARY KEY,
      dispatch_id TEXT NOT NULL REFERENCES dispatches(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dispatch_messages_dispatch_idx ON dispatch_messages(dispatch_id);

    CREATE TABLE IF NOT EXISTS dispatch_questions (
      id TEXT PRIMARY KEY,
      dispatch_id TEXT NOT NULL REFERENCES dispatches(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      options_json TEXT CHECK (options_json IS NULL OR json_valid(options_json)),
      answer TEXT,
      created_at INTEGER NOT NULL,
      answered_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS dispatch_questions_dispatch_idx ON dispatch_questions(dispatch_id);

    PRAGMA user_version = 1;
  `);
}
