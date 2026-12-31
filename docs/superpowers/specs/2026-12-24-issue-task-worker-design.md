# Issue / Task / Worker 模型设计

日期：2026-12-24
状态：已确认（2026-12-25）；实施计划：[2026-12-25-issue-task-worker-implementation.md](../plans/2026-12-25-issue-task-worker-implementation.md)

## 目标与边界

- 旧 Issue 模式整套重做，不留兼容层：删除 `agentMode`（single/split）、checklist items、规划/执行会话、待审核/待关闭、replyNote/replyPending、旧的 `issue-progress` JSONL / RecordProgress 台账等概念；新的 Issue 进展另做自动事件流。
- Issue 只作为给人看的一件事：标题、markdown 描述、分类、状态。真正执行拆成 Task。
- Worker 是执行 Task 的 agent 会话，不是独立实体；复用现有会话的 workdir / worktree。
- 新建 worker / 人工跟进会话时，传了 worktree spec 就由 server 创建 worktree（name/branch 可省，按 workdir 所在仓库推导），并把会话工作目录设为新建路径；Issue 关闭时删除该 Issue 的所有 worker/follow worktree。
- Issue / Task 数据改为 SQLite（`~/.muse-work/db/issues.sqlite`），会话、消息、配置仍用现有存储。旧 `issues.json` / `issues-closed/` 原样归档，不迁移。
- Issue 可以重开；未关闭时可以绑定一个人工跟进会话，与助手跟进切换；关闭后绑定会话只可查看。
- 旧 Issue 的 `priority` / tag 删除；`type` 分类保留，沿用 `bug | feature | research | analysis | review | work`，默认 `work`。

## TypeScript 模型

```ts
export type IssueStatus =
  | "pending"
  | "working"
  | "waiting"
  | "needs_you"
  | "done"
  | "canceled";

export type IssueType = "bug" | "feature" | "research" | "analysis" | "review" | "work";
export type FollowMode = "assistant" | "manual";

export type IssueQuestion = {
  /** Markdown 问题说明 */
  text: string;
  /** 2~4 个推荐选项；用户也可以自己输入 */
  options: string[];
};

export type Issue = {
  id: string;
  title: string;
  description: string; // markdown
  type: IssueType;
  status: IssueStatus;
  followMode: FollowMode; // 默认 assistant
  followSessionId?: string; // manual 绑定的人工跟进会话，严格 1:1
  question?: IssueQuestion; // 仅 needs_you
  answer?: string; // 用户提交的最终文本（选中的选项文本或自定义文本）
  waitReason?: string; // 仅 waiting
  conclusion?: string; // 仅 done
  cancelReason?: string; // 仅 canceled
  createdAt: number; // epoch ms
  updatedAt: number; // epoch ms
};

export type TaskStatus =
  | "pending"
  | "ready"
  | "dispatched"
  | "failed"
  | "complete"
  | "blocked";

export type Task = {
  id: string;
  issueId: string;
  title: string;
  /** 给 worker 的任务说明：目标、范围/边界、产物、验收标准、相关文件 */
  spec: string;
  /** 依赖的 Task id，只能引用同一个 Issue */
  deps: string[];
  status: TaskStatus;
  result?: string; // 仅 complete
  files?: string[]; // 仅 complete：交付产物绝对路径
  reason?: string; // 仅 failed / blocked
  createdAt: number;
  updatedAt: number;
};

export type IssueWorker = {
  id: string; // = 对应的 agent 会话 id
  issueId: string;
  workdir: string; // worker 创建时确定，必填
  worktree?: {
    name: string;
    branch: string;
    baseBranch?: string;
    repoRoot: string;
  };
  createdAt: number;
  updatedAt: number;
};

export type DispatchStatus = "pending" | "dispatched" | "completed" | "failed";

export type Dispatch = {
  id: string;
  taskId: string;
  workerId: string; // IssueWorker.id
  status: DispatchStatus;
  /** dispatch 时 Task.spec 的快照 */
  specSnapshot: string;
  createdAt: number; // attempt 建立
  lastActivityAt: number; // 最近 activity（dispatch、progress、send、turn、question）
  dispatchedAt?: number; // 进入 dispatched
  endedAt?: number;
  result?: string; // completed
  reason?: string; // failed
};

export type IssueProgressKind =
  | "issue-created"
  | "issue-status"
  | "follow-mode"
  | "task-created"
  | "task-status"
  | "dispatch-started"
  | "dispatch-finished"
  | "worker-progress"
  | "dispatch-message"
  | "question-asked"
  | "question-answered"
  | "artifact-added";

export type IssueProgressNode = {
  id: string;
  issueId: string;
  kind: IssueProgressKind;
  summary: string; // 列表显示的一两句话
  detail?: string;
  taskId?: string;
  dispatchId?: string;
  createdAt: number;
};

export type DispatchMessage = {
  id: string;
  dispatchId: string;
  text: string; // 当前跟进方之后补给 worker 的消息
  createdAt: number;
};

export type DispatchQuestion = {
  id: string;
  dispatchId: string;
  text: string;
  options?: string[];
  answer?: string;
  createdAt: number;
  answeredAt?: number;
};
```

状态专属字段只在该状态存在：离开 `waiting` 清 waitReason，离开 `needs_you` 清 question / answer，
离开 `done` 清 conclusion，离开 `canceled` 清 cancelReason；Task 离开 `complete` 清 result / files，
离开 `failed` / `blocked` 清 reason。`followSessionId` 与 followMode 无关，切换模式不丢。

## SQLite

文件：`~/.muse-work/db/issues.sqlite`（Node 24 内置 `node:sqlite`；Electron 43 / CLI 均已验证可用）。

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE issues (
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

-- 一个 follow session 只能绑一个 Issue
CREATE UNIQUE INDEX issues_follow_session_uindex
  ON issues(follow_session_id) WHERE follow_session_id IS NOT NULL;

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  spec TEXT NOT NULL DEFAULT '',
  deps_json TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(deps_json)),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','ready','dispatched','failed','complete','blocked')),
  result TEXT,
  files_json TEXT CHECK (files_json IS NULL OR json_valid(files_json)),
  reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX tasks_issue_idx ON tasks(issue_id);
CREATE INDEX tasks_status_idx ON tasks(status);

-- worker 是会话；同一个会话同时承担 worker 身份和工作目录/worktree 配置。
CREATE TABLE issue_workers (
  session_id TEXT PRIMARY KEY,
  issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  workdir TEXT NOT NULL,
  worktree_json TEXT CHECK (worktree_json IS NULL OR json_valid(worktree_json)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX issue_workers_issue_idx ON issue_workers(issue_id);

-- Task 和 worker 的关系由 dispatch 记录链接；每次派发都是一条 attempt。
CREATE TABLE dispatches (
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

CREATE INDEX dispatches_task_idx ON dispatches(task_id);
CREATE INDEX dispatches_worker_idx ON dispatches(worker_id);
-- 同一 Task / 同一 worker 同时最多一条 active（pending 或 dispatched）attempt
CREATE UNIQUE INDEX dispatches_active_task_uindex
  ON dispatches(task_id) WHERE status IN ('pending','dispatched');
CREATE UNIQUE INDEX dispatches_active_worker_uindex
  ON dispatches(worker_id) WHERE status IN ('pending','dispatched');

CREATE TABLE issue_progress (
  id TEXT PRIMARY KEY,
  issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  detail TEXT,
  task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  dispatch_id TEXT REFERENCES dispatches(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);

CREATE INDEX issue_progress_issue_idx ON issue_progress(issue_id, created_at);
CREATE INDEX issue_progress_dispatch_idx ON issue_progress(dispatch_id);

CREATE TABLE dispatch_messages (
  id TEXT PRIMARY KEY,
  dispatch_id TEXT NOT NULL REFERENCES dispatches(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX dispatch_messages_dispatch_idx ON dispatch_messages(dispatch_id);

CREATE TABLE dispatch_questions (
  id TEXT PRIMARY KEY,
  dispatch_id TEXT NOT NULL REFERENCES dispatches(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  options_json TEXT CHECK (options_json IS NULL OR json_valid(options_json)),
  answer TEXT,
  created_at INTEGER NOT NULL,
  answered_at INTEGER
);

CREATE INDEX dispatch_questions_dispatch_idx ON dispatch_questions(dispatch_id);
```

- `deps_json` 存 `string[]`，`question_json` 存 `IssueQuestion`；写入时在服务层校验 JSON 结构。
- worker 的展示信息来自对应会话；`issue_workers` 负责归属和 workdir/worktree 配置（创建后固定）。
- 活跃 worker = 有 `dispatches.status IN ('pending','dispatched')` 的 worker；没有 active dispatch 且 workdir 仍存在的同 Issue worker 才可复用。关闭时被清理了 worktree 的旧 worker 不可复用，重开后再派发要用 `--workdir` 新建 worker。
- Dispatch `pending` = `work start` 已建 attempt 但还没确认发出；`dispatched` = worker 已派发/在跑；`completed` = worker 报了成功；`failed` = worker 报失败、报 blocked、强制中止，或 worker 没汇报就退出。
- `work start`/`work retry` 事务顺序：建 Dispatch `pending` → 给 worker 发消息成功 → `dispatched` + Task `dispatched`。发消息失败：Dispatch `failed`、Task 回到派发前状态，命令报错。`pending` 只在这次命令内短暂存在。
- `lastActivityAt` 在 dispatch 成功、worker progress、`work send`、worker-turn、question 时更新。active Dispatch 超过 **30 分钟**无活动 → 给当前跟进方发一条 `worker-stalled` 提醒（同一段静默期只发一次），不改任何状态；有新活动重置。
- 启动时扫 active Dispatch：worker 会话还在/可恢复就接回；不可用 → Dispatch `failed`、Task 回 `ready`，给当前跟进方发 `worker-turn`（outcome `error`，reason `worker_lost`）。
- Issue 进展统一存 `issue_progress`：服务端在状态/任务/dispatch/提问/交付时自动追加；worker 的 `mw work progress` 是 `kind = 'worker-progress'` 的 node，挂 `dispatchId`，Task 详情按 Dispatch 过滤。不再单独设 `dispatch_progress`，也不需要代理手写 `RecordProgress`。
- `dispatch_messages` 存当前跟进方在执行期间用 `mw work send` 追加给 worker 的消息；不新建 Dispatch、不改 Task 状态。
- `dispatch_questions` 存 worker 用 `mw work ask` 问当前跟进方的问题；`answer` 为空即 pending。存在 pending question 时，worker 本轮结束不算 `dispatch failed`，回答由 `mw work send` 发回同一个 Dispatch。
- `PRAGMA foreign_keys = ON`；Issue 不提供删除，Task 删除由服务层校验（未 dispatched 且无下游依赖）。
- `schema_version` 记录在 `PRAGMA user_version` 或小型 meta 表；首版 schema = 1。

## 状态规则

### Issue

- `pending`：已记下，没有 worker 在推进。
- `working`：有 worker 在推进。
- `waiting`：等待外部（必须 `waitReason`），也用于交付后等用户审核/验收。
- `needs_you`：等待用户回答（必须 `question`：Markdown 说明、2~4 个推荐选项、可自定义输入，单选）。
  - 用户提交：写 `answer`，状态仍为 `needs_you`；发事件给当前跟进方，不发自动状态变更。
  - 离开 `needs_you` 时清 question / answer。
- `done`：完成（必须 `conclusion`）；不要求全部 Task complete。
- `canceled`：取消（必须 `cancelReason`）。

Issue 状态由助手 / 当前跟进方修改；程序只在 dispatch 时自动 `pending → working`，不自动做其他 Issue 状态迁移。最后一个活跃 Dispatch 结束、所有 Task 都 complete 且没有待派发 Task 时，跟进方必须把 Issue 从 `working` 收敛：默认 `waiting`（waitReason「等待用户审核/验收」），不能停在 `working`，也不能自动 `done`；用户明确确认完成（或事先授权）才 `done`，需要用户回答具体问题才 `needs_you`。

- `done` / `canceled` 都停掉活跃 worker。
- `canceled`：所有未完成 Task 置 `failed`，reason 记取消原因（已 complete 的保留）。
- `done`：把 `dispatched` 的 Task 置 `failed`（reason: Issue 已完成）；`pending` / `ready` / `blocked` 保留原状态。
- 重开：`done` / `canceled` → `pending`，清 conclusion / cancelReason；Task 状态不变。
- 人和助手都可以重开；重开后仍按当前 followMode 决定跟进方。

### Task

- `pending`：有依赖尚未全部 `complete`。
- `ready`：依赖已满足，可以 dispatch。无依赖的新 Task 直接是 ready。
- `dispatched`：已派给 worker，正在执行。
- `failed`：失败，必须 `reason`。
- `complete`：成功，必须 `result`；可带交付文件 `files`（绝对路径）。
- `blocked`：阻塞，必须 `reason`。

规则：

- 只有 dispatch 能进入 `dispatched`；dispatch 接受 `ready` / `failed` / `blocked`，前提是依赖已满足。
- 助手 / 当前跟进方可改 Task 状态；worker 可以把自己正在执行的 Task 改成 `complete` / `failed` / `blocked`。
- 依赖变化后，只对未 dispatched 的 `pending` / `ready` 按依赖事实重算：全部 complete → ready，否则 pending。依赖只作“未开始/可派发”的门槛；已 `complete` 的下游 Task 不因上游回退而自动回退。
- `deps` 只能引用同一 Issue 内的 Task，不能自依赖、不能成环、不能引用未知 ID。
- Task 的 `spec` / `deps` 在 `dispatched` 时冻结；`title` 可改。
- 助手把 dispatched 的 Task 改离 dispatched、Issue 进入终态时，都先中止该 worker 当前回合，transcript 保留。
- worker 用工具回报：成功 → Task `complete` + result/files、Dispatch `completed`；失败 → Task `failed`、Dispatch `failed`；
  报 blocked → Task `blocked` 留在 blocked、Dispatch `failed`（带 blocked reason）。
- `files` 只随 `complete` 存在；每个路径必须是**绝对路径且文件存在**（否则拒绝 complete）。`files` 只收需要用户单独打开、下载或预览的最终文件（Office 文档、PDF、图片、表格、幻灯片等）；只是改了源码、配置等不登记，用 diff / 行号 / 路径说明；中间产物、草稿、临时文件不登记；答案本身能用文字或 Markdown 说清时不单独生成文件。Issue 详情的「交付产物」是全部 complete Task 的 `files` 聚合视图（附带 taskId/title），按 path **去重**；点击时文件已不存在给提示「文件已失效」，不自动删记录。
- worker 的 turn settled 不等于做完：这一轮没调用 `work done/fail/block`、也没有 pending ask/permission 时，Task/Dispatch 保持 `dispatched`，给当前跟进方发 `worker-turn` 事件（outcome `idle`）。worker 会话还在，可以用 `mw work send` 继续。
- worker turn 以 error 结束：同样不自动改 Task/Dispatch 状态，发 `worker-turn` 事件（outcome `error`）；由当前跟进方决定继续、stop 或 retry。
- 只有 worker 明确 `work done/fail/block`、跟进方 `work stop`、或派发/发送命令发现 worker 会话不可用，才把 Dispatch 结算为 failed；派发或发送命令会直接返回错误。
- 助手把 dispatched 的 Task 改离 dispatched、或 Issue 进入终态强制中止 → 当前 Dispatch 记 `failed`（带原因）。
- 重试可换 worker：每次 dispatch 生成新的 Dispatch 记录；Task 不再存 worker 字段，当前/历史 worker 都从 Dispatch 查。
- 删除 Task 会级联删掉它的 Dispatch 和 issue_progress 的进度记录。
- 删除 Task：仅限未 dispatched、非 complete 且没有其他 Task 依赖它的 Task；已 dispatched 要先置 `failed` 停 worker。

## 进展与交付产物

- Issue 的进展是自动事件流（`issue_progress`）：服务端在 Issue 创建/状态变化/跟进模式切换、Task 创建/状态变化、Dispatch 开始/结束、worker 阶段汇报、提问与回答、交付文件时自动写入；不需要代理手写 `RecordProgress`。
- kind：`issue-created`、`issue-status`、`follow-mode`、`task-created`、`task-status`、`dispatch-started`、`dispatch-finished`、`worker-progress`、`question-asked`、`question-answered`、`artifact-added`。
- worker 的 `mw work progress` 即 `kind = 'worker-progress'` 的进度 node；挂在 `dispatchId`，Task/Dispatch 详情按它过滤。统一走 `issue_progress`，不再有单独的 `dispatch_progress` 表。
- 不为 token / 工具调用 / 打开详情写进展；只在有意义的状态、结果、阶段汇报点写。
- `mw issue progress <issueId> [--limit 50] [--before <nodeId>]` 分页读（cursor）；`mw issue get` 带最近进展；Issue 列表可显示最新一条。旧的 Issue 级未读（本地 `seenAt`）可保留。不做额外去重/压缩（条数不多）。
- Task 完成时的 `files` 是交付产物；Issue 详情聚合展示「交付产物」，每条带绝对路径、taskId、taskTitle、任务完成时间。
- 人工跟进/助手直接产出的文件可以用 `mw issue deliverable add <issueId> --file <绝对路径> [--note ...]` 登记为 Issue 级交付产物（`source = manual`），不挂 Task；与 Task 的 files 按路径去重，也可以 remove。

## Worker 与人工跟进

- Worker：真实 agent 会话，属于一个 Issue；可以串行处理多个 Task；同一时刻只执行一个 Task。
  - 新 worker 只能在 dispatch 时创建：必须给 workdir，可选 worktree；默认复用空闲 worker 并沿用它自己的 workdir，`--workdir` 不代表一定新建，强制新建要用 `--new-worker`。并行任务在所有 worker 都忙时再带 `--workdir` 新建。
  - 不能拿任意普通会话当 worker；worker 不进普通会话列表，只在 Issue / Task 详情里只读打开 transcript。
  - 完成后不算活跃 worker，但可复用；闲置/活跃 worker 供当前跟进方查看。
- 人工跟进模式：`issues.follow_mode = 'manual'`，`follow_session_id` 绑定一个协调会话（严格 1:1，一个会话也只绑一个 Issue）。
  - 该会话不是 worker；它可以聊方案、创建/编辑 Task、dispatch、改 Issue 状态。human follow 必须先加载 `issue:issue-management` skill，只协调不自己改产品代码；worker 的 Task 只走 `mw task`。
  - 人工跟进会话关闭 Issue（done / canceled）必须有用户明确确认：CLI/API 要带确认标记（`--user-confirmed`），不能因 worker 全部完成而自动关单；默认汇报结果并置 `waiting`。
  - 首次切 manual：选 workdir/worktree 新建会话，或选一个未绑定其他 Issue 的已有会话。
  - 从 assistant 切 manual：**UI 上**二次确认（说清将改由绑定会话跟进、助手不再收事件、进行中 worker 不受影响）；确认后才切。manual → assistant 不需确认。服务端/CLI 不强制这道确认，允许绕过。
  - 切换模式只改 followMode；不换 Issue / Task，绑定保留；进行中的 worker 不受影响；新接手方收到 Issue 快照。事件发给当前跟进方；只有当前跟进方能改状态、创建 Task、dispatch。
  - **例外：Issue 进入 `done` / `canceled` 时，不论 followMode 是 assistant 还是 manual，都要额外给助手发一条 `issue-closed` 事件**，带 `issueId, title, status, conclusion/cancelReason`。人工跟进时这不会把普通 worker 事件发给助手，只通知关闭结果。
  - Issue done/canceled 后绑定会话与 worker 会话都保留可查看，但不能再切换 followMode（绑定保留；要换先 reopen）。
- 助手跟进模式：当前 `assistant` 负责同样的事。Issue/Task/权限操作统一走 `mw` CLI + `issue-management` skill，不再注册专用的助手工具。

## CLI（mw）与 skill

所有 Issue / Task / Worker / Dispatch / 权限操作统一由 `mw` 命令完成。它调用本地 server 的 HTTP API（沿用 `MUSE_SERVER_URL` / `server-url` 发现规则）。`mw` 写命令带调用方身份（`assistant` 或 sessionId）；server 校验当前 followMode：assistant 模式只允许助手，manual 只允许 `followSessionId`，否则返回 409 `not_follower`。用户在 UI 的操作走独立的用户入口。

调度以 **Dispatch** 为中心（参考 Orca orchestration）：

- worker 的所有回报、`mw work send`、权限审批都指向 `--dispatch <dispatchId>`，不靠可重用的 taskId 认 attempt。Task 重试后旧 dispatch 的迟到回报会被拒绝，不会写进新 attempt。
- `mw work start` 的 worker preamble 带 issueId / taskId / dispatchId / workerSessionId 及 Worker contract（可用命令、必须 `mw work done` 一次）。
- `mw work done` 必须给 `--outcome succeeded|failed`；同一 dispatch 重复报同一结果幂等，结果冲突或过期 dispatch 拒绝。
- 输出约定：默认简短回执（ID + 状态 + 下一步）；`--json` 输出 `{"ok":true,"result":{...}}`；`--full` 给完整记录；失败非零退出，stderr `error: <code>: <message>`。
- 不新增 Run 实体：Issue 就是命名空间和事件收件方。worker 会话保留不自动回收，不做 release/keep-open；暂无 terminal / 远程机。

### Issue

```bash
mw issue create --title "..." [--description "..."] [--type bug|feature|research|analysis|review|work]
mw issue list [--all] [--status pending|working|waiting|needs_you|done|canceled]
mw issue get <issueId>
mw issue progress <issueId> [--limit 50] [--before <nodeId>]
mw issue update <issueId> [--title "..."] [--description "..."] [--type ...]
mw issue status <issueId> waiting --wait-reason "..."
mw issue status <issueId> needs_you --question "..." --option "选项A" --option "选项B"
mw issue status <issueId> done --conclusion "..."
mw issue status <issueId> canceled --cancel-reason "..."
mw issue status <issueId> pending|working
mw issue reopen <issueId>
mw issue answer <issueId> --text "..."          # 详情页表单用，CLI 也留一份
mw issue follow <issueId> assistant
mw issue follow <issueId> manual --session <sessionId>
mw issue follow <issueId> manual --workdir <path> [--worktree '<json>']
```

- `--option` 传 2~4 个；允许用户自己输入。
- `waiting` 必须有 waitReason，`needs_you` 必须有 question，`done` 必须有 conclusion，`canceled` 必须有 cancelReason。
- 没有 `issue delete`。

### Task

```bash
mw task create <issueId> --title "..." [--spec "..."] [--deps id1,id2]
mw task list <issueId>
mw task get <taskId>
mw task update <taskId> [--title "..."] [--spec "..."] [--deps id1,id2]
mw task delete <taskId>
mw task status <taskId> pending|ready|complete|failed|blocked [--result "..."] [--file <path>...] [--reason "..."]
```

- 不能直接设 `dispatched`，只能走 `mw work start`。
- `complete` 必须有 `--result`，可为交付产物传 `--file <path>`（可重复）；`failed` / `blocked` 必须有 `--reason`。
- `dispatched` 时 `--spec` / `--deps` 不能改。

### 协作与派发（Dispatch）

协调方（助手 / 人工跟进会话）用：

```bash
mw work start <taskId>
    [--worker <workerSessionId>]
    [--workdir <path> [--worktree '<json>'] [--new-worker]]
    [--retry-of <dispatchId>]

mw work list --issue <issueId> [--task <taskId>] [--active]
mw work show <dispatchId>
mw work read <dispatchId> [--limit 50]
mw work send <dispatchId> --text "补充给 worker 的信息"
mw work stop <dispatchId> --reason "停止原因"
mw work retry <dispatchId> [--worker <workerSessionId> | --workdir <path> [--new-worker]]
```

- `mw work start` 创建新的 Dispatch（进入 `dispatched`），**默认复用该 Issue 的空闲 worker**；即使传了 `--workdir`，只要有空闲 worker 也复用。只有没有空闲 worker、或显式传 `--new-worker` / `--worktree` 时才新建。`mw work retry` 相当于对失败的 Dispatch 再起一个 attempt，默认复用原 worker 和工作目录。`work-start` / `send` 可作别名。前置：Issue 为 `pending`/`working`，Task 为 `ready`/`failed`/`blocked` 且依赖全部 `complete`，否则报错。
- `mw work send` 只对当前活跃的 Dispatch 有效，否则返回 `dispatch_inactive`；不新建 Dispatch，不改 Task 状态。
- `mw work stop` 会中止 worker，并把 Dispatch、Task 标为 `failed`（原因必填）。
- `mw work show <dispatchId>`（可带 `--full`）看状态、result、progress、pending question、权限；`mw work read <dispatchId>` 看 worker transcript。

Worker 自己用（`task-worker` skill）：

```bash
mw work progress --dispatch <dispatchId> --text "阶段进度"
mw work done --dispatch <dispatchId> --outcome succeeded --result "..." [--file <path>...]
mw work done --dispatch <dispatchId> --outcome failed --reason "..."
mw work block --dispatch <dispatchId> --reason "..."
mw work ask --dispatch <dispatchId> --question "..." [--option "..." ...]
```

- worker 的回报都必须带 `--dispatch <dispatchId>`；过期或不匹配的 Dispatch 会被拒绝。
- `done` 用 `--outcome succeeded|failed` 统一完成与失败；成功时把 `--file <path>`（可重复）写入 Task.files，并聚合到 Issue 的「交付产物」。`--file` 只登记需要单独打开、下载或预览的最终文件；源码/配置改动、中间产物、草稿和临时文件不登记。
- worker `idle` 没报结果但当前跟进方看 transcript 确认做完了：跟进方可以补认 `mw work done --dispatch <dispatchId> --outcome succeeded --result "..." [--file ...]`（Dispatch → completed、Task → complete），不要用 `mw task status complete` 把 worker 强停。
- `ask` 向当前跟进方提一个问题（可带选项），记录为 pending；worker 可以结束本轮等答复，Dispatch 保持活跃；答复由当前跟进方用 `mw work send` 发回同一个 Dispatch（`ask` 的 `answer` 写回，`answeredAt` 记录时间）。
- turn settled 但没调 `work done` / `work block`，且没有 pending ask/permission → Task/Dispatch 保持 `dispatched`，发 `worker-turn`（outcome `idle`），不算失败。
- 存在 pending ask 时本轮结束不算失败；收到答复后继续同一 Dispatch。
- worker 会话不存在/不可用时，`work start` / `work send` 命令直接报错，不单独发 worker-lost 事件。
- `mw worker list <issueId> [--active]` 查该 Issue 的 worker（含空闲可复用）。

### 权限

```bash
mw permission list [--dispatch <dispatchId>]
mw permission resolve <permissionId> --dispatch <dispatchId> --allow|--deny [--message "..."]
```

助手和人工跟进会话都用 `mw permission resolve`。权限事件带 `permissionId / dispatchId / issueId / taskId / sessionId / toolName / description`。`toolName` 为 `AskUserQuestion` 时先转为 Issue `needs_you` 表单，用户回答（`issue-answer`）后再用 `mw permission resolve --allow --message '<JSON>'` 把答案回给 worker，并把 Issue 设回 working。

## 助手联动（事件）

- 收到 `chat` 事件时，**第一个动作必须先用 `SendMessage` 回用户一句**，再去做 `mw issue create` / `task create` / `work start` 等动作。这个顺序不变。

### 用户后续追加补充信息

用户在原来的聊天里追加信息时，仍然是一次 `chat` 事件：

1. 助手先用 `SendMessage` 回一句确认；再用 `mw issue get` / `mw issue list` 找到对应 Issue。
2. 如果 Task 当前有活跃 Dispatch（`dispatched`）：
   `mw work send <dispatchId> --text "用户补充：..."`，写进 `dispatch_messages`，同一 Dispatch、同一个 worker 会话继续；不新建 Dispatch、不改 Task 状态。
3. 如果 Task 是 `ready` / `failed` / `blocked`（worker 当前没在跑）：
   先 `mw task update <taskId> --spec "..."` 把补充写进 spec，再 `mw work start <taskId>`（或 `mw work retry <dispatchId>`）派回同一个空闲 worker，生成新的 Dispatch。
4. 如果 Issue 已 `done` / `canceled`：
   先 `mw issue reopen <issueId>`，再新增 Task 或把旧 Task 改回 ready 后 dispatch。

补充信息写入后，服务端自动记 `issue_progress`；worker 下一轮正常用 `mw work progress` / `mw work done` 回报。若用户是在回答 `needs_you`，仍走 `issue-answer` 事件，不重复走这条。

只有当前跟进方收到事件：`assistant` 模式进助手事件队列；`manual` 模式作为系统消息发给绑定的 follow session（例外：Issue 关闭时同时抄送助手 `issue-closed`）。切换模式时给新跟进方 Issue 快照（Issue、Task、活跃 Dispatch、pending question、最近进展、交付产物）。

| 事件 | 触发 | 关键字段 | 助手做什么 |
|---|---|---|---|
| `worker-turn` | worker 这一轮结束 | `issueId, taskId, dispatchId, outcome: succeeded/failed/blocked/idle/error, result?, files?, reason?, summary` | 看 `mw issue get` 后决定是否继续派发/重试/改 Issue 状态。`idle`/`error` 不改 Task/Dispatch 状态 |
| `worker-stalled` | 活跃 Dispatch 超过 30 分钟无活动 | `issueId, taskId, dispatchId, lastActivityAt` | 提醒；不改状态。看 transcript，`work send` / `work stop` / `work retry` 由跟进方决定 |
| `worker-question` | worker 调 `mw work ask` | `questionId, dispatchId, issueId, taskId, question, options?` | 能答就 `mw work send`；要用户拍板就把 Issue 设为 `needs_you` |
| `issue-answer` | 用户在详情页提交 `needs_you` 表单 | `issueId, question, answer` | 用 `mw work send` 把答案回给 worker，或继续派 Task |
| `permission` | worker 会话请求权限 | `permissionId, dispatchId, issueId, taskId, sessionId, toolName, description` | 普通工具权限用 `mw permission resolve`；`AskUserQuestion` 先转 `needs_you`，等 `issue-answer` 后再带答案 resolve |
| `issue-changed`（人工操作） | 用户在详情页重开/切到助手跟进 | `issueId, 状态/结论/原因` | 更新判断；重开或新接手先 `mw issue get` |
| `issue-closed` | Issue 进入 done / canceled（**任何跟进模式都给助手**） | `issueId, title, status, conclusion? / cancelReason?` | 知道这件事已关闭；不再对已关闭 Issue 派活 |
| `issue-snapshot` | 从 manual 切回 assistant | Issue 快照 | 先读 Issue 再动 |
| `chat` / `automation` | 原有事件 | 原有字段 | 原有处理 |

`worker-turn.outcome`：
- `succeeded` → Task complete + result/files，Dispatch completed
- `failed` → Task failed，Dispatch failed
- `blocked` → Task blocked，Dispatch failed
- `idle` → 状态不动，等跟进方看 transcript 决定 send/stop/retry
- `error` → 状态不动，跟进方决定下一步

不唤醒助手的事件：worker 的 `mw work progress`（只写 Issue 进展）、dispatch 开始/重试、Task 依赖满足变 ready（由那条 worker-turn 事件唤醒）。助手自己执行的 `mw` 命令只返回工具回执，不再额外发事件。旧的 `replyNote`/`replyPending`/`RecordProgress` 链条删除；`issue-closed` 只保留为 Issue 关闭时通知助手的事件；`worker 丢失` 不单列事件：`work start` / `work send` 命令直接报错；启动扫描发现走 `worker-turn` outcome `error`（reason `worker_lost`）。

## 自动化

- 旧 Issue 生命周期触发器（created / review / completed / cancelled，priority 过滤）改掉。
- 新的事件：`created`、进入新状态（pending/working/waiting/needs_you/done/canceled）、`reopened`。
- 去掉 priority / tag 过滤。定时 / 单次 / 手动触发器不变。
- `AssistantHandoff` 的 Issue 台账改为读 SQLite 新模型；只换助手，不换 Issue / Task / worker / 人工跟进会话。

## UI（人工可做）

- Issue 详情：标题、状态、描述、跟进模式切换（助手跟进 / 人工跟进）；状态专属区（waiting 原因、needs_you 问题 + 推荐选项 + 自定义输入、done 结论、canceled 原因）；进展时间线（自动事件流）；工作会话区（每个 worker 用唯一短 ID 区分，显示执行中/空闲、workdir/worktree，以及直达文件树、变更、终端、会话的入口）；交付产物列表（complete Task 的 files 聚合）；Task 列表（标题、状态、spec、deps、result/files 或失败/阻塞原因、worker 会话入口）；底部「完成」「取消」「重开」。
- 人工跟进模式：从「助手跟进」切到「人工跟进」要先二次确认（说明切后由绑定会话跟进、助手不再收该 Issue 的 worker 事件、进行中 worker 不受影响）；确认后人工跟进会话在左侧会话列的顶部 tab 栏出现，跟「小盏」助手 tab 切换（同之前事项会话），走正常的会话详情 UI。在 tab 里跟绑定会话聊方案、建 Task、dispatch。未绑定时确认后先选 workdir/worktree 新建会话，或选择已有会话。
- Worker 会话详情：直接复用现在正常的会话详情 UI（不另做弹窗/新面板）；从 Task 的 worker 入口在左侧会话列的顶部 tab 栏打开一个 worker 会话 tab（正常会话详情 UI），只读（无输入框）；要补充信息由当前跟进方 `mw work send`；消息、工具结果、progress、Task/Dispatch/worker 标识按普通会话详情展示。
- 人只可以：回答 needs_you、完成（必填 conclusion）、取消（必填 cancelReason）、重开、切换跟进模式（未关闭时）。
- 人不能新建/编辑 Issue 或 Task，也不能编辑 Task 状态 / deps——这些走助手或人工跟进会话。worker transcript 只读。
- 旧的「打开 Issue 会话」「新建 Issue」「任务清单」「待审核/待关闭」等入口删除。

## 明确不做

- 不迁移旧 Issue 数据，不与旧 JSON 双写；不保留旧 API / 旧状态值兼容。
- 不做多题问卷；v1 单题单选 + 自定义输入。
- 不做单独取消 Task 的 canceled 状态：取消一律 `failed`。
- 不做 Issue 删除；只 `canceled`。
