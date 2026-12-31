export type Device = {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
};

export type MuseChatImage = {
  data: string;
  mediaType: string;
};

export type AssistantChatEvent =
  | {
      kind: "issue-created";
      issueId: string;
      title: string;
      type?: string;
    }
  | {
      kind: "issue-closed";
      issueId: string;
      title: string;
      status: "completed" | "cancelled";
      note?: string;
      type?: string;
    }
  | {
      kind: "issue-turn";
      issueId: string;
      title: string;
      done: number;
      total: number;
      type?: string;
      rounds?: number;
    }
  | {
      kind: "automation";
      automationId: string;
      name: string;
      status: "succeeded" | "failed" | "stopped" | "skipped";
      summary?: string;
      error?: string;
    };

export type AssistantLine = {
  id: string;
  at: number;
  role: "user" | "assistant";
  message: string;
  images?: MuseChatImage[];
  app?: string;
  msgIds?: string[];
  issueId?: string;
  turnId?: string;
  files?: string[];
  event?: AssistantChatEvent;
};

export type AssistantQueueItem = {
  type: "chat" | "issue" | "automation" | "permission";
  title: string;
  timestamp?: number;
  retry?: true;
  active?: true;
};

export type AssistantPage = {
  messages: AssistantLine[];
  hasMore: boolean;
};

export type MobileWsEvent =
  | { type: "assistant:chat"; line: AssistantLine }
  | { type: "assistant:cleared" }
  | { type: "assistant:status"; working: boolean; compacting?: boolean }
  | { type: "assistant:queue"; items: AssistantQueueItem[] }
  | { type: "issue:changed" }
  | { type: "pong" }
  | { type: string };

export type IssueStatus =
  | "pending"
  | "working"
  | "waiting"
  | "needs_you"
  | "done"
  | "canceled";

export type IssueQuestion = {
  text: string;
  options: string[];
};

export type IssueSummary = {
  id: string;
  title: string;
  type: string;
  status: IssueStatus;
  followMode: "assistant" | "manual";
  question?: IssueQuestion;
  answer?: string;
  waitReason?: string;
  conclusion?: string;
  cancelReason?: string;
  createdAt: number;
  updatedAt: number;
  latestProgress: { summary: string; createdAt: number } | null;
  tasks: { total: number; complete: number; active: number };
};

export type IssueTaskSummary = {
  id: string;
  title: string;
  status: string;
  result?: string;
  reason?: string;
  createdAt: number;
  updatedAt: number;
};

export type IssueProgressNode = {
  id: string;
  issueId: string;
  kind: string;
  summary: string;
  detail?: string;
  taskId?: string;
  dispatchId?: string;
  createdAt: number;
};

export type IssueDetailIssue = {
  id: string;
  title: string;
  description: string;
  type: string;
  status: IssueStatus;
  followMode: "assistant" | "manual";
  question?: IssueQuestion;
  answer?: string;
  waitReason?: string;
  conclusion?: string;
  cancelReason?: string;
  createdAt: number;
  updatedAt: number;
};

export type IssueDetail = {
  issue: IssueDetailIssue;
  tasks: IssueTaskSummary[];
  progress: IssueProgressNode[];
  progressHasMore: boolean;
  artifacts: MobileArtifact[];
};

export type MobileArtifactKind =
  | "text"
  | "markdown"
  | "image"
  | "pdf"
  | "too-large"
  | "missing"
  | "unsupported";

export type MobileArtifact = {
  id: string;
  name: string;
  kind: MobileArtifactKind;
  sizeBytes?: number;
  source: "manual" | "task";
  taskId?: string;
  taskTitle?: string;
  note?: string;
  issueId: string;
  issueTitle: string;
};

export type ArtifactPreviewResponse =
  | { artifact: MobileArtifact; kind: "text" | "markdown"; content: string }
  | { artifact: MobileArtifact; kind: "image"; mime: string; dataUrl: string };
