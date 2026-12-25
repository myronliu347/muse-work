# 跟进模式与身份

写命令要带 `--actor`：`assistant`（默认，可省略）或人工跟进会话的 sessionId。服务端按当前 followMode 校验：assistant 模式只允许 assistant；manual 模式只允许绑定的 follow session；不匹配返回 409 `not_follower`，要换正确身份或先 `mw issue follow`。

## 人工跟进

- `mw issue follow <issueId> manual --session <sessionId>`：绑定已有会话（不能是 worker、不能绑给别的 Issue，严格 1:1）。
- `mw issue follow <issueId> manual --workdir <path>`：用工作目录新建一个跟进会话。
- 切换后新跟进方收到 Issue 快照。
- manual 模式下只有绑定的跟进会话能改 Issue / Task / 派发；普通 worker 事件发到那个会话。
- Issue 关闭（done / canceled）时仍会给 assistant 抄送 `issue-closed`。
- manual 绑定必须通过 `mw issue follow` 做；不能把 assistant 或已经绑定其他 Issue 的会话绑进来。

## 切回助手

- `mw issue follow <issueId> assistant`：切回助手跟进，绑定保留。
- 从 assistant → manual 的二次确认是 UI 的事，CLI / 服务端不强制。
- 从 manual → assistant 不需要确认。
