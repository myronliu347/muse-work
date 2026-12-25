export type IssueStatus =
  | "pending"
  | "working"
  | "waiting"
  | "needs_you"
  | "done"
  | "canceled";

export type IssueType = "bug" | "feature" | "research" | "analysis" | "review" | "work";
export type FollowMode = "assistant" | "manual";

export type IssueQuestion = {
  text: string;
  options: string[];
};

export type Issue = {
  id: string;
  title: string;
  description: string;
  type: IssueType;
  status: IssueStatus;
  followMode: FollowMode;
  followSessionId?: string;
  question?: IssueQuestion;
  answer?: string;
  waitReason?: string;
  conclusion?: string;
  cancelReason?: string;
  createdAt: number;
  updatedAt: number;
};

export type IssueTaskStatus = "pending" | "ready" | "dispatched" | "failed" | "complete" | "blocked";

export type IssueTask = {
  id: string;
  issueId: string;
  title: string;
  spec: string;
  deps: string[];
  status: IssueTaskStatus;
  result?: string;
  files?: string[];
  reason?: string;
  createdAt: number;
  updatedAt: number;
};

export type IssueWorker = {
  id: string;
  issueId: string;
  workdir: string;
  worktree?: {
    name: string;
    branch: string;
    baseBranch?: string;
    repoRoot: string;
  };
  createdAt: number;
  updatedAt: number;
};

export type DispatchStatus = "pending" | "dispatched" | "completed" | "failed";

export type TaskDispatch = {
  id: string;
  taskId: string;
  workerId: string;
  status: DispatchStatus;
  specSnapshot: string;
  createdAt: number;
  lastActivityAt: number;
  dispatchedAt?: number;
  endedAt?: number;
  result?: string;
  reason?: string;
};

export type IssueProgressKind =
  | "issue-created"
  | "issue-status"
  | "follow-mode"
  | "task-created"
  | "task-status"
  | "dispatch-started"
  | "dispatch-finished"
  | "worker-progress"
  | "dispatch-message"
  | "question-asked"
  | "question-answered"
  | "artifact-added";

export type IssueProgressNode = {
  id: string;
  issueId: string;
  kind: IssueProgressKind;
  summary: string;
  detail?: string;
  taskId?: string;
  dispatchId?: string;
  createdAt: number;
};

export type DispatchMessage = {
  id: string;
  dispatchId: string;
  text: string;
  createdAt: number;
};

export type DispatchQuestion = {
  id: string;
  dispatchId: string;
  text: string;
  options?: string[];
  answer?: string;
  createdAt: number;
  answeredAt?: number;
};

export type IssueStoreEvent =
  | { type: "created"; issue: Issue }
  | { type: "status"; issue: Issue; from: IssueStatus }
  | { type: "reopened"; issue: Issue }
  | { type: "changed"; issue: Issue };

export type IssueNotice = {
  kind: "task" | "answer" | "snapshot" | "stalled";
  summary: string;
  taskId?: string;
  dispatchId?: string;
};

export type IssueNoticeHandler = (issue: Issue, notice: IssueNotice) => void | Promise<void>;

export function normalizeIssueType(value: unknown): IssueType {
  return value === "bug" ||
    value === "feature" ||
    value === "research" ||
    value === "analysis" ||
    value === "review" ||
    value === "work"
    ? value
    : "work";
}

export function isIssueTerminal(status: IssueStatus): boolean {
  return status === "done" || status === "canceled";
}
