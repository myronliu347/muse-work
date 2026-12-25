# Issue / Task / Worker 重构实施计划

日期：2026-12-25
设计依据：[Issue / Task / Worker 模型设计](../specs/2026-12-24-issue-task-worker-design.md)
UI 原型：[issue-task-worker-ui.html](../../prototypes/issue-task-worker-ui.html)（[截图](../../prototypes/shots/)）

状态：已实施（2026-12-25）

## 验收目标

- 旧 Issue 模式（agentMode single/split、checklist items、规划/执行会话、待审核/待关闭、
  replyNote/replyPending、`issue-progress` JSONL / RecordProgress）全部移除，不留兼容层。
- 新模型可用：Issue 只做给人看的标题/描述/分类/状态；Task 独立可调度；Dispatch 关联 Task↔Worker；
  worker 是普通 agent 会话；Issue 可重开、可绑定人工跟进会话并切换。
- 人工跟进会话与助手 tab 一样正常切换；worker 会话详情走普通会话详情 UI。
- Issue 进展自动事件流、Task.result/files、Issue 交付产物汇总、needs_you 单题选项表单、
  权限事件、30 分钟静默提醒等按设计文档工作。
- 当前 server/webview 的 type-check、测试全部通过；新增回归测试覆盖状态机、依赖、Dispatch、事件路由。

## 实施原则

- 先做后端垂直切片（SQLite store → 领域规则 → HTTP API → `mw` CLI → 事件/worker），再接 assistant，
  最后替换 webview；每完成一个切片先过对应测试，避免把旧页面和旧 API 一起拖到最后。
- 领域规则集中在 server；路由、CLI、assistant tool 只做薄适配。旧文件宁删不兼容。
- 旧数据不读、不迁入；旧文件原样保留。
- 助手写权限按设计文档做 actor 校验；UI 人的操作走单独的用户入口。
- 先更新/删除旧测试，避免它们把旧模型锁死；每个 Task 先写失败测试再实现。

## 文件树（计划）

标记：`+` 新增、`~` 修改、`-` 删除。

### Server — 新的 Issue 目录（核心）

```text
packages/server/src/services/issue/          [新增目录]
├── index.ts                                  + 统一导出（types/store/service/dispatcher/follow）
├── types.ts                                  + Issue/Task/Worker/Dispatch/Progress/Message/Question 类型
├── schema.ts                                 + SQLite DDL、索引、user_version
├── store.ts                                  + SQLite store：CRUD、事务、依赖重算、读模型、事件订阅
├── service.ts                                + 领域规则：Issue/Task 状态、complete/cancel/reopen、files 校验
├── dispatcher.ts                             + Dispatch/worker：start/stop/retry/send、turn settled、
│                                                idle/stalled（30min）、启动扫描
├── follow.ts                                 + 人工跟进会话：创建/绑定/snapshot/prompt
├── prompts.ts                                + worker / follow session prompt
└── events.ts                                 + 事件/文本格式化：worker-turn/issue-closed/... 与事件路由
```

### Server — 旧 Issue 文件及接线

```text
packages/server/src/services/
├── issueStore.ts                              - → issue/types.ts + schema.ts + store.ts + service.ts
├── issueDispatch.ts                           - → issue/dispatcher.ts
├── issueOpen.ts                               - → issue/follow.ts
├── issuePlanning.ts                           - → issue/prompts.ts（prompt 部分）
├── issueClose.ts                              - → issue/service.ts
├── issueClosedStorage.ts                      -（旧 JSONL 归档不再读）
├── issueProgress.ts                           - → issue/store.ts + events.ts（旧进展台账删除）
├── appContext.ts                              ~ 接线 issue store/service/dispatcher、worker 权限事件、启动扫描
├── sessionRunner/agent.ts                     ~ 移除旧 issue-plan / issue-exec 分支与旧插件判定
├── assistant/
│   ├── prompt.ts                              ~ 按新 Issue/Task/worker 主链路重写
│   ├── session.ts                             ~ ASSISTANT_TOOLS 更新
│   ├── events.ts                              ~ worker-turn/worker-question/worker-stalled/issue-answer/
│   │                                            issue-closed/issue-changed/issue-snapshot/permission
│   ├── runtime.ts                             ~ 新事件分组
│   ├── observe.ts                             ~ 删除旧 issue 回合事件/权限事件，改新事件
│   ├── tools/issueTools.ts                    ~ 只保留 ResolvePermission（dispatchId + permissionId）
│   ├── tools/index.ts                         ~ 挂载更新
│   ├── tools/toolKit.ts                       ~ 去掉 recordIssueUpdate/openIssue 旧 deps
│   └── tools/messageTools.ts                  ~ 去掉旧 issueId/replyPending 语义
├── assistantHandoff.ts                        ~ 读新 Issue/Task 模型
├── automationRuntime.ts                       ~ 新 Issue 事件触发
├── automationStore.ts                         ~ 触发器类型改 created/状态/reopened，删 priority/tag
└── memoryDreamGate.ts                         ~ 适配新 Issue 字段
packages/server/src/routes/
├── issues.ts                                  ~ 全部重写（Issue/Task/Dispatch/Progress/Permission API）
└── sessions.ts                                ~ Issue 分组/排除 worker、follow session；删旧 progress 字段
packages/server/plugins/issue/skills/
├── issue-management/SKILL.md                  ~ 重写（协调方用 mw）
├── issue-management/scripts/mw.mjs            + 新的 mw CLI
├── issue-management/scripts/issue.mjs         - 旧 CLI
└── task-worker/SKILL.md                       + worker 回报 skill
packages/server/plugins/automation/skills/automation-management/SKILL.md  ~ Issue 触发器描述
scripts/cleanup-closed-issue-sessions.mjs      -（旧模式脚本）
```

### Server — 测试

```text
packages/server/tests/
├── issueClosedStorage.test.ts                 - 删除
├── issueDispatch.test.ts                      ~ 重写 → issue/dispatcher.test.ts
├── issuePlanning.test.ts                      - 删除
├── issuePluginScript.test.ts                  ~ 重写 → issue/mwCli.test.ts
├── issueProgress.test.ts                      ~ 重写 → issue/progress.test.ts
├── issueStore.subscribe.test.ts               ~ 重写 → issue/store.subscribe.test.ts
├── issueStore.test.ts                         ~ 重写 → issue/store.test.ts
├── issues.routes.test.ts                      ~ 重写 → issue/routes.test.ts
├── issue/service.test.ts                      + 状态机/取消/完成/重开/files
├── issue/follow.test.ts                       + follow session/切换/权限
└── issue/events.test.ts                      + 事件路由/issue-closed 必抄助手/事件格式
```

### Webview

```text
packages/webview/src/
├── muse/apiClient.ts                          ~ 新 Issue/Task/Dispatch/Progress/Worker API 类型与调用
├── muse/issueSeen.ts                          ~ 保持 Issue 未读（seenAt）
├── types/index.ts                             ~ 新 MuseIssue/Task/Dispatch/Progress 类型
├── components/issue/
│   ├── IssueDetail.tsx                        + Issue 详情主容器
│   ├── IssueTaskList.tsx                      + Task 列表
│   ├── IssueTaskCard.tsx                      + 单个 Task（spec/deps/result/files/progress/worker 入口）
│   ├── IssueProgressTimeline.tsx              + 自动进展时间线
│   ├── IssueDeliverables.tsx                  + 交付产物（去重/失效提示）
│   ├── IssueQuestionForm.tsx                  + needs_you 选项 + 自定义输入
│   ├── IssueFollowModeSwitch.tsx              + 助手/人工跟进切换（带二次确认）
│   ├── IssueTypeIcon.tsx                      ~ 沿用分类图标
│   ├── IssueChecklistCard.tsx                 - 旧清单
│   ├── IssueSessionHeader.tsx                 - 旧规划/执行 tab
│   ├── NewIssueDialog.tsx                     - 人不再新建 Issue
│   └── OpenPlanningDialog.tsx                 - 旧规划会话入口
├── components/desktop/DockDetail.tsx           ~ 用新 Issue 详情结构替换旧详情
├── components/desktop/{DesktopChatLayout,DesktopShell,DesktopPanelSlots,BotTabs,BotLists,botWorkspace}.tsx/ts  ~ Issue tab / 默认布局适配
├── components/assistant/AssistantFrame.tsx     ~ 人工跟进/worker 普通会话 tab 接线
├── components/chat/useIssueComposer.tsx        ~ 新 Issue 提及/类型
├── hooks/useBotIssueBoard.tsx                  ~ 新 Issue 列表数据
├── hooks/useIssueSessionChrome.ts              - 旧 issue session chrome
├── hooks/useIssueTranscript.ts                 - 旧 transcript 逻辑（worker 用普通会话详情）
├── utils/issueGroups.ts                        ~ 新 Issue 分组
├── utils/issueStatusLabel.ts                   ~ 新状态与 followMode
├── utils/issueType.ts                          ~ 分类
├── styles/IssueSessionHeader.css               - 旧
├── styles/NewIssueDialog.css                   - 旧
└── styles/IssueDetail.css                      + 新详情样式
```

Webview 测试：`issueTab.test.tsx`、`IssueSessionHeader.test.tsx`、`NewIssueDialog.test.tsx` 等旧组件测试删除/重写；
新增 IssueDetail、needs_you 表单、Task 列表、进展/交付产物、人工跟进 tab、切换确认、worker tab 的测试。

## Task 1 — SQLite Issue store（基础）

目标：新建 `packages/server/src/services/issue/` 下的 `types.ts` / `schema.ts` / `store.ts`，替换旧 `issueStore.ts` 的 JSON 存储为 SQLite，先把设计文档的 DDL/type 落地。

改动：
- `server/src/services/issue/types.ts`、`schema.ts`、`store.ts` 新增：`node:sqlite` → `~/.muse-work/db/issues.sqlite`；
  `issues` / `tasks` / `issue_workers` / `dispatches` / `issue_progress` / `dispatch_messages` /
  `dispatch_questions`；CHECK / FK / unique index / `user_version`。
- Type：Issue、IssueQuestion、IssueTask、IssueWorker、Dispatch、IssueProgressNode、
  DispatchMessage、DispatchQuestion，按设计文档；`lastActivityAt`。
- 基础方法：issue CRUD；Task CRUD 与依赖校验（同 Issue、无环、无自依赖、未知 id）；
  `pending/ready` 依赖重算；Dispatch CRUD；Progress/message/question/worker 读写；
  issue 状态字段清空规则；follow session 唯一；订阅 issue 变更事件。
- 文件校验：complete 必填 result、files 绝对路径且存在；失败/阻塞必填 reason。
- 进度分页：`limit` + `before` cursor。

测试（新增/重写 `server/tests/issue/store.test.ts` 等）：
- 临时 home + SQLite 建表、重启读回；约束失败（follow session 重复、active dispatch 唯一、cascade）。
- Issue 状态字段进出；reopen 清 conclusion/cancelReason、Task 保持；Task files 清空。
- 依赖：未知/自依赖/环拒绝；完成依赖自动 ready；只重算 pending/ready；已 complete 不息；删除保护。
- files：相对路径/不存在文件拒绝；Issue 交付产物按 path 去重。
- 进度 cursor 分页、Dispatch lastActivityAt 更新。

## Task 2 — 领域服务与状态转换

目标：把状态规则从 store 路由中抽出来，集中在一层可测试的领域服务。

改动：
- 新增 `server/src/services/issue/service.ts`（dispatcher 调用它）：
  - Issue：setStatus（waiting/needs_you/done/canceled 的必填字段）、answer、complete、cancel、
    reopen、followMode 切换、snapshot 文本。
  - Issue done/canceled 的副作用：停活跃 worker、Dispatch failed、Task 映射
    （cancel 全部未完成→failed；done 只 dispatched→failed）；重开回到 pending。
  - Task：assistant/worker 可改 status；离开 dispatched 时中止 worker；dispatched 时冻结
    spec/deps；complete 的 result/files 校验；Task.files 清理。
  - `work send` 进 dispatch_messages；`work ask` pending 问题与回答；`work done` 幂等/冲突规则。
  - 保留 `lastActivityAt` 更新和 30 分钟 `worker-stalled` 定时提醒（同一静默期只一次）。
- 旧 `issueProgress.ts` / `issueClosedStorage.ts` / `issuePlanning.ts` / `issueClose.ts` 删除或不再被引用（对应职责迁到 `issue/{store,service,events,prompts}.ts`）。

测试：`server/tests/issue/service.test.ts`、`server/tests/issue/progress.test.ts`（新）：
- 每个状态转换、必填字段校验、清理规则；
- cancel/done/reopen 对 Task/Dispatch 的副作用；
- worker-turn succeeded/failed/blocked/idle/error；pending ask 不判 idle；work send/stop/retry；
- 重复 done 幂等；旧 Dispatch 回报拒绝；
- 30min 静默提醒只发一次；startup scan 丢失 worker 的处理。

## Task 3 — 事件、worker 与 follow session

目标：真正把 Dispatch / worker / follow session 跑起来，并完成事件路由。

改动：
- `server/src/services/issue/dispatcher.ts` 新增（替换旧 issueDispatch.ts）：
  - `work start` 事务顺序 pending → sendMessage → dispatched；失败回滚到派发前状态；
  - 新建 worker 会话（workdir/worktree），复用空闲 worker；不能再当 worker 的 follow session；
  - `handleTurnSettled` 按新规则发 `worker-turn`（idle/error 不改状态）；
  - `work stop` / `work retry` / `work read` / `work show` 所需数据；
  - 启动扫描 active Dispatch；worker 丢失处理。
- `server/src/services/issue/follow.ts` 新增 `createFollowSession`：选 workdir/worktree 新建或绑定未绑过的已有会话，
    只允许未绑定其他 Issue 的普通会话；生成 follow 会话的 issue prompt。
- `services/appContext.ts` 接线：`issue/{store,service,dispatcher,follow,events}.ts`；notify 当前跟进方；切换人工跟进确认只在 UI；
  worker 权限事件路由到当前跟进方；`setOnTurnSettled` / 启动扫描。
- `routes/sessions.ts`：Issue 分组改为新 Issue/Task（取消 checklist 字段），worker/follow 会话不混进
  普通会话列表；旧 issue progress 字段全部删除。

测试：`server/tests/issue/dispatcher.test.ts`、`follow.test.ts`（新）；worker/follow/session 路由测试。

## Task 4 — HTTP 路由 / API

目标：提供 `mw` CLI 和 webview 需要的 REST 接口。

改动：重写 `server/src/routes/issues.ts`：
- Issue：list / closed / get(detail含 tasks, dispatches+progress, workers) / create / update /
  status / complete / cancel / reopen / answer / follow-mode / follow-session / workers /
  progress（limit+before）。
- Task：create / list / get / update / delete / status / dispatch / worker-done / worker-fail /
  worker-block / progress。
- 权限：permission list / resolve（dispatchId + permissionId）。
- 所有写接口按 actor 校验（assistant / follow session），不匹配 409 `not_follower`；
  用户 UI 操作走独立用户入口。
- 更新 `appContext` 类型与路由注册；旧 endpoints items / summary / exec-turn 删除；用户 UI 写接口与 agent actor 校验入口分开。

测试：重写 `server/tests/issues.routes.test.ts`：新 API 契约、错误码、actor 校验、dispatch 冲突。

## Task 5 — `mw` CLI + skills

目标：所有 Issue / Task / Worker / Dispatch 操作统一走 `mw`，由 skill 驱动。

改动：
- 新建 `mw` CLI（放在 issue-management skill 的 scripts 下并注册到 PATH；沿用
  `MUSE_SERVER_URL` / `server-url` 发现规则），实现设计文档命令面：
  - `mw issue ...`、`mw task ...`、`mw work ...`、`mw worker ...`、`mw permission ...`；
  - `--json` 短回执/错误格式、`--full`、非零退出；写命令带 actor；
  - `mw work start/send/read/show/stop/retry`；worker `progress/done/fail/block/ask`。
- 重写 `packages/server/plugins/issue/skills/issue-management/SKILL.md` 与 scripts：
  助手/人工跟进用的 `issue-management`、worker 用的 `task-worker`。
- `automation` skill 里旧的 Issue 生命周期/priority 文案更新（触发事件：created / 新状态 / reopened）。

测试：`issuePluginScript.test.ts` 重写/新增；CLI 与服务端接口联测。

## Task 6 — 助手联动 / prompt / 事件

目标：新事件只发给当前跟进方（Issue 关闭额外通知助手），助手能按新模型工作。

改动：
- `assistant/tools/issueTools.ts`：删除旧的 Issue/Task 专用工具；保留 `ResolvePermission`
  （参数改 `dispatchId` + `permissionId`）；其余操作统一靠 skill 的 `mw` + Bash。
- `assistant/prompt.ts`：按新主链路重写（Issue → Task → Dispatch → worker-turn → 决策）；
  用户 chat 先 SendMessage；`needs_you`/waiting/done/cancel；`issue-closed` 仍通知助手。
- `assistant/events.ts` / `runtime.ts` / `observe.ts`：
  - 新增/替换事件：`worker-turn`, `worker-question`, `worker-stalled`, `issue-answer`,
    `issue-closed`, `issue-changed`, `issue-snapshot`, `permission`；
  - `worker-turn.outcome` 五值；idle/error 不改状态；
  - 捕获 `worker-turn` 后由助手 `mw issue get` 等；删旧 replyPending/replyNote 逻辑。
- `assistant/session.ts`：ASSISTANT_TOOLS 更新；`assistantHandoff.ts` 读新 Issue 模型（无旧 progress）。
- `messageTools.ts` / `toolKit.ts` 去掉旧 issueId 语义；`memoryDreamGate` 等编译适配。

测试：重写 assistant 相关测试；覆盖事件路由（assistant / manual / issue-closed 抄送）、权限事件、
prompt/tools 列表；切换快照。

## Task 7 — 自动化 / 其他接线

- `automationRuntime.ts` / `automationStore.ts`：旧 `priority` / `review` / `completed` / `cancelled`
  触发器换成 `created`、进入新状态（pending/working/waiting/needs_you/done/canceled）、`reopened`；
  去掉 priority/tag 过滤；管理 UI 的触发器类型同步。
- `assistantHandoff` / `memoryDreamGate` / 其他引用旧 Issue 字段的地方适配。
- `scripts/cleanup-closed-issue-sessions.mjs` 等旧模式脚本删除或归档。
- 旧 `issue-progress` 文件读取代码删除；旧 JSON 数据保持不读。

## Task 8 — Webview UI

按原型与设计文档「UI（人工可做）」更新：

- `muse/apiClient.ts`、`types/index.ts`：MuseIssue 新字段（type, status, followMode, question/answer,
  waitReason, conclusion, cancelReason, updatedAt）；Task/Dispatch/Progress/worker 详情类型；新 API。
- Issue 详情：
  - 头部：标题/描述/状态、type、跟进模式切换；
  - `waiting` 原因、`needs_you` 问题 + 2~4 选项 + 自定义输入、`done` conclusion、`canceled` reason；
  - 自动进展时间线分页、交付产物列表（去重，失效提示）；
  - Task 列表：状态/spec/deps/result/files/失败原因；执行中显示最新 worker progress；
  - 底部：完成 / 取消 / 重开（按状态显示）。
- 人工跟进会话：以普通会话 tab 出现在左侧会话列顶部，跟「小盏」助手 tab 切换；内容是正常会话详情 UI。
  切换 assistant→manual 在 UI 弹二次确认（服务端不强制）。
- Worker 会话详情：复用普通会话详情 UI 的只读 tab（无输入），入口是 Task 的 worker 链接；
  不再是旧的自定义 modal。
- 删除旧 Issue UI：checklist、NewIssueDialog、OpenPlanningDialog、IssueSessionHeader 的
  规划/执行 tab、issue 相关 session chrome、issueProgress timeline 等；只留新模型需要。
- Issue 列表状态：pending/working/waiting/needs_you/done/canceled 与 followMode；旧 unresolved 项更新。
- 旧 `issueSeen` 未读保留（可延后）。

测试：更新/重写 webview issue 相关测试；快照/渲染覆盖各状态、问题表单、task 状态、
manual tab、worker tab、确认弹窗。

## Task 9 — 清理与验收

- 删除/改掉仍引用旧模型的 server/webview 测试与源码；`pnpm type-check` 全绿（忽略原有无关 agent test 错误需确认）。
- `pnpm -F @muse-work/server test`、`pnpm -F @muse-work/webview test`、build。
- e2e / 手工验收：
  1. chat → CreateIssue → CreateTask → work start → worker progress/done → 交付产物。
  2. worker idle / ask / permission；work send / stop / retry；30min stalled；startup recovery。
  3. cancel / done 的 Task 映射与 worker 中止；reopen。
  4. 依赖校验、可重派、Task 删除限制、files 校验/去重。
  5. assistant/manual 切换 tab、二次确认（UI）、人工跟进事件、issue-closed 始终通知助手。
  6. old JSON 不再被读取；旧 Issue 页/接口/工具不留。
- 文档最终校对：CONTEXT/README/spec/plan/原型路径与术语一致。

## 依赖顺序

1（store）→ 2（领域）→ 3（dispatch/session）→ 4（路由）→ 5（CLI/skill）→ 6（assistant）
→ 7（自动化/接线）→ 8（webview）→ 9（验收）。

Task 2/3 可并行准备测试；Task 8 可在 4 完成后按 API 契约并行开始。网络/事件约定以设计文档为唯一来源。


## 实施结果（2026-12-25）

- Server：新建 `packages/server/src/services/issue/`（types/schema/store/service/dispatcher/follow/prompts/events/errors/index），
  旧 issue*.ts 删除；routes/issues.ts、routes/sessions.ts、appContext、sessionRunner、assistant、automation、handoff 已接线。
- CLI：新增 `plugins/issue/skills/issue-management/scripts/mw.mjs`，新增 task-worker skill，重写 issue-management skill。
- Webview：新 IssueDetail 与组件、人工/worker 会话 tab、删除旧 checklist/dialog/planning SDK UI；apiClient/types/hooks 更新。
- 验证：server type-check 通过；server test 64 files / 586 tests 通过；webview type-check 通过；
  webview test 207 files pass，1 skipped / 1489 tests pass；server build 通过。
- 备注：`mw` 是 skill scripts 路径下的 CLI；server 启动时把该目录前插进 Bash 的 PATH（另有 package bin），stalled 去重状态在进程内。
