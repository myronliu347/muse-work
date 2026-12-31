import type { IssueStatus } from "./types";

export const ISSUE_STATUS_LABEL: Record<IssueStatus, string> = {
  pending: "待处理",
  working: "进行中",
  waiting: "等待外部",
  needs_you: "待你处理",
  done: "已完成",
  canceled: "已取消",
};

export const ISSUE_STATUS_TONE: Record<IssueStatus, string> = {
  pending: "muted",
  working: "working",
  waiting: "muted",
  needs_you: "needs",
  done: "done",
  canceled: "done",
};

export const ISSUE_TYPE_LABEL: Record<string, string> = {
  work: "工作",
  bug: "缺陷",
  feature: "功能",
  research: "调研",
  analysis: "分析",
  review: "审查",
};

export const TASK_STATUS_LABEL: Record<string, string> = {
  pending: "待依赖",
  ready: "可派发",
  dispatched: "执行中",
  failed: "失败",
  complete: "已完成",
  blocked: "阻塞",
};

export const TASK_STATUS_TONE: Record<string, string> = {
  pending: "muted",
  ready: "ready",
  dispatched: "working",
  failed: "error",
  complete: "done",
  blocked: "needs",
};

export function issueTypeLabel(type: string): string {
  return ISSUE_TYPE_LABEL[type] ?? type;
}

export function relativeTime(at: number): string {
  const diff = Date.now() - at;
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return new Date(at).toLocaleDateString("zh-CN", {
    month: "numeric",
    day: "numeric",
  });
}

export function timeOfDay(at: number): string {
  return new Date(at).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function compactText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
