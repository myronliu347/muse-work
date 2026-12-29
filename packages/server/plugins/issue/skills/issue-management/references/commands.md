# 命令速查

写命令默认 `--actor assistant`，人工跟进会话要带 `--actor <sessionId>`。全局支持 `--json`、`--full`。完整的 help 也能用 `mw --help` 查看。

```bash
# Issue
mw issue create --title T [--description D | --description-file F] [--type bug|feature|research|analysis|review|work]
mw issue list [--all] [--status <status>]
mw issue get <issueId>
mw issue progress <issueId> [--limit 50] [--before <nodeId>]
mw issue deliverable list <issueId>
mw issue deliverable add <issueId> --file <绝对路径> [--note "说明"]
mw issue deliverable remove <issueId> --file <绝对路径>
mw issue update <issueId> [--title T] [--description D | --description-file F] [--type ...]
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
mw task create <issueId> --title T [--spec S | --spec-file F] [--deps id1,id2]
mw task list <issueId>
mw task get <taskId>
mw task update <taskId> [--title T] [--spec S | --spec-file F] [--deps id1,id2]
mw task delete <taskId>
mw task status <taskId> pending|ready|complete|failed|blocked [--result R] [--file P]... [--reason R]

# 多行 description / spec：建议写到临时文件再传 --description-file / --spec-file。
# 不要用 JSON.stringify(text) 拼进 shell 双引号参数：\n 会以字面量写入内容。

# 协作 / 派发
mw work start <taskId> [--worker S] [--workdir P [--worktree JSON]] [--retry-of D]
mw work list --issue <issueId> [--task <taskId>] [--active]
mw work show <dispatchId>
mw work read <dispatchId> [--limit 50]
mw work send <dispatchId> --text "补充给 worker 的信息"
mw work stop <dispatchId> --reason "停止原因"
mw work retry <dispatchId> [--worker S | --workdir P [--worktree JSON]]
mw worker list <issueId> [--active]

# 权限
mw permission list [--dispatch <dispatchId>]
mw permission resolve <permissionId> --dispatch <dispatchId> --allow|--deny [--message "..."]
```

`mw work start` 有空闲 worker 可复用（沿用它的 workdir）；没有就传 `--workdir`，server 会新建 worker 会话。

要隔离 worktree，新 worker 再传 `--worktree '{}'`（或 `--worktree true`）：server 会根据 `--workdir` 所在的仓库创建 worktree，自动生成 name 和 branch，并把 worker 会话的工作目录换成新 worktree。也可以传 `{"name":"...","branch":"...","baseBranch":"...","repoRoot":"..."}` 指定；缺省字段自动生成。创建失败不会建会话。复用 `--worker` 时沿用它原来的 worktree；`--worktree` 必须和 `--workdir` 一起用。人工跟进也可 `mw issue follow <issueId> manual --workdir <repo> --worktree '{}'`。

Issue 进入 done / canceled 时，server 会自动删除它下面 worker 和人工跟进会话的 worktree（目录和对应分支）。重开后，workdir 已被清理的旧 worker 不再可复用（显式 `--worker` 会报错），派发要用 `--workdir`（需要隔离再加 `--worktree`）新建 worker。

交付产物：worker 的 Task 完成时 `--file` 会进入；人工跟进/助手直接产出的文件用 `mw issue deliverable add <issueId> --file <绝对路径> [--note "说明"]` 直接登记到 Issue（必须已存在，当前跟进方才能写），`deliverable list` 查看，`deliverable remove` 移除人工登记项。

正常结果由 worker 用 `mw work done` 回报。只有确认 worker 已完成但没回报时，跟进方才用 `mw work done --dispatch <dispatchId> --outcome succeeded --result "..." [--file ...]` 补认。
