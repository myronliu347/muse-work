# Muse Work

以 Personal Agent 为核心的 AI 工作台。助手同时推进多件事，并主动跟踪每件事的进展，把下一步接上。你不用再在多个会话之间来回切换。

![助手主页](docs/public/screenshots/desktop-muse-bot.webp)

![助手推进事项：左侧对话、右侧事项](docs/public/screenshots/desktop-assistant-issues.webp)

## 助手

助手是这台工作台的核心。你告诉它要办的事，它负责推进，而不是停在一轮对话里。

- **多事项推进** — 每件事单独一条线。几件事可以同时进行；同一件事的后续步骤接着原来那条做，只有确实要并行时才另开一条。
- **主动跟踪** — 一轮做完，助手自己看做到哪了：该汇报就说出结论，还要往下做就接上下一步。卡住或跑偏时它会盯着，不用你反复去问进度。
- **你来拍板** — 范围分叉、要审核的决定交给你。做法、命名、落点这类它自己定，只把结果告诉你。需要批准的操作会先问你。
- **到点就做** — 每天、定时或事项状态变化时要跑的事登记成自动化。到点或状态变了，助手自己去查、去提醒，不用你守着。
- **每日收工** — 到点让助手自己写一份交接，只换掉内部上下文，聊天记录保留、界面上无感；写不出来就不换。默认开启，可关，也可以随时手动收工。
- **记忆整理** — 每晚把会话里的经验整理成记忆、规则和技能草稿；自动整理只采纳安全草稿，手动整理确认后才替换，替换前可回滚。

## 工作台

- **打开即助手** — 左侧入口是助手、会话、自动化、技能、设置。打开应用先到助手。右上角是待处理和正在推进的事项；事项会话以标签开在旁边，不进会话列表。
- **右侧面板** — 详情、文件、终端、浏览器、变更，可整栏收起。详情和变更跟着当前事项（面板内可切换事项）；文件 tab 是助手级的，文件树按当前打开文件所在的事项目录 / 最近目录显示，不在已知目录时不显示树；浏览器、终端可多开。
  - **变更**：查看工作区 diff，可直接 commit 或丢弃（支持单文件/全部）。
  - **浏览器**：打开本地页面、HTML 文件或远程 URL。
  - **文件搜索**：文件 tab 可在文件树与内容搜索之间切换，路径栏点开就是当前目录树。
  - **快速打开**：`⌘`/`Ctrl` + `P` 默认搜当前事项目录，可在「范围」里切换到其他工作目录。
- **会话** — 点开「会话」才出现列表：新对话、置顶、任务、工作空间。可重命名、置顶、删除。新对话页直接显示欢迎语和输入框，不再放快捷提示卡片。
- **分屏** — 把另一个会话开到旁边的第二块面板：`⌘`/`Ctrl` + 点击「新对话」，或把侧栏里的会话拖进对话区；支持左右并排或上下两行。
- **工作目录 + Git** — 选择/切换工作目录，展示当前 Git 分支，支持 worktree 创建与切换。
- **事项** — 一条给人看的事：标题 + 描述 + 分类 + 状态。真正执行的是它下面的 Task：带 spec、依赖和状态，可派给 worker 会话执行。可以助手跟进，也可以绑定人工跟进会话，随时切换。右侧详情能看到 Task、结果/原因和活跃 worker。
- **技能** — 查看已安装技能，从技能市场安装。装上之后助手和会话都能用。
- **文件交互** — `@` 提及文件（级联目录浏览）、拖拽/粘贴/本地文件选择、Quick Open 快速搜索、代码/图片预览。本地文件选择与系统文件拖拽仅桌面端，详见「Web 端」。
- **消息体验** — 流式输出、消息队列（可编辑/删除排队消息）、rewind 回退、会话压缩提示。压缩后打开会话先看到摘要之后的对话；往上翻再加载更早的记录，界面上没有单独的加载按钮。

## 快速开始

要求：Node.js >= 24，pnpm 10。

```bash
pnpm install

# 首次运行前配置 Provider（可跳过，使用内置默认）
mkdir -p ~/.muse-work
cp packages/provider/providers.json.example ~/.muse-work/providers.json

# 启动桌面应用（自动拉起本地 server）
pnpm dev:desktop
```

桌面应用运行期间，界面也由 server 托管。直接访问 `http://127.0.0.1:8787` 即可在浏览器使用会话、助手、事项、自动化、技能、设置，以及工作目录、文件面板、变更（git/worktree）；端口被占用时用桌面菜单的「在浏览器打开」或「复制地址」取实际地址。浏览器端的完整能力边界见下文「Web 端」。

## Web 端

浏览器和桌面共用同一个 server、同一份会话和项目数据，但不提供依赖 Electron 或本机环境的宿主能力。

可用：

- 会话、助手、事项、自动化、技能、设置、Provider
- 工作目录和最近目录（用 server 目录选择器，不使用系统原生选择框；选择器从 `~/Documents` 开始，只允许浏览和选择该目录内的目录，已有的最近目录仍可切换）
- 文件树、Quick Open、内容搜索、读文件/图片
- 变更：git diff、分支、commit 列表、discard、worktree

不提供：

| 能力 | 浏览器端说明 |
|---|---|
| 交互式终端 | 没有终端面板和 PTY；助手在 server 上执行命令的工具不受影响 |
| 浏览器预览、元素选取 | 没有内置预览面板、元素选取、HTML 文件预览和端口转发；`http(s)` 链接在新标签页打开 |
| 打开编辑器/系统终端/Finder | 入口隐藏，由桌面端提供 |
| 本地文件附件 | 没有「添加文件」入口，不能选择或从系统拖入本地文件；剪贴板图片粘贴仍可用，`@` 引用和文件树拖拽工作区文件仍可用 |
| 应用更新、窗口、菜单、退出/重启 | 由桌面壳提供；Web 设置页没有检查更新入口 |
| server 生命周期 | Web 不能启停 server；桌面应用退出后浏览器入口随之不可用，不是常驻服务 |
| 主题/界面偏好 | 浏览器和桌面各自保存，不同步 |

运行范围：只监听 `127.0.0.1`，单账号，无登录、多用户隔离和远程访问。Web 端不能通过目录选择器新建 `~/Documents` 之外的工作目录；桌面端原生选择框不受此限制。`~/Documents` 不存在时，Web 目录选择器退回主目录。

迁移说明：旧桌面端 `userData` 里的最近目录不会自动导入 server；需要重新选择一次工作目录，之后桌面和浏览器共用 server 保存的最近目录。

## 移动端（PWA）

手机上的助手客户端，首版面向 Android Chrome。它只开放助手对话、事项进展、`needs_you` 回答和交付产物只读查看；不开放桌面端的会话、终端、文件面板和设置能力。

手机通过 Tailscale 私有网络访问电脑，server 继续只监听 `127.0.0.1`，不暴露公网：

1. Mac 和 Android 手机安装 Tailscale，登录同一个账号；手机允许 VPN、关闭 Tailscale 的电池优化。Mac 的 tailnet 需要启用 Serve（个人 tailnet 默认未开启）。
2. 启动 Muse 后，在仓库根目录运行：

   ```bash
   pnpm mobile:setup
   ```

   脚本会运行 `tailscale serve --bg http://127.0.0.1:<实际端口>` 并把 Tailscale 地址写进 `~/.muse-work/mobile.json`。如果 tailnet 未启用 Serve，脚本会打印启用地址。
3. 重启 Muse，让 server 读取 `mobile.json`。
4. 电脑浏览器打开 `http://127.0.0.1:<port>/mobile-admin`，生成 8 位一次性配对码。
5. 手机 Chrome 打开 `https://<你的 tailnet 域名>/m/`，输入配对码。配对成功后可用 Chrome 菜单安装到主屏幕。

`/mobile-admin` 和配对码只在电脑本机可见；手机通过 Tailscale 地址打开的页面没有登录、文件面板等桌面入口。撤销手机访问时，可在 `/mobile-admin` 的设备列表点「撤销」，或在手机上退出登录。

## 配置

Provider 配置位于 `~/.muse-work/providers.json`（默认端口 `8787`）：

- **DeepSeek**：到 [DeepSeek 开放平台](https://platform.deepseek.com/api_keys) 注册并创建 API Key。密钥写在环境变量 `DEEPSEEK_API_KEY`，或由设置页弹窗写入 `~/.muse-work/env`。未配置时发消息会提示填写。
- **OpenAI 兼容**：编辑 `baseURL` / `apiKeyEnv`，通过环境变量注入 API Key（默认 `MUSE_OPENAI_API_KEY`）。
- **Agent 运行时**：用户级 `~/.muse-work/settings.json`；环境变量用 `MUSE_*`（仍可读遗留 `WAVE_*`），详见 [`packages/agent/README.md`](packages/agent/README.md)。

## 事项怎么推进

一个 Issue 是给人看的一件事（标题 + markdown 描述 + 分类）；真正执行的是它下面的 Task。Task 带 `spec`（给 worker 的任务说明：目标、范围、产物、验收标准、相关文件）、`deps` 和状态；依赖满足后变成 `ready`，由助手或人工跟进会话 dispatch 给一个 worker 会话执行。默认复用同一个 worker 串行处理多个 Task，只有没有空闲 worker 或显式要求新建时才新建，需要并行再开多个 worker。详情页可以直接打开该 worker 的会话、工作区文件、变更和终端。交付产物只登记需要单独打开、下载或预览的最终文件（Office 文档、PDF、图片、表格、幻灯片等）；源码/配置改动、中间产物、草稿和临时文件不登记。人工跟进会话只负责协调派发，不会自动关单：只有用户明确确认后才会关闭 Issue。

Issue 默认由助手跟进；切到人工跟进时，Issue 绑定一个会话，可以打开该会话聊方案、拆 Task、dispatch。两种模式随时切换，不换 Issue/Task，也不丢绑定。人也可以在 Issue 详情完成、取消、重开、回答 `needs_you` 的问题。

Issue 状态：`pending`（已记下，没有 worker 在推进）、`working`（有 worker 在推进）、`waiting`（等外部条件，带原因）、`needs_you`（等用户回答，带问题和推荐选项）、`done`（需要结论）、`canceled`（需要原因）。Task 状态：`pending` / `ready` / `dispatched` / `failed` / `complete` / `blocked`。完成或取消的 Issue 可以重开。

Issue/Task 存 SQLite（`~/.muse-work/db/issues.sqlite`）；旧 `issues.json` / `issues-closed/` 只归档，不再读取。旧的 single/split 工作模式、清单、规划/执行会话不再使用。

## 使用

| 操作 | 快捷键（macOS / 其他） |
|---|---|
| 打开/聚焦终端 | `⌘`/`Ctrl` + `` ` `` |
| 新建终端 | `⇧⌘`/`Ctrl+Shift` + `J` |
| 打开文件面板（新建） | `⌘`/`Ctrl` + `G` |
| 打开浏览器 | `⌘`/`Ctrl` + `Shift` + `P` |
| 打开变更 | `⌘`/`Ctrl` + `Shift` + `D` |
| 显示或收起右侧面板 | `⌘`/`Ctrl` + `J` |
| 快速打开文件 | `⌘`/`Ctrl` + `P` |

终端和浏览器相关快捷键只在桌面端生效。

## 项目结构

| 包 | 职责 |
|---|---|
| `@muse-work/desktop` | Electron 壳：拉起本地 server、加载 server 托管的 webview，提供终端/浏览器预览/本地系统集成（`productName`: Muse） |
| `@muse-work/webview` | 对话 UI、model 选择、登录入口、各类面板 |
| `@muse-work/server` | Agent 宿主：会话 / 消息流 / 权限，HTTP + WebSocket API；同时托管 webview |
| `@muse-work/agent` | Agent 运行时（从 `wave-agent-sdk` fork，本仓维护） |
| `@muse-work/provider` | Provider 接口与 `providers.json` 配置 |

## 开发

```bash
# 构建 / 测试 / 类型检查（全 workspace）
pnpm build
pnpm test
pnpm type-check

# 仅 server（开发模式，可指定端口；构建好 webview 后可直接在浏览器访问）
pnpm dev:server            # 等价：pnpm -F @muse-work/server dev -- --port 8787

# 桌面端（构建 server + webview，编译 desktop，启动 Electron）
pnpm dev:desktop

# 打包 macOS 安装包
pnpm dist:mac

# 发布：选择 patch / minor / major，更新各包版本并推送 tag。dmg 版本跟着发布号走
pnpm release
pnpm release --dry-run
```

`pnpm release` 在 main 上完成一次发布。它先让你选 patch、minor 或 major，再把这个版本写进每个 workspace 包并提交，然后推送对应的 tag。dmg 的文件名和关于面板用的是这个发布号。壳版本写在 `packages/desktop/package.json` 的 `shellVersion`。发布前跟上一个 tag 比较 `packages/desktop/src` 和 `packages/desktop/package.json`，有改动就把壳版本升到这次的发布号，已安装的旧壳会下载 dmg；没有改动就沿用原来的壳版本，走热更新。GitHub Actions 打出 dmg，挂到这个 tag 的 Release。已安装的应用启动后会检查一次，之后每 30 分钟再查。设置页右上角有「检查更新」。启动后每 30 分钟查到新版本时，侧栏底部、设置图标上方会出现「更新」，点开后才提示：界面和服务可以重启生效，换了桌面程序则下载 dmg。安装包会下到「下载」，打开后把 Muse 拖进「应用程序」（/Applications）覆盖安装。仓库需要是公开的，应用才能匿名读到 Release。

### 测试

```bash
# 全 workspace 单元/组件测试
pnpm test

# API 冒烟（/health、/providers、/auth/status、/sessions）
./scripts/smoke-mvp.sh
```

## 相关文档

- 截图与说明：`docs/public/screenshots/`
- Server 托管 Web 与宿主能力迁移：[`docs/superpowers/specs/2026-12-15-server-hosted-web-design.md`](docs/superpowers/specs/2026-12-15-server-hosted-web-design.md)
