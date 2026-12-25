# 约束与排错

## 不要

- 不要用旧命令或旧概念：没有 items / checklist / agentMode / priority / replyNote / replyPending / RecordProgress。
- 不要 `task status dispatched`（只能 `work start`）；不要用 `task status` 强停正在跑的 worker（用 `work stop` 或 `work done`）。
- 不要替 worker 调 `work progress/done/block/ask`（确认 worker 已完成但没回报、由跟进方补认 `work done` 除外）。
- 不要对已 done / canceled 的 Issue 派活或改 Task；先 `mw issue reopen`。
- 不要直接编辑旧 JSON 文件或 SQLite；一切经由本 CLI。
- 不要把 worker 的普通回复当回报；必须由 `mw work done` / `block` / `ask` 更新状态。
- 从 manual 切 assistant 时不要丢绑定；不要改别的 issue 的 followSessionId。

## 常见错误

- `not_follower`：当前 actor 不是这条 Issue 的跟进方；按当前模式传 `--actor assistant` 或 follow sessionId，或先切 followMode。
- `issue_closed`：Issue 是 done / canceled；要改先 `mw issue reopen`。
- `dispatch_inactive`：Dispatch 已结束或过期；看 `mw work list/show` 后决定 retry 或新 dispatch。
- `task_not_startable` / `issue_not_startable`：Task 或 Issue 状态不允许该操作；先看当前状态再选下一步。
- 重复报同一结果幂等；冲突或过期 Dispatch 的回报会被拒绝。
- `worker` 结束后没有 `mw work done / block / ask` 时，Task / Dispatch 仍是 dispatched，跟进方会收到 `worker-turn(outcome: idle)`，按 [事件怎么处理](events.md) 补认。
