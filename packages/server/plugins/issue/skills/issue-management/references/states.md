# 状态与转换

- Issue：`pending`（已记下）/ `working`（有 worker 在推进）/ `waiting`（等外部，含等用户审核/验收）/ `needs_you`（等用户回答具体问题）/ `done` / `canceled`。
- Task：`pending`（依赖未满足）/ `ready`（可派发）/ `dispatched` / `failed` / `complete` / `blocked`。
- Dispatch：`pending` / `dispatched` / `completed` / `failed`。
- 依赖：Task 的 deps 全部 complete 后自动变 ready；`dispatched` 只能由 `mw work start` 进入。
- `working` 只表示有 worker 在推进。没有活跃 Dispatch、没有待派发 Task、且所有 Task 都 complete 时，不要停在 `working`，也不要自动 `done`：默认设为 `waiting`，`--wait-reason "等待用户审核/验收"`。只有用户明确确认完成（或事先授权自动关单）才 `done`，人工跟进会话还要带 `--user-confirmed`；需要用户在选项里回答具体问题才 `needs_you`；真正等外部条件也用 `waiting` 并写清原因。

## 必填字段

- `waiting` 必须有 `--wait-reason`。
- `needs_you` 必须有 `--question` 和 2~4 个 `--option`。
- `done` 必须有 `--conclusion`；`canceled` 必须有 `--cancel-reason`。
- 离开某个状态会自动清掉它的专属字段；`followSessionId` 不随模式切换丢失。
- `complete` 必须 `--result`；`failed` / `blocked` 必须 `--reason`。

## 关闭与重开

- `done`：dispatched 的 Task 置 failed，其余 pending/ready/blocked 保留；会停掉活跃 worker。
- `canceled`：所有未完成 Task 置 failed，complete 保留；也会停掉活跃 worker。
- 重开：done / canceled → pending，清 conclusion / cancelReason，Task 状态不变。
- 已 done / canceled 的 Issue 不能再改或派活；先 `mw issue reopen`。
- 重开后 followMode 仍按当前绑定；关闭后不能切换 followMode（绑定保留，要换先重开）。

## Task 规则

- `task delete` 只限未 dispatched、非 complete、没有其他 Task 依赖它的情况。
- `dispatched` 时 spec / deps 冻结，title 可改。
- 不要 `task status dispatched`（只能 `work start`）；不要用 `task status` 强停正在跑的 worker，用 `work stop` 或 `work done`。
- `--file` 必须是存在文件的绝对路径，会进入 Issue 的交付产物（按路径去重）。人工跟进直接产出的文件用 `mw issue deliverable add <issueId> --file P [--note T]` 登记（同样按路径去重）。
- 同一 dispatch 重复报同一结果幂等；冲突或过期 dispatch 被拒绝。
- 会话不存在或不可用时，`work start` / `work send` 会直接报错。
- 无活跃 Dispatch 时 `work send` 返回 `dispatch_inactive`。
- 不给 worker 发普通聊天；补充信息一律 `mw work send`（写进 dispatch_messages，不改 Task 状态）。
