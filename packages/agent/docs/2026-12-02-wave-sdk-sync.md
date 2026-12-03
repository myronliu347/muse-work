# 2026-12-02 从 wave-agent SDK 同步（评估）

上次记录见 [2026-10-30-wave-sdk-sync.md](./2026-10-30-wave-sdk-sync.md)，水位停在 `e4d506f9`（2026-10-30）。这次对照 wave-agent 到 `01185c685`（2026-12-01，`wave-agent-sdk` v1.7.3），`packages/agent-sdk/src` 下共 229 个提交。

**本文只做评估，没有改代码。** 规模是源码行数粗估，不含测试；优先级按「对 Muse 现有产品的实际影响」排，不按 upstream 的版本号。

## 结论

| 档 | 项 | 规模 | 一句话 |
| :--- | :--- | :--- | :--- |
| P0 本轮 | `2811f3387` 流式请求默认索要 `usage` | ~45 行 | 没有它，上下文估算与自动压缩都缺锚点 |
| P2 / 决策 | `cbf676bfd` 中断时保留排队输入 | ~100 行 + server 策略 | Muse 已用「折进当前轮」覆盖大部分；Stop 清空是另一层，见 A2 |
| P0 本轮 | `acd249ece` + `22f3a429f` SessionStart 放到恢复之后 | ~60 行 | 现在恢复会话时钩子注入的内容被覆盖 |
| P1 本轮 | `90d09c87a` Read 去掉「未变更」占位、报错不再指向 Bash | ~235 行 | Muse 与改动前逐字相同，模型被教去用 Bash；PARTIAL 截断已被 upstream 撤回 |
| P1 本轮 | `ae156d297` 压缩后只认边界之后的 usage | ~90 行 | 手动 `/compact` 后上下文数仍是压缩前的 |
| P1 本轮 | `2a60e49fd` 流式缺完成标记判截断并降级 | ~20 行 | 网关半截断流会被当成完整回答存下来 |
| P1 本轮 | `5dfe8514b` 校验 `maxItems` / `maxLength` | ~35 行 | schema 里写了上限，校验器根本不看 |
| P1 本轮 | 一组十行内小修（见 A8） | 1~110 行 | 后台任务泄漏、Windows 路径 fail-open、退出卡住等 |
| P1/P2 | `06c7e06e3` 删 GBK 猜测解码、源头改码页 | 净负行数 | 中文输出整段乱码的根因 |
| P1/P2 | `dcf716a86` 技能监视去抖 + chokidar v4 修正 | ~100 行 | 现在 `ignored` 字符串 glob 一条都不匹配 |
| 立项 | `4ecad0cf1` 危险删除硬闸（最终态） | ~1400 行 + 测试 | **安全洞**：`rm -rf ..` 在 bypass 下直接执行 |
| 立项 | `48e522969` + `4153164a3` MCP 生命周期 | ~500~700 行 | MCP 空闲断流后服务器就永久不可用了 |
| P1 / 立项（可缩） | `f12721dbf` 孤儿进程组回收 | 全量 ~420~570 行；最小版 ~120 行 | 后台 `nohup` 的进程能活到进程退出；Muse 的进程模型刚好最省事 |
| 不跟 | 结构化工具结果 `data` 协议 | — | Muse 宿不消费 `metadata`，改造没有收益 |
| 不跟 | REPL / mods / Artifact / telemetry / worktree / 市场 / SSO | — | 瘦身时已砍 |

建议顺序：先 A1~A3、A5~A7（都是百行内、可独立验证），再 A4（Read，行为面最大），然后单独立 B1（删除硬闸）。A8 可以搭任一顺手轮次带上。

## A. 建议本轮搬

### A1. 流式请求索要 `usage`（P0）

来源：`2811f3387`（2026-11-09，#2822）。

Muse 的请求体只有 `{...modelConfig, messages, stream: true}`（`src/services/aiService.ts:313-319`），从不发 `stream_options`。所有生产回合都走流式（`packages/server/src/services/sessionRunner/agent.ts` 固定 `stream: true`），OpenAI 兼容网关默认不回流式 usage，于是 `chunk.usage`（`aiService.ts:629`）不触发，`latestTotalTokens` 一直是空，`estimateContextTokens` 退化成字符估算（`src/utils/tokenCalculation.ts:42-56`）。后果：状态面板没有 token 数，自动压缩触发偏晚或偏早。

搬法：流式时加 `stream_options: { include_usage: true }`，非流式降级时去掉；保留 upstream 的逐模型 `options.stream_options` 透传与 `null` 关闭（拒绝该字段的网关仍能用）。~45 行。

### A2. Stop 与排队输入：upstream 保留，Muse 现在清空（P2，产品口径）

来源：`cbf676bfd`（2026-11-17，#2965）。

先把 Muse 已有的说清楚，别重复造：`f466b260`（2026-10-10）「运行中发来的跟进消息折进当前轮」——普通消息在下一个模型步（工具调用之后、或模型停下时）由 `takeSteerableUserMessages` 取走并写进 `messages`（`src/managers/messageQueue.ts:163-184`、`src/managers/aiManager.ts:1988,2005`）。所以「运行中发消息」多数时候根本不在队列里等回合结束，这一点是 Muse 自己做的，upstream 没有。

但字面上的「Stop 保留队列」没有：`abortMessage()` 仍在加载中 `messageQueue.clear()`（`src/agent.ts:885-891`），`clear()` 只留 notification（`messageQueue.ts:60-71`）。而且这是从 fork 就带过来、并有测试钉住的预期行为：`tests/agent/agent.abort.test.ts:397`「should clear message queue before aborting AI to prevent race condition」、`:553`「should clear queue when agent is busy」。

残余窗口有两类：
1. 用户消息在长流式回答期间入队，还没到下一个吸收点，按 Stop 就没了；
2. slash command 被 `takeSteerableUserMessages` **有意**留在队列里等空闲派发（`messageQueue.ts:163-167`），Stop 同样静默清掉。

upstream 最终语义（对齐 Claude Code）：中断只停当前轮；排队里的用户输入保留，并在中断收尾后继续派发（通知不续跑）；替换会话的调用方显式 `clearQueue: true`；「立即发送」`resumeQueue: false`。注意「继续派发」意味着按 Stop 后若有排队消息会立刻开始下一轮，这和「Stop 就是全停」是两种产品口径，不是纯 bug 修。

建议先定口径：
- 保持「Stop 全停、清空队列」：A2 不搬，但要修第 2 类——slash command 静默消失，Stop 时退回输入框或给一次提示；
- 对齐 CC：按 upstream 的 `abortedDispatchPending` + `hasPendingUserInput()` + `abortMessage({ clearQueue, resumeQueue })` 搬，服务端 `interruptTurn` 同时服务 Stop / compact / rewind / 驱逐（`packages/server/src/services/sessionRunner/actions.ts:242,404,471`），只让 Stop 保留，其余 `clearQueue: true`。

~100 行 SDK + 服务端策略，低风险。

### A3. SessionStart 放到会话恢复之后（P0）

来源：`22f3a429f`（2026-11-18，#2978）、`acd249ece`（2026-11-18，#2979）。

Muse 现状：`initializationService` 先跑 SessionStart 并注入 `additionalContext` / `initialUserMessage`（`src/services/initializationService.ts:177-206`），随后 `handleSessionRestoration` + `initializeFromSession`（`:271-280`）用磁盘转录整体替换消息列表（`src/managers/messageManager.ts:515-532`）——建会话时恢复（`restoreSessionId` / 继续上次）会把钩子注入的内容整份丢掉。会话内 `/resume` 那条路径虽不丢，但每次恢复都追加一份约 2.6 KB 的 context，没有去重（`src/services/interactionService.ts:233-245`）。

搬法（按 upstream 最终态）：
1. 先恢复，再跑 SessionStart，`source` 传 `resume`；
2. `initialUserMessage` 只在 `startup` / `clear` 注入，不在 resume / compact；
3. 从 `hookSpecificOutput` 读 `initialUserMessage`（顶层继续兼容），SessionStart 允许 matcher 匹配 source；
4. 注入按最终文本去重：`MessageManager.addMetaMessageIfAbsent()`（~15 行）；
5. 钩子失败出一次 `error` notice，不再静默。

~60 行，顺序改动是加法。注意 upstream 中间版本曾在 resume 注入、后来被 `acd249ece` 撤掉，别搬中间态。

### A4. Read 工具：别再回「未变更」（P1）

来源：`90d09c87a`（2026-11-17，#2954）。

Muse 的 `readTool.ts` 与改动前逐字相同：重复读命中 `readFileState` 回 `file_unchanged` 占位（`src/tools/readTool.ts:270-290`），超 256KB 直接报错（`:291-305`），token 超限的文案写着「use Bash with grep/jq」（`:387-400`），提示词也在引导读整份（`:155-165`）。upstream 的实测结论是这三处在教模型绕开 Read、改用 `sed` / `cat`。

搬法（按 upstream 最终态，注意 PARTIAL 已被撤回）：删占位，重复读照常返回内容；超字节上限**仍然报错**（不再交头部切片，文案改成 CC 的「exceeds maximum allowed size … use offset and limit」）；token 超限也**报错**而不是截断，文案去掉「use Bash with grep/jq」；`offset` 越过文件尾从错误改成成功 + `<system-reminder>Warning: …</system-reminder>`；提示词换成 CC 原文（「已知读哪一段就只读那一段」「不要为了核对重读刚编辑的文件」）。

> 注意：`90d09c87a` 原本把超限改成 PARTIAL 截断视图，但 `b9eeb402c`（工具结果 `data` 迁移）把 `readFileHead`/PARTIAL 整段删掉，最终 spec 明确写「`Read` 不产出 PARTIAL 视图」。不要照中间态实现。

Muse 保留自己的 `triggerFileRead`、记忆新鲜度提示与输出页眉/分隔线（页眉属于 `data` 迁移，不在这一批）。~150 行，中低风险。

### A5. 压缩后只认边界之后的 usage（P1）

来源：`ae156d297`（2026-11-26，#3150）。

Muse 压缩时保留最后两轮，连同它们压缩前的 `usage` 一起进新列表（`messageManager.ts:710-755`），并且从不清 `latestTotalTokens`（只有 `/clear` 清，`:500`），恢复时又从 metadata 把它读回来（`:520`）。结果：手动或自动压缩后，上下文数字仍接近压缩前，下一轮估算又回到高位，可能连续压缩。

搬法：标出最后一条 compact 边界，估算与回环只统计边界之后的 usage；折叠时剥掉被保留轮次的压缩前 usage；压缩结束把 `latestTotalTokens` 归零再按新边界重建。~90 行，同一组函数，建议和 A1 一起验证。

### A6. 流式缺 `finish_reason` 判截断（P1）

来源：`2a60e49fd`（2026-10-30）。

Muse 的流式循环只在有 `finish_reason` 时记录（`aiService.ts:629-635`），结束后无论有没有完成标记都原样返回（`:746-790`）。网关/代理在流中途 EOF 时，半截回答会被当成完整答案入库，回合就此结束。Muse 已有非流式降级基础设施（`aiService.ts:446-475`），缺的就是判据。

搬法：记录是否收到完成标记，缺失即按截断走降级重发（一次）；`abort` 不算截断。~20 行 + 两条测试。

### A7. 校验 `maxItems` / `maxLength`（P1）

来源：`5dfe8514b`（2026-11-27，#3184）。

Muse 的 schema 已经声明了这些上限（`AskUserQuestion` 最多 4 问、header 12 字、2~4 个选项，`src/tools/askUserQuestion.ts:46-65`），但 `validateToolInput` 只认识 type / required / enum / 未知键 / items（`src/tools/inputValidation.ts:96-130`）——声明对模型是一句空话。

搬法：`checkValue` 里补 `maxItems`（数组）与 `maxLength`（字符串），越界整份拒绝、不截断，报错带实际值与上限。~35 行，零耦合。

### A8. 十行内/小改动一组

| 来源 | 改什么 | Muse 现状 | 规模 |
| :--- | :--- | :--- | :--- |
| `cc8a5daaa` | `isPathInside` 用 `realpathSync.native` | `src/utils/pathSafety.ts:10` 用的是 JS 版，Windows 8.3 短名下永远判「在外」，Safe Zone 与写保护 fail-open | 1 行 [Win] |
| `84987d9f7` | SIGKILL 兜底定时器不要 `unref()` | `backgroundTaskManager.ts:139,352` 正是 `unref()`，`destroy()` 期间强制杀不生效 | 2 行 |
| `0a27c56bd` | 子代理结束收掉它自己的后台任务 | `subagentManager.releaseInstance`（`:985-1006`）只清 `onStop` 就从 map 删实例，BackgroundTaskManager 再没人 `cleanup()`；会话级 `cleanup()` 只遍历还在 map 里的实例 | +1 行 |
| `f31ec7d5f` | `destroy()` 不等记忆提取，退出方显式 `drainAutoMemory(60s)` | `agent.ts:987-994` 无限 `await autoMemoryService.drain()`（`autoMemoryService.ts:170-174`），退出卡在一次慢模型请求上 | ~30 行 |
| `fd44fc21e` | auto-memory 目录按 workdir 缓存 | `memoryPaths.ts:15-27` 每次调 `git rev-parse`（同步 spawn），一轮 5~6 次 | ~15 行 |
| `eed14451a` | 项目级个人记忆 `AGENTS.local.md` | `services/memory.ts:246-262` 只拼 project + user 两层，没有 `.local` | ~45 行 |
| `738ef688a` | 命令/技能位置参数命名（`arguments: a b` + `$a`），顺带修 `$&` 被 `String.replace` 展开 | `utils/commandArgumentParser.ts:82-161` 只有 `$ARGUMENTS` / `$1..N`，同一个 replace bug（`:99`） | ~110 行 |
| `eb1889cb8` | 技能 `disallowed-tools`（每轮临时 deny 层），`aliases` 可选 | 只有 `addTemporaryRules` 的 allow 侧（`permissionManager.ts:375-390`），没有 deny 对应物 | ~60 行 |
| `7f2ae2b86` | `cd` 只允许落在工作目录，不落 permission-only 的系统目录 | `bashTool.ts:636-646` 用 safe zone 判，auto-memory 目录被注册成 system additional dir（`containerSetup.ts:185-186`），`cd` 进去后相对路径全歪 | ~35 行 |
| `e4ef282ea` | 转录分页 `limit` 夹到 1000 | Muse 的 `transcriptPage.ts` 已重写，只差这个上限 | ~5 行 |

### A9. GBK 猜测解码（P1，Windows）

来源：`06c7e06e3`（2026-11-26，#3134）。前置的 `afcb0801b` 是死路（该文件被本提交删掉），只搬最终态。

Muse 的 `src/utils/encoding.ts:18-89` 就是 upstream 诊断的那个实现：按「末尾连续高位字节的个数」回退，chunk 边界切在 3 字节汉字中间时，头部严格 UTF-8 解码失败，整条流切到 GBK 并粘住。`tail -c` 之类截断输出也可能触发。

搬法：删掉猜测解码器，改成在命令入口设代码页（`chcp 65001`，走绝对路径 `%SYSTEMROOT%\System32\chcp.com`，防 PATH 劫持），stdout 一律 `setEncoding("utf8")`；后台任务卡另存一份 `displayCommand`，别把 prologue 显示给用户。净减代码，仅 Windows 生效；先确认 Windows 是否仍是出货目标（`packages/desktop` 目前只声明 mac target，但 SDK 里保留了 Windows 分支）。

### A10. 技能监视（P1）

来源：`dcf716a86`（2026-11-10，#2865）。

两个独立缺陷 Muse 都有：
- chokidar v4 不再支持 glob，`ignored: ["**/node_modules/**", …]` 这种字符串 glob 一条都不匹配（`src/services/fileWatcher.ts:118`）；
- 目录事件直接 `requestSkillCatalogRefresh`，没有去抖（`src/shared/sharedSkillCatalog.ts:88-120`），安装器一次解压能排队几十次全量扫描（`runRefresh` 是串行的，只是排队不做合并）。

搬法：`ignored` 改成谓词/正则；刷新加 300ms 去抖；Windows 用 1s 轮询 + depth 2，避开原生句柄导致 rename `EPERM`；跳过 `.` 开头的安装暂存目录。~100 行。

### A11. Stop hook 的 `decision: block`（P2）

来源：`100755f5e`（2026-11-02，#2717）。

Muse 只认 exit 2 拦停（`src/managers/hookManager.ts:467-546`）。upstream 让 Stop/SubagentStop 从 stdout 读 `{"decision":"block","reason":…}`，注入 meta 消息后继续，并在 hook stdin 里补 `stop_hook_active` 防死循环。~80 行。这是 CC 插件兼容面，不是运行时 bug；`stop_hook_active` 必须一起搬。

### A12. 技能清单改 meta 公告 + 预算分配（P2）

来源：`771c623b6`（2026-11-11，#2869）、`c8937c8bf`（2026-11-25，#3096，取代前者里的 80 字断崖）。

Muse 把可用技能全量内联在 `Skill` 工具描述里（`src/tools/skillTool.ts:56-68`），每轮重建 `tools[]`（`src/managers/toolManager.ts:428-460`）；技能一变就冲掉整段工具 schema 的 prompt cache，插件重载/技能采用是跨会话事件，冲突更明显。upstream 改成按内容哈希的 meta 消息按需公告，子目录技能懒发现，描述按剩余预算等分、单条封顶 250 字。

~250 行。收益是 token 与缓存，风险在宿主：meta 消息会进转录，Muse 的 webview/desktop 分页要确认过滤（现在 `isMeta` 已经落盘，`messageManager.ts:425`，按说没问题）。worktree 坐标那段要丢掉（Muse 已删 worktree 工具）。不要搬 80 字中间态。

### A13. 会话标题按窗口重追加（P2）

来源：`c6218f540`（2026-11-16，#2941）。Muse 只在 flush 点重追加标题（`messageManager.ts:480-495`），长会话硬退出后 UI 只看到首条消息。upstream 让 `append*` 返回字节数，每写 32KB 在 EOF 重追加一次 `custom-title`，并在最近半窗口已有标题时跳过。~120 行，纯持久化。

### A14. 后台任务通知在请求边界注入（P2）

来源：`4ad7826df`（2026-11-11，#2882）。Muse 只有轮末 drain（`aiManager.ts:2090-2132`）和空闲唤醒；轮内完成的任务要等整轮结束才被看到。upstream 在 `maybeAutoCompactBeforeRequest` 之后、消息快照之前 drain，门槛是 `turnDepth > turnOffset`（本轮已发过至少一次请求），abort 期间跳过。

顺带修一个 Muse 自己的 bug：空闲路径构造 `addNotificationMessage` 时没带 `result`（`agent.ts:509-515`），workflow 通知唤醒空闲 agent 会丢掉 findings，轮末路径是带的（`aiManager.ts:2107-2125`）。~120 行，中等风险（Muse 的循环里还有 steering / abort 检查）。

### A15. 记忆文件 `@include`（P2）

来源：`7465e5d60`（2026-11-16，#2942）。Muse 的 `MemoryService` 是简化 fork，只读 `AGENTS.md` / `CLAUDE.md` 与用户层，不支持 `@path` 展开。upstream 的规则：排除代码块/行内 code/HTML 注释，realpath 去重，深度 ≤5，单文件 64KB、单次 512KB，项目层不许逃出仓库，失败留一条可见提示。

只搬 `@include`，不搬四端记忆编辑器。~350 行，信任边界与预算要仔细测。

### A16. 大转录的 50MiB 保护（P2）

来源：`5f46b128f`（2026-11-28，#3196）。Muse 向前翻页时 `readDiskMessages` 读整份文件（`actions.ts:117-131`），没有大小上限；首屏已有 tail window。只搬「超 50MiB 只读尾部 + 明确 `truncated` 提示」这点（~50 行，含 UI 一行），滚动阈值那些是 wave webview 自己的模型。

## B. 单独立项

### B1. 危险删除硬闸（安全，立项优先）

来源：`4ecad0cf1`（2026-11-20，#3024）及其最终态：`86272ab57`、`7f6fe27b9`、`ac8337bf9`、`838445e07`、`8af4cb1c1`、`e527f1d1f`、`c26e62ac0`。**不要搬 `1d305e97d` 之前的自创加固，也不要搬被它回滚的中间态。**

Muse 现在完全没有 `rm` 目标检查：`permissionManager` 在 `bypassPermissions` 分支直接 allow（`src/managers/permissionManager.ts:657`），在此之前没有任何命令内容判据。`rm -rf ..` / `rm -rf /path/to/repo` 在 bypass 会话里会直接执行；Muse 的自动化与 Issue 执行会话正适合这种事故。

upstream 的最终态是在 deny / `permissions.ask` 之后、沙箱/acceptEdits/bypass/allow 规则之前加一条「目标含保护根（workdir ∪ 附加目录）本身或其祖先 → 必须问人，bypass 也放不过」，按 `analyzeShellCommand` 的叶子做纯路径算术，`$VAR` / `$(...)` 按危险处理，glob 按静态前缀判。

成本：`dangerousRemoval.ts` 约 1000 行、`pathSafety` 增补、permissionManager 接入与 adapter，合计 ~1400 行 + ~800 行测试。好消息是 Muse 的 `src/utils/bashStructure/*` 与 upstream HEAD 逐字相同，解析层不用重写；adapter 只需 `getSafeZoneRoots`（复用 `isInsideSafeZone` 的同一份名单，`permissionManager.ts:444-494`）与一个返回 `askUserForPermission` / deny 的短函数。

### B2. MCP 生命周期（立项）

来源：`48e522969`（2026-11-26，#3128）、`4153164a3`（2026-11-04，#2760，进程树部分）、`5583fcca2`（2026-11-23，首轮等待部分）。

Muse 现状：启动期 fire-and-forget 连接（`mcpManager.ts:177-240`）→ `onclose` 重连、1s→30s 退避（`:778-866`）→ 但 `onerror` 对非「SSE stream disconnected」直接判终态 `error`，即便是瞬时错误也只置 `reconnecting` 后轮询一个 SDK 已放弃的 client（`:757-776`、`:868-905`）。`executeMcpTool` 要求 `status === "connected"`（`:1050`），所以一次空闲超时断流（undici 300s bodyTimeout）就会让一个本来正常的 server 到进程重启前都不可用。

搬法：`onerror` 只计数、不判死；连续 3 次且在途调用清空后重连；每轮前 `recoverServers()`；退避对齐 CC（10s·2ⁿ，封顶 300s，10 次后冷却 600s）；`pending` 与 `removed` 分开；连接未完成时首轮等最多 5s（`waitForTurnDials`，`alwaysLoad` 硬等）。保留 Muse 的 `disconnecting` 集合，别复活用户手动断开的 server。

进程树部分依赖 `killProcessTree`（Windows `taskkill /T /F`），`StdioClientTransport` 是非 detached 子进程，Muse 的 `process.kill(-pid)` 够不到 `uvx→uv→python` 孙子进程；`cleanup()` 只 `client.close()`（`mcpManager.ts:1142-1152`）。这部分 ~150 行工具 + ~120 行接入。

**不要搬** `4153164a3` 的 lazy dial（被 `5583fcca2` 回滚）与 tools 缓存（可选）。

### B3. 孤儿进程组回收（值得做，成本可缩）

来源：`f12721dbf`（2026-11-23，#3036）。

**这个该搬，而且比原估便宜。** Muse 的条件比 upstream 更简单：`Bash` 和后台任务都是 `detached: true`（`bashTool.ts:325-334`、`backgroundTaskManager.ts:87-96`），shell 天然是进程组组长，`process.kill(-pid)` 已经在用（`bashTool.ts:464`、`backgroundTaskManager.ts:123`），不需要 provider 分支。

漏在哪：shell 正常退出时，`bashTool` 的 exit 钩子只 `unregisterForegroundTask` + `finalizeShellResult`（`bashTool.ts:698-714`），从不看组里还有没有人；`cleanup()` 只杀 `status === "running"` 的任务（`backgroundTaskManager.ts:572-582`），早完成的任务留下的子进程两头都没人持有。`nohup npm run dev &` / `node server.js &` 就会活到宿主退出（upstream 实测活了 9 天）。

upstream 的契约是「**退出时探测入账，销毁时统一杀**」：
- shell 退出（前台与后台任务的 exit）→ 探测组里还有没有活人，有就记 `{pgid, members, originId, command}`；
- `Agent.destroy()` → 对每个账本组发 `SIGTERM`，1s 后对存活者补 `SIGKILL`；
- 宿主进程 `exit` → 一次同步 `SIGTERM` 兜底（不能等定时器）；
- 身份闸：Linux 用 `/proc/<pid>/stat` 的 `starttime` 防 pid 复用；非 Linux 退化为「组还在」；Windows 是 no-op（没有进程组，shell 一死 `taskkill /T` 也失去句柄）；`setsid` 故意逃逸的不在范围内。

落到 Muse 可以分两阶段：

**阶段 1（建议本轮做，~120 行）**：只做 POSIX/macOS。
- 新增 `src/managers/shellProcessReaper.ts`：账本 + `noteExitedShell({ pgid, detached, originId, command })` + `reap()` + `dispose()` + 模块级单例 `exit` 扫尾（`process.prependListener`，多个 agent 只装一个监听）。
- 探活只用 `process.kill(-pgid, 0)`（`ESRCH` 才算没了，`EPERM` 仍算活）；`reap()` 用 `process.kill(-pgid, "SIGTERM")`，定时器**不要** `unref()`（见 A8）。
- 接线四处：`bashTool` 的 `child.on("exit")`、`backgroundTaskManager` 的 `onExit`、`Agent.destroy()`（在 `backgroundTaskManager.cleanup()` 之后 `reap()`、teardown 时 `dispose()`）、`containerSetup.ts` 注册。
- 子代理：`createInstance` 走 child container，天然一 agent 一本账；`releaseInstance` 里补一次 `reap()`（upstream 只在进程退出时扫，Muse 可以更干净）。

**阶段 2（等 Linux/Windows 真的出货再做，~300 行）**：把 upstream 的 `processGroupProbe.ts`（`/proc` 成员 + `starttime` 身份令牌）与 `killProcessTree`（Windows `taskkill /T /F`，含 `0a27c56bd`）补上，再加 integration 测试（`setsid` 逃逸、pid 复用、非 detached 不记账）。

两个要提前知道的取舍：
1. **行为变化**：会话销毁时，用户在 Bash 里用 `&` 起的 dev server 会被收掉（与 CC 一致）。想让它活过会话，得走「手动转后台」的后台任务——但那条现在也会在 `cleanup()` 里被杀，所以语义是一致的：**会话结束不留进程**。
2. **macOS 最小版没有身份令牌**，`kill(-pgid)` 有理论上的 pid 复用误杀风险（组号被无关进程组复用）。要更稳，可以给 macOS 加 `ps -o pid=,pgid=,lstart=` 的 start 令牌（多 ~40 行），否则就按 upstream 的取舍接受「组还在」判据。

不建议的替代方案：shell 一退出就杀组。`nohup npm run dev &` 是合理用法，upstream 也是留到销毁/退出才收。

### B4. 结构化工具结果：不搬协议，只补窄字段

来源：`b9eeb402c`（2026-11-24，#3061）、`128f10f02`（#3062）、`a83a3059d`（2026-12-01，#3249）。

Muse 没有 `ToolResult.data`，而且 `metadata` 写了也没人读：`updateToolBlock` 没有 metadata 字段，`ToolBlock` 没有，`aiManager` 不转发（`aiManager.ts:2521-2536`）。宿主从 `result` 文本 + `parameters` 推 diff（`packages/webview/src/utils/diffTransform.ts:40-65`）。upstream 的 `data` + 33 个 renderer 是 ~1500~2200 行、几天工作量，收益是「卡片能力」，不是 parity。**不建议整体搬。**

值得单切的两处：
- `a83a3059d` 的 `oldContent`：写确认卡显示真实差异。Muse 现在 `transformWriteParameters` 把 `oldContent` 写成空串（`diffTransform.ts:50`），覆盖已有文件在卡上等同全新增。改法：`permissionManager` 在真要问人时读旧文件（上限 20 万字符）挂到确认上下文，宿主透传到卡片。~100~150 行（SDK + server + webview）。
- `structuredPatch`：Edit/Write 结果带 hunk，给 webview 的改动条/面板用；Muse 可以只作为 `ToolBlock` 上的可选字段，不动转录格式。~250 行。

另外 Muse 现有的 `ToolResult.metadata`（read/glob/grep/bash 的 kind、exitCode）目前是死负载，要么删掉，要么把少数标量显式接到宿主。

### B5. Responses API（先验证再立项）

来源：`60d67cf47`（2026-11-04，#2751），接口形状取 `cb82c0424` 的 `apiType: "chat" | "responses" | "messages"`，不要搬 boolean。

Muse 是 raw-fetch 的 `/chat/completions` 客户端（`openaiClient.ts:93`），没有 `apiType`。唯一可能需要它的是 Codex provider：其回退目录里有 `gpt-5.4`、base 是 `https://chatgpt.com/backend-api/codex`。**先发一条带工具的真人请求验证**：现在若已 400，这就是 P1；若可用，就是 nice-to-have。~750~900 行，不加依赖。Anthropic Messages（`cb82c0424`）跳过：Muse 没有 Anthropic provider，且 thinking signature 要贯穿 `convertMessagesForAPI`、压缩 fork、子代理 fork，~1400 行，当前没有产品需求。

### B6. 技能级 hooks（押后）

来源：`b77953c98`（2026-11-24，#3076）。前置是把 `src/utils/frontmatterYaml.ts` 的手写扁平 YAML 换成真正的 YAML 解析器（现在只支持 `key: value` + 块列表 + 块标量，嵌套不了），要重验技能/子代理/命令/记忆规则/记忆文件五个消费方，再加 hook 来源分层、once、去重。900+ 行，建议作为一次独立迁移。

### B7. 子代理嵌套委派（产品决策）

来源：`5beb27611`（2026-11-27，#3179）。Muse 现在在子代理里硬禁 `Agent` 工具（`subagentManager.ts:492-494`）。upstream 加深度计数、默认上限 3，到达上限时工具列表里直接没有 `Agent`。~110 行，但递归花费与扁平的子代理 UI 都是产品问题。

### B8. 会话级 shell 快照（P2）

来源：`bada1a7d0`（2026-11-23，#3039）。Muse 现在 `spawn(cmd, { shell })` 走 `bash -c`，根本不读用户 rc，alias/函数/选项全没有。upstream 一次生成快照、反复 source，并让 alias 让位给搜索影子。~250 行，中风险（与 cwd 跟踪包装顺序耦合）。这是 parity 增强，不是回归修复。

## C. 明确不跟

| 范围 | 代表提交 | 原因 |
| :--- | :--- | :--- |
| REPL / Exec 全套 | `110d64dd6`、`4b2af33c1`、`7374c6dcc`、`4cc384dbb` 等 | Muse 瘦身已删 Exec；`$`、看门狗、Eval 别名、池签名都无宿主 |
| mods API | 2026-11-14~11-30 一批 | Muse 没有 mods，插件走自己的 `plugin-sdk` |
| Artifact / 评论 / watch | `e71d251b2` 等 | 功能已删 |
| telemetry | `922098b9e`、`d3f6332df` | Muse 无遥测 |
| worktree 工具与清理 | `767c870a4`、`51b5c80ba`、`75cdb0ad6` 等 | agent 侧 worktree 已删，桌面 Issue 目录是另一套 |
| SSO / remote-settings / 市场 | `e51e45f48`、`597b3962a`、`01cae0348` | 已删 |
| code-review / verify / run 技能与 `ReportFindings` | `2aa178d76`、`edc2d00af` 等 | Muse 内置技能只剩 init / settings；`ReportFindings` 是 code-review 专用 |
| WebSearch | `a82a9f380`、`8adeafd42`、`a78e06949` | Muse 已有宿主 Tavily 工具（`packages/server/src/services/assistant/webSearchTool.ts`），upstream 版依赖已删的 auth/托管配置 |
| 模型清单排序/过滤/回退 | `38966a5cc`、`d2e5e1bde`、`2dd266308` | `getConfiguredModels()` 没有生产消费者，选择器走 provider 目录 |
| 上下文百分比 / `/context` 浮层 | `dbcbcdd70`、`9c2d28365` | Muse 没有环，状态面板只显示裸 token 数 |
| runtime deps 自解析 | `ed58f97e4` | Muse 桌面端已 bundle `sharp` / `@vscode/ripgrep`，无 CLI 包 |
| IDE / CLI / 桌面专属 | `-p` 开关、会话大纲、信息栏、通知、`/btw` 面板等 | 宿主不同 |
| 远端审批撤卡 | `919606ede` | Muse 服务端已经广播 `permission:resolved`，webview 也收 |
| 跨目录 `--restore` 写回 | `2e6a1f523` | Muse 恢复时会切 workdir，路径不会错位 |
| 执行前校验声明集合 | `08debf1f7` | Muse 在注册期门控 + 「Tool not found」，且无 REPL |
| 删未用记忆读取方法 | `48269537f` | Muse 的两个方法确实没消费者，可作为清理顺带做 |

死路（不要搬中间态）：`afcb0801b`（被 `06c7e06e3` 删文件）、`9a0ec41c4`/`735cdb89c`/`eb577aeba`/`b1c218461`（被 `1d305e97d` 回滚）、`1d305e97d`（回滚本身）、`60d67cf47` 的 `responsesApi` boolean、`4153164a3` 的 lazy dial、`b76f45f7a` 的 `estimateRequestOverhead`、`128f10f02` 删掉的 `toolBlockText` 宿主 hydration 层。

## D. 相对 wave 的改口

- **命名**：新键一律 `MUSE_*`，读时回退 `WAVE_*`。搬 B1 时尤其注意：`WAVE_GIT_BASH_PATH`、规则根的名单、auto-memory 目录都要按 Muse 的 `workdir + additionalDirectories` 映射，别把 wave 的 worktree 根带进来。
- **遥测**：upstream 的 `beginUserWait`、失败分层上报、OTel 属性一律不带。
- **SSO / 托管配置**：凡是依赖 `authService`、`createAuthAwareFetch`、remote-settings 的（WebSearch、部分模型清单、`permissions.ask` 的远端下发）只取纯运行时部分。
- **交互工具**：名单仍只有 AskUserQuestion；upstream 的 `permissions.ask`（`f6973aaf6`）是通用能力，Muse 若不做配置面，B1 内部直接用 `askUserForPermission` 即可。
- **Windows**：`packages/desktop` 目前只声明 mac target，但 SDK 保留了 Windows 分支（Git Bash 探测、`toWindowsPath`、编码器）。A9 / A8 的 `realpathSync.native` / B3 的 `killProcessTree` 都标了 [Win]；先确认 Windows 是否仍是出货目标再排期。
- **WebSearch**：Muse 的搜索是宿主注入的 Tavily，不入 SDK；`enableWebSearch` 开关不需要。
- **会话记录**：Muse 的转录分页在服务端（`packages/server/src/utils/transcriptPage.ts`），upstream 的 paging 判据只有 `limit` 夹取与 50MiB 保护值得拿。

## 附：口径

- 只读 `git show` 与 grep 对照源码，没有运行任何测试；行为结论以 upstream commit message 的实测描述 + Muse 当前代码为准。
- 规模按 source 行数粗估，不含测试与文档。
- 229 个提交里，按瘦身范围排除 REPL / mods / Artifact / worktree / telemetry / SSO / 市场 / stdio / IDE 后，真正落在「Muse 还在用的运行时」上的约 90 个；本文只列其中有行为差异的。
- 优先级定义：P0 = 现状是 bug / 数据丢失 / 安全问题；P1 = 明确收益、成本可控，建议近期排；P2 = 有价值但依赖产品决策或较大改造；立项 = 单独排期。

## E. 同步清单（准备搬的）

> 这一节是执行清单，前面 A/B 是依据。状态：☐ 未开始 / ◐ 进行中 / ☑ 完成。
>
> **2026-12-02 已完成三轮**（E1 #1~#13、E2 #14~#22、E3 #23/#24/#26/#27，以及 aliases / argument-hint 数据 / 子代理 reap）。#25、#28 与 UI/宿主依赖项见 E3.5 与 E4。`@muse-work/agent` 的 `tsc --noEmit` 只剩 3 条基线测试类型错误；单测 3424 passed / 11 个基线红不变（pluginLoader、maxTurns、递归持久化等，均与本次无关）。#5 按 upstream 最终态实现，PARTIAL 截断没有搬（见 A4）。

### E1. 第一批：先修（P0/P1，多数百行内）

| # | 来源 | 内容 | Muse 落点 | 规模 |
| :--- | :--- | :--- | :--- | :--- |
| ☑ 1 | `2811f3387` | 流式请求加 `stream_options.include_usage`，非流式降级时去掉 | `services/aiService.ts` | ~45 |
| ☑ 2 | `ae156d297` | 压缩后只认边界之后的 usage；折叠/恢复时剥掉旧 usage，重置 `latestTotalTokens`（依赖 1 才验得准） | `managers/messageManager.ts`、`utils/tokenCalculation.ts` | ~90 |
| ☑ 3 | `2a60e49fd` | 流式缺 `finish_reason` 判截断，走一次非流式降级 | `services/aiService.ts` | ~20 |
| ☑ 4 | `acd249ece` + `22f3a429f` | SessionStart 移到恢复之后；`hookSpecificOutput` 读 `initialUserMessage`；只在 startup/clear 注入；meta 注入去重；失败出 notice | `services/initializationService.ts`、`managers/hookManager.ts`、`managers/messageManager.ts` | ~60 |
| ☑ 5 | `90d09c87a` | Read 删「未变更」占位；超限仍报错但文案去掉 Bash；offset 越界改成功+warning；提示词对齐（PARTIAL 已被 upstream 撤回，未搬） | `tools/readTool.ts`、固定提示词 | ~150 |
| ☑ 6 | `5dfe8514b` | 通用入参校验认识 `maxItems` / `maxLength`，越界整份拒绝 | `tools/inputValidation.ts` | ~35 |
| ☑ 7 | `cc8a5daaa` | `isPathInside` 用 `realpathSync.native`（Windows 8.3 短名） | `utils/pathSafety.ts` | 1 行 [Win] |
| ☑ 8 | `84987d9f7` | SIGKILL 兜底定时器不要 `unref()`（随 reaper 一起落） | `managers/backgroundTaskManager.ts` | 2 行 |
| ☑ 9 | `0a27c56bd` | 子代理 `releaseInstance` 时 `backgroundTaskManager.cleanup()` | `managers/subagentManager.ts` | +1 行 |
| ☑ 10 | `f31ec7d5f` | `destroy()` 不等记忆提取；新增显式 `drainAutoMemory(timeout)` | `agent.ts`、`services/autoMemoryService.ts` | ~30 |
| ☑ 11 | `fd44fc21e` | auto-memory 目录按 workdir 缓存，去掉每轮同步 git spawn | `services/memory.ts`（缓存落在 MemoryService） | ~15 |
| ☑ 12 | `eed14451a` | 项目级个人记忆 `AGENTS.local.md`（最后注入、不自动创建） | `services/memory.ts` | ~45 |
| ☑ 13 | `7f2ae2b86` | `cd` 只允许落在工作目录，不落 permission-only 的系统目录 | `tools/bashTool.ts`、`managers/permissionManager.ts` | ~35 |

> `e4ef282ea` 的转录分页三条判据里，只有 `limit` 夹取勉强适用：Muse 的宿主固定发 40、分页是内存切片，夹取纯属防御，不单独排；要做就并进第 21 条。另两条（读盘后比 sessionId、页首必须有 id）Muse 结构上不需要。

### E2. 第二批：平台与中型改动

| # | 来源 | 内容 | Muse 落点 | 规模 |
| :--- | :--- | :--- | :--- | :--- |
| ☑ 14 | `f12721dbf` | 孤儿进程组回收，**阶段 1**：账本 + 退出探测入账 + destroy 时 SIGTERM/SIGKILL + 进程退出同步扫尾；POSIX/macOS，无 `/proc` 身份令牌 | 新 `managers/shellProcessReaper.ts`、`bashTool`、`backgroundTaskManager`、`agent.ts`、`containerSetup.ts` | ~120 |
| ☑ 15 | `06c7e06e3` | 删 GBK 猜测解码，源头 `chcp 65001` + `setEncoding("utf8")` + `displayCommand` | 新 `utils/consoleCodePage.ts`、`bashTool`、`backgroundTaskManager`（删 `utils/encoding.ts`） | 净负 [Win] |
| ☑ 16 | `dcf716a86` | 技能监视：chokidar v4 `ignored` 谓词化、刷新去抖、Windows 轮询、跳过点目录 | `services/fileWatcher.ts`、`shared/sharedSkillCatalog.ts`、`shared/diskSkillDiscovery.ts` | ~100 |
| ☑ 17 | `738ef688a` | 命令/技能位置参数命名（`arguments:` + `$name`），修 `$&` 被 replace 展开 | `utils/commandArgumentParser.ts`、`utils/skillParser.ts`、`utils/markdownParser.ts` | ~110 |
| ☑ 18 | `eb1889cb8` | 技能 `disallowed-tools` 临时 deny 层 + `aliases`（agent 侧） | `managers/permissionManager.ts`、`managers/skillManager.ts` | ~60 |
| ☑ 19 | `c6218f540` | 会话标题按 32KB 窗口重追加；半窗口已有则跳过 | `managers/messageManager.ts`、`services/session.ts`、`services/jsonlHandler.ts` | ~120 |
| ☑ 20 | `4ad7826df` | 轮中在请求边界注入后台任务通知；空闲路径补 `result` | `managers/aiManager.ts`、`agent.ts` | ~120 |
| ☑ 21 | `5f46b128f` | 超 50MiB 转录只读尾部并返回 `truncated`（webview 提示未接）；`loadPage` 的 `limit` 夹取未做 | `packages/server/src/services/sessionRunner/{agent,actions,ctx}.ts` | ~50 |
| ☑ 22 | `7465e5d60` | 记忆文件 `@include`（排除代码块、去重、深度/体积上限、失败可见） | 新 `utils/memoryIncludes.ts`、`services/memory.ts` | ~350 |


> **第二批已落地（2026-12-02）**，几处与 upstream 的差异：
>
> - #14 只做 POSIX/macOS 阶段 1：账本 + 退出探测 + destroy 回收 + 进程退出扫尾；`/proc` 身份令牌与 Windows `killProcessTree` 仍在阶段 2。子代理的账本目前只靠进程退出兜底（`releaseInstance` 未 reap）。
> - #15 删掉了 `utils/encoding.ts` 与 GBK 测试，Windows 命令前置 `chcp.com 65001`（绝对路径、输出丢弃），收流统一 `setEncoding("utf8")`；后台任务支持 `displayCommand`。macOS 上只验证了「非 Windows 不改变命令」与路径解析，**Windows 真机未跑**。
> - #17 只做了 `arguments` 命名；`argument-hint` 仍未搬（Muse 输入框没有那处 UI）。
> - #18 只做了 `disallowed-tools`；`aliases` 按计划后置。
> - #19 标题按写入字节增长到 32KB 重追加，判重只扫半窗；flush 点仍保留。
> - #20 轮中注入按 `turnDepth > turnOffset` 门控；空闲路径改走共享的 `injectTaskNotifications`，顺带补上了 workflow `result`。
> - #21 服务端在 `loadMainSessionFromDisk` 加 50MiB 闸：超限只读尾部并返回 `truncated`，`loadPage` 把 `hasMore` 收成 false；**webview 的「更早消息无法显示」提示尚未接**。
> - #22 `@include` 逻辑抽到 `utils/memoryIncludes.ts`，三档记忆分别展开；每层一个预算作用域（upstream 是三层共享一份）。顺手修了 macOS 符号链接 workdir（`/tmp` → `/private/tmp`）下项目档 include 被误判「outside workdir」的问题。

### E3. 第二批之后（有价值，先排队）

| # | 来源 | 内容 | 备注 |
| :--- | :--- | :--- | :--- |
| ☑ 23 | `100755f5e` | Stop hook `decision: block` + `stop_hook_active` / `permission_mode` | CC 插件兼容面，~80 行 |
| ☑ 24 | `771c623b6` + `c8937c8bf` | 技能清单改 meta 公告 + 描述预算分配 | 已搬公告与预算（排序/250 字上限/共享余量/截尾计数）；子目录懒发现见 E3.5 |
| ☐ 25 | `a83a3059d` | 写确认卡带 `oldContent`（真实差异）；`structuredPatch` 可后置 | **TODO（UI）**：permission context 可由 agent 提供，卡片渲染要 webview |
| ☑ 26 | `bada1a7d0` | 会话级 shell 快照（rc 的 alias/函数/选项） | 非阻塞版：首条命令不等快照，后续命令 source；后台命令暂未接 |
| ☑ 27 | `f6973aaf6` | `permissions.ask` 配置层 | 配置合并 + 热重载 + 子代理继承 + 判定档；设置页 UI 见 TODO |
| ☐ 28 | `b77953c98` | 技能级 hooks | **TODO**：需先迁移到真正的 YAML 解析器，~900 行 |

### E3.5 已完成但依赖 UI/宿主（文档 TODO，不在 agent 内收口）

| 项 | 状态 | 说明 |
| :--- | :--- | :--- |
| `#21` 转录截断提示 | **TODO（webview）** | 服务端已返回 `truncated` 且 `hasMore=false`，会话顶部需要一行「更早的消息无法显示」 |
| `#17` `argument-hint` | **数据已就绪，TODO（webview）** | parser / 类型已存 `argumentHint`；输入框在 `/name` 后显示灰字提示还没接 |
| `#18` aliases | **已搬（agent）** | `/alias` 可解析执行，菜单只留主名；宿主不需要改，除非设置页要展示别名 |
| `#25` 写确认卡 `oldContent` | **TODO（server + webview）** | agent 侧可在 permission context 带旧文件内容，卡片渲染与传输未做 |
| `#24` 子目录技能懒发现 | **TODO（agent 后续）** | 公告/预算已搬；`Read`/`Write`/`Edit` 触发向上懒发现与 worktree 映射未搬 |
| `#24` 公告的宿主分页 | **TODO（宿主）** | 公告进转录，webview/desktop 的分页需要按 `isMeta` 过滤/显示 |
| `Agent.drainAutoMemory` | **TODO（宿主）** | agent 已提供 60s 软超时 API，桌面端退出流程尚未调用 |
| `#26` 后台命令快照 | **TODO（agent 后续）** | 前台命令已 source 快照；`startShell` 的后台命令还没接 |
| `#15` Windows 真机 | **TODO（验证）** | 代码页 prologue 与 UTF-8 收流只在 macOS 上验证过 |

### E4. 待定 / 单独立项（不进上面的批次）

| 项 | 状态 | 说明 |
| :--- | :--- | :--- |
| `cbf676bfd` Stop 保留排队输入 | **待产品口径** | 见 A2：保持 Stop 全停就只修 slash command 静默消失；对齐 CC 则搬 `clearQueue` / `resumeQueue` |
| `4ecad0cf1` 删除硬闸（最终态） | 独立安全项，优先排 | ~1400 行 + 测试，Muse 现在 `rm -rf ..` 在 bypass 下直接执行 |
| `48e522969` + `4153164a3` + `5583fcca2` MCP 生命周期 | 独立项 | 空闲断流判死、进程树回收、首轮等待，~500~700 行 |
| `5beb27611` 子代理嵌套 | 产品决策 | 递归花费与扁平子代理 UI |
| `60d67cf47` Responses API | 先验证 | 用 Codex 发一条带工具的真人请求；400 才立项 |
| `366f05106` PowerShell 工具 | 大项 | Windows 无 Git Bash 的兜底，~2500 行 |
| `f12721dbf` 阶段 2 | 等平台排期 | `/proc` 身份令牌 + Windows `killProcessTree`，~300 行 |

不搬的见 C 节。

## F. 附：REPL（Code Mode）搬迁评估

> 这是评估，不是本批同步项。REPL 在上游不是「一个工具」，而是运行时 + 工具池 + 公告 + 渲染 + UI 的一整套子系统。

### F0. 上游的实际体量

| 部分 | 文件 | 行数 |
| :--- | :--- | ---: |
| REPL 运行时 | `repl/replRuntime.ts` | 2080 |
| 沙箱 | `repl/replSandbox.ts` | 1613 |
| 工具池 | `repl/catalog.ts` | 881 |
| 清单公告 | `repl/catalogAnnouncement.ts` | 435 |
| 边界 / 拒绝 | `repl/replBoundary.ts`、`replRejectionClaim.ts` | 974 |
| 延期与常量 | `repl/deferral.ts`、`constants.ts`、`sessionKey.ts` | 454 |
| Repl 工具 | `tools/replTool.ts` | 427 |
| 结果渲染 | `tools/resultData/repl.ts`、`patch.ts` | 566 |
| 测试 | `tests/{repl,tools/replTool,tools/resultData/repl,managers/toolManager.repl,aiManager.replCatalog}` | 13 个文件 |

合计约 7.4k 行源码 + 13 个测试文件；`toolManager` 里还有池化、声明/执行门控、`undeclaredToolResult` 等约 200~300 行改动；webview 另有 REPL 卡片与嵌套调用渲染。

### F1. 它在上游到底做什么

- `Repl` 工具执行 JavaScript：会话内工具是全局函数 / `tools.<name>`，支持 `await`、`return`、`self.log`，变量跨调用保留。
- **Code Mode**：`enableReplCoreTools` 打开后，`Read` / `Write` / `Edit` / `Bash` / `Grep` / `Glob` 等从平铺工具列表收进池，模型只看到 `Repl` + 少量工具，必须写脚本调用。
- 配套：工具池 catalog 公告、脚本看门狗与派发回执、`$` shell、结果持久化、嵌套调用 trace、webview 卡片。
- 上游默认开启 REPL；`enableRepl: false` 关闭；Code Mode 是另一个开关。

### F2. Muse 的缺口

| 缺口 | 影响 |
| :--- | :--- |
| 没有 `vm` 沙箱 / 无 REPL 运行时 | 要新写或移植，`vm` 不是安全边界，需额外加固与评审 |
| 没有 `ToolResult.data` + renderer 协议 | REPL 的结构化结果（文件操作、退出码、嵌套调用）无法照搬；最小版只能退化为文本 |
| webview 没有 REPL 卡片 | 不隐藏工具时可用普通工具卡；Code Mode 必须配代码/日志/调用列表 UI，否则用户看不出脚本做了什么 |
| 没有 shell provider / `$` | 上游 `$` 依赖 provider 与 shellExitCode；阶段 3 才能接 |
| 模型适配未知 | REPL prompt 是围绕 Claude Code 调的；Muse 走 DeepSeek 网关，是否稳定写 JS / 用 `await tools.x` 需要 A/B |

**一个有利条件**：Muse 的 `ToolManager.execute(name, args, context)` 已经统一处理权限、hook、上下文增强。REPL 的工具桥可以直接复用它，不必重写嵌套调用的权限层。

### F3. 三种处理方式

| 方案 | 内容 | 成本 | 风险 |
| :--- | :--- | :--- | :--- |
| A. 全量搬 | repl 9 文件 + replTool + resultData + toolManager 池化 + webview 卡片 | 2~4 周 | 高：依赖 `data` 协议与 UI，维护面大 |
| B. 精简 Repl（推荐先做） | 只加一个 `Repl` 工具：`vm` 里执行 JS，工具桥走 `ToolManager.execute`；不隐藏任何工具，不改 UI；`enableRepl` 默认关 | 600~900 行 + 测试，3~5 天 | 中：沙箱逃逸、abort、输出截断、模型适配 |
| C. 不做 | 用 Workflow / 子代理做编排；或只加一个窄的「批量只读」工具 | 0 | 低，但失去「代码即编排」与 Code Mode 的减工具面收益 |

### F4. 建议的落地顺序（方案 B）

**阶段 1：最小可用（建议先做）**

- 新增 `Repl` 工具，参数 `code` / `description` / `timeout`；`enableRepl` 默认 false，先内部开关。
- `vm` 上下文注入：`tools.<name>(args)`（只暴露当前会话可用工具，排除 `Repl`、`AskUserQuestion`、`Agent` 等交互/递归工具）、`self.log`、`return`。
- 每次嵌套调用走 `ToolManager.execute`，沿用原 `ToolContext`、`abortSignal`、权限与 hook；`Repl` 自身 `isConcurrencySafe: false`。
- 输出：代码首行 + `self.log` + 返回值文本；沿用现有工具卡，不改 webview。
- 测试：工具桥、权限拒绝、abort、输出截断、递归拒绝、空脚本。
- 硬性约束：`vm` 内禁 `require` / `process` / `fetch` / `import`；不把宿主对象（container、manager）泄进上下文。

**阶段 2：Code Mode（阶段 1 验证有价值再做）**

- `toolManager` 池化：`enableReplCoreTools` 打开时把核心工具从 flat 列表移入池，并加 catalog 公告（可借鉴刚搬的 `skillListing` 的 marker/hash 协议，但 REPL 有自己的 catalog）。
- 配 webview：代码、日志、嵌套调用列表、折叠行与失败态。
- 这一阶段的主要成本在 UI 与工具声明/执行的一致性，不在 JS 运行时。

**阶段 3：上游其余特性**

- `$` shell、脚本看门狗与派发回执、变量持久化/恢复、preview、图片、Windows 路径；每项独立，按需再搬。

### F5. 结论

- **不建议整体搬**：它是 7k+ 行的子系统，且强依赖 `ToolResult.data` 协议、工具池和 webview 卡片；Muse 目前这三块都不具备。
- **建议先做精简版 Repl（阶段 1）**，用现有工具卡与权限桥验证「模型是否愿意写 JS、是否真能减少往返」。如果数据好，再投入阶段 2 的 Code Mode 与 UI。
- 如果内部判断 Muse 的模型/用户不偏好脚本化操作，**直接不做**也是合理选择——Workflow 与子代理已经覆盖了大部分「一次编排多步」的需求。

### F6. 实施结果与以后同步的备注（2026-12-03）

评估后按「精简 Repl + Code Mode + 阶段 3」落地，已合入 `main`：

- 运行时：`packages/agent/src/repl/`（`replRuntime`、`transform`、`codeMode`、`catalog`）
- 工具：`src/tools/replTool.ts`、`src/tools/pollTool.ts`
- 配置：`scenario-models.json` 的 `repl` 字段（普通会话 / Issue 规划 / Issue 执行默认开，AI 助手暂时硬关）；`AgentOptions.enableRepl` 可程序化覆盖
- UI：Repl 工具卡、场景行「启用代码模式」开关
- 能力：变量持久化、`$` shell、后台脚本 + `Poll`、`preview`、图片透传、长输出落盘、动态 MCP 池 + catalog 公告

**同步注意**：Muse 早期精简时删掉了上游的 Exec/REPL，这段历史容易让人误以为 REPL 与 Muse 无关。以后同步 `wave-agent-sdk` 时，**REPL 相关改动必须纳入评估，不能默认跳过**。重点文件：上游 `src/repl/`、`src/tools/replTool.ts`、`src/tools/pollTool.ts`、`src/tools/resultData/repl.ts`、`toolManager` 的池化/声明门控、`aiManager` 的 catalog 公告，以及 webview 的 Repl 卡片。上游 watermark 目前在 `01185c685`（SDK v1.7.3）。
