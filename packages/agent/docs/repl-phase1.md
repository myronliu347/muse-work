# Repl 原型（阶段 1）

按 [2026-12-02-wave-sdk-sync.md](./2026-12-02-wave-sdk-sync.md) 的评估，先做不含 Code Mode 的最小 REPL：

## 开关

- `settings.json` 顶层 `enableRepl: true`，或环境变量 `MUSE_ENABLE_REPL=1`。
- 默认关闭；关闭时工具列表里没有 `Repl`。
- 配置加载后会重新评估一次工具集，热重载同样生效；关掉会移除 `Repl` 声明。

## 行为

- `Repl` 工具接收 `code` / `description` / `timeout`，在 `node:vm` 里跑一段 JavaScript。
- 当前会话可平铺调用的工具会挂成 `tools.<name>` 和同名全局函数（排除 `Repl`、`Agent`、`AskUserQuestion`），每次调用都走 `ToolManager.execute`，因此沿用权限、hook 与上下文。
- `self.log()` / `console.log()` 进入结果；`return` 返回值；输出上限 30k 字符（保留头尾）。
- 脚本同步部分有 5s 的 vm 上限，整体默认 30s、最多 120s；`abortSignal` 生效。

## 已知限制（阶段 1 刻意不做）

- **没有 Code Mode**：核心工具仍然平铺，`Repl` 只是额外入口。
- **变量不跨调用持久化**：每次脚本包在 async IIFE 里；重启/压缩/恢复后更没有上下文。
- **没有 `$` shell、watchdog、dispatch 回执、preview、图片、工具池公告**。
- **不是安全边界**：已把宿主函数用 context 内箭头包一层、容器在 context 内创建、关闭字符串代码生成并遮蔽 `globalThis.constructor`，挡掉常见 `constructor` 逃逸；但 `vm` 本身不提供隔离，仍应视为实验能力，只给可信用户开。
- Windows 未专门验证。

## 下一步

1. 用真实模型跑一批「一次读多文件 + 搜索 + 编辑」的脚本，对比平铺工具的成功率与往返次数。
2. 若数据成立，再评估阶段 2：核心工具池化 + Code Mode + webview 卡片（代码/日志/嵌套调用）。
