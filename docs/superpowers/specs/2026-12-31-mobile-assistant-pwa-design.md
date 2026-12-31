# 移动端助手 PWA — 设计说明

日期：2026-12-31
状态：M1–M4 已实现（2026-12-31）；本地端到端与 Tailscale HTTPS 验证通过，待 Android 真机验证
范围：手机端助手对话、事项进展、交付产物查看；远程访问走 Tailscale；先做 PWA，后续再用 Capacitor 做 App 壳。

## 1. 背景与结论

现有 Muse server 只监听 `127.0.0.1`，没有登录，desktop 和本机浏览器共用这一入口。手机无法直接访问；webview 也是按桌面布局做的，不能直接当手机界面用。

UU 远程的端口映射只支持 Windows / macOS 互为主控端和被控端，手机端不能做主控端，所以不能让手机直连 Muse server。UU 远程桌面仍然可以作为临时的“手机看电脑画面”方案，但不是移动端产品方案。

移动端采用：

- **PWA**：手机浏览器打开、添加到主屏幕；首版不上架。
- **Tailscale Serve**：手机和 Mac 组成私有网络，在电脑上终止 HTTPS，再把请求转发给 `127.0.0.1` 的 Muse server；不开 Funnel，不暴露公网。
- **Muse 自己的配对登录**：手机和 Tailscale 之外再加一层应用鉴权，并且只允许访问移动端需要的接口。
- **独立移动端入口**：新增 `/m/` 页面和 `/mobile/*` API，不把桌面 server 的全部能力开放给手机。

后续做 App 时，用 Capacitor 包住同一套 `/m/` 页面，复用全部前端和服务端，只补原生能力（推送、系统分享等）。

## 2. 目标与非目标

**目标**

- 手机扫码配对后，可以：
  - 和助手对话，看历史消息、处理状态、排队状态和最终回复。
  - 看事项列表、状态、进展时间线、Task 状态和结果；能回答 `needs_you` 问题。
  - 看事项的交付产物和 Task 文件：文本、代码、Markdown、图片能打开，其他类型可下载。
- 和桌面端共用同一份数据、同一个助手会话、同一套事项库，不做同步副本。
- 手机没有配对时不能访问任何业务数据；配对后也只能访问上述能力。
- 电脑睡眠/断网时手机显示离线，不缓存聊天内容或产物内容到本地。
- PWA 在 iOS Safari / Android Chrome 上可安装、可全屏、适配安全区。

**非目标（首版）**

- 不做账号体系、多用户、多租户。
- 不做会话列表、终端、浏览器、Git、文件树、技能市场、自动化管理、设置页。
- 不做事项的创建、完成、取消、重排 Task、dispatch；首版只读事项，唯一写操作是回答 `needs_you`。
- 不做语音输入、推送通知、离线发送消息、后台常驻执行。
- 不做原生 App 打包和 App Store / 应用商店上架。
- 不把 server 改成公网服务或常驻服务；电脑和 Muse 仍需运行。

## 3. 形态与链路

```
手机浏览器 / 主屏幕 PWA
        │ HTTPS + WebSocket
        ▼
Tailscale 隧道（手机 ↔ Mac 点对点；失败时才走 DERP 中继）
        ▼
Mac 上的 Tailscale Serve
        │ 只转发到本机回环地址
        ▼
Muse server 127.0.0.1:<port>
        ├─ /m/*          移动端 PWA 静态资源
        ├─ /mobile/*     只给手机的 API（鉴权）
        ├─ /mobile-admin 只在电脑本机打开的配对管理页
        ├─ /ws?scope=mobile 只推送助手/事项事件
        └─ 原有桌面接口  仍只允许本机回环访问
```

应用请求不经过 Tailscale 的云端业务服务器；Tailscale 协调服务只处理登录、设备发现、密钥和 ACL。只有两端无法直连时才走 DERP，DERP 只能转发加密后的 WireGuard 数据包。

### 3.1 页面

| 页面 | 内容 |
|---|---|
| 配对 | 输入配对码或扫二维码；成功后设置 cookie，进入助手页 |
| 助手 | 历史消息、发送框、处理中/排队中状态、事件卡片；点事项卡片跳到事项详情 |
| 事项 | 列表和筛选：进行中、待你处理、已完成；显示状态、标题、更新时间 |
| 事项详情 | 标题/状态/描述；`needs_you` 问题和回答；Task 列表；进展时间线；交付产物 |
| 产物查看 | 文件名、路径、类型；文本/代码/Markdown/图片预览；下载 |
| 我的 | 设备名、连接状态、退出登录、主题切换 |

底部只放两个主 tab：**助手 / 事项**。产物查看从事项详情进入，不再单独占 tab。

### 3.2 首版数据流

- 助手页首次进入拉 `/mobile/assistant/messages`（每页 50 条），向上滚动按 `before` 拉更早的消息。
- 发消息 `POST /mobile/assistant/messages`。服务端写入助手可见记录并排入助手队列，手机拿返回的 line 去重显示。处理状态、队列变化、助手新消息通过 WebSocket 推送，不轮询。
- 助手消息里的事件卡片（开单、关单、事项回合、自动化结束）显示为可点击的卡片，点开跳事项详情。
- 事项页进入拉列表；点进详情拉详情（详情里包含最近 30 条进展、Task、产物引用）。收到 `issue:changed` 后重新拉详情并更新，不依赖事件中的增量数据。
- 回答 `needs_you` 成功后服务端状态变化，手机重新拉详情。
- 目标文件只在点开时才请求内容，不在列表或详情里预加载。

## 4. 安全模型

移动端的安全边界分五层：

### 4.1 Tailscale 层

- Mac 和手机在同一个 tailnet；手机通过 `https://<mac 的 tailnet 域名>` 访问。
- 使用 `tailscale serve`，**不开 `tailscale funnel`**；Serve 只在 tailnet 内监听，不映射公网端口。
- 通过 ACL 把 `tag:muse-mobile` 指向允许的入口；实际部署时只允许手机用户的身份访问 Mac 的 8787/Tailscale Serve 入口，不把整个 tailnet 的访问范围扩大到其他设备。
- 电脑上的 Muse 继续只监听 `127.0.0.1`，不改成 `0.0.0.0`。

### 4.2 Muse 配对登录

- 在电脑本机 `/mobile-admin` 点“配对手机”，生成一次性配对码（8 位、5 分钟有效，服务端只存哈希）；首版先在手机输入配对码，二维码作为后续补强（内容就是带配对码的 PWA 地址）。
- 手机 `POST /mobile/pair/claim` 提交配对码 + 设备名。成功后服务端生成 32 字节随机 token，**只把 SHA-256 哈希写进数据库**；明文 token 放到 `Set-Cookie`。
- Cookie：`muse_mobile_session`、`HttpOnly`、`Secure`、`SameSite=Lax`、`Path=/`；有效期 30 天。退出登录或电脑端撤销后立即失效。
- 配对码一次性使用；配对接口按 IP 和全局限速；错误响应不区分“码不存在”和“码已过期”。
- 手机端退出登录只撤销自己的 token；电脑端可以查看已配对设备并逐个撤销。
- 该 cookie 只用于 `/mobile/*` 和移动 WebSocket。手机 token 不能调用桌面接口。

### 4.3 路由范围

新增 `MUSE_MOBILE_ENABLED` 开关（默认关闭，避免升级后自动暴露远程入口）。启用后，外部 Host（Tailscale 域名）只允许：

| 路径 | 访问条件 |
|---|---|
| `/m`、`/m/*` | 公开（只有静态资源和配对界面，没有业务数据） |
| `/mobile/pair/claim` | 公开，仅接受 POST，限速 |
| `/mobile/*` 其他接口 | 需要有效手机 cookie |
| `/ws?scope=mobile` | 需要有效手机 cookie，且只推送移动端事件 |
| `/mobile-admin` | 只允许本机回环 Host/Origin，手机和 tailnet 都不可访问 |
| 原有 `/assistant/*`、`/issues/*`、`/sessions/*`、`/fs/*`、`/git/*` 等 | 继续只允许本机回环访问，外部 Host 一律 403/404 |

这比“手机能登录整个 server”重要：即使手机 token 泄露，能调用的也只是 `/mobile/*` 这一组接口。

### 4.4 WebSocket 范围

移动端连接 `/ws?scope=mobile`。服务端按连接类型过滤事件；移动端只收：

- `assistant:chat`、`assistant:cleared`、`assistant:status`、`assistant:queue`
- `issue:changed`

不下发 `message:delta`、`tool:update`、`permission:request`、原始 session transcript 等事件。不能只靠前端不订阅，过滤必须在服务端发送前完成。

### 4.5 产物文件范围

手机不能调用现有 `/fs/image`、`/fs/open` 这类接受任意路径的接口；它们对移动端不开放。移动端用独立的产物接口：

1. 服务端从当前事项的 `deliverables` 和 `tasks[].files` 生成一份白名单，产物 ID 由服务端计算，客户端不传文件路径。
2. `GET /mobile/artifacts/:id/content` 只解析白名单里的条目；相对路径在对应 worker 的 workdir 内解析并拒绝 `..` 逃逸；绝对路径只有确实登记为产物时才允许。
3. 只读普通文件，不列目录，不跟随客户端给的任意路径；符号链接只解析到被登记的那一个文件。
4. 单文件大小限制；文本/图片预览最多 2 MiB（沿用现有面板读取上限），下载最多 25 MiB；超过限制只给下载提示，不塞进聊天/预览。
5. 内容安全：HTML/SVG 不作为可执行页面内联渲染；Markdown 先经过 DOMPurify；代码只以文本显示。图片配 `nosniff` 和私有缓存头。下载用 `Content-Disposition: attachment`。

### 4.6 其他

- 所有移动端 API 和 WebSocket 都校验 `Host` 和 `Origin` 必须与配置的 Tailscale 公网地址一致；不启用 CORS。
- `Cache-Control: no-store` 用于所有 `/mobile/*` 响应；PWA 的 Service Worker 只缓存应用壳，绝不缓存聊天、事项、产物或配对响应。
- 服务端日志不记录配对码、token、消息正文和文件内容。
- 关闭开关或停掉 Tailscale Serve，手机入口立即失效；两者都可以作为紧急回退。

## 5. 服务端设计

### 5.1 配置与存储

- 新增 `~/.muse-work/mobile.json`：`enabled`、`publicOrigin`（例如 `https://muse.tailxxxx.ts.net`）。
- 环境变量 `MUSE_PUBLIC_ORIGIN` 可以覆盖文件值；只有配置了合法 https origin 且开关打开，移动端入口才生效。
- 新增 `~/.muse-work/db/mobile-auth.sqlite`（沿用 `node:sqlite`）：
  - `mobile_devices`：id、name、token_hash、created_at、last_seen_at、expires_at、revoked_at。
  - `mobile_pair_codes`：code_hash、created_at、expires_at、used_at。
- 启动时清理过期配对码；token 过期或在电脑端撤销后，鉴权中间件拒绝请求。
- 保留 `/mobile-admin` 本机页面：配置状态、一次性配对码、设备列表、撤销按钮、安装 Tailscale Serve 的提示。手机远程打开该路径拿不到页面。

### 5.2 移动端 BFF

新增 `mobileRoutes`（挂载在 `/mobile`），复用现有 service 而不是重写状态机：

| 方法与路径 | 作用 |
|---|---|
| `POST /mobile/pair/claim` | 配对，设置 cookie |
| `GET /mobile/me` | 当前设备信息 |
| `POST /mobile/logout` | 撤销当前设备 token |
| `GET /mobile-admin/api/status` | 仅本机；移动端开关、公网地址、已配对设备 |
| `POST /mobile-admin/api/pair-code` | 仅本机；生成配对码和 PWA 配对 URL |
| `POST /mobile-admin/api/devices/:id/revoke` | 仅本机；撤销一台设备 |
| `GET /mobile/assistant/session` | 助手 working/compacting 状态 |
| `GET /mobile/assistant/messages?before=&limit=` | 助手可见消息分页 |
| `POST /mobile/assistant/messages` | 发送文本消息；首版不做图片附件 |
| `GET /mobile/assistant/queue` | 排队摘要 |
| `GET /mobile/issues` | 全部事项列表（裁剪字段，只给标题、状态、类型、更新时间、问题摘要、Task 计数）；手机端按状态筛选 |
| `GET /mobile/issues/:id` | 事项详情（问题、Task 摘要、进展、产物白名单引用；不下发 worker workdir、session id、spec 全文） |
| `GET /mobile/issues/:id/progress?before=&limit=` | 更早的进展 |
| `POST /mobile/issues/:id/answer` | 以用户身份回答 `needs_you` |
| `GET /mobile/artifacts/:id` | 产物元信息 |
| `GET /mobile/artifacts/:id/content` | 产物内容或下载 |

桌面端现有 `/assistant/*`、`/issues/*` 路由不变；手机走 `/mobile/*` 的裁剪版，避免把桌面权限和字段整包暴露。

### 5.3 助手和历史

手机读取的是 `assistantLog` 的可见记录（用户消息、助手最终消息、事件卡片），与桌面助手页同源。助手回答是工具写入的最终消息，不是 token 级流；首版显示“助手正在处理/排队”并实时追加完成的回答，与当前桌面助手主页行为一致。会话原始 transcript 的逐 token 视图属于后续“会话记录”能力，不放进首版。

### 5.4 事项与产物

- 列表按默认排序（与桌面一致），手机只做状态筛选。
- 详情里的产物合并两类来源：
  - 事项级 `deliverables`（带 note）
  - 已完成 Task 的 `files`
- 每条产物生成稳定的服务端引用：`{ id, name, source, taskId?, note?, kind, size? }`；`kind` 为 text / markdown / image / pdf / binary / missing / too-large。文件缺失时不报错阻塞详情，只显示“文件不存在”。
- 产物详情里的 Task 结果、进展 summary/detail 会经过 Markdown 安全渲染；不能直接把 HTML 插入 DOM。

### 5.5 Tailscale 接入

首版不做 server 自己管理 Tailscale 生命周期，提供一次性的本机设置脚本：

1. 检查 `tailscale` 命令和登录状态；未安装时给出官方下载地址。
2. 读取 `~/.muse-work/server-url` 的实际端口（server 端口被占用时可能是临时端口），执行等价的 `tailscale serve --bg <本机 URL>`，把 tailnet HTTPS 入口指到本机 Muse。
3. 从 `tailscale status --json` 取 DNSName，写入 `mobile.json` 的 `publicOrigin`。
4. 打印最终手机地址；失败时保留已写入的配置并给出可执行的诊断命令。

用户换电脑或端口变化后重跑脚本即可。Tailscale Serve 的规则和 Tailscale 客户端本身由用户控制，Muse 不在 server 内硬编码或自动改写它们。

## 6. 移动端实现

### 6.1 工程位置

在 `@muse-work/webview` 增加独立移动入口：

- `src/mobile/`：移动端页面、路由、移动端精简 API 客户端、移动端样式。
- 产物：`dist/m/index.html`、`dist/m/mobile.js`、`dist/m/mobile.css`、`dist/m/manifest.webmanifest`、`dist/m/sw.js`、图标。
- 现有 server 静态托管已经可以服务 `dist/` 下任意子路径；新增 `/m/*` 到 `index.html` 的 SPA fallback（只对 HTML 导航，不对缺失的静态资源）。
- 不复用桌面大 bundle 的布局和 hostBridge；可复用少量类型、主题 token 和 markdown 渲染工具。移动端只加载 React、轻量样式和必要的 markdown/图片预览能力，避免把 Shiki、Mermaid、xterm、ResizablePanels 带进首屏。

选择放在现有 webview 包而不是新包，是为了少一套构建和部署；后续 Capacitor 打包只依赖 `/m/` 的静态产物，不依赖桌面代码。

### 6.2 PWA

- manifest：名称 `Muse 助手`，`display: standalone`，`start_url: /m/`，`scope: /m/`，主题色跟随 Muse，192/512 图标和 maskable 图标。
- `sw.js`：缓存应用壳（HTML、JS、CSS、字体、图标）；版本号绑定构建产物。对导航请求网络优先、离线回退壳页面；对 `/mobile/*`、`/ws` 一律不缓存。发现新版本时提示刷新，不静默替换。
- iOS：`apple-touch-icon`、`apple-mobile-web-app-capable`、`viewport-fit=cover`、安全区 inset、`100dvh`；Android：安装提示、返回键处理。
- Android 首版重点：
  - 用 Chrome 安装为 WebAPK（从主屏幕启动为独立窗口）；微信、QQ 等内置浏览器不作为安装入口。
  - 系统返回键走应用内历史：先关闭弹层，再返回上一页，最后才退出 PWA。
  - 软键盘弹出时输入框保持可见；用 `visualViewport` / 布局 resize 处理，不依赖固定高度的 `100vh`。
  - 覆盖 360–412 CSS px 的常见宽度、挖孔屏和底部手势条安全区；触控目标至少 44px，不依赖 hover。
  - `theme-color` 随深浅色同步；下载交给 Android 系统（可在通知栏/下载应用里打开）。
  - Tailscale 作为 Android VPN 运行；提醒用户关闭对 Tailscale 的电池优化，避免后台被清理后断线。
- 离线只保留应用壳和明确的“电脑未连接”提示；不显示旧聊天内容，不允许离线发送。

### 6.3 交互

- 消息发送后先乐观显示，收到服务端 line 后按 id 去重；发送失败在气泡上显示重试。
- WebSocket 断开自动重连；页面从后台回到前台、网络从离线恢复时立即重新拉助手状态和当前事项详情，避免手机休眠期间漏事件。
- 聊天内容区滚动到底部；向上翻历史按 before 加载更早消息，不跳回顶部。
- 提问卡片显示选项和自由输入；回答期间禁用重复提交。
- 产物预览大图可双指缩放（浏览器原生缩放即可），文本可横向滚动、复制；下载走系统下载。
- 所有可点击区域至少 44px；输入框键盘弹出时保持发送按钮可见；适配刘海和底部手势条。
- 默认跟随系统深浅色，提供手动切换；主题偏好只存手机本机。

## 7. 交付阶段

| 阶段 | 内容 | 验收 |
|---|---|---|
| M1 安全底座 | Tailscale 设置脚本；server 配置/开关；配对码、cookie、撤销；外部 Host/Origin 限制；`/mobile-admin`；PWA 壳和安装 | 手机在 tailnet 内打开 PWA，扫码配对；未配对只能看到配对页；外部 Host 访问桌面接口被拒；电脑本机能力不受影响 |
| M2 助手对话 | 历史分页、发送、处理中/排队、WebSocket、事件卡片、断线重连 | 手机发消息，电脑助手收到；助手回复和事项事件实时出现在手机；杀进程重开仍在 |
| M3 事项进展 | 列表筛选、详情、Task/进展、`needs_you` 回答、实时刷新 | 桌面改状态/进展后手机自动更新；手机回答后桌面事项收到回答 |
| M4 产物与打磨 | 产物白名单、文本/Markdown/图片预览、下载、安全限制、离线/安全区/更新提示 | 能从事项详情打开文本和图片；越权路径、HTML/SVG 执行、超大文件都被拦住；iOS/Android 实测通过 |

每个阶段都能单独交付使用。M1 完成后就可以先配对，M2 出来后日常用手机聊天。

后续 App 阶段：

- 用 Capacitor 包 `/m/` 产物，同一个 server 和同一套 cookie/配对逻辑。
- 扩展原生能力：推送通知、系统分享/相机、Keychain、生物识别解锁。
- 共享 WebView 或原生壳的安全边界，不再新增第二套业务 API。

## 8. 测试与验收

**自动化**

- 鉴权：配对码过期/重复使用/错误、cookie 过期、撤销设备、限速、篡改 token。
- 边界：外部 Host 访问 `/sessions`、`/fs/*` 等全部拒绝；`/mobile-admin` 只能本机访问；WS 移动连接收不到 tool/permission/session 事件。
- 产物：路径穿越、绝对路径伪造、符号链接、目录、缺失文件、超大文件、HTML/SVG、Markdown XSS。
- 移动端组件：消息分页/乐观更新/去重、needs_you 选项与自由输入、图片和文本预览、断线重连。
- 回归：桌面/浏览器现有测试、type-check、build 全部通过。

**真机手测**

- iOS Safari、添加到主屏幕后的独立窗口；Android Chrome 安装；锁屏/切后台后恢复。
- Wi-Fi 与蜂窝网络切换；Tailscale 断线重连；电脑睡眠后的离线提示和恢复。
- 手机未安装 Tailscale、配对码过期、电脑端撤销设备后的表现。

## 9. 风险与取舍

- **Tailscale 在目标网络下可用性**：登录、协调服务和 DERP 可能受网络环境影响；需要手机和 Mac 实测。不可用时保留 Cloudflare Tunnel + Access 等替代通道，但应用鉴权和 `/mobile/*` 边界不变。
- **电脑必须在线**：手机只是远程客户端，Muse 和电脑必须运行；首版不改变 server 生命周期，也不做常驻服务。
- **iOS PWA 限制**：无后台执行，推送能力有限；首版不承诺推送。安装到主屏幕后的 cookie 持久性和更新行为需要真机验证，必要时用重新配对兜底。
- **安全换便利**：手机端故意只开放窄接口；事项的创建/关闭/重排等管理动作不进入首版，避免手机丢失时扩大影响面。
- **不依赖 UU**：UU 只保留为“手机远控电脑桌面”的临时手段，不作为移动端直连方案。

## 10. 已确认与后续

- 首版重点测试 Android（Chrome）；iOS 适配保留在样式和 manifest 层，不作为首版验收重点。
- 首版助手只做文本；图片附件作为后续增量。
- 推送通知 PWA 首版不做；Android 的 Web Push 可作为后续增量，原生 App 阶段再做完整通知。
