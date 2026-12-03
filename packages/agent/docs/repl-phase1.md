# Repl 原型（阶段 1）

按 [2026-12-02-wave-sdk-sync.md](./2026-12-02-wave-sdk-sync.md) 的评估，先做不含 Code Mode 的最小 REPL：

## 开关

- **按场景设置**：设置页 Agent → 场景默认模型，每一行（普通会话 / Issue 规划 / Issue 执行 / AI 助手）各有一个「启用代码模式」开关。默认勾选普通会话、Issue 规划、Issue 执行；AI 助手暂时禁用（灰色开关，显示「暂不可用」），文件里即使写成 true 也会被强制关掉。
- 写入 `scenario-models.json` 的 `repl` 字段；新会话或重建 Agent 时生效。
- 程序化会话级覆盖：`Agent.create({ enableRepl: false })` 优先级最高；测试/临时关闭可用 `MUSE_DISABLE_REPL=1`。
- 配置加载后和热重载都会重新评估工具集；关掉会移除 `Repl`/`Poll` 声明。

## 行为

- `Repl` 工具接收 `code` / `description` / `timeout`，在 `node:vm` 里跑一段 JavaScript。
- 当前会话可平铺调用的工具会挂成 `tools.<name>` 和同名全局函数（排除 `Repl`、`Agent`、`AskUserQuestion`），每次调用都走 `ToolManager.execute`，因此沿用权限、hook 与上下文。
- `self.log()` / `console.log()` 进入结果；`return` 返回值；输出上限 30k 字符（保留头尾）。
- 脚本同步部分有 5s 的 vm 上限，整体默认 30s、最多 120s；`abortSignal` 生效。

## 已知限制（阶段 1 刻意不做）

- **没有 Code Mode**：核心工具仍然平铺，`Repl` 只是额外入口。
- **变量只在进程内持久**：`const/let/var`、函数、类跨调用保留，但不跨重启/压缩/恢复。
- Windows 未验证；插件自定义工具仍平铺（只有内置核心工具 + MCP 入池）。
- **不是安全边界**：已把宿主函数用 context 内箭头包一层、容器在 context 内创建、关闭字符串代码生成并遮蔽 `globalThis.constructor`，挡掉常见 `constructor` 逃逸；但 `vm` 本身不提供隔离，仍应视为实验能力，只给可信用户开。
- Windows 未专门验证。

## 阶段 3 已实现

- **变量持久化**：用 acorn 做顶层声明改写——`const/let/var`、函数、类挂到 `globalThis`，下一次脚本可以直接读；顶层 `return` 改写成 `globalThis.__repl_return__`，仍支持顶层 `await`。跨重启/压缩不保留。
- **`$` shell**：`` await $`command ${value}` `` 走 Bash 工具、沿用权限；插入值按单个参数加单引号，`{ raw: value }` 原样拼接；`.nothrow()` 读失败退出码，`.timeout(ms)` 设命令超时；返回 `{ stdout, stderr, exitCode, output, text(), lines(), json() }`。
- **后台脚本 + Poll**：脚本超过等待窗口（默认 10s，`MUSE_REPL_WAIT_MS` 可调）返回 `(dispatched #N)` 回执，继续在后台跑；新增 `Poll` 工具按 id 取结果。后台脚本在进程退出时丢失。
- **结果与会话 API**：`preview(value, n?)`、`tools.list()`、`describeTool(name)`；沙箱内 `setTimeout/clearTimeout/setInterval/clearInterval`（脚本结束即清理）。
- **图片与长输出**：嵌套工具返回的图片透传给 Repl 结果；输出超过 30k 字符时落盘到 `muse-tool-results`，结果里给 `<persisted-output>` 和文件路径（Read 可取全文）。

- **动态池 + catalog 公告**：Code Mode 的池 = 六个核心工具 + 当前连接的 MCP 工具；`tools[]` 里不再声明它们，池内容变化时以 meta 消息公告（带 hash，内容不变不重复）。

仍未做：Windows 专项验证；脚本变量/后台脚本在压缩或重启后的恢复。

## 怎么测

不花钱的：

```bash
cd .worktrees/repl-phase1/packages/agent
npx vitest run tests/tools/replTool.test.ts tests/agent/agent.repl.test.ts
```

真实模型（需要 `~/.muse-work/settings.json` 或 MUSE_* 里已有可用网关）：

```bash
cd .worktrees/repl-phase1
./packages/server/node_modules/.bin/tsx scripts/repl-smoke.ts \
  "用 Repl 一次读完 package.json 和 README.md，返回各自的字符数"
```

脚本会打印流式回答，以及每个工具块的 `shortResult`；`Repl` 的结果会整段打印出来，里面应该能看到脚本 `self.log` / `return` 的内容。换任务就换最后的提示词；`MUSE_SMOKE_WORKDIR` 可以指定工作目录。

要观察的核心信号：模型是否主动用 `tools.Read` / 裸 `Read`、是否写对 `await`、一次脚本覆盖了几个工具调用，以及失败时结果里有没有可诊断的错误。

## 阶段 2 已实现（agent + UI）

- **Code Mode**：`enableReplCoreTools: true`（或 `MUSE_ENABLE_REPL_CORE_TOOLS=1`）时，`Read / Write / Edit / Bash / Grep / Glob` 不再作为平铺工具声明，只能从 `Repl` 里用 `tools.<name>` 调用。Repl 未启用/被权限拒绝时不会池化，避免核心工具不可达。
- **Repl 卡片**（webview）：展开工具行可以看到模型写的脚本（`code`）和脚本输出（`result`），失败时显示 `error`；行标签优先用模型写的 `description`。
- **设置入口**：设置页 → Agent → 场景默认模型，每个场景行一个「启用代码模式」开关；旁边的原始 JSON 编辑器仍可手改其他配置。
- 新增测试：Code Mode 工具声明池化/回退/拒绝、Repl 卡片渲染（脚本/输出/错误/流式参数回退）。

尚未做：pool catalog 公告（当前池内容固定，prompt 里直接写死六个名字）、顶层变量持久化、`$` shell、watchdog、preview、MCP/插件工具入池。

## 下一步

1. 用真实模型跑一批「一次读多文件 + 搜索 + 编辑」的脚本，对比平铺工具的成功率与往返次数。
2. 若数据成立，再评估阶段 2：核心工具池化 + Code Mode + webview 卡片（代码/日志/嵌套调用）。
