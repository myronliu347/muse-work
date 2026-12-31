# Muse Work — Issue

Issue 是给人看的一件事；真正执行拆成 Task，dispatch 给 worker 会话去做。Issue 可以让助手跟进，也可以人工跟进：人工跟进时 Issue 绑定一个会话，人在该会话里聊方案、创建 Task、派发。两种跟进模式随时可以切换。

## Language

**Issue**:
给人看的一件事，带标题、markdown 描述、分类（type）、跟进模式和状态。不直接执行；具体工作由它下面的 Task 完成。一个 Issue 最多绑定一个人工跟进会话。
_Avoid_: Todo、需求单、任务清单

**Task**:
Issue 下独立可调度的执行项，带 id、title、spec（给 worker 的任务说明：目标、范围/边界、产物、验收标准、相关文件上下文）、deps、status、result、files（complete 时的交付产物路径）。依赖全部 complete 后变成 ready，由当前跟进方 dispatch 给 worker 执行。
_Avoid_: 清单条目、子任务、Todo

**Worker**:
执行 Task 的 agent 会话，带 workdir/worktree。worker 属于一个 Issue，可以串行处理多个 Task，同一时刻只执行一个 Task；Task complete 后不算活跃 worker，但可以复用。worker 不进普通会话列表，只在 Issue/Task 详情里打开 transcript、查看工作区文件/变更或从工作区启终端。
_Avoid_: 把 worker 当独立实体、把人工跟进会话当 worker

**跟进模式（followMode）**:
Issue 当前由谁跟进。`assistant` 是助手跟进；`manual` 是人工跟进，需要绑定一个 follow session。可以随时切换：不换 Issue、不换 Task、不丢绑定会话；进行中的 worker 不受影响，之后的 worker 事件发给当前跟进方，并给新接手方一份 Issue 快照。只有当前跟进方能改 Issue/Task 状态、创建 Task、dispatch。例外：Issue 进入 done/canceled 时，另外始终发一条 `issue-closed` 给助手。
_Avoid_: 工作模式、single、split

**人工跟进会话（follow session）**:
manual 模式下与 Issue 1:1 绑定的协调会话。人在这个会话里聊方案，并用 Issue 工具创建 Task、dispatch；它不是 worker，必须先加载 issue-management skill，只做协调、不自己改产品代码。首次切到 manual 时选工作目录/worktree 新建会话，或选一个未绑定其他 Issue 的已有会话。Issue done/canceled 后会话仍保留可查看。
_Avoid_: 规划会话、执行会话

**Dispatch**:
当前跟进方把某个 Task 交给一个 worker 会话执行一轮；每次派发是一条 attempt 记录，带当时 spec 的快照，状态是 `pending | dispatched | completed | failed`。进入 dispatched 只能通过 dispatch；默认复用该 Issue 下空闲的 worker（即使传了 workdir），只有没有空闲 worker 或显式要求新建时才新建，需要并行时在所有 worker 忙时再新建一个。被 dispatch 的 Task 必须依赖已满足。
_Avoid_: 子代理冒充 worker

**活跃 worker**:
有 `pending` / `dispatched` 的 Dispatch 的 worker 会话。Task complete 之后不算活跃 worker。

**Issue 进展（IssueProgressNode）**:
Issue 的自动事件流：服务端在 Issue/Task 状态变化、Dispatch、worker 阶段汇报、提问回答、交付文件时自动写入。worker 的 `mw work progress` 是其中 `worker-progress` 的进度 node，挂在 `dispatchId` 上；Task 详情按 Dispatch 过滤显示。

**交付产物**:
complete Task 的 `files`，只收需要用户单独打开、下载或预览的最终文件（如 Office 文档、PDF、图片、表格、幻灯片等）。只是改了源码、配置等不登记，用 diff / 行号 / 路径说明；中间产物、草稿、临时文件不登记；答案本身能用文字或 Markdown 说清时不单独生成文件。Issue 详情的「交付产物」是全部 complete Task 的 files 聚合视图（带 taskId/title）。

**needs_you 问题**:
Issue 等用户回答时填的 question：一段 Markdown 说明 + 2~4 个推荐选项，用户可以选一个选项或自己输入。用户在详情页提交后答案存进 Issue 的 answer，并发事件给当前跟进方；状态不自动改，由当前跟进方处理。

## 状态

Issue 状态：

- `pending`：已记下，没有 worker 在推进。
- `working`：有 worker 在推进。
- `waiting`：等待外部条件，必须填 waitReason。
- `needs_you`：等待用户回答，必须带 question。
- `done`：完成，必须填 conclusion；不要求全部 Task complete。
- `canceled`：取消，必须填 cancelReason。

Issue 状态由助手或当前跟进方改；程序只在 dispatch 时自动把 `pending` 改成 `working`。Issue 进入 `done` 或 `canceled` 会停掉活跃 worker：`canceled` 把未完成 Task 全部置为 `failed`；`done` 只把 dispatched 的 Task 置为 `failed`，其他未完成 Task 保留原状态。`done`/`canceled` 可以重开：回到 `pending`，清空 `conclusion`/`cancelReason`，Task 状态不变。

Task 状态：

- `pending`：依赖未全部 `complete`。
- `ready`：依赖已满足，可以 dispatch（无依赖的新 Task 直接是 ready）。
- `dispatched`：已派给一个 worker，正在执行。
- `failed`：失败，必须带 reason。
- `complete`：成功，必须录 result；可带交付文件 files。
- `blocked`：阻塞，必须带 reason。

Task 状态由助手或当前跟进方改，worker 也可以把自己正在执行的 Task 改成 complete/failed/blocked；只有 dispatch 能进入 dispatched。依赖变化时，未 dispatched 的 pending/ready 按依赖事实重新计算。Task 离开 complete/failed/blocked 时清空对应的 result/files/reason。Task 的 spec/deps 在 dispatched 时冻结；把 Task 改离 dispatched 前会停掉当前 worker 的回合。无下游依赖、未 dispatched 且非 complete 的 Task 可以删除。人工跟进会话关闭 Issue（done/canceled）必须带用户明确确认（`--user-confirmed`），不能因为 worker 全部完成就自动关单。

## 数据

Issue、Task 和 worker 绑定存入 SQLite：`db/issues.sqlite`。旧 `issues.json` / `issues-closed/` 不再读取，原样归档。

## 操作入口

Issue / Task / Dispatch 操作统一走 `mw` 命令，由 skill 驱动：助手和人工跟进会话用 `issue-management` skill，worker 用 `task-worker` skill。命令清单见设计文档。

## 每日收工（AssistantHandoff）

助手到点自己写一份交接，写进 `HANDOFF.md`；服务端提供 Issue 台账和当天记录作素材，写不出来就不换。写成交接后只清空助手的模型上下文并把交接注入新上下文；用户可见的聊天记录保留，界面上不出现收工通知。默认开启，可关；手动收工不受开关限制。只换助手，不换 Issue、Task、worker 或人工跟进会话。
_Avoid_: 自动清空聊天、换 Issue 会话、删历史

# Muse Work — 自动化

用户保存一条无人值守规则：到点或本机 Issue 生命周期变化时，在应用运行中自动开一轮独立 Agent。从独立「自动化」页面或对话 skill 创建；侧栏只留入口，规则和运行不进会话树。触发后不走 Issue 状态机、不弹工具确认。

## Language

**自动化（Automation）**:
用户保存的一条规则。含名称、指令、工作目录、权限档、触发器、启用开关。触发后跑独立 Agent，不关单、不 dispatch。停用保留规则和历史，不是删除。
_Avoid_: 把运行当成 Issue、Todo、Task 实体；用删除代替停用

**运行（AutomationRun）**:
一次触发产生的执行记录，绑定一条隐藏会话（日常聊天里看不见）。可成功、失败、停止或因并发跳过。点进详情只读打开 transcript，可停正在跑的一轮。
_Avoid_: 把运行混进置顶/工作空间/待办事项

**触发器**:
v1 仅定时（周期 / 按间隔 / 单次，人不用写 cron）与本机 Issue 生命周期（创建、进入新状态、重开）。一条规则可挂多个。
_Avoid_: GitHub 轮询、HTTP webhook、把外部频道当触发器

应用启动后的首次检查会补跑已启用规则最近一次错过的定时触发（周期规则只补最近一个到期点，单次规则补已过期且未触发的一次）；每条规则最多补一次，按触发点分钟去重并保留原始触发时间。停用期间错过的不补。

**停用 / 启用**:
开关。停用后定时和 Issue 都不再自动开跑，也不允许「立即运行」；重新启用从下一拍或下一次事件恢复，不补跑停用期间错过的。
_Avoid_: 停用后从列表藏掉规则
