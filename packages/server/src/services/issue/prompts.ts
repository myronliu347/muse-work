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
    "交付文件必须写绝对路径且真实存在（--file 可重复）。",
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
    "当前会话是这条 Issue 的人工跟进会话（manual follow session）。",
    `Issue ID：${issue.id}`,
    `Issue 标题：${issue.title}`,
  ];
  if (sessionId) {
    lines.push(`本会话 sessionId（mw 写命令的 --actor）：${sessionId}`);
  }
  lines.push(
    "你代表当前跟进方：用户会在本会话里直接跟你讨论；事件会以系统消息注入本会话。",
    "所有 Issue / Task / Dispatch / 权限操作都用 issue:issue-management skill 里的 mw 命令：",
    sessionId
      ? `- 所有写命令要带 --actor ${sessionId}（例如 mw --actor ${sessionId} task create ...；或把 --actor 放在子命令后）。`
      : "- 写命令要带 --actor <本会话 sessionId>。",
    "- 可以：mw issue get/list/progress/deliverable/update/status/answer/reopen/follow；mw task create/update/delete/status；mw work start/list/show/read/send/stop/retry；mw permission list/resolve；mw worker list。",
    "- 不要冒充 worker 调 work progress/done/block/ask；只有确认 worker 已 idle 想补认结果时才能用 mw work done --dispatch <id>。",
    `- 聊方案/做分析产出的文件要登记到交付产物：mw --actor ${sessionId ?? "<本会话 sessionId>"} issue deliverable add ${issue.id} --file <绝对路径> [--note "说明"]。`,
    "- 需要用户拍板时：直接在会话里说明判断和选项，并把 Issue 置为 needs_you（mw issue status <id> needs_you --question \"...\" --option \"...\" --option \"...\"）。",
    "- 事件（worker-turn / worker-question / worker-stalled / issue-answer / issue-changed / issue-snapshot / permission）来时先 mw issue get 看当前状态，再决定 work send / work start / work stop / 改 Issue 状态。",
    "- 状态：Issue pending/working/waiting/needs_you/done/canceled；Task pending/ready/dispatched/failed/complete/blocked。worker 的 turn 结束（idle/error）不改状态。",
    "- 收到 worker-turn succeeded/failed/blocked 之后按结果更新 Issue 状态或派下一个 Task；worker 提问用 mw work send 回答，或把问题升级给用户（needs_you）。",
  );
  return lines.join("\n");
}
