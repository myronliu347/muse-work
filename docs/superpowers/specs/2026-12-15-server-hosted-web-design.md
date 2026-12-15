# Server 托管 Web 与宿主能力迁移 — 设计说明

日期：2026-12-15
状态：阶段 1–4 已实现
范围：server 托管 webview；工作目录、文件、搜索、git、worktree 从 desktop 迁到 server。终端、浏览器预览、系统集成、桌面壳和 server 生命周期保持现状。

## 1. 问题

现在桌面应用把 webview 作为本地文件加载。文件树、搜索、diff、git、worktree 等宿主能力放在 Electron main，通过 preload 和 IPC 提供。server 只负责会话、助手、事项、自动化、技能和 Provider。

由此带来两个问题：

- 浏览器无法直接打开界面。server 有 HTTP/WS API，却没有 UI 入口。
- 这些宿主能力只有 desktop 能提供，web 入口即使打开也用不了。

已确定的前提：

- server 与项目在同一台机器上。
- 单账号，不做登录和多用户隔离。
- server 仍由 desktop 启动并管理，不做常驻服务。
- 终端、浏览器预览、打开编辑器/终端/Finder 留在 desktop。
- 只在本机使用，不做远程访问。

## 2. 目标与非目标

**目标**

- server 同源托管 webview。桌面应用运行时，浏览器打开 `http://127.0.0.1:<port>/` 就能使用核心功能。
- 工作目录、文件、搜索、git、worktree 迁到 server。desktop 和浏览器使用同一套 API。
- desktop 只保留 Electron 壳，以及确实依赖本机或 Electron 的能力。
- server 的启动、健康检查、崩溃重启和退出流程不变；浏览器能找到地址。
- 保持现有界面交互和消息命令，迁移不大范围改组件。

**非目标**

- 不迁终端（node-pty）、浏览器预览/元素选取、打开编辑器/终端/Finder、原生文件/目录选择框。
- 不做浏览器本地文件选择、系统文件拖拽或上传附件。v1 的 web 只使用 server 侧路径；本地路径附件留在 desktop。剪贴板图片以 data URL 随消息发送，`@` 提及和文件树拖拽引用工作区文件，这两类在两端都可用。
- 不做 server 独立服务、launchd/systemd 或开机启动。
- 不做远程访问、多用户、登录、TLS。
- 不做主题/UI 偏好跨端同步。web 继续用 localStorage，desktop 继续用 `ui.json` 和 preload。
- 不迁更新、桌面应用菜单、窗口级快捷键、退出确认和服务拉起。
- 不改 Issue、助手、自动化的模型，不替换 Electron 壳。
- 不新增文件 watcher 和缓存层，获取数据仍按需刷新。

## 3. 目标形态

```
浏览器 ─────────────┐
                     ├─ HTTP / WS ─→ server（127.0.0.1:<port>）
desktop Electron ────┘                  ├─ / 静态 webview
   │                                    ├─ /sessions /issues /assistant ...
   │                                    ├─ /workdirs /fs /git（新增）
   │                                    └─ Provider、SQLite、插件
   └─ preload + IPC
       ├─ 终端（node-pty）
       ├─ 浏览器预览（<webview> + picker preload）
       ├─ 打开编辑器/终端/Finder
       ├─ 原生文件/目录选择框
       └─ 窗口、菜单、更新、server 生命周期
```

desktop 和浏览器加载同一个 server 提供的页面。desktop 额外带 preload，因此多了本地能力；浏览器没有 preload，走纯 web 能力。

| 能力 | 执行位置 | web | desktop |
|---|---|---|---|
| 会话、助手、事项、自动化、技能、设置、Provider | server | 有 | 有 |
| 工作目录选择、最近目录 | server 存路径，client 存当前值 | 有（server 目录选择器，范围限 `~/Documents`） | 有（原生选择框） |
| 文件树、Quick Open、内容搜索、读文件/图片 | server | 有 | 有 |
| git diff、branch、commit 列表、discard、worktree | server | 有 | 有 |
| 终端 | desktop | 无 | 有 |
| 浏览器预览、元素选取 | desktop | 无 | 有 |
| 打开编辑器/终端/Finder | desktop | 无 | 有 |
| 本地文件选择、系统文件拖拽、路径附件 | desktop | 无 | 有 |
| 窗口、系统菜单、应用级快捷键、更新、退出、server 生命周期 | desktop | 无 | 有 |
| webview 页面托管 | server | 有 | 有 |

浏览器端边界补充：

- 剪贴板图片粘贴、`@` 提及和文件树拖拽引用工作区文件在两端都可用；浏览器不能选择、从系统拖入本地文件，也不能把本地路径作为附件。
- 浏览器只在 desktop 运行时可用；desktop 退出后浏览器入口不可用，没有常驻服务。
- 浏览器只通过 loopback 访问，单账号，无登录、多用户隔离和远程访问。
- 主题/界面偏好不跨端同步。
- 旧 desktop `userData` 里的最近目录不会自动导入 server；首次需要重新选择一次，之后两端共享 server 最近目录。

## 4. 入口与运行方式

### 4.1 生命周期

维持现状：desktop 启动 server 子进程，做健康检查，异常退出时重启，退出时按现有流程收尾。浏览器只在 desktop 运行时可用；关掉 desktop，server 和浏览器入口一起停。这是本期接受的取舍。

server 继续只监听 `127.0.0.1`。不做 LAN 或公网监听。

### 4.2 地址

- server 优先使用 8787。端口被占用时退回临时端口，并把实际端口写入 ready 输出和 `~/.muse-work/server-url`。
- desktop 菜单增加「在浏览器打开」和「复制地址」。地址取当前 server 实际地址，不假定 8787。
- server 重启沿用第一次拿到的端口，保证已经打开的浏览器页仍可用。
- 浏览器书签只在 8787 可用时稳定；回退端口时用菜单里的地址。

### 4.3 页面与静态资源

- server 的 `/` 返回 webview 的 `index.html`；`/chat.js`、`/chat.css`、`/terminal.js`、`/terminal.css` 等静态资源由 server 提供。
- 非 API 的 GET 路径回退到 `index.html`；未知 API 继续返回 JSON 404。
- `index.html` 不缓存；JS/CSS 使用 ETag/304，文件名不变项不长期强缓存，避免升级后页面和 server 版本错位。
- 页面、API、WebSocket 同源，不新增 CORS。

### 4.4 URL 与 CSP

- `resolveMuseServerUrl`：页面是 `http(s)` 时直接用 `location.origin`。preload 注入的地址只作为没有 `location` 时的兜底。
- desktop 改为 `loadURL(http://127.0.0.1:<port>/)`，不再 `loadFile` 本地 webview。preload、`webviewTag` 和窗口设置保持不变。
- CSP 由 webview 构建生成的 `index.html` 声明：脚本只允许 self，样式允许 self 和内联，`connect-src` 允许 loopback 的 HTTP 和 WebSocket，图片允许 `data:` 和 `https:`。页面只由 server 的 loopback 入口提供，所以静态规则与按 origin 生成等价。
- 现有 `desktop/scripts/syncWebview.mjs` 中的本地 CSP 和本地页面生成删除，避免两份不同规则。

## 5. 能力开关与 web 降级

浏览器和 desktop 的差别只在宿主能力，不在业务能力。webview 增加一个统一的宿主能力判定，不在各组件里直接嗅探 preload 变量：

```ts
type HostCapabilities = {
  terminal: boolean;
  browserPreview: boolean;
  nativeDialogs: boolean;
  openInEditor: boolean;
  openInTerminal: boolean;
  revealInFinder: boolean;
  desktopUpdate: boolean;
  desktopLifecycle: boolean;
  filePanel: boolean;
  gitPanel: boolean;
};
```

值由 `window.museHostType === "desktop"` 等 preload 标记推导。终端、预览、原生对话框、系统集成、更新和生命周期等宿主专属项 browser 为 false、desktop 为 true；`filePanel` 和 `gitPanel` 在阶段 2/3 接通后对两端都为 true。不要用 `outer` 是否存在来判断宿主：web 也会传一个空操作的 `outer`。`openExternal` 两边都能用，不属于能力开关。

web 端：

- 隐藏终端面板和入口。
- 隐藏浏览器/预览面板和元素选取入口。
- 隐藏打开编辑器/终端/Finder、本地文件选择、原生目录按钮。
- 隐藏更新提示、退出和窗口相关操作。
- 工作目录按钮改成 server 目录选择器，见 7.1。

web 不显示这些入口，而不是显示后点击失败。desktop 的现有行为不变。

阶段 1 先不开放还在迁移中的文件、变更和工作目录入口；实现里用额外的 `filePanel`、`gitPanel` 能力位临时把它们在 web 端关掉。阶段 2 已接通工作目录和文件，阶段 3 已接通 git/worktree：两个能力位对两个宿主都打开，web 的工作目录选择由 server 目录选择器完成。

## 6. Server API

### 6.1 状态归属

- **当前工作目录**属于客户端。每个浏览器标签、每个 desktop 窗口各自持有；server 不设全局 current workdir。
- **上次使用的工作目录和最近目录**属于 server，存在 `~/.muse-work/workdirs.json`。过滤 transient workdir（`~/.muse-work`、worktree 目录等）的规则与现在一致。
- 每个文件、搜索、git、worktree 请求都显式带 `workdir`，不依赖 server 全局状态。
- 旧 desktop `userData/workdir-state.json` 不再作为数据源。desktop 首次启动时可以 best-effort 把其中的 workdir 和 recent 导入 server，只导一次；失败不影响功能。

### 6.2 端点

所有端点沿用现有 server 的错误格式 `{ error }`。文件、git 的返回结构沿用 desktop 现有类型，不重新定义字段名。

| 端点 | 请求 | 用途 |
|---|---|---|
| `GET /workdirs` | — | 返回 `{ workdir?, recentWorkdirs, homeDir }` |
| `POST /workdirs` | `{ workdir }` | 记为最近目录并设为上次工作目录 |
| `DELETE /workdirs?path=...` | — | 从最近目录移除 |
| `GET /fs/dirs?path=...` | — | 列 `~/Documents` 内的子目录，供 web 选择工作目录；越界路径回到根，响应带 `root` |
| `GET /fs/tree?workdir=&dir=&includeIgnored=` | — | 文件树直接子项 |
| `GET /fs/abs-list?path=...` | — | 列绝对目录子项，供面包屑 |
| `GET /fs/find?workdir=&q=&filesOnly=&respectGitignore=` | — | Quick Open / @ 文件候选 |
| `GET /fs/search?workdir=&q=&caseSensitive=&wholeWord=&regex=` | — | 内容搜索 |
| `POST /fs/open` | `{ workdir, path, startLine?, endLine? }` | 解析相对、`~`、绝对路径并读文件；结果区分 file / quick-open / not-found |
| `POST /fs/probe-links` | `{ workdir, paths }` | 返回可打开的路径列表 |
| `GET /git/workspace-diff?workdir=` | — | 工作区 diff |
| `GET /git/diff-sides?workdir=&path=&oldRev=&newRev=&oldPath=&snapshotPath=` | — | diff 两侧内容 |
| `GET /git/branch-diff?workdir=&baseBranch=` | — | 分支 diff |
| `GET /git/commits?workdir=` | — | 最近 commit |
| `GET /git/commit-diff?workdir=&rev=` | — | 单个 commit diff |
| `POST /git/revert` | `{ workdir, paths }` | 丢弃工作区改动 |
| `GET /git/branches?workdir=` | — | 本地和远程分支 |
| `POST /git/worktrees` | `{ workdir, baseBranch?, name? }` | 创建 worktree |
| `DELETE /git/worktrees` | `{ path, branch, repoRoot }` | 删除 worktree |

`/fs/open` 保留现在的兜底：路径不存在时按请求路径模糊查找；命中一个直接打开，命中多个返回 quick-open，没命中返回 not-found。前端收到的事件形状不变。

diff 面板里的 commit 仍走现有「发送 git commit」流程，不新增 server commit 端点。

### 6.3 实现位置

- `packages/desktop/src/main/fileSearch.ts`、`filePanel.ts`、`gitDiff.ts`、`gitBranches.ts` 整体移到 server，路由直接调用。
- server 增加 `ignore` 依赖（目前只有 desktop 的文件搜索用），desktop 把这些模块和 `ignore` 一起移除。
- worktree 合并成一份实现：以 server 已有的 `services/gitWorktree.ts` 为基础，补上 desktop 现有的名称校验、已有 worktree 复用（含 `.wave/worktrees` 旧路径）和删除逻辑。助手工具和 HTTP 路由共用它，desktop 的 `worktree.ts` 删除。
- 对应单测跟着模块移到 server；desktop 侧只保留仍属于 terminal、预览、系统集成和壳的测试。
- 这些路由不依赖 Electron，不读 preload 注入值；只依赖 fs、git 和 server 自己的 home。

路径解析规则不变：相对路径按 `workdir` 解析，`~/` 展开到 home，绝对路径原样使用。现有 workdir 相对遍历的防护保留。本期不新增白名单；原因是单用户、本机、server 与用户同一权限，而浏览器跨站访问已由第 8 节挡住。

### 6.4 hostBridge 映射

webview 现有的 `createHostBridge` 继续作为统一宿主接口。迁移的命令在 bridge 内调用 server API，回包仍发原来的事件名；这些命令不再镜像给 Electron，desktop main 里对应处理随后删除。desktop 和浏览器因此走同一份代码，只有原生能力才继续转发给 outer。

| webview 命令 | server API | 回包 |
|---|---|---|
| `requestFileSuggestions` | `GET /fs/find` | `fileSuggestionsResponse` / `fileSuggestionsError` |
| `desktopListDir` | `GET /fs/tree` / `GET /fs/abs-list` | `desktopListDirResult` |
| `desktopSearchContent` | `GET /fs/search` | `desktopSearchContentResult` |
| `probeFileLinks` | `POST /fs/probe-links` | `probeFileLinksResult` |
| `openFile`、`previewImage` | `POST /fs/open` | `desktopFileContent`、`openQuickOpen`、`showToast` |
| `desktopGetWorkspaceDiff` | `GET /git/workspace-diff` | `desktopWorkspaceDiff` |
| `desktopReadDiffSides` | `GET /git/diff-sides` | `desktopDiffFileSides` |
| `desktopGetBranchDiff` | `GET /git/branch-diff` | 现有 branch diff 回包 |
| `desktopListCommits` | `GET /git/commits` | `desktopCommits` |
| `desktopGetCommitDiff` | `GET /git/commit-diff` | 现有 commit diff 回包 |
| `desktopRevertWorkspaceDiff` | `POST /git/revert` | `desktopWorkspaceDiffReverted` |
| `desktopListGitBranches` | `GET /git/branches` | `desktopGitBranches` |
| `desktopCreateWorktree` | `POST /git/worktrees` | `desktopWorktreeCreated` |
| `desktopRemoveWorktree` | `DELETE /git/worktrees` | 无（失败走 toast） |
| `desktopSelectRecentWorkdir`、`desktopRemoveRecentWorkdir` | `/workdirs` | `desktopWorkdirState` |

仍转发给 desktop 的命令：

- 终端：`desktopTerminalCreate/Input/Resize/Kill/Clear`
- 预览：`previewSetViewport`、`previewClearViewport`、`previewClearCache`、`previewClearCookies` 等
- 系统集成：`desktopOpenInEditor/OpenInTerminal/RunInTerminal`、`revealInFinder`
- 原生选择：`desktopSelectWorkdir`、`desktopPickDirectory`、`desktopSelectFiles`
- 壳：更新、窗口关闭、退出、`desktopReady`、`desktopAgentBusy`
- 主题：`desktopSetTheme*`

bridge 启动时从 `GET /workdirs` 取最近目录和上次工作目录，发出一次 `desktopWorkdirState`。原生选择框选中目录后只返回路径，bridge 调 `POST /workdirs` 并更新状态；desktop main 不再自己持久化 workdir。

worktree 的两种入口保持：

- 发送前创建（聊天发送、打开规划）：bridge 调 `POST /git/worktrees`，再用返回的 `path/branch/name/baseBranch/repoRoot` 创建会话。
- 带 `requestId` 的创建（`OpenPlanningDialog`）：bridge 调同一端点后发 `desktopWorktreeCreated`，不再经过 Electron。

## 7. UI 改动

### 7.1 工作目录

- 初始值：server 的上次工作目录；没有时 desktop 用 `museWorkdir`，web 用 `homeDir`。
- 当前值仍是客户端状态。`suppressWorkdirPush`、新会话默认工作目录等逻辑保留。
- desktop 的原生目录框不变，结果写回 server 的最近目录。
- web 的「选择目录」打开一个 server 目录选择器：根目录为 `~/Documents`（不存在时退回 home），默认从根或范围内的当前目录开始，可进入父目录但不能越过根目录，选当前目录。数据来自 `GET /fs/dirs`（响应含 `root`，只列出范围内容，符号链接也不能逃出范围），选中后调 `POST /workdirs`。已有的最近目录和当前工作目录如果原本在范围外，仍可切换；限制只作用于 Web 的新目录浏览。

### 7.2 文件、搜索、diff、worktree

组件和事件协议不改，只在 hostBridge 里把对应命令切到 server API。迁移完成后，这些命令在 desktop 里也只有一条实现路径。

### 7.3 桌面专属入口

按第 5 节的能力开关隐藏。终端和浏览器预览的组件、事件、快捷键路径都不动；desktop 里的行为和现在一致。

主题不迁移：浏览器里 `themePreference.ts` 已有 localStorage 回退；desktop 继续由 preload 注入 `ui.json` 值并接收 `desktopSetTheme*`。web 和 desktop 的主题修改不互相同步。

desktop 页面的 origin 从 `file://` 变成 `http://127.0.0.1:<port>`，localStorage 里的界面辅助状态（消息高度、预览链接宽度、Issue 已读等）会重置一次。这些不进 server，不做迁移。

## 8. 安全

server 仍只监听 `127.0.0.1`；不做登录，但浏览器里的其他网站也能访问 localhost，因此需要挡住跨站请求：

- 所有修改类 HTTP 请求和 WebSocket 握手校验 `Origin`。`Origin` 存在且不是当前 `http://127.0.0.1:<port>` / `http://localhost:<port>` 时拒绝；`Host` 不是 loopback 时拒绝。
- 浏览器发起的请求一定带 `Origin`；不支持 Origin 的本地客户端（脚本、冒烟测试）允许缺省。不设置 `Access-Control-Allow-Origin: *`。
- 页面与 API、WS 同源，依靠同源策略保持简单，不引入 CORS 放行。
- CSP 由 webview 产物声明，仍只放行 loopback；不恢复本地 file 入口。
- 文件 API 沿用现有路径规则和 workdir 相对遍历防护，不增加新的上传入口。
- 终端不在 server，浏览器拿不到 PTY；server 暴露的能力仍以本机单用户权限为边界。

如果以后要从 LAN 或公网访问，需要另做用户认证和 workspace allowlist；不在本期。

## 9. 构建、打包与热更新

- webview 继续独立构建。server 在运行时把自己的 webview 资源目录当静态根；开发时指向 webview 构建输出，打包和热更新时随 server 一起携带。
- desktop 不再复制 webview 到自身，也不再生成 `index.html` 和本地 CSP。`syncWebview.mjs` 删除或只剩开发提示。
- `prepareServer.mjs` 把 webview 产物放进 server 部署树（例如 `muse-server/webview/`）。`packHot.mjs` 只打 server 树，因为 webview 已经包含在里面。
- 热更新从「替换 webview + 替换 server」变成「替换 server 目录 → 重启 server → 窗口重新加载页面」。`hotLayoutError` 改为检查 server 树内是否带 webview。页面和 API 来自同一个产物，版本不会错位。
- 壳的 `shellVersion` 和 dmg 发布流程不变。热更新覆盖的是 server/webview，不涉及桌面壳。
- 实现细节：webview 构建输出 `dist/index.html`（CSS 外链，避免 watch 时内联旧样式），`prepareServer` 把 webview 产物拷进 `muse-server/webview`；desktop 不再拷贝 webview，`hotLayoutError` 检查的是 `muse-server/webview/index.html`。
- `pnpm dev:server` 在 webview 构建后可直接用浏览器访问；`pnpm dev:desktop` 仍由 Electron 启动同一 server 并加载同一页面。README 的项目结构和启动说明同步更新。

## 10. 实施顺序

1. **server 托管页面与入口**
   server 提供静态页面和资源，webview 用 `location.origin`，desktop 改 `loadURL`；固定优先端口和菜单入口；加能力开关和 web 隐藏逻辑。完成后浏览器能打开会话、助手、事项、自动化等已有 server 功能。
2. **工作目录与文件**
   迁 workdir、文件树、Quick Open、内容搜索、读文件/图片、link probe；加 server 目录选择器；bridge 接管对应命令；移除 desktop 对应 IPC 和持久化。完成后浏览器能选目录、浏览和打开文件。
3. **git 与 worktree**
   迁 diff、分支、commit 列表、discard、worktree 创建/删除；合并 worktree 实现；bridge 接管；移走 desktop 模块和测试。完成后浏览器能查看和操作变更。
4. **收尾**
   删除已迁移的 desktop IPC，清理依赖、脚本和本地 webview；调整打包与热更新；补测试和文档。

每一步都可以单独发布：未迁移的命令仍走 desktop bridge，已迁移的命令在 desktop 和浏览器都走 server。

## 11. 测试与验收

**单元与路由**

- 从 desktop 移走的文件搜索、读文件、git、worktree 测试在 server 下通过。
- 新路由覆盖正常路径、非 git 目录、路径不存在、worktree 已存在、workdir 相对路径越界。
- bridge 测试覆盖迁移命令在 desktop（有 preload）和 web（无 preload）两种环境下都调 API、发出相同回包；迁移命令不再发往 Electron。

**安全**

- 跨源 `Origin` 的修改请求和 WS 握手被拒绝；loopback Host 外的请求被拒绝；无 Origin 的本地脚本仍可用。
- 页面、API、WS 同源；没有通配 CORS。

**界面与联调**

- desktop 启动后，浏览器打开该地址：会话、助手、事项、自动化、设置正常；工作目录可选，文件树、搜索、diff、branch、discard、worktree 正常。
- desktop 在同一 server 上终端、浏览器预览、打开编辑器/终端/Finder 正常。
- 浏览器里不出现终端、浏览器预览、系统集成和更新入口；没有点了没反应的按钮。
- 同时开 desktop 和多个浏览器标签时，当前工作目录互不覆盖；最近目录和上次工作目录一致。
- 关掉 desktop 后 server 和浏览器页不可用；重新启动后地址和会话恢复。
- 热更新替换 server 后页面与 API 版本一致。

**不在验收范围**

浏览器本地附件上传、web 预览/元素选取、终端迁移、server 常驻、远程访问。
