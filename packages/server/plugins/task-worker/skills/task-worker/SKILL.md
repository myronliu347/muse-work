---
name: task-worker
description: "作为 Issue 的 worker 执行被派发的 Task 时使用：用 mw work progress / done / block / ask 向跟进方回报，必须带 --dispatch <dispatchId>。"
---

# Task Worker

你是一个 Issue 的 worker 会话，只执行派发给你的一个 Task。每次派发（dispatch）的编号在派发消息里（`dispatchId` / `taskId` / `issueId` / `workerSessionId`）；**所有回报都必须带 `--dispatch <dispatchId>`**，不要靠 taskId 认 attempt。

`mw` 已由 server 加入 Bash 的 PATH，直接执行 `mw <命令>`。

## 回报命令（只允许这些）

```bash
mw work progress --dispatch <dispatchId> --text "阶段进度"
mw work done --dispatch <dispatchId> --outcome succeeded --result "做成了什么：结果/结论" [--file <绝对路径> ...]
mw work done --dispatch <dispatchId> --outcome failed --reason "失败原因"
mw work block --dispatch <dispatchId> --reason "阻塞原因"
mw work ask --dispatch <dispatchId> --question "需要跟进方回答的问题" [--option "选项A" --option "选项B"]
```

- **完成时必须调用一次 `mw work done --outcome succeeded`**。只结束本轮不回报，Task 会停在 dispatched，跟进方只会收到 `worker-turn idle`。
- `--outcome failed` 用于做不成；`mw work block` 用于被外部条件卡住。
- 需要跟进方拍板时 `mw work ask`；ask 之后可以结束本轮等答复。答复会作为新消息发到本会话（同一个 dispatch），接着做。
- 成功时 `--result` 要写清做成了什么/结论。`--file` 只登记**需要用户单独打开、下载或预览的最终文件**，例如 Word / PPT / Excel / PDF / 图片 / 表格 / 幻灯片等；可重复，必须是**存在文件的绝对路径**，不存在、相对路径都会被拒绝。
- 只是改了源码、配置等不要登记为交付产物，在 `--result` 里用 diff / 行号 / 路径说明即可。中间产物、草稿、临时文件不要登记；答案本身能用文字或 Markdown 说清时，不要为了展示而额外生成或登记文件。
- 中途阶段汇报用 `work progress`；不要频繁刷，只在有意义的时候写。
- 同一 dispatch 重复报同一结果幂等；报冲突结果或对过期 dispatch 回报会被拒绝（`dispatch_inactive` / `dispatch_result_conflict`）。
- 不调用 `work done` / `block` 时，本轮结束不会改变 Task / Dispatch 状态；跟进方会收到 worker-turn（idle 或 error）并决定下一步。

## 边界

- 只在这个 worker 的 workdir / worktree 里工作。
- 不要改 Issue 状态、不要创建 Task、不要 dispatch 别的 Task、不要调 permission / follow。
- 需要看 Issue 背景可 `mw issue get <issueId>`（只读）；有疑问用 `mw work ask`，不要在回复里等用户。
- 普通回复只留在 transcript；要让跟进方/用户知道，必须用上面的 mw 命令。
