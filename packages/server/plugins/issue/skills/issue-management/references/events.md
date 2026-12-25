# 事件怎么处理

事件只表示发生了什么，由当前跟进方决定下一步。`worker-turn` 的 `outcome` 是 `succeeded` / `failed` / `blocked` / `idle` / `error`。

## worker-turn

- `succeeded`：Task 已 complete；还有待派发 Task 就继续派，全部完成后按收尾规则收敛 Issue（默认 `waiting` 等用户审核）。
- `failed`：Task failed；`mw work retry <dispatchId>` 再试，或改 Issue 状态。
- `blocked`：Task blocked；补充信息用 `mw work send` / retry，要用户拍板就设 `needs_you`。
- `idle` / `error`：Task / Dispatch **状态没变**，仍是 `dispatched`。先 `mw issue get`，必要时 `mw work read <dispatchId>` 看 transcript，再选：
  - `mw work send <dispatchId> --text "..."` 让它继续；
  - `mw work stop <dispatchId> --reason "..."` 停掉，之后可 retry；
  - 确认已经做完但没回报：`mw work done --dispatch <dispatchId> --outcome succeeded --result "..." [--file ...]`，补认结果。
- 补认后 Task 变 complete、Dispatch 变 completed，进展和交付文件会正常记录。
- 最后一个 Task 完成后（没有活跃 Dispatch、也没有待派发 Task），跟进方必须收敛 Issue 状态：先把结果发给用户，默认设为 `waiting`（`--wait-reason "等待用户审核/验收"`）；不要停在工作状态，也不要自动 `done`，除非用户明确确认或事先授权。需要用户在选项里拍板才用 `needs_you`；真正等外部条件用 `waiting` 并写原因。
- `worker-turn` 的 `summary` 是 worker 最后一段回复，只是线索；不要只因为文本里说“完成”就自动相信，看 Issue 目标和实际交付。

## 其他事件

- `worker-question`：能答就 `mw work send`；要用户拍板就把 Issue 设为 `needs_you`。
- `worker-stalled`：活跃 Dispatch 超过 30 分钟无活动，只是提醒，状态不变。看 `mw work read` 后决定 send / stop / retry。
- `issue-answer`：用户回答了 `needs_you`；普通提问用 `mw work send` 把答案回给 worker，或继续派 Task。如果是 `AskUserQuestion` 建的 `needs_you`，用 `mw permission resolve --allow --message '<JSON>'` 把答案回给 worker，并把 Issue 设回 `working`。Issue 状态仍是 needs_you，离开时再改。
- `permission`：读 `permissionId / dispatchId / issueId / taskId / sessionId / toolName / description`。worker 等工具权限时，用 `mw permission resolve <permissionId> --dispatch <dispatchId> --allow|--deny [--message "..."]`，拒绝用 `--message` 写原因；拿不准先问用户。
- `permission` 的 `toolName` 是 `AskUserQuestion` 时，这是 worker 在问用户问题，不是普通审批：不要直接代答，先把 description 里的 questions 转成 `needs_you` 表单（`mw issue status <issueId> needs_you --question ... --option ... --option ...`），并 `SendMessage` 告诉用户去详情页回答。收到 `issue-answer` 后，再用 `mw permission resolve <permissionId> --dispatch <dispatchId> --allow --message '<JSON>'` 把答案回给 worker（JSON 的键是 question 原文，单选值是 label 字符串，多选值是 label 数组，不要包 answers），并把 Issue 设回 `working`。
- `issue-closed`：任何模式都会抄送助手；已关闭的 Issue 不要再派活。相关后续先告诉用户。
- `issue-changed` / `issue-snapshot`：人工改状态、切跟进模式或切换后的快照；先 `mw issue get` 再决定。
