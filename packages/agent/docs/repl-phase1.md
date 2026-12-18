# Repl / Code Mode

Muse 的脚本化工具入口：模型写一段 JavaScript，把会话里的工具当作 `tools.<name>` 调用，一次脚本可以完成多步操作，减少模型往返。开启后同时启用 Code Mode：核心文件/shell 工具与 MCP 工具不再平铺声明，只从脚本入口调用。

评估与上游对照见 [2026-12-02-wave-sdk-sync.md](./2026-12-02-wave-sdk-sync.md)。

## 开关

按场景配置，设置页 → Agent → 场景默认模型，每行一个「启用代码模式」开关：

| 场景 | 默认 |
| :--- | :--- |
| 普通会话 | 开 |
| Issue 规划 | 开 |
| Issue 执行 | 开 |
| AI 助手 | **暂不可用**（开关禁用；文件写成 `true` 也会被强制关掉） |

- 开关写入 `scenario-models.json` 的 `repl` 字段，和场景默认模型一起保存。
- 新会话或重建 Agent 时生效；正在跑的会话要等下一次重建。
- 程序化会话级覆盖：`Agent.create({ enableRepl: false })`，优先级最高。
- 测试/临时关闭：`MUSE_DISABLE_REPL=1`；`MUSE_ENABLE_REPL=1` 可显式打开（测试用）。
- 配置加载后和热重载都会重新评估工具集；关闭会移除 `Repl` / `Poll` 声明。

服务端按会话归类场景后下发 `enableRepl`：`origin === "assistant"` → assistant；`agentName` 为 `execute` / `plan` → issue-exec / issue-plan；其余 → session。

## 能力

- **工具桥**：`tools.<name>` 与同名裸全局；每次嵌套调用走 `ToolManager.execute`，沿用权限、hook 与上下文（包括 `reversionManager`、`readFileState`）。排除 `Repl`、`Agent`、`AskUserQuestion`。
- **变量持久化**：acorn 改写顶层 `const/let/var`、函数、类到 `globalThis`；顶层 `return` 用 sentinel 提前结束，支持顶层 `await`。跨调用保留，不跨重启/压缩。
- **`$` shell**：`` await $`command ${value}` `` 走 Bash 工具；插值默认按单个参数加引号，`{ raw: value }` 原样拼接；`.nothrow()` 读失败退出码，`.timeout(ms)` 设命令超时。返回 `{ stdout, stderr, exitCode, output, text(), lines(), json() }`。
- **后台脚本 + Poll**：超过等待窗口（默认 10s，`MUSE_REPL_WAIT_MS` 可调）返回 `(dispatched #N)`，脚本继续跑；`Poll` 按 id 取结果。后台脚本仍受脚本 `timeout` 约束，且不跨进程。
- **会话 API**：`preview(value, n?)`、`tools.list()`、`describeTool(name)`、`self.log`/`console.*`、沙箱定时器（脚本结束清理）。
- **图片与长输出**：嵌套工具返回的图片透传；输出超过 30k 字符落盘到 `muse-tool-results`，返回 `<persisted-output>` + 文件路径。
- **工具卡**：webview 展示模型写的脚本、输出与错误；行标签优先用模型写的 `description`，没有时显示「脚本」。

## Code Mode

开启 Repl 时：

- `Read` / `Write` / `Edit` / `Bash` / `Grep` / `Glob` 和当前连接的 MCP 工具不再出现在平铺 `tools[]` 中，只能从 `Repl` 调用。
- 模型直接平铺调用这些工具会被拒绝（本请求未声明），错误信息提示改从 `Repl` 脚本里调用；脚本内的嵌套调用不受影响。
- 池内容以 meta 消息公告（带 hash，内容不变不重复）；MCP 连接/断开会在下一次请求前更新。
- `Repl` 被权限拒绝或未注册时自动回退平铺工具，避免工具不可达。

## 安全边界

`node:vm` **不是安全边界**。已做的基础加固：

- 宿主函数用 context 内箭头包装，容器在 context 内创建；
- `codeGeneration: { strings: false, wasm: false }`；
- 遮蔽 `globalThis.constructor`；
- 嵌套工具调用仍逐次经过权限检查。

仍应视为实验能力，只给可信用户开启。脚本超时不会强杀 JS，也不会自动中止已发出的嵌套调用；嵌套 Bash 有它自己的超时/后台机制。

## 已知限制

- Windows 未专门验证。
- 变量和后台脚本不跨重启/压缩/快照恢复。
- 插件自定义工具仍平铺；只有内置核心工具 + MCP 入池。
- 助手场景暂时硬关，不能通过设置打开。

## 测试

```bash
cd packages/agent
npx tsc --noEmit
npx vitest run tests/tools/replTool.test.ts tests/agent/agent.repl.test.ts \
  tests/agent/agent.repl.fileHistory.test.ts \
  tests/managers/toolManager.replCodeMode.test.ts tests/repl/catalog.test.ts
```

服务端场景透传与配置：

```bash
cd packages/server
npx vitest run tests/agentConfig.test.ts tests/sessionRunner.test.ts tests/agents.routes.test.ts
```

真实模型冒烟（需要本机已有可用网关）：

```bash
./packages/server/node_modules/.bin/tsx scripts/repl-smoke.ts \
  "用 Repl 一次读完 package.json 和 README.md，返回各自的字符数"
```

`MUSE_SMOKE_WORKDIR` 可指定工作目录。脚本会打印流式回答、每个工具块的 `shortResult`，以及 Repl 的完整输出。

## 文件

- `src/repl/replRuntime.ts` — vm 执行、工具桥、`$`、dispatch、timers、图片/输出
- `src/repl/transform.ts` — acorn 顶层声明 / return 改写
- `src/repl/codeMode.ts` — 池成员
- `src/repl/catalog.ts` — 池公告
- `src/tools/replTool.ts` / `src/tools/pollTool.ts`
- `packages/webview/src/components/message/ReplToolPreview.tsx`
- `packages/server/src/services/agentConfig.ts` — `scenario-models.json` 的 `repl` 字段
- `scripts/repl-smoke.ts`

## 后续

- 真实模型效果对比（平铺工具 vs 一次脚本多步）。
- Windows 验证。
- 是否放开助手场景。
