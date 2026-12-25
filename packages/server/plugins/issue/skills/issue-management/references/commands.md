# 命令速查

写命令默认 `--actor assistant`，人工跟进会话要带 `--actor <sessionId>`。全局支持 `--json`、`--full`。完整的 help 也能用 `mw --help` 查看。

```bash
# Issue
mw issue create --title T [--description D] [--type bug|feature|research|analysis|review|work]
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

`mw work start` 有空闲 worker 可复用（沿用它的 workdir）；没有就传 `--workdir`，server 会新建 worker 会话。

正常结果由 worker 用 `mw work done` 回报。只有确认 worker 已完成但没回报时，跟进方才用 `mw work done --dispatch <dispatchId> --outcome succeeded --result "..." [--file ...]` 补认。
