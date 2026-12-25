import type { DesktopFollowMode } from "../types";

export const ISSUE_STATUS_LABEL: Record<string, string> = {
  pending: "待处理",
  working: "进行中",
  waiting: "等待外部",
  needs_you: "等你回答",
  done: "已完成",
  canceled: "已取消",
};

export function issueStatusLabel(status: string | undefined): string {
  return status ? (ISSUE_STATUS_LABEL[status] ?? status) : "";
}

export function issueFollowModeLabel(mode: DesktopFollowMode | undefined): string {
  return mode === "manual" ? "人工跟进" : "助手跟进";
}

/** 新的 Issue 状态直接映射；followMode 只影响跟进方文案。 */
export function issueSidebarStatusLabel(group: {
  status: string;
  followMode?: DesktopFollowMode;
}): string {
  return issueStatusLabel(group.status);
}
