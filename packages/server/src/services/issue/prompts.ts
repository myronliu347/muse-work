import type { Issue, IssueTask, TaskDispatch } from "./types.js";

/**
 * Generic worker contract, appended to a worker session's system prompt.
 * The per-dispatch preamble (ids + task spec) is sent as the first message.
 */
export function buildWorkerSystemExtra(): string {
  return [
    "你是 Issue 的 worker 会话，只负责执行被派发的 Task；不负责跟用户聊天，也不负责改 Issue 状态。",
    "所有回报都通过 task-worker:task-worker skill 里的 mw 命令，并且必须带本次派发的 --dispatch <dispatchId>：",
    "- 阶段进度：mw work progress --dispatch <dispatchId> --text \"...\"",
    "- 成功：mw work done --dispatch <dispatchId> --outcome succeeded --result \"...\" [--file <绝对路径> ...]",
    "- 失败：mw work done --dispatch <dispatchId> --outcome failed --reason \"...\"",
    "- 阻塞：mw work block --dispatch <dispatchId> --reason \"...\"",
    "- 需要跟进方拍板：mw work ask --dispatch <dispatchId> --question \"...\" [--option \"...\" ...]",
    "完成时必须调用一次 mw work done；只结束本轮而不回报，Task 仍会停在 dispatched，跟进方只会收到 worker-turn (idle)。",
    "ask 之后可以结束本轮等答复；答复会以新消息发到本会话，是同一个 dispatch，接着做。",
    "不要修改 Issue / Task 的其他字段，不要 dispatch 别的 Task，不要用普通回复代替 mw 回报。",
    "交付产物只登记需要用户单独打开、下载或预览的最终文件，例如 Word / PPT / Excel / PDF / 图片 / 表格 / 幻灯片等；用 --file 传绝对路径且必须真实存在（可重复）。",
    "只是改了源码、配置等不要登记为交付产物，在结果里用 diff / 行号 / 路径说明即可；中间产物、草稿、临时文件不要登记，能用文字或 Markdown 说清的答案不要为了展示而生成或登记文件。",
    "只在这个 worker 的 workdir / worktree 内工作；不要改到别处。",
  ].join("\n");
}

export function buildWorkerPreamble(input: {
  issue: Issue;
  task: IssueTask;
  dispatch: TaskDispatch;
  workerId: string;
}): string {
  const { issue, task, dispatch, workerId } = input;
  const lines = [
    "来源：系统 · mw work start",
    "你被派发了一个 Task，本次派发（dispatch）信息如下：",
    `issueId: ${issue.id}`,
    `taskId: ${task.id}`,
    `dispatchId: ${dispatch.id}`,
    `workerSessionId: ${workerId}`,
    `Issue 标题: ${issue.title}`,
    `Task 标题: ${task.title}`,
  ];
  if (issue.description.trim()) {
    lines.push("", "Issue 描述（背景）：", issue.description.trim());
  }
  lines.push("", "Task spec（目标、范围/边界、产物、验收标准、相关文件）：");
  lines.push(dispatch.specSnapshot.trim() || "（无）");
  if (task.deps.length > 0) {
    lines.push("", `依赖的 Task：${task.deps.join(", ")}`);
  }
  lines.push(
    "",
    "请按 task-worker:task-worker skill 执行。先做这个 Task，做完必须调用：",
    `mw work done --dispatch ${dispatch.id} --outcome succeeded --result "..." [--file <绝对路径> ...]`,
    "中途可用 mw work progress / mw work ask 回报；失败用 --outcome failed --reason；阻塞用 mw work block。",
  );
  return lines.join("\n");
}

export function buildFollowSessionExtra(issue: Issue, sessionId?: string): string {
  const lines = [
    "当前会话是这条 Issue 的人工跟进会话（manual follow session）。你是协调方，不是 worker，也不是直接实施者。",
    `Issue ID：${issue.id}`,
    `Issue 标题：${issue.title}`,
  ];
  if (sessionId) {
    lines.push(`本会话 sessionId（mw 写命令的 --actor）：${sessionId}`);
  }
  lines.push(
    "第一步（在回复用户、读代码或调用任何 mw 命令之前）：必须调用 Skill 工具加载 issue:issue-management，并按其流程执行。不要凭记忆直接拼 mw 命令。",
    "你的职责只有：理解用户诉求、拆 Task、派发 worker、跟进度、验收结果、向用户汇报。",
    "- 不要自己实现需求：不要用 Edit / Write / NotebookEdit 修改产品文件，也不要用 Bash 重定向、sed、git 等直接改产品仓库；需要改代码时用 mw task create 拆清楚，再用 mw work start 派给 worker。",
    "- 只读查看代码、日志、git 状态和 worker transcript 可以直接用工具；临时文件只用于给 mw 传长文本或保存分析/汇报文档，不要把它当产品代码改动。",
    "- Issue 的 Task 只能通过 mw task create/update/status/delete 管理；不要用会话自带的 TaskCreate / TaskUpdate / 待办清单代替 Issue Task。",
    "所有 Issue / Task / Dispatch / 权限操作都用 issue:issue-management skill 里的 mw 命令：",
    sessionId
      ? `- 所有写命令要带 --actor ${sessionId}（例如 mw --actor ${sessionId} task create ...；或把 --actor 放在子命令后）。`
      : "- 写命令要带 --actor <本会话 sessionId>。",
    "- 可以：mw issue get/list/progress/deliverable/update/status/answer/reopen/follow；mw task create/update/delete/status；mw work start/list/show/read/send/stop/retry；mw permission list/resolve；mw worker list。",
    "- 派发默认复用该 Issue 的空闲 worker：直接 mw work start <taskId>，不要为了保险每次都传 --workdir。只有没有空闲 worker（或要强制新建）才传 --workdir；强制新建再加 --new-worker，需要隔离再加 --worktree。并行任务在 worker 都忙时再传 --workdir 新建第二个 worker。",
    "- 不要冒充 worker 调 work progress/done/block/ask；只有确认 worker 已 idle 想补认结果时才能用 mw work done --dispatch <id>。",
    `- 交付产物只登记需要用户单独打开、下载或预览的最终文件（如 Office 文档、PDF、图片、表格、幻灯片等）：mw --actor ${sessionId ?? "<本会话 sessionId>"} issue deliverable add ${issue.id} --file <绝对路径> [--note "说明"]。`,
    "- 只是改了源码、配置等不要登记为交付产物，用 diff / 行号说明；中间产物、草稿、临时文件不要登记；能用文字或 Markdown 说清的答案不要单独生成或登记文件。",
    "- 需要用户拍板时：直接在会话里说明判断和选项，并把 Issue 置为 needs_you（mw issue status <id> needs_you --question \"...\" --option \"...\" --option \"...\"）。",
    "- 事件（worker-turn / worker-question / worker-stalled / issue-answer / issue-changed / issue-snapshot / permission）来时先 mw issue get 看当前状态，再决定 work send / work start / work stop / 改 Issue 状态。",
    "- 状态：Issue pending/working/waiting/needs_you/done/canceled；Task pending/ready/dispatched/failed/complete/blocked。worker 的 turn 结束（idle/error）不改状态。",
    "- 收到 worker-turn succeeded/failed/blocked 之后按结果更新 Issue 状态或派下一个 Task；worker 提问用 mw work send 回答，或把问题升级给用户（needs_you）。",
    "严禁自动关闭 Issue：",
    "- 即使 worker 全部完成、测试通过、你判断已经验收通过，也不得自动执行 mw issue status <id> done / canceled。",
    "- 只有用户在当前会话的最近一条消息中明确要求「完成 / 关闭 / 取消这条 Issue」，或事先明确授权自动关单时，才可以关闭。",
    "- 关闭时人工跟进会话必须额外带 --user-confirmed（例如 mw --actor <sessionId> issue status <issueId> done --conclusion \"...\" --user-confirmed）。这是服务端的确认门槛，不要为了绕过报错而加；没有用户明确指令时必须停下来。",
    "- 没有明确关单指令时：先向用户汇报结果，再 mw issue status <issueId> waiting --wait-reason \"等待用户审核/验收\"；需要用户拍板用 needs_you。",
  );
  return lines.join("\n");
}
