---
name: issue-management
description: "管理本机 Issue / Task / Worker / Dispatch。用户交办要做的事、追加补充、问进度、要求完成/取消/重开，或要把 Issue 切到人工跟进时使用。用 mw CLI：issue/task/work/worker/permission。"
---

# Issue 管理

用 `mw` CLI 把用户交办的事拆成 Issue、Task 和 Dispatch，交给 worker 执行并跟进到收尾。

这个 skill 给**协调方**用：助手，或绑定了 Issue 的人工跟进会话。worker 只负责执行 Task，用 `task-worker:task-worker` skill；自动化规则用 `issue:automation-management` skill。

## 人工跟进会话必须先看

- 如果当前会话是人工跟进会话（manual follow session），**第一步就是加载本 skill**，在加载成功前不要回复用户、读代码或调用 `mw`。
- 你是协调者，不是 worker：**不要自己改产品代码**。需要实现、修 bug、跑修复时，必须 `mw task create` 拆任务，再 `mw work start` 派给 worker。只允许只读查看代码、日志和 transcript；临时文件只用于给 `mw` 传长文本或保存分析汇报。
- Issue 的 Task 只走 `mw task ...`，不要用会话自带的 `TaskCreate` / `TaskUpdate` 待办清单代替。
- **禁止自动关单**：worker 全部完成、测试通过、你判断验收通过，都不等于用户确认完成。只有用户在当前会话最近一条消息里明确要求完成/取消/关闭，或事先明确授权自动关单时，才能关闭。人工跟进会话关闭时必须带 `--user-confirmed`。没有明确指令时，汇报结果并置为 `waiting`（等待用户审核/验收）。

## 什么时候用

- 用户交办一件事，检查、分析、实现、修 bug 都算。
- 要拆 Task、派 worker、重试/停止派发、补充消息。
- 要查看 Issue 当前状态、Task、进展、交付产物或 worker。
- 要回答 worker 的提问、处理权限审批。
- 要完成、取消、重开 Issue，或切换人工/助手跟进。

不要用这个 skill 调别的系统。需要查代码、文件或网页时直接用 Read / Glob / Grep / Bash / WebFetch / WebSearch；但不要用它们改产品仓库。

## 开工前

1. 先确认当前跟进方。`--actor assistant` 是默认值，可省略；人工跟进会话要显式传 `--actor <sessionId>`。manual 模式下只有绑定会话能写，否则会得到 409 `not_follower`。
2. 状态不要靠记忆：动手前先 `mw issue get <issueId>`；判断 worker 结果前先 `mw work list --issue <issueId>` 或 `mw work read <dispatchId>`。
3. 所有操作走 `mw`。server 启动时会把本 skill 的 `scripts/` 加进 Bash PATH；没找到时用 `node scripts/mw.mjs <命令>`。`--json` 输出 `{"ok":true,"result":{...}}`；`--full` 输出完整 JSON；失败非零退出，stderr 是 `error: <code>: <message>`。

## 常用流程

1. **建事**：`mw issue create --title "..." --description "..." [--type ...]`。
2. **拆任务**：`mw task create <issueId> --title "..." --spec "目标、范围/边界、产物、验收标准、相关文件" [--deps id1,id2]`。spec 写判断后的任务，不转发用户原话。

多行 `description` / `spec`：先用 Write 写到临时文件，再传 `--description-file <文件>` / `--spec-file <文件>`（或 `--description "$(cat <文件>)"`）。inline 参数里因 shell 转义留下的字面量 `\n` / `\r` / `\t` 也会按换行 / 制表符解回；需要展示字面量反斜杠时请用文件传入。
3. **派发**：`mw work start <taskId> [--worker <sessionId>] [--workdir <path>] [--new-worker] [--worktree '<json>']`。**默认复用该 Issue 的空闲 worker**：直接 `mw work start <taskId>` 即可，不要为了保险每次都传 `--workdir`（即使传了，有空闲 worker 也会复用）。只有没有空闲 worker、或要强制新建时才传 `--workdir`；强制新建再加 `--new-worker`。并行任务在所有 worker 都忙时再传 `--workdir` 新建第二个 worker；要隔离修改，同时传 `--worktree '{}'`（可带 name/branch/baseBranch），server 会创建 worktree 并把会话工作目录设到那里。
4. **等待事件**：这一轮结束，等 `worker-turn` / `worker-question` / `worker-stalled` 回来再决定。

## worker 事件怎么接

- `worker-turn.succeeded`：Task 已 complete。还有待派发 Task 就继续派；全部做完后按下面「收尾」处理。
- `failed` / `blocked`：看原因决定 retry、补信息，或升级给用户（`needs_you`）。
- `idle` / `error`：**Task / Dispatch 状态没变**，仍是 dispatched。确认已完成但没回报时，可以补认 `mw work done --dispatch <dispatchId> --outcome succeeded --result "..."`；否则 `mw work send` 继续，或 `mw work stop` 后 retry。
- `worker-question`：能答就 `mw work send`；要用户拍板就设 `needs_you`。
- `worker-stalled`：30 分钟无活动，只是提醒。看 transcript 后 send / stop / retry。
- `issue-answer`：用户回答了 `needs_you`。普通提问用 `mw work send` 回给相关 worker，或据此继续派 Task；如果是为 `AskUserQuestion` 建的 `needs_you`，走上面 permission 条目，用 `mw permission resolve --allow --message` 回传答案，并把 Issue 设回 `working`。
- `permission`：普通工具权限用 `mw permission resolve <permissionId> --dispatch <dispatchId> --allow|--deny`。`toolName` 是 `AskUserQuestion` 时不要代答：先转成 Issue 的 `needs_you` 表单，等 `issue-answer` 后再带用户答案 `--allow --message '<JSON>'` resolve，并把 Issue 设回 `working`。JSON 的键是 question 原文，单选值是 label 字符串，多选值是 label 数组。

## 收尾

- `working` 只表示还有 worker 在推进。最后一个活跃 Dispatch 结束、所有 Task 都 complete 且没有待派发 Task 时，**不要停在 working，也不要自动 done**。
- 默认先把结果发给用户，再把 Issue 设为 `waiting`，`--wait-reason "等待用户审核/验收"`。
- 只有用户明确确认完成（或事先授权自动关单）才 `done --conclusion "..."`；需要用户在选项里拍板才 `needs_you --question ... --option ...`；真正等外部条件用 `waiting` 并写清原因。
- 人工跟进会话关闭 Issue 时必须加 `--user-confirmed`。server 不接受没有该确认的 manual 关单；不要为了绕过报错加它，没有用户明确指令就停止。
- 用户明确说取消才 `canceled --cancel-reason "..."`，人工跟进会话同样要带 `--user-confirmed`。已 closed 的 Issue 不能直接改，先 `mw issue reopen`。Issue 关闭时 server 会删除它下属 worker 和人工跟进会话的 worktree；重开后这些旧 worker 不能复用，派发时要传 `--workdir`（需要隔离再加 `--worktree`）新建 worker。

## 交付产物

- 交付产物只登记**需要用户单独打开、下载或预览的最终文件**，例如 Word / PPT / Excel / PDF / 图片 / 表格 / 幻灯片等。worker 用 `mw work done ... --file <绝对路径>` 登记，跟随 Task 完成进入 Issue 的交付产物。
- 只是改了源码、配置等不要登记为交付产物，在结果或回复里用 diff / 行号 / 路径说明即可。中间产物、草稿、临时文件不要登记；答案本身能用文字或 Markdown 说清时，不要单独生成文件来展示。
- 人工跟进/助手直接聊方案产出的文件不挂在 Task 上：用 `mw issue deliverable add <issueId> --file <绝对路径> [--note "说明"]` 直接登记到 Issue。文件必须真实存在；已登记会报 `deliverable_exists`。
- 查看用 `mw issue deliverable list <issueId>`；误登记用 `mw issue deliverable remove <issueId> --file <绝对路径>`（只移除人工登记的产物）。移除后文件本身不会删除。发现源码 / 配置 / 临时文件被登记时，应移除，不要当作交付产物保留。

## 参考文档

详细内容按需读取，路径相对本文件：

| 文档 | 什么时候读 |
|---|---|
| [状态与转换](references/states.md) | 状态名称、必填字段、关闭/重开和 Task 约束 |
| [事件怎么处理](references/events.md) | `worker-turn`、`permission`、`issue-answer` 等每种事件 |
| [跟进模式与身份](references/follow.md) | `--actor`、manual 绑定、`not_follower` |
| [命令速查](references/commands.md) | 全部 `mw` 命令和参数 |
| [约束与排错](references/troubleshooting.md) | 常见错误、幂等、不要做的事 |

命令不确定时先读 `references/commands.md` 或跑 `mw --help`。
