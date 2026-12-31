#!/usr/bin/env node
/**
 * mw — Issue / Task / Worker / Dispatch / Permission / Automation CLI.
 *
 * Calls the local muse-work server REST API. Base URL discovery:
 *   MUSE_SERVER_URL → server-url file under the muse home → http://127.0.0.1:$MUSE_SERVER_PORT (8787).
 *
 * Coordinator writes carry the caller identity in `x-muse-actor`:
 *   --actor assistant | <followSessionId>  (default: assistant)
 * Worker reports (work progress/done/block/ask) carry no actor unless --actor is given.
 *
 * --json prints {"ok":true,"result":...}; failures print `error: <code>: <message>`
 * on stderr and exit non-zero. --full prints the complete JSON record.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function serverUrlFile() {
  const home = process.env.MUSE_HOME ?? os.homedir();
  const dirName = process.env.MUSE_HOME_DIR ?? ".muse-work";
  return path.join(home, dirName, "server-url");
}

function readServerUrlFile() {
  try {
    const url = fs.readFileSync(serverUrlFile(), "utf8").trim();
    return url || undefined;
  } catch {
    return undefined;
  }
}

const PORT = Number(process.env.MUSE_SERVER_PORT ?? 8787);
const BASE =
  process.env.MUSE_SERVER_URL ??
  readServerUrlFile() ??
  `http://127.0.0.1:${PORT}`;

const BOOLEAN_FLAGS = new Set([
  "json",
  "full",
  "all",
  "active",
  "allow",
  "deny",
  "help",
  "remind",
  "user-confirmed",
  "new-worker",
]);

/** Prose options that assistants may pass through `JSON.stringify` in a shell. */
const TEXT_OPTIONS = new Set([
  "title",
  "description",
  "spec",
  "result",
  "reason",
  "conclusion",
  "question",
  "option",
  "wait-reason",
  "cancel-reason",
  "text",
  "message",
  "note",
  "prompt",
  "hint",
]);

class CliError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function parse(argv) {
  const pos = [];
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "-h") {
      opts.help = true;
      continue;
    }
    if (!token.startsWith("--")) {
      pos.push(token);
      continue;
    }
    const eq = token.indexOf("=");
    const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
    const inline = eq >= 0 ? token.slice(eq + 1) : undefined;
    if (BOOLEAN_FLAGS.has(name) && inline === undefined) {
      opts[name] = true;
      continue;
    }
    let value = inline;
    if (value === undefined) {
      value = argv[i + 1];
      i += 1;
    }
    if (value === undefined) {
      throw new CliError("missing_value", `--${name} requires a value`);
    }
    if (TEXT_OPTIONS.has(name)) value = decodeInlineEscapes(value);
    if (Object.prototype.hasOwnProperty.call(opts, name)) {
      const previous = opts[name];
      opts[name] = Array.isArray(previous)
        ? [...previous, value]
        : [previous, value];
    } else {
      opts[name] = value;
    }
  }
  return { pos, opts };
}

function one(opts, name) {
  const value = opts[name];
  if (Array.isArray(value)) return value[value.length - 1];
  return value;
}

function many(opts, name) {
  const value = opts[name];
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function requireOne(opts, name) {
  const value = one(opts, name);
  if (value === undefined || value === "") {
    throw new CliError("missing_argument", `--${name} is required`);
  }
  return value;
}

/**
 * Long text (issue description / task spec): accept `--<name>-file <path>` or
 * the inline value. Using a file avoids shell quoting eating real newlines
 * (JSON.stringify in a shell double-quoted arg leaves literal \n).
 */
function decodeInlineEscapes(value) {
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

function textOption(opts, name) {
  const file = one(opts, `${name}-file`);
  if (file !== undefined) {
    try {
      return fs.readFileSync(file, "utf8");
    } catch (err) {
      throw new CliError(
        "file_unreadable",
        `--${name}-file: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return one(opts, name);
}

function jsonFlag(value, name) {
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new CliError("invalid_json", `--${name} must be valid JSON`);
  }
  return parsed;
}

function commaList(value) {
  if (value === undefined) return [];
  return String(value)
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function actorFor(opts, kind) {
  const explicit = one(opts, "actor") ?? process.env.MUSE_ISSUE_ACTOR;
  if (explicit !== undefined && explicit !== "") return explicit;
  if (kind === "worker") return undefined;
  return "assistant";
}

async function request(method, urlPath, { body, actor } = {}) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (actor !== undefined) headers["x-muse-actor"] = actor;
  let response;
  try {
    response = await fetch(`${BASE}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    throw new CliError(
      "server_unreachable",
      `cannot reach ${BASE}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (!response.ok) {
    const code = json && typeof json === "object" && json.code ? json.code : `http_${response.status}`;
    const message =
      json && typeof json === "object" && json.error
        ? json.error
        : text || `${method} ${urlPath} → ${response.status}`;
    throw new CliError(code, message, response.status);
  }
  return json;
}

function issueLine(issue) {
  return `${issue.id}  [${issue.status}]  ${issue.followMode === "manual" ? "manual" : "assistant"}  ${issue.title}`;
}

function taskLine(task) {
  return `${task.id}  [${task.status}]  ${task.title}`;
}

function dispatchLine(dispatch) {
  return `${dispatch.id}  [${dispatch.status}]  task=${dispatch.taskId} worker=${dispatch.workerId}`;
}

function workerReuseLine(value) {
  if (value?.workerReused !== true && value?.workerReused !== false) return "";
  return `worker: ${value.workerReused ? "复用" : "新建"} ${value.dispatch?.workerId ?? ""}`.trim();
}

function deliverableLine(item) {
  const source =
    item.source === "manual" ? "人工跟进" : item.taskTitle || item.taskId || "task";
  return `${item.path}  (${source})${item.note ? `  ${item.note}` : ""}`;
}

function issueBrief(issue) {
  const lines = [issueLine(issue)];
  if (issue.waitReason) lines.push(`waitReason: ${issue.waitReason}`);
  if (issue.question) {
    lines.push(`question: ${issue.question.text}`);
    lines.push(`options: ${issue.question.options.join(" | ")}`);
    if (issue.answer) lines.push(`answer: ${issue.answer}`);
  }
  if (issue.conclusion) lines.push(`conclusion: ${issue.conclusion}`);
  if (issue.cancelReason) lines.push(`cancelReason: ${issue.cancelReason}`);
  return lines.join("\n");
}

function messageText(message) {
  if (!message || typeof message !== "object") return "";
  const blocks = Array.isArray(message.blocks) ? message.blocks : [];
  const text = blocks
    .filter((block) => block && block.type === "text" && typeof block.content === "string")
    .map((block) => block.content)
    .join("");
  if (text.trim()) return text;
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content)) {
    return message.content
      .map((part) => (part && typeof part.text === "string" ? part.text : ""))
      .join("");
  }
  return "";
}

function renderMessages(messages) {
  const lines = [];
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    if (message.isMeta) continue;
    const role = typeof message.role === "string" ? message.role : "?";
    const text = messageText(message).trim();
    if (!text) continue;
    lines.push(`[${role}] ${text}`);
  }
  return lines.join("\n\n");
}

function emit(opts, value, brief) {
  if (opts.json) {
    console.log(JSON.stringify({ ok: true, result: value }));
    return;
  }
  if (opts.full) {
    console.log(JSON.stringify(value, null, 2));
    return;
  }
  console.log(brief(value));
}

function usage() {
  console.log(`mw — Issue / Task / Worker / Dispatch CLI (${BASE})

全局：--json | --full | --actor assistant|<sessionId>

Issue:
  mw issue create --title T [--description D | --description-file F] [--type bug|feature|research|analysis|review|work]
  mw issue list [--all] [--status pending|working|waiting|needs_you|done|canceled]
  mw issue get <issueId>
  mw issue progress <issueId> [--limit 50] [--before <nodeId>]
  mw issue deliverable list <issueId>
  mw issue deliverable add <issueId> --file P [--note T]
  mw issue deliverable remove <issueId> --file P
  mw issue update <issueId> [--title T] [--description D | --description-file F] [--type ...]
  mw issue status <issueId> <status> [--wait-reason R] [--question Q --option A --option B]
                               [--conclusion C] [--cancel-reason R] [--user-confirmed]
  mw issue answer <issueId> --text T
  mw issue reopen <issueId>
  mw issue follow <issueId> assistant | manual [--session S | --workdir P [--worktree JSON]]

Task:
  mw task create <issueId> --title T [--spec S | --spec-file F] [--deps id1,id2]
  mw task list <issueId>
  mw task get <taskId>
  mw task update <taskId> [--title T] [--spec S | --spec-file F] [--deps id1,id2]
  mw task delete <taskId>
  mw task status <taskId> <pending|ready|complete|failed|blocked> [--result R] [--file P]... [--reason R]

多行文本（description / spec）请使用 --description-file / --spec-file，例如先写文件再传路径。
不要用 JSON.stringify(text) 拼进 shell 双引号参数——其中的 \n 会以字面量写入内容。

Work / Dispatch:
  mw work start <taskId> [--worker S] [--workdir P [--worktree JSON]] [--new-worker] [--retry-of D]
  mw work list --issue <issueId> [--task <taskId>] [--active]
  mw work show <dispatchId>
  mw work read <dispatchId> [--limit 50]
  mw work send <dispatchId> --text T
  mw work stop <dispatchId> --reason R
  mw work retry <dispatchId> [--worker S | --workdir P [--worktree JSON] [--new-worker]]
  mw work progress --dispatch D --text T
  mw work done --dispatch D --outcome succeeded --result R [--file P]...
  mw work done --dispatch D --outcome failed --reason R
  mw work block --dispatch D --reason R
  mw work ask --dispatch D --question Q [--option A --option B]
  mw work-start <taskId> ...        (alias of work start)
  mw send <dispatchId> --text T     (alias of work send)

Worker / Permission:
  mw worker list <issueId> [--active]
  mw permission list [--dispatch D]
  mw permission resolve <permissionId> --dispatch D --allow|--deny [--message M]

Automation:
  mw automation create --name N (--prompt P --workdir W | --remind --hint H) [--hint H]
                       [--cron EXPR]... [--issue-events created,working] [--description D]
                       [--model M] [--agent A]
  mw automation list
  mw automation get --id ID
  mw automation update --id ID [--name N] [--prompt P] [--workdir W] [--hint H]
                       [--remind] [--description D] [--model M] [--agent A]
                       [--cron EXPR]... [--issue-events E]
  mw automation enable --id ID
  mw automation disable --id ID
  mw automation run --id ID
  mw automation runs --id ID
  mw automation delete --id ID
`);
}

async function main() {
  const argv = process.argv.slice(2);
  const { pos, opts } = parse(argv);
  const [group, action, ...rest] = pos;
  if (!group || opts.help || group === "help") {
    usage();
    return;
  }
  if (group === "issue") {
    return handleIssue(action, rest, opts);
  }
  if (group === "task") {
    return handleTask(action, rest, opts);
  }
  if (group === "work") {
    return handleWork(action, rest, opts);
  }
  if (group === "worker") {
    return handleWorker(action, rest, opts);
  }
  if (group === "permission") {
    return handlePermission(action, rest, opts);
  }
  if (group === "automation") {
    return handleAutomation(action, rest, opts);
  }
  if (group === "work-start") {
    return handleWork("start", [action, ...rest].filter(Boolean), opts);
  }
  if (group === "send") {
    return handleWork("send", [action, ...rest].filter(Boolean), opts);
  }
  throw new CliError("unknown_command", `unknown command: ${group}`);
}

async function handleIssue(action, rest, opts) {
  if (action === "create") {
    const title = requireOne(opts, "title");
    const body = { title };
    const description = textOption(opts, "description");
    if (description !== undefined) body.description = description;
    if (one(opts, "type") !== undefined) body.type = one(opts, "type");
    const result = await request("POST", "/issues", { body, actor: actorFor(opts) });
    return emit(opts, result, ({ issue }) =>
      `${issueBrief(issue)}\nnext: mw task create ${issue.id} --title "..." --spec "..."`,
    );
  }
  if (action === "list") {
    const params = new URLSearchParams();
    if (opts.all) params.set("all", "1");
    const status = one(opts, "status");
    if (status) params.set("status", status);
    const query = params.toString();
    const result = await request("GET", `/issues${query ? `?${query}` : ""}`);
    return emit(opts, result, ({ issues }) =>
      issues.length === 0
        ? "(no issues)"
        : issues.map(issueLine).join("\n"),
    );
  }
  if (action === "get") {
    const id = rest[0];
    if (!id) throw new CliError("missing_argument", "issue get requires <issueId>");
    const result = await request("GET", `/issues/${encodeURIComponent(id)}`);
    return emit(opts, result, (detail) => {
      const lines = [issueBrief(detail.issue)];
      lines.push("");
      lines.push(`tasks (${detail.tasks.length}):`);
      for (const task of detail.tasks) lines.push(`- ${taskLine(task)}`);
      lines.push("");
      lines.push(`workers (${detail.workers.length}):`);
      for (const worker of detail.workers) {
        lines.push(`- ${worker.id}  workdir=${worker.workdir}`);
      }
      lines.push("");
      lines.push(`active dispatches: ${detail.dispatches.filter((d) => d.status === "pending" || d.status === "dispatched").length}`);
      lines.push(`deliverables: ${detail.deliverables.length}`);
      lines.push(`progress: ${detail.progress.length} (recent)`);
      lines.push("");
      lines.push("next: mw task create <issueId> --title ... | mw work start <taskId> | mw work send <dispatchId>");
      return lines.join("\n");
    });
  }
  if (action === "deliverable") {
    const sub = rest[0];
    const id = rest[1];
    if (!sub || !id) {
      throw new CliError(
        "missing_argument",
        "issue deliverable requires <list|add|remove> <issueId>",
      );
    }
    const issuePath = `/issues/${encodeURIComponent(id)}`;
    if (sub === "list") {
      const detail = await request("GET", issuePath);
      const deliverables = detail.deliverables ?? [];
      return emit(opts, { deliverables }, (value) =>
        value.deliverables.length === 0
          ? "(no deliverables)"
          : value.deliverables.map(deliverableLine).join("\n"),
      );
    }
    if (sub === "add") {
      const file = requireOne(opts, "file");
      const body = { path: file };
      if (one(opts, "note") !== undefined) body.note = one(opts, "note");
      const result = await request("POST", `${issuePath}/deliverables`, {
        body,
        actor: actorFor(opts),
      });
      return emit(opts, result, ({ deliverable }) => deliverableLine(deliverable));
    }
    if (sub === "remove") {
      const file = requireOne(opts, "file");
      const result = await request("DELETE", `${issuePath}/deliverables`, {
        body: { path: file },
        actor: actorFor(opts),
      });
      return emit(opts, result, () => `deliverable removed: ${file}`);
    }
    throw new CliError(
      "unknown_command",
      `unknown issue deliverable command: ${String(sub)}`,
    );
  }
  if (action === "progress") {
    const id = rest[0];
    if (!id) throw new CliError("missing_argument", "issue progress requires <issueId>");
    const params = new URLSearchParams();
    if (one(opts, "limit") !== undefined) params.set("limit", one(opts, "limit"));
    if (one(opts, "before") !== undefined) params.set("before", one(opts, "before"));
    const query = params.toString();
    const result = await request("GET", `/issues/${encodeURIComponent(id)}/progress${query ? `?${query}` : ""}`);
    return emit(opts, result, ({ nodes, hasMore }) => {
      const lines = nodes.map(
        (node) =>
          `${node.id}  [${node.kind}]${node.taskId ? ` task=${node.taskId}` : ""}${
            node.dispatchId ? ` dispatch=${node.dispatchId}` : ""
          }  ${node.summary}`,
      );
      if (nodes.length === 0) lines.push("(no progress)");
      if (hasMore) lines.push(`more: mw issue progress ${id} --before ${nodes[nodes.length - 1]?.id}`);
      return lines.join("\n");
    });
  }
  if (action === "update") {
    const id = rest[0];
    if (!id) throw new CliError("missing_argument", "issue update requires <issueId>");
    const body = {};
    for (const key of ["title", "type"]) {
      if (one(opts, key) !== undefined) body[key] = one(opts, key);
    }
    const description = textOption(opts, "description");
    if (description !== undefined) body.description = description;
    const result = await request("PATCH", `/issues/${encodeURIComponent(id)}`, {
      body,
      actor: actorFor(opts),
    });
    return emit(opts, result, ({ issue }) => issueBrief(issue));
  }
  if (action === "status") {
    const id = rest[0];
    const status = rest[1];
    if (!id || !status) {
      throw new CliError("missing_argument", "issue status requires <issueId> <status>");
    }
    const body = { status };
    if (one(opts, "wait-reason") !== undefined) body.waitReason = one(opts, "wait-reason");
    if (one(opts, "conclusion") !== undefined) body.conclusion = one(opts, "conclusion");
    if (one(opts, "cancel-reason") !== undefined) body.cancelReason = one(opts, "cancel-reason");
    if (opts["user-confirmed"] === true) body.userConfirmed = true;
    if (one(opts, "question") !== undefined) {
      body.question = {
        text: one(opts, "question"),
        options: many(opts, "option"),
      };
    }
    const result = await request("POST", `/issues/${encodeURIComponent(id)}/status`, {
      body,
      actor: actorFor(opts),
    });
    return emit(opts, result, ({ issue }) => issueBrief(issue));
  }
  if (action === "answer") {
    const id = rest[0];
    if (!id) throw new CliError("missing_argument", "issue answer requires <issueId>");
    const text = requireOne(opts, "text");
    const result = await request("POST", `/issues/${encodeURIComponent(id)}/answer`, {
      body: { text },
      actor: actorFor(opts),
    });
    return emit(opts, result, ({ issue }) => issueBrief(issue));
  }
  if (action === "reopen") {
    const id = rest[0];
    if (!id) throw new CliError("missing_argument", "issue reopen requires <issueId>");
    const result = await request("POST", `/issues/${encodeURIComponent(id)}/reopen`, {
      actor: actorFor(opts),
    });
    return emit(opts, result, ({ issue }) => `${issueBrief(issue)}\nnext: mw task list ${issue.id}`);
  }
  if (action === "follow") {
    const id = rest[0];
    const mode = rest[1];
    if (!id || !mode) {
      throw new CliError("missing_argument", "issue follow requires <issueId> <assistant|manual>");
    }
    const body = { mode };
    if (one(opts, "session") !== undefined) body.sessionId = one(opts, "session");
    if (one(opts, "workdir") !== undefined) body.workdir = one(opts, "workdir");
    if (one(opts, "worktree") !== undefined) body.worktree = jsonFlag(one(opts, "worktree"), "worktree");
    const result = await request("POST", `/issues/${encodeURIComponent(id)}/follow-mode`, {
      body,
      actor: actorFor(opts),
    });
    return emit(opts, result, (value) => {
      const lines = [issueBrief(value.issue)];
      if (value.session) lines.push(`followSession: ${value.session.id}  ${value.session.title}`);
      return lines.join("\n");
    });
  }
  throw new CliError("unknown_command", `unknown issue command: ${String(action)}`);
}

async function handleTask(action, rest, opts) {
  if (action === "create") {
    const issueId = rest[0];
    if (!issueId) throw new CliError("missing_argument", "task create requires <issueId>");
    const body = { title: requireOne(opts, "title") };
    const spec = textOption(opts, "spec");
    if (spec !== undefined) body.spec = spec;
    if (one(opts, "deps") !== undefined) body.deps = commaList(one(opts, "deps"));
    const result = await request("POST", `/issues/${encodeURIComponent(issueId)}/tasks`, {
      body,
      actor: actorFor(opts),
    });
    return emit(opts, result, ({ task }) =>
      `${taskLine(task)}\nnext: mw work start ${task.id}${
        task.status === "pending" ? " (blocked by deps until they complete)" : ""
      }`,
    );
  }
  if (action === "list") {
    const issueId = rest[0];
    if (!issueId) throw new CliError("missing_argument", "task list requires <issueId>");
    const result = await request("GET", `/issues/${encodeURIComponent(issueId)}/tasks`);
    return emit(opts, result, ({ tasks }) =>
      tasks.length === 0 ? "(no tasks)" : tasks.map(taskLine).join("\n"),
    );
  }
  if (action === "get") {
    const taskId = rest[0];
    if (!taskId) throw new CliError("missing_argument", "task get requires <taskId>");
    const result = await request("GET", `/tasks/${encodeURIComponent(taskId)}`);
    return emit(opts, result, (detail) => {
      const lines = [taskLine(detail.task)];
      if (detail.task.spec) lines.push(`spec: ${detail.task.spec}`);
      if (detail.task.deps.length) lines.push(`deps: ${detail.task.deps.join(",")}`);
      if (detail.task.result) lines.push(`result: ${detail.task.result}`);
      if (detail.task.files?.length) lines.push(`files: ${detail.task.files.join(", ")}`);
      if (detail.task.reason) lines.push(`reason: ${detail.task.reason}`);
      lines.push(`dispatches (${detail.dispatches.length}):`);
      for (const dispatch of detail.dispatches) lines.push(`- ${dispatchLine(dispatch)}`);
      lines.push(`progress: ${detail.progress.length}`);
      return lines.join("\n");
    });
  }
  if (action === "update") {
    const taskId = rest[0];
    if (!taskId) throw new CliError("missing_argument", "task update requires <taskId>");
    const body = {};
    if (one(opts, "title") !== undefined) body.title = one(opts, "title");
    const spec = textOption(opts, "spec");
    if (spec !== undefined) body.spec = spec;
    if (one(opts, "deps") !== undefined) body.deps = commaList(one(opts, "deps"));
    const result = await request("PATCH", `/tasks/${encodeURIComponent(taskId)}`, {
      body,
      actor: actorFor(opts),
    });
    return emit(opts, result, ({ task }) => taskLine(task));
  }
  if (action === "delete") {
    const taskId = rest[0];
    if (!taskId) throw new CliError("missing_argument", "task delete requires <taskId>");
    const result = await request("DELETE", `/tasks/${encodeURIComponent(taskId)}`, {
      actor: actorFor(opts),
    });
    return emit(opts, result, () => `task ${taskId} deleted`);
  }
  if (action === "status") {
    const taskId = rest[0];
    const status = rest[1];
    if (!taskId || !status) {
      throw new CliError("missing_argument", "task status requires <taskId> <status>");
    }
    const body = { status };
    if (one(opts, "result") !== undefined) body.result = one(opts, "result");
    if (one(opts, "reason") !== undefined) body.reason = one(opts, "reason");
    const files = many(opts, "file");
    if (files.length > 0) body.files = files;
    const result = await request("POST", `/tasks/${encodeURIComponent(taskId)}/status`, {
      body,
      actor: actorFor(opts),
    });
    return emit(opts, result, ({ task }) => taskLine(task));
  }
  throw new CliError("unknown_command", `unknown task command: ${String(action)}`);
}

async function handleWork(action, rest, opts) {
  if (action === "start") {
    const taskId = rest[0];
    if (!taskId) throw new CliError("missing_argument", "work start requires <taskId>");
    const body = {};
    if (one(opts, "worker") !== undefined) body.workerId = one(opts, "worker");
    if (one(opts, "workdir") !== undefined) body.workdir = one(opts, "workdir");
    if (one(opts, "worktree") !== undefined) body.worktree = jsonFlag(one(opts, "worktree"), "worktree");
    if (opts["new-worker"] === true) body.newWorker = true;
    if (one(opts, "retry-of") !== undefined) body.retryOf = one(opts, "retry-of");
    const result = await request("POST", `/tasks/${encodeURIComponent(taskId)}/dispatch`, {
      body,
      actor: actorFor(opts),
    });
    return emit(opts, result, (value) => {
      const lines = [
        dispatchLine(value.dispatch),
        workerReuseLine(value),
        taskLine(value.task),
        `next: mw work show ${value.dispatch.id}`,
      ].filter(Boolean);
      return lines.join("\n");
    });
  }
  if (action === "list") {
    const params = new URLSearchParams();
    const issueId = one(opts, "issue");
    if (issueId) params.set("issueId", issueId);
    const taskId = one(opts, "task");
    if (taskId) params.set("taskId", taskId);
    if (opts.active) params.set("active", "1");
    const query = params.toString();
    const result = await request("GET", `/dispatches${query ? `?${query}` : ""}`);
    return emit(opts, result, ({ dispatches }) =>
      dispatches.length === 0
        ? "(no dispatches)"
        : dispatches.map(dispatchLine).join("\n"),
    );
  }
  if (action === "show") {
    const dispatchId = rest[0];
    if (!dispatchId) throw new CliError("missing_argument", "work show requires <dispatchId>");
    const result = await request("GET", `/dispatches/${encodeURIComponent(dispatchId)}`);
    return emit(opts, result, (detail) => {
      const lines = [dispatchLine(detail.dispatch)];
      lines.push(`task: ${taskLine(detail.task)}`);
      lines.push(`issue: ${issueLine(detail.issue)}`);
      if (detail.dispatch.result) lines.push(`result: ${detail.dispatch.result}`);
      if (detail.dispatch.reason) lines.push(`reason: ${detail.dispatch.reason}`);
      if (detail.dispatch.specSnapshot) lines.push(`spec: ${detail.dispatch.specSnapshot}`);
      const pendingQuestions = detail.questions.filter((q) => q.answer === undefined);
      for (const question of pendingQuestions) {
        lines.push(
          `pending question ${question.id}: ${question.text}${
            question.options?.length ? `（${question.options.join(" | ")}）` : ""
          }`,
        );
      }
      lines.push(`progress: ${detail.progress.length}`);
      lines.push(`messages: ${detail.messages.length}`);
      lines.push(`permissions: ${detail.permissions.length}`);
      return lines.join("\n");
    });
  }
  if (action === "read") {
    const dispatchId = rest[0];
    if (!dispatchId) throw new CliError("missing_argument", "work read requires <dispatchId>");
    const params = new URLSearchParams();
    if (one(opts, "limit") !== undefined) params.set("limit", one(opts, "limit"));
    const query = params.toString();
    const result = await request(
      "GET",
      `/dispatches/${encodeURIComponent(dispatchId)}/read${query ? `?${query}` : ""}`,
    );
    return emit(opts, result, ({ messages, hasMore }) => {
      const text = renderMessages(messages);
      const lines = [text || "(no messages)"];
      if (hasMore) lines.push("(more messages exist)");
      return lines.join("\n");
    });
  }
  if (action === "send") {
    const dispatchId = rest[0];
    if (!dispatchId) throw new CliError("missing_argument", "work send requires <dispatchId>");
    const text = requireOne(opts, "text");
    const result = await request(
      "POST",
      `/dispatches/${encodeURIComponent(dispatchId)}/send`,
      { body: { text }, actor: actorFor(opts) },
    );
    return emit(opts, result, (value) =>
      `message ${value.message.id} → ${dispatchLine(value.dispatch)}`,
    );
  }
  if (action === "stop") {
    const dispatchId = rest[0];
    if (!dispatchId) throw new CliError("missing_argument", "work stop requires <dispatchId>");
    const reason = requireOne(opts, "reason");
    const result = await request(
      "POST",
      `/dispatches/${encodeURIComponent(dispatchId)}/stop`,
      { body: { reason }, actor: actorFor(opts) },
    );
    return emit(opts, result, (value) =>
      `${dispatchLine(value.dispatch)}\n${taskLine(value.task)}`,
    );
  }
  if (action === "retry") {
    const dispatchId = rest[0];
    if (!dispatchId) throw new CliError("missing_argument", "work retry requires <dispatchId>");
    const body = {};
    if (one(opts, "worker") !== undefined) body.workerId = one(opts, "worker");
    if (one(opts, "workdir") !== undefined) body.workdir = one(opts, "workdir");
    if (one(opts, "worktree") !== undefined) body.worktree = jsonFlag(one(opts, "worktree"), "worktree");
    if (opts["new-worker"] === true) body.newWorker = true;
    const result = await request(
      "POST",
      `/dispatches/${encodeURIComponent(dispatchId)}/retry`,
      { body, actor: actorFor(opts) },
    );
    return emit(opts, result, (value) =>
      [dispatchLine(value.dispatch), workerReuseLine(value), taskLine(value.task), `next: mw work show ${value.dispatch.id}`]
        .filter(Boolean)
        .join("\n"),
    );
  }
  if (action === "progress") {
    const dispatchId = requireOne(opts, "dispatch");
    const text = requireOne(opts, "text");
    const result = await request(
      "POST",
      `/dispatches/${encodeURIComponent(dispatchId)}/progress`,
      { body: { text }, actor: actorFor(opts, "worker") },
    );
    return emit(opts, result, ({ node }) =>
      `progress ${node.id} recorded for dispatch ${dispatchId}`,
    );
  }
  if (action === "done") {
    const dispatchId = requireOne(opts, "dispatch");
    const outcome = requireOne(opts, "outcome");
    if (outcome !== "succeeded" && outcome !== "failed") {
      throw new CliError("invalid_outcome", "--outcome must be succeeded or failed");
    }
    const body = { outcome };
    const result = one(opts, "result");
    if (result !== undefined) body.result = result;
    const reason = one(opts, "reason");
    if (reason !== undefined) body.reason = reason;
    const files = many(opts, "file");
    if (files.length > 0) body.files = files;
    const response = await request(
      "POST",
      `/dispatches/${encodeURIComponent(dispatchId)}/done`,
      { body, actor: actorFor(opts, "worker") },
    );
    return emit(opts, response, (value) =>
      `${dispatchLine(value.dispatch)}\n${taskLine(value.task)}`,
    );
  }
  if (action === "block") {
    const dispatchId = requireOne(opts, "dispatch");
    const reason = requireOne(opts, "reason");
    const response = await request(
      "POST",
      `/dispatches/${encodeURIComponent(dispatchId)}/block`,
      { body: { reason }, actor: actorFor(opts, "worker") },
    );
    return emit(opts, response, (value) =>
      `${dispatchLine(value.dispatch)}\n${taskLine(value.task)}`,
    );
  }
  if (action === "ask") {
    const dispatchId = requireOne(opts, "dispatch");
    const question = requireOne(opts, "question");
    const options = many(opts, "option");
    const response = await request(
      "POST",
      `/dispatches/${encodeURIComponent(dispatchId)}/ask`,
      { body: { question, ...(options.length > 0 ? { options } : {}) }, actor: actorFor(opts, "worker") },
    );
    return emit(opts, response, ({ question: asked }) =>
      `question ${asked.id} recorded for dispatch ${dispatchId}; wait for the answer or end this turn.`,
    );
  }
  throw new CliError("unknown_command", `unknown work command: ${String(action)}`);
}

async function handleWorker(action, rest, opts) {
  if (action === "list") {
    const issueId = rest[0];
    if (!issueId) throw new CliError("missing_argument", "worker list requires <issueId>");
    const params = new URLSearchParams();
    if (opts.active) params.set("active", "1");
    const query = params.toString();
    const result = await request(
      "GET",
      `/issues/${encodeURIComponent(issueId)}/workers${query ? `?${query}` : ""}`,
    );
    return emit(opts, result, ({ workers }) =>
      workers.length === 0
        ? "(no workers)"
        : workers
            .map(
              (worker) =>
                `${worker.id}  ${worker.session?.status ?? "?"}  workdir=${worker.workdir}${
                  worker.session?.title ? `  ${worker.session.title}` : ""
                }`,
            )
            .join("\n"),
    );
  }
  throw new CliError("unknown_command", `unknown worker command: ${String(action)}`);
}


async function handleAutomation(action, rest, opts) {
  const id =
    action && action !== "create" && action !== "list"
      ? requireOne(opts, "id")
      : "";
  if (action === "create") {
    const name = requireOne(opts, "name");
    const remind = opts.remind === true;
    if (remind) {
      requireOne(opts, "hint");
    } else {
      requireOne(opts, "prompt");
      requireOne(opts, "workdir");
    }
    const body = {
      name,
      prompt: one(opts, "prompt") ?? "",
      workdir: one(opts, "workdir") ?? "",
      triggers: automationTriggersFrom(opts),
    };
    if (remind) body.mode = "remind";
    applyAutomationFields(opts, body);
    const ready = remind
      ? Boolean(String(one(opts, "hint") ?? "").trim()) && body.triggers.length > 0
      : Boolean(body.prompt.trim()) &&
        Boolean(body.workdir.trim()) &&
        body.triggers.length > 0;
    if (ready) body.enabled = true;
    const result = await request("POST", "/automations", { body });
    return emit(opts, result, ({ automation }) => automationBrief(automation));
  }
  if (action === "list") {
    const result = await request("GET", "/automations");
    return emit(opts, result, ({ automations }) =>
      automations.length
        ? automations.map((automation) => automationBrief(automation)).join("\n\n")
        : "(no automations)",
    );
  }
  if (action === "get") {
    const result = await request("GET", `/automations/${encodeURIComponent(id)}`);
    return emit(opts, result, ({ automation }) => automationBrief(automation));
  }
  if (action === "update") {
    const body = {};
    applyAutomationFields(opts, body);
    if (automationHasTriggerArgs(opts)) body.triggers = automationTriggersFrom(opts);
    const result = await request("PATCH", `/automations/${encodeURIComponent(id)}`, {
      body,
    });
    return emit(opts, result, ({ automation }) => automationBrief(automation));
  }
  if (action === "enable" || action === "disable") {
    const result = await request(
      "POST",
      `/automations/${encodeURIComponent(id)}/${action}`,
      { body: {} },
    );
    return emit(opts, result, ({ automation }) => automationBrief(automation));
  }
  if (action === "run") {
    const result = await request("POST", `/automations/${encodeURIComponent(id)}/run`, {
      body: {},
    });
    return emit(opts, result, ({ run }) => automationRunLine(run));
  }
  if (action === "runs") {
    const result = await request("GET", `/automations/${encodeURIComponent(id)}/runs`);
    return emit(opts, result, ({ runs }) =>
      runs.length ? runs.map((run) => automationRunLine(run)).join("\n") : "(no runs)",
    );
  }
  if (action === "delete") {
    const result = await request("DELETE", `/automations/${encodeURIComponent(id)}`);
    return emit(opts, result, () => `deleted automation ${id}`);
  }
  throw new CliError("unknown_command", `unknown automation command: ${String(action)}`);
}

function automationTriggersFrom(opts) {
  const triggers = [];
  for (const expr of many(opts, "cron")) {
    triggers.push({ type: "cron", expr });
  }
  const events = many(opts, "issue-events").flatMap((value) => commaList(value));
  if (events.length > 0) triggers.push({ type: "issue", events });
  return triggers;
}

function automationHasTriggerArgs(opts) {
  return many(opts, "cron").length > 0 || one(opts, "issue-events") !== undefined;
}

function applyAutomationFields(opts, body) {
  const fields = [
    ["name", "name"],
    ["prompt", "prompt"],
    ["workdir", "workdir"],
    ["description", "description"],
    ["model", "model"],
    ["agent", "agentName"],
    ["hint", "assistantHint"],
  ];
  for (const [flag, field] of fields) {
    const value = one(opts, flag);
    if (value !== undefined) body[field] = value;
  }
  if (opts.remind) body.mode = "remind";
}

function automationTriggerText(trigger) {
  if (!trigger || typeof trigger !== "object") return "";
  if (trigger.type === "cron") return `cron:${trigger.expr}`;
  if (trigger.type === "issue") return `issue:${(trigger.events ?? []).join(",")}`;
  if (trigger.type === "once") return `once:${trigger.at}`;
  return String(trigger.type ?? "");
}

function automationLine(automation) {
  return `${automation.id}  [${automation.enabled ? "enabled" : "disabled"}]  [${automation.mode ?? "agent"}]  ${automation.name}`;
}

function automationBrief(automation) {
  const lines = [automationLine(automation)];
  if (automation.description) lines.push(`description: ${automation.description}`);
  if (automation.workdir) lines.push(`workdir: ${automation.workdir}`);
  if (automation.assistantHint) lines.push(`assistantHint: ${automation.assistantHint}`);
  const triggers = (automation.triggers ?? [])
    .map(automationTriggerText)
    .filter(Boolean);
  if (triggers.length > 0) lines.push(`triggers: ${triggers.join(" | ")}`);
  return lines.join("\n");
}

function automationRunLine(run) {
  const at = run.startedAt ? new Date(run.startedAt).toISOString() : "";
  return `${run.id}  [${run.status}]  ${run.trigger?.type ?? "unknown"}${at ? `  ${at}` : ""}`;
}

async function handlePermission(action, rest, opts) {
  if (action === "list") {
    const params = new URLSearchParams();
    const dispatchId = one(opts, "dispatch");
    if (dispatchId) params.set("dispatchId", dispatchId);
    const query = params.toString();
    const result = await request("GET", `/permissions${query ? `?${query}` : ""}`);
    return emit(opts, result, ({ permissions }) =>
      permissions.length === 0
        ? "(no pending permissions)"
        : permissions
            .map(
              (permission) =>
                `${permission.permissionId}  dispatch=${permission.dispatchId}  ${permission.toolName}  ${permission.description}`,
            )
            .join("\n"),
    );
  }
  if (action === "resolve") {
    const permissionId = rest[0];
    if (!permissionId) {
      throw new CliError("missing_argument", "permission resolve requires <permissionId>");
    }
    const dispatchId = requireOne(opts, "dispatch");
    if (opts.allow === opts.deny) {
      throw new CliError("missing_argument", "pass exactly one of --allow / --deny");
    }
    const behavior = opts.allow ? "allow" : "deny";
    const body = { dispatchId, behavior };
    if (one(opts, "message") !== undefined) body.message = one(opts, "message");
    const result = await request(
      "POST",
      `/permissions/${encodeURIComponent(permissionId)}/resolve`,
      { body, actor: actorFor(opts) },
    );
    return emit(opts, result, (value) =>
      `permission ${permissionId} · ${value.behavior}`,
    );
  }
  throw new CliError("unknown_command", `unknown permission command: ${String(action)}`);
}

main().catch((err) => {
  const code = err && typeof err === "object" && err.code ? err.code : "error";
  const message = err instanceof Error ? err.message : String(err);
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify({ ok: false, error: { code, message } }));
  }
  console.error(`error: ${code}: ${message}`);
  process.exit(1);
});
