---
name: issue-management
description: "管理本机 Issue / Task / Worker / Dispatch。用户交办要做的事、追加补充、问进度、要求完成/取消/重开，或要把 Issue 切到人工跟进时使用。用 mw CLI：issue/task/work/worker/permission。"
---

# Issue 管理（协调方）

Issue 只是给人看的一件事（标题/Markdown 描述/分类/状态）。真正执行拆成 Task，每个 Task 交给 worker 会话（普通 agent 会话）执行；每次派发是一条 Dispatch（attempt）。

**所有操作走本 skill 的 `scripts/mw.mjs`。** server 启动时会把同目录的 `mw` 启动器加到 Bash 的 PATH，可以直接执行 `mw <命令>`；没有 PATH 时在 `scripts/` 目录用 `node mw.mjs <命令>`。`--json` 输出 `{"ok":true,"result":{...}}`；`--full` 输出完整 JSON；失败非零退出，stderr `error: <code>: <message>`。

**调用方身份**：写命令带 `--actor assistant`（默认即 assistant，可省略）或 `--actor <sessionId>`（人工跟进会话）。服务端按当前 followMode 校验：assistant 模式只允许 assistant；manual 模式只允许绑定的 follow session，否则 409 `not_follower`。不匹配的写命令换正确身份或先 `mw issue follow`。

## 状态

- Issue：`pending` / `working` / `waiting` / `needs_you` / `done` / `canceled`。
- Task：`pending`（依赖未满足）/ `ready` / `dispatched` / `failed` / `complete` / `blocked`。
- Dispatch：`pending` / `dispatched` / `completed` / `failed`。
- 依赖：Task 的 deps 全部 complete 后自动变 ready。`dispatched` 只能由 `mw work start` 进入。

## 常用流程

1. `mw issue create --title "..." --description "..." [--type bug|feature|research|analysis|review|work]`
2. `mw task create <issueId> --title "..." --spec "目标、范围/边界、产物、验收标准、相关文件" [--deps id1,id2]`
3. `mw work start <taskId> [--worker <sessionId>] [--workdir <path>] [--worktree '<json>']`
   - 有空闲 worker 可复用（自动沿用它的 workdir）；没有就传 `--workdir`，服务器会新建 worker 会话。
4. 等 `worker-turn` 事件，再决定下一步。

收到 worker 结果后：

- `worker-turn succeeded`：Task 已 complete；可给 Issue 设 done，或派下一个 Task。
- `worker-turn failed`：Task failed；`mw work retry <dispatchId>` 再试，或改 Issue 状态。
- `worker-turn blocked`：Task blocked；补充信息用 `mw work send` / retry，要用户拍板设 `needs_you`。
- `worker-turn idle` / `error`：**状态没变**，仍是 dispatched。看 `mw work read <dispatchId>` / `mw issue get` 后选：
  - `mw work send <dispatchId> --text "..."` 继续；
  - `mw work stop <dispatchId> --reason "..."` 停掉；
  - 确认已做完但没回报：`mw work done --dispatch <dispatchId> --outcome succeeded --result "..." [--file ...]`（补认）。
- `worker-question`：能答就 `mw work send`；要用户拍板就把 Issue 设为 needs_you。
- `worker-stalled`：30 分钟无活动，只是提醒，状态不变。看 transcript 后 send / stop / retry。
- `issue-answer`：用户回答了 needs_you；用 `mw work send` 把答案回给 worker，或继续派 Task。
- `permission`：用 `ResolvePermission`（或 manual 会话用 `mw permission resolve`）处理。

## 命令速查

```bash
# Issue
mw issue create --title T [--description D] [--type ...]
mw issue list [--all] [--status <status>]
mw issue get <issueId>
mw issue progress <issueId> [--limit 50] [--before <nodeId>]
mw issue update <issueId> [--title T] [--description D] [--type ...]
mw issue status <issueId> waiting --wait-reason "等待什么"
mw issue status <issueId> needs_you --question "..." --option "选项A" --option "选项B"
mw issue status <issueId> done --conclusion "..."
mw issue status <issueId> canceled --cancel-reason "..."
mw issue status <issueId> pending|working
mw issue answer <issueId> --text "..."        # 写回 needs_you 的 answer（状态不变）
mw issue reopen <issueId>
mw issue follow <issueId> assistant
mw issue follow <issueId> manual --session <sessionId>
mw issue follow <issueId> manual --workdir <path> [--worktree '<json>']

# Task
mw task create <issueId> --title T [--spec S] [--deps id1,id2]
mw task list <issueId>
mw task get <taskId>
mw task update <taskId> [--title T] [--spec S] [--deps id1,id2]
mw task delete <taskId>
mw task status <taskId> pending|ready|complete|failed|blocked [--result R] [--file P]... [--reason R]

# 协作 / 派发
mw work start <taskId> [--worker S] [--workdir P [--worktree JSON]] [--retry-of D]
mw work list --issue <issueId> [--task <taskId>] [--active]
mw work show <dispatchId>
mw work read <dispatchId> [--limit 50]
mw work send <dispatchId> --text "补充给 worker 的信息"
mw work stop <dispatchId> --reason "停止原因"
mw work retry <dispatchId> [--worker S | --workdir P]
mw worker list <issueId> [--active]

# 权限
mw permission list [--dispatch <dispatchId>]
mw permission resolve <permissionId> --dispatch <dispatchId> --allow|--deny [--message "..."]
```

## 规则摘录

- `waiting` 必须有 `--wait-reason`；`needs_you` 必须有 `--question` 和 2~4 个 `--option`；`done` 必须有 `--conclusion`；`canceled` 必须有 `--cancel-reason`。
- 离开某个状态会自动清掉它的专属字段；`followSessionId` 不随模式切换丢失。
- `done`：dispatched 的 Task 置 failed，其余 pending/ready/blocked 保留；`canceled`：所有未完成 Task 置 failed（complete 保留）。两者都会停活跃 worker。
- 重开：done/canceled → pending，清 conclusion/cancelReason，Task 状态不变。
- `task delete` 只限未 dispatched、非 complete、没有其他 Task 依赖它；dispatched 时 spec / deps 冻结（title 可改）。
- `complete` 必须 `--result`；`--file` 必须是存在文件的绝对路径，会进入 Issue 的交付产物（按路径去重）。
- 无活跃 Dispatch 时 `work send` 返回 `dispatch_inactive`。
- 同一 dispatch 重复报同一结果幂等；冲突或过期 dispatch 被拒绝。
- 会话不存在/不可用时 `work start` / `work send` 直接报错。
- 不给 worker 发普通聊天；补充信息一律 `mw work send`（写进 dispatch_messages，不改 Task 状态）。

## 人工跟进

- `mw issue follow <issueId> manual --session <sessionId>`：绑定一个已有会话（不能是 worker、不能是已绑其他 Issue 的会话，严格 1:1）；`--workdir <path>` 新建一个跟进会话。切换后新跟进方收到 Issue 快照。
- manual 模式下只有绑定的跟进会话能改 Issue / Task / 派发；普通 worker 事件发到那个会话。Issue 关闭时（done/canceled）仍会给 assistant 抄送 `issue-closed`。
- `mw issue follow <issueId> assistant`：切回助手跟进，绑定保留。
- 从 assistant → manual 的二次确认是 UI 的事，CLI / 服务端不强制。

## 不要

- 不要用旧命令/概念：没有 items / checklist / agentMode / priority / replyNote / replyPending / RecordProgress。
- 不要 `task status dispatched`（只能 `work start`）；不要用 `task status` 强停正在跑的 worker（用 `work stop` 或 `work done`）。
- 不要替 worker 调 `work progress/done/block/ask`（补认 `work done` 除外）。
- 不要对已 done / canceled 的 Issue 派活或改 Task；先 `mw issue reopen`。
- 不要直接编辑旧 JSON 文件或 SQLite；一切经由本 CLI。
