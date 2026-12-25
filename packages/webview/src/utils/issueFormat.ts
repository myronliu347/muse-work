export function formatIssueClock(at: number): string {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return "";
  return `${String(date.getHours()).padStart(2, "0")}:${String(
    date.getMinutes(),
  ).padStart(2, "0")}`;
}

export function formatIssueDateTime(at: number): string {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return "";
  return `${date.getMonth() + 1}月${date.getDate()}日 ${formatIssueClock(at)}`;
}

export function shortId(id: string | undefined, length = 4): string {
  if (!id) return "";
  const bare = id.replace(/^.*[/:]/, "");
  return bare.length > length ? bare.slice(0, length) : bare;
}

export const ISSUE_PROGRESS_KIND_LABEL: Record<string, string> = {
  "issue-created": "创建事项",
  "issue-status": "事项状态",
  "follow-mode": "跟进模式",
  "task-created": "创建任务",
  "task-status": "任务状态",
  "dispatch-started": "开始执行",
  "dispatch-finished": "执行结束",
  "worker-progress": "工作会话阶段汇报",
  "dispatch-message": "已追加消息",
  "question-asked": "工作会话提问",
  "question-answered": "已回答",
  "artifact-added": "交付产物",
};

export function issueProgressKindLabel(kind: string): string {
  return ISSUE_PROGRESS_KIND_LABEL[kind] ?? kind;
}


/** Legacy progress rows stored the same text in summary and detail. Show it once. */
export function visibleIssueProgressDetail(
  node: {
    kind: string;
    summary: string;
    detail?: string;
  },
  hiddenDetails?: readonly string[],
): string | undefined {
  if (!node.detail) return undefined;
  if (
    node.kind === "worker-progress" ||
    node.kind === "dispatch-message" ||
    node.kind === "question-answered"
  ) {
    return undefined;
  }
  const detail = node.detail.trim();
  const summary = node.summary.trim();
  if (!detail || detail === summary || detail.startsWith(summary)) return undefined;
  if (hiddenDetails?.some((hidden) => hidden.trim() === detail)) return undefined;
  return node.detail;
}
