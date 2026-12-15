export type MuseFetch = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export interface MuseApiClientOptions {
  baseUrl: string;
  fetch?: MuseFetch;
}

export interface MuseModelInfo {
  id: string;
  label: string;
  capabilities?: { vision?: boolean; thinking?: boolean };
  group?: string;
}

export interface MuseProviderInfo {
  id: string;
  displayName: string;
  models: MuseModelInfo[];
}

export interface MuseProvidersResponse {
  providers: MuseProviderInfo[];
  active: { providerId: string; modelId?: string };
}

/** 各场景默认 model id（GET /scenarios/models）。 */
export type MuseScenarioKey =
  | "session"
  | "issue-plan"
  | "issue-exec"
  | "assistant";

export interface MuseScenarioModels {
  models: Record<MuseScenarioKey, string>;
  repl?: Partial<Record<MuseScenarioKey, boolean>>;
}

/** 网页搜索密钥状态。接口不返回密钥本身。 */
export interface MuseTavilyConfig {
  configured: boolean;
  source: "stored" | "env" | "none";
}

/** 助手每日收工交接状态（GET/PUT /assistant/handoff）。 */
export interface AssistantHandoffState {
  version: 1;
  enabled: boolean;
  hour: number;
  lastRunAt?: number;
  lastAttemptAt?: number;
  lastError?: string;
  nextRunAt: number;
  working: boolean;
  handoffPath: string;
  handoff: string | null;
}

export interface AssistantHandoffRunResult {
  ok: true;
  handoff: string;
  handoffPath: string;
  skipped?: "no_activity";
  notice?: string;
}

export interface MuseTokenQuota {
  raw: unknown;
  user?: string;
  total?: number;
  used?: number;
  remaining?: number;
  /** Usage percent (e.g. 0.07 means 0.07%). */
  percentage?: number;
}

export interface MuseDeepSeekBalance {
  is_available: boolean;
  balance_infos: Array<{
    currency?: string;
    total_balance?: string;
    granted_balance?: string;
    topped_up_balance?: string;
  }>;
}

export interface MuseOpenAiCompatibleConfig {
  baseURL: string;
  apiKeyEnv: string;
  hasApiKey: boolean;
  hasStoredApiKey: boolean;
  models: MuseModelInfo[];
}

export interface MuseOpenAiCompatibleConfigPatch {
  baseURL?: string;
  apiKey?: string;
  models?: MuseModelInfo[];
}

export interface MuseAuthStatus {
  state: "authenticated" | "unauthenticated" | "needs_config" | "expired";
  user?: string;
  providerId: string;
}

export type MuseLoginStart =
  | { authUrl: string }
  | { reused: true }
  | MuseAuthStatus;

export interface MuseSession {
  id: string;
  workdir: string;
  createdAt: number;
  lastActiveAt: number;
  status: string;
  title: string;
  model: string;
  pinned: boolean;
  permissionMode?: "acceptEdits" | "bypassPermissions";
  museSessionId?: string;
  worktreeName?: string;
  worktreeBranch?: string;
  baseBranch?: string;
  worktreeRepoRoot?: string;
  /** 内置角色 key（default/plan/execute），会话创建时写入；不可再通过 API 切换。 */
  agentName?: string;
  /** 自定义 system prompt（会话级覆盖）。 */
  systemPrompt?: string;
  /** Runtime-only unread-done flag; may be absent from list payloads. */
  unreadDone?: boolean;
  /** True when the previous process died mid-turn. */
  interrupted?: boolean;
}

export interface MuseWorkdirState {
  workdir?: string;
  recentWorkdirs: string[];
  homeDir: string;
}

export interface MuseFsDirListing {
  path: string;
  parent: string;
  root: string;
  dirs: Array<{ name: string; path: string }>;
}

export interface MuseFsEntry {
  name: string;
  path: string;
  relativePath: string;
  isDirectory: boolean;
}

export interface MuseFileSuggestion extends MuseFsEntry {
  extension: string;
  icon: string;
}

export interface MuseFileView {
  path: string;
  host: string;
  content?: string;
  imageBase64?: string;
  error?: string;
  unsupported?: "binary" | "too-large";
  sizeBytes?: number;
  truncated?: boolean;
  totalLines?: number;
  startLine?: number;
  endLine?: number;
}

export interface MuseContentSearchMatch {
  line: number;
  text: string;
  startCol: number;
  endCol: number;
}

export interface MuseContentSearchFileHit {
  path: string;
  relativePath: string;
  matches: MuseContentSearchMatch[];
}

export interface MuseContentSearchResult {
  results: MuseContentSearchFileHit[];
  totalMatches: number;
  truncated?: boolean;
  error?: string;
}

export type MuseFsOpenResult =
  | { kind: "file"; fileView: MuseFileView }
  | { kind: "quick-open"; query: string; path: string }
  | { kind: "not-found"; message: string; fileView: MuseFileView };

export type MuseGitWorkspaceFileStatus =
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "untracked";

export interface MuseGitWorkspaceDiffFile {
  path: string;
  status: MuseGitWorkspaceFileStatus;
  oldPath?: string;
  additions: number;
  deletions: number;
  hunks: string;
  truncated: boolean;
  binary: boolean;
  snapshotPath?: string;
}

export type MuseGitWorkspaceDiffResult =
  | { kind: "not-a-repo" }
  | { kind: "error"; message: string }
  | {
      kind: "ok";
      files: MuseGitWorkspaceDiffFile[];
      baseRef?: string;
    };

export interface MuseGitCommitSummary {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  date: string;
}

export type MuseGitCommitsResult =
  | { kind: "not-a-repo" }
  | { kind: "ok"; commits: MuseGitCommitSummary[] };

export interface MuseGitBranchesResult {
  branches: string[];
  remotes: string[];
  current: string | null;
}

export type MuseGitDiffSides =
  | { oldContent: string; newContent: string }
  | { error: string };

export type MuseGitRevertResult =
  | { ok: true }
  | { ok: false; error: string };

export interface MuseWorktreeSession {
  name: string;
  path: string;
  branch: string;
  baseBranch: string;
  repoRoot: string;
  isNew: boolean;
}

export type MuseIssuePriority = "p0" | "p1" | "p2";
export type MuseIssueStatus =
  | "pending"
  | "planning"
  | "executing"
  | "review"
  | "awaiting_close"
  | "completed"
  | "cancelled";
export type MuseChecklistItemStatus = "pending" | "running" | "done";
export type MuseIssueType =
  | "bug"
  | "feature"
  | "research"
  | "analysis"
  | "review"
  | "work";

export interface MuseChecklistItem {
  id: string;
  content: string;
  status: MuseChecklistItemStatus;
}

/** Issue 实体，字段与 server `Issue` 对齐。 */
export interface MuseIssue {
  id: string;
  title: string;
  description: string;
  priority: MuseIssuePriority;
  type: MuseIssueType;
  status: MuseIssueStatus;
  agentMode?: "single" | "split";
  workdir?: string;
  worktreeEnabled?: boolean;
  baseBranch?: string;
  planningSessionId?: string;
  executionSessionId?: string;
  items: MuseChecklistItem[];
  closeNote?: string;
  createdAt: number;
  updatedAt: number;
}

export type MuseIssueUpdateKind =
  | "assistant"
  | "turn"
  | "status"
  | "checklist"
  | "permission"
  | "result";

export interface MuseIssueUpdate {
  id: string;
  at: number;
  kind: MuseIssueUpdateKind;
  summary: string;
  detail?: string;
  sessionId?: string;
  messageId?: string;
  sessionMessageId?: string;
  changedFiles?: string[];
  files?: string[];
  next?: string;
  status?: MuseIssueStatus;
  turnId?: string;
  permissionId?: string;
  /** 服务端标记：这条审批请求已经不在等待中。 */
  resolved?: boolean;
  userPresent?: true;
}

/** 已结束 Issue 的轻量列表项；归档分页用，不带描述/清单/会话。 */
export interface MuseClosedIssueSummary {
  issueId: string;
  title: string;
  priority: string;
  type?: string;
  status: string;
  closeNote?: string;
  closedAt: number;
  workdir?: string;
  baseBranch?: string;
}

/** Issue 侧栏分组：规划/执行会话（sessions 为 MuseSession，emit 时再 toEntry）。 */
export interface MuseIssueGroup {
  issueId: string;
  title: string;
  description?: string;
  priority: string;
  type?: string;
  status: string;
  items: MuseChecklistItem[];
  latestUpdate?: MuseIssueUpdate;
  updates?: MuseIssueUpdate[];
  updateCount?: number;
  planningSessionId?: string;
  executionSessionId?: string;
  agentMode?: "single" | "split";
  closeNote?: string;
  /** 关闭时间（毫秒）。 */
  closedAt?: number;
  /** 最近更新时间（毫秒）；详情正文按需拉取时用它做缓存键。 */
  updatedAt?: number;
  /** 侧栏悬停卡用的短预览；完整正文按需拉取。 */
  descriptionPreview?: string;
  /** 正文最后一次被改的时间；详情按需拉取时用作缓存键。 */
  descriptionUpdatedAt?: number;
  workdir?: string;
  baseBranch?: string;
  sessions: MuseSession[];
}

export interface MuseSessionsGrouped {
  pinned: MuseSession[];
  recent: MuseSession[];
  activeSessionId?: string;
  /** Issue 分组：规划会话 + 执行会话（侧栏按 Issue 折叠展示）。 */
  issueGroups?: MuseIssueGroup[];
  /** 已完成 / 已取消，不与进行中 Issue 混在 issueGroups。 */
  closedIssueGroups?: MuseIssueGroup[];
}

export type MuseAutomationPermission = "workspace";
export type MuseAutomationRunStatus =
  | "running"
  | "succeeded"
  | "failed"
  | "stopped"
  | "skipped";
export type MuseIssueEvent = "created" | "review" | "completed" | "cancelled";

export type MuseAutomationTrigger =
  | { type: "cron"; expr: string }
  | { type: "once"; at: number; firedAt?: number }
  | {
      type: "issue";
      events: MuseIssueEvent[];
      tags?: string[];
      priority?: "p0" | "p1" | "p2";
    };

export interface MuseAutomation {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  /** 缺省按 agent。remind 不跑 Agent，只把 assistantHint 交给助手。 */
  mode?: "agent" | "remind";
  prompt: string;
  /** 助手收到这次结果后要做的事。 */
  assistantHint?: string;
  workdir: string;
  agentName?: string;
  model?: string;
  permission: MuseAutomationPermission;
  triggers: MuseAutomationTrigger[];
  createdAt: number;
  updatedAt: number;
}

export interface MuseAutomationRun {
  id: string;
  automationId: string;
  sessionId?: string;
  status: MuseAutomationRunStatus;
  trigger: {
    type: "cron" | "once" | "issue" | "manual";
    firedAt: number;
    expr?: string;
    issue?: {
      id: string;
      title: string;
      status: string;
      priority: string;
      type?: string;
      tags?: string[];
    };
  };
  skipReason?: "rule_running" | "global_concurrency";
  error?: string;
  startedAt: number;
  endedAt?: number;
}

export type MuseScheduleUi =
  | {
      mode: "cycle";
      cycle: "daily" | "weekday" | "0" | "1" | "2" | "3" | "4" | "5" | "6";
      time: string;
    }
  | { mode: "interval"; every: number; unit: "h" | "m" }
  | { mode: "once"; at: number };

export type MuseAutomationPatch = {
  name?: string;
  description?: string;
  enabled?: boolean;
  mode?: "agent" | "remind";
  prompt?: string;
  assistantHint?: string;
  workdir?: string;
  agentName?: string;
  model?: string;
  permission?: MuseAutomationPermission;
  triggers?: MuseAutomationTrigger[];
  schedule?: MuseScheduleUi;
};

export interface HostPluginSettingsField {
  label: string;
  value: string;
  copyable?: boolean;
}

export interface HostPluginSettingsPanel {
  id: string;
  title: string;
  heading?: string;
  ready?: boolean;
  readyLabel?: string;
  pendingLabel?: string;
  error?: string | null;
  empty?: string;
  fields?: HostPluginSettingsField[];
}

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/$/, "")}${path.startsWith("/") ? path : `/${path}`}`;
}

async function parseJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) detail = body.error;
    } catch {
      // ignore
    }
    throw new Error(`Muse API ${res.status}: ${detail}`);
  }
  return (await res.json()) as T;
}

export class MuseApiClient {
  readonly baseUrl: string;
  private readonly fetchImpl: MuseFetch;

  constructor(opts: MuseApiClientOptions) {
    this.baseUrl = opts.baseUrl;
    this.fetchImpl = opts.fetch ?? ((url, init) => fetch(url, init));
  }

  private request(path: string, init?: RequestInit): Promise<Response> {
    return this.fetchImpl(joinUrl(this.baseUrl, path), init);
  }

  async getHealth(): Promise<{ ok: boolean }> {
    const res = await this.request("/health");
    return parseJson(res);
  }

  async getWorkdirs(): Promise<MuseWorkdirState> {
    const res = await this.request("/workdirs");
    return parseJson(res);
  }

  async rememberWorkdir(workdir: string): Promise<MuseWorkdirState> {
    const res = await this.request("/workdirs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workdir }),
    });
    return parseJson(res);
  }

  async removeRecentWorkdir(path: string): Promise<MuseWorkdirState> {
    const query = new URLSearchParams({ path });
    const res = await this.request(`/workdirs?${query.toString()}`, {
      method: "DELETE",
    });
    return parseJson(res);
  }

  async listDirs(path?: string): Promise<MuseFsDirListing> {
    const query = new URLSearchParams();
    if (path) query.set("path", path);
    const suffix = query.toString();
    const res = await this.request(`/fs/dirs${suffix ? `?${suffix}` : ""}`);
    return parseJson(res);
  }

  async listFsTree(
    workdir: string,
    dir: string,
    includeIgnored = false,
  ): Promise<{ entries: MuseFsEntry[] }> {
    const query = new URLSearchParams({ workdir, dir });
    if (includeIgnored) query.set("includeIgnored", "1");
    const res = await this.request(`/fs/tree?${query.toString()}`);
    return parseJson(res);
  }

  async listFsAbsDir(path: string): Promise<{ entries: MuseFsEntry[] }> {
    const query = new URLSearchParams({ path });
    const res = await this.request(`/fs/abs-list?${query.toString()}`);
    return parseJson(res);
  }

  async findWorkspaceFiles(
    workdir: string,
    options: {
      q?: string;
      dir?: string;
      source?: string;
      filesOnly?: boolean;
      respectGitignore?: boolean;
    } = {},
  ): Promise<{ suggestions: MuseFileSuggestion[] }> {
    const query = new URLSearchParams({ workdir });
    if (options.q) query.set("q", options.q);
    if (options.dir) query.set("dir", options.dir);
    if (options.source) query.set("source", options.source);
    if (options.filesOnly) query.set("filesOnly", "1");
    if (options.respectGitignore) query.set("respectGitignore", "1");
    const res = await this.request(`/fs/find?${query.toString()}`);
    return parseJson(res);
  }

  async searchWorkspaceContent(
    workdir: string,
    options: {
      q?: string;
      caseSensitive?: boolean;
      wholeWord?: boolean;
      regex?: boolean;
    } = {},
  ): Promise<MuseContentSearchResult> {
    const query = new URLSearchParams({ workdir });
    if (options.q) query.set("q", options.q);
    if (options.caseSensitive) query.set("caseSensitive", "1");
    if (options.wholeWord) query.set("wholeWord", "1");
    if (options.regex) query.set("regex", "1");
    const res = await this.request(`/fs/search?${query.toString()}`);
    return parseJson(res);
  }

  async openWorkspaceFile(input: {
    workdir: string;
    path: string;
    startLine?: number;
    endLine?: number;
  }): Promise<MuseFsOpenResult> {
    const res = await this.request("/fs/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    return parseJson(res);
  }

  async probeWorkspaceLinks(
    workdir: string,
    paths: string[],
  ): Promise<{ openable: string[] }> {
    const res = await this.request("/fs/probe-links", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workdir, paths }),
    });
    return parseJson(res);
  }

  async getWorkspaceDiff(
    workdir: string,
  ): Promise<MuseGitWorkspaceDiffResult> {
    const query = new URLSearchParams({ workdir });
    const res = await this.request(`/git/workspace-diff?${query.toString()}`);
    return parseJson(res);
  }

  async getDiffSides(
    workdir: string,
    input: {
      path: string;
      oldRev: string;
      newRev?: string;
      oldPath?: string;
      snapshotPath?: string;
    },
  ): Promise<MuseGitDiffSides> {
    const query = new URLSearchParams({ workdir, path: input.path, oldRev: input.oldRev });
    if (input.newRev) query.set("newRev", input.newRev);
    if (input.oldPath) query.set("oldPath", input.oldPath);
    if (input.snapshotPath) query.set("snapshotPath", input.snapshotPath);
    const res = await this.request(`/git/diff-sides?${query.toString()}`);
    return parseJson(res);
  }

  async getBranchDiff(
    workdir: string,
    baseBranch?: string,
  ): Promise<MuseGitWorkspaceDiffResult> {
    const query = new URLSearchParams({ workdir });
    if (baseBranch) query.set("baseBranch", baseBranch);
    const res = await this.request(`/git/branch-diff?${query.toString()}`);
    return parseJson(res);
  }

  async listGitCommits(workdir: string): Promise<MuseGitCommitsResult> {
    const query = new URLSearchParams({ workdir });
    const res = await this.request(`/git/commits?${query.toString()}`);
    return parseJson(res);
  }

  async getCommitDiff(
    workdir: string,
    rev: string,
  ): Promise<MuseGitWorkspaceDiffResult> {
    const query = new URLSearchParams({ workdir, rev });
    const res = await this.request(`/git/commit-diff?${query.toString()}`);
    return parseJson(res);
  }

  async revertWorkspaceDiff(
    workdir: string,
    paths?: string[],
  ): Promise<MuseGitRevertResult> {
    const res = await this.request("/git/revert", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        workdir,
        ...(paths !== undefined ? { paths } : {}),
      }),
    });
    return parseJson(res);
  }

  async listGitBranches(
    workdir: string,
  ): Promise<MuseGitBranchesResult | null> {
    const query = new URLSearchParams({ workdir });
    const res = await this.request(`/git/branches?${query.toString()}`);
    return parseJson(res);
  }

  async createWorktree(input: {
    workdir: string;
    baseBranch?: string;
    name?: string;
  }): Promise<MuseWorktreeSession> {
    const res = await this.request("/git/worktrees", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    return parseJson(res);
  }

  async removeWorktree(input: {
    path: string;
    branch: string;
    repoRoot: string;
  }): Promise<{ ok: true }> {
    const res = await this.request("/git/worktrees", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    return parseJson(res);
  }

  async getTavilyConfig(): Promise<MuseTavilyConfig> {
    const res = await this.request("/settings/tavily");
    return parseJson(res);
  }

  async updateTavilyConfig(body: { apiKey: string }): Promise<MuseTavilyConfig> {
    const res = await this.request("/settings/tavily", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return parseJson(res);
  }

  async getSettingsRaw(): Promise<{ path: string; content: string }> {
    const res = await this.request("/settings/raw");
    return parseJson(res);
  }

  async putSettingsRaw(
    content: string,
  ): Promise<{ path: string; content: string }> {
    const res = await this.request("/settings/raw", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content }),
    });
    return parseJson(res);
  }

  async listProviders(): Promise<MuseProvidersResponse> {
    const res = await this.request("/providers");
    return parseJson(res);
  }

  async setActive(
    providerId: string,
    modelId: string,
  ): Promise<{ ok: true; active: { providerId: string; modelId?: string } }> {
    const res = await this.request("/providers/active", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ providerId, modelId }),
    });
    return parseJson(res);
  }

  async getProviderModels(providerId: string): Promise<MuseModelInfo[]> {
    const res = await this.request(
      `/providers/${encodeURIComponent(providerId)}/models`,
    );
    const body = (await parseJson(res)) as { models?: MuseModelInfo[] };
    return Array.isArray(body.models) ? body.models : [];
  }

  async getProviderQuota(providerId: string): Promise<unknown> {
    const res = await this.request(`/providers/${encodeURIComponent(providerId)}/quota`);
    return parseJson(res);
  }

  async getDeepSeekQuota(): Promise<MuseDeepSeekBalance> {
    const res = await this.request("/providers/deepseek/quota");
    return parseJson(res);
  }

  async saveDeepSeekApiKey(apiKey: string): Promise<{ ok: true }> {
    const res = await this.request("/providers/deepseek/api-key", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKey }),
    });
    return parseJson(res);
  }

  async getOpenAiCompatibleConfig(): Promise<MuseOpenAiCompatibleConfig> {
    const res = await this.request("/providers/openai-compatible");
    return parseJson(res);
  }

  async updateOpenAiCompatibleConfig(
    patch: MuseOpenAiCompatibleConfigPatch,
  ): Promise<{ ok: true; active: { providerId: string; modelId?: string } }> {
    const res = await this.request("/providers/openai-compatible", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    });
    return parseJson(res);
  }

  async getAuthStatus(): Promise<MuseAuthStatus> {
    const res = await this.request("/auth/status");
    return parseJson(res);
  }

  async login(opts?: { wait?: boolean }): Promise<MuseLoginStart> {
    const res = await this.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(opts?.wait ? { wait: true } : {}),
    });
    return parseJson(res);
  }

  async logout(): Promise<{ ok: true }> {
    const res = await this.request("/auth/logout", { method: "POST" });
    return parseJson(res);
  }

  async createSession(
    workdir?: string,
    opts?: {
      model?: string;
      permissionMode?: "acceptEdits" | "bypassPermissions";
      worktreeName?: string;
      worktreeBranch?: string;
      baseBranch?: string;
      worktreeRepoRoot?: string;
    },
  ): Promise<MuseSession> {
    const body: {
      workdir?: string;
      model?: string;
      permissionMode?: "acceptEdits" | "bypassPermissions";
      worktreeName?: string;
      worktreeBranch?: string;
      baseBranch?: string;
      worktreeRepoRoot?: string;
    } = {};
    if (workdir) body.workdir = workdir;
    if (opts?.model) body.model = opts.model;
    if (opts?.permissionMode) body.permissionMode = opts.permissionMode;
    if (opts?.worktreeName) body.worktreeName = opts.worktreeName;
    if (opts?.worktreeBranch) body.worktreeBranch = opts.worktreeBranch;
    if (opts?.baseBranch) body.baseBranch = opts.baseBranch;
    if (opts?.worktreeRepoRoot) body.worktreeRepoRoot = opts.worktreeRepoRoot;
    const res = await this.request("/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return parseJson(res);
  }

  async listSessionsGrouped(): Promise<MuseSessionsGrouped> {
    const res = await this.request("/sessions?grouped=1");
    return parseJson(res);
  }

  async selectSession(id: string): Promise<{ session: MuseSession }> {
    const res = await this.request(
      `/sessions/${encodeURIComponent(id)}/select`,
      { method: "POST" },
    );
    return parseJson(res);
  }

  async patchSession(
    id: string,
    patch: Partial<
      Pick<
        MuseSession,
        "title" | "pinned" | "model" | "permissionMode"
      >
    >,
  ): Promise<MuseSession> {
    const res = await this.request(`/sessions/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    });
    return parseJson(res);
  }

  async deleteSession(id: string): Promise<{ ok: true }> {
    const res = await this.request(`/sessions/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    return parseJson(res);
  }

  async getMessages(
    id: string,
    query?: { before?: string; limit?: number },
  ): Promise<{ messages: unknown[]; hasMore: boolean }> {
    const params = new URLSearchParams();
    if (query?.before) params.set("before", query.before);
    if (query?.limit) params.set("limit", String(query.limit));
    const qs = params.toString();
    const res = await this.request(
      `/sessions/${encodeURIComponent(id)}/messages${qs ? `?${qs}` : ""}`,
    );
    const body = (await parseJson(res)) as {
      messages?: unknown[];
      hasMore?: boolean;
    };
    return {
      messages: Array.isArray(body.messages) ? body.messages : [],
      hasMore: Boolean(body.hasMore),
    };
  }

  async getRuntimeState(
    sessionId: string,
  ): Promise<{ loading: boolean; queuedMessages: unknown[] }> {
    const res = await this.request(
      `/sessions/${encodeURIComponent(sessionId)}/runtime`,
    );
    return parseJson(res);
  }

  async sendMessage(
    sessionId: string,
    content: string,
    images?: Array<{ data: string; mediaType: string }>,
  ): Promise<{ accepted: true }> {
    const body: {
      content: string;
      images?: Array<{ data: string; mediaType: string }>;
    } = { content };
    if (images && images.length > 0) {
      body.images = images;
    }
    const res = await this.request(
      `/sessions/${encodeURIComponent(sessionId)}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    return parseJson(res);
  }

  async abortMessage(sessionId: string): Promise<{ ok: true }> {
    const res = await this.request(
      `/sessions/${encodeURIComponent(sessionId)}/abort`,
      { method: "POST" },
    );
    return parseJson(res);
  }

  async deleteQueuedMessageById(
    sessionId: string,
    messageId: string,
  ): Promise<{ ok: boolean }> {
    const res = await this.request(
      `/sessions/${encodeURIComponent(sessionId)}/queued-messages/${encodeURIComponent(messageId)}`,
      { method: "DELETE" },
    );
    return parseJson(res);
  }

  async updateQueuedMessage(
    sessionId: string,
    messageId: string,
    patch: {
      text: string;
      images?: Array<{ data: string; mediaType: string }>;
    },
  ): Promise<{ ok: boolean }> {
    const body: {
      text: string;
      images?: Array<{ data: string; mediaType: string }>;
    } = { text: patch.text };
    if (patch.images && patch.images.length > 0) {
      body.images = patch.images;
    }
    const res = await this.request(
      `/sessions/${encodeURIComponent(sessionId)}/queued-messages/${encodeURIComponent(messageId)}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    return parseJson(res);
  }

  async respondPermission(
    sessionId: string,
    permissionId: string,
    decision:
      | "allow"
      | "deny"
      | {
          behavior: "allow" | "deny";
          message?: string;
          newPermissionMode?: string;
          newPermissionRule?: string;
        },
  ): Promise<{ ok: true }> {
    const body =
      typeof decision === "string"
        ? { decision, behavior: decision }
        : {
            decision: decision.behavior,
            behavior: decision.behavior,
            message: decision.message,
            newPermissionMode: decision.newPermissionMode,
            newPermissionRule: decision.newPermissionRule,
          };
    const res = await this.request(
      `/sessions/${encodeURIComponent(sessionId)}/permissions/${encodeURIComponent(permissionId)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    return parseJson(res);
  }

  async compact(sessionId: string): Promise<{ ok: true }> {
    const res = await this.request(
      `/sessions/${encodeURIComponent(sessionId)}/compact`,
      { method: "POST" },
    );
    return parseJson(res);
  }

  async clear(sessionId: string): Promise<{ ok: true }> {
    const res = await this.request(
      `/sessions/${encodeURIComponent(sessionId)}/clear`,
      { method: "POST" },
    );
    return parseJson(res);
  }

  async listRewindCheckpoints(
    sessionId: string,
  ): Promise<{ checkpoints: Array<{ id: string; content: string }> }> {
    const res = await this.request(
      `/sessions/${encodeURIComponent(sessionId)}/rewind-checkpoints`,
    );
    return parseJson(res);
  }

  async rewind(
    sessionId: string,
    messageId: string,
  ): Promise<{ ok: true; inputContent: string }> {
    const res = await this.request(
      `/sessions/${encodeURIComponent(sessionId)}/rewind`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messageId }),
      },
    );
    return parseJson(res);
  }

  async revertFileHistory(
    sessionId: string,
    messageIds: string[],
  ): Promise<{ ok: true; revertedCount: number }> {
    const res = await this.request(
      `/sessions/${encodeURIComponent(sessionId)}/revert-file-history`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messageIds }),
      },
    );
    return parseJson(res);
  }

  async getSlashCommands(
    sessionId: string,
  ): Promise<{ commands: Array<{ id: string; name: string; description: string }> }> {
    const res = await this.request(
      `/sessions/${encodeURIComponent(sessionId)}/slash-commands`,
    );
    return parseJson(res);
  }

  async getSkills(workdir: string): Promise<{
    skills: Array<{
      name: string;
      description: string;
      userInvocable?: boolean;
    }>;
  }> {
    const res = await this.request(
      `/skills?workdir=${encodeURIComponent(workdir)}`,
    );
    return parseJson(res);
  }

  async listInstalledSkills(): Promise<{
    skills: Array<{ name: string; description: string; path: string }>;
  }> {
    const res = await this.request("/skills/installed");
    return parseJson(res);
  }

  async getInstalledSkillDetail(skillPath: string): Promise<{
    name: string;
    description: string;
    path: string;
    body: string;
  }> {
    const params = new URLSearchParams({ path: skillPath });
    const res = await this.request(`/skills/installed/detail?${params.toString()}`);
    return parseJson(res);
  }

  async uninstallInstalledSkill(skillPath: string): Promise<{ ok: true }> {
    const res = await this.request("/skills/installed", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: skillPath }),
    });
    return parseJson(res);
  }

  async getSkillMarket(query: {
    page?: number;
    q?: string;
  }): Promise<{
    skills: Array<{
      source: string;
      skillId: string;
      name: string;
      installs: number;
      isOfficial?: boolean;
    }>;
    hasMore: boolean;
  }> {
    const params = new URLSearchParams();
    if (query.q !== undefined) params.set("q", query.q);
    else params.set("page", String(query.page ?? 0));
    const res = await this.request(`/skill-market?${params.toString()}`);
    return parseJson(res);
  }

  async getMarketSkillSummaries(
    skills: Array<{ source: string; skillId: string }>,
  ): Promise<{
    summaries: Array<{ source: string; skillId: string; description: string; command: string }>;
  }> {
    const res = await this.request("/skill-market/summaries", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ skills }),
    });
    return parseJson(res);
  }

  async getMarketSkillDetail(query: {
    source: string;
    skillId: string;
  }): Promise<{
    name: string;
    description: string;
    body: string;
    installs: number;
    command: string;
  }> {
    const params = new URLSearchParams({
      source: query.source,
      skillId: query.skillId,
    });
    const res = await this.request(`/skill-market/detail?${params.toString()}`);
    return parseJson(res);
  }

  async installMarketSkill(body: {
    source: string;
    skillId: string;
  }): Promise<{ name: string; path: string }> {
    const res = await this.request("/skill-market/install", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return parseJson(res);
  }

  async getSessionStatus(sessionId: string): Promise<{
    sessionId: string;
    workdir: string;
    permissionMode: string;
    latestTotalTokens: number;
    museSessionId?: string;
  }> {
    const res = await this.request(
      `/sessions/${encodeURIComponent(sessionId)}/status`,
    );
    return parseJson(res);
  }

  async getMcpServers(
    sessionId: string,
  ): Promise<{ servers: unknown[] }> {
    const res = await this.request(
      `/sessions/${encodeURIComponent(sessionId)}/mcp`,
    );
    return parseJson(res);
  }

  async connectMcpServer(
    sessionId: string,
    name: string,
  ): Promise<{ ok: boolean }> {
    const res = await this.request(
      `/sessions/${encodeURIComponent(sessionId)}/mcp/${encodeURIComponent(name)}/connect`,
      { method: "POST" },
    );
    return parseJson(res);
  }

  async disconnectMcpServer(
    sessionId: string,
    name: string,
  ): Promise<{ ok: boolean }> {
    const res = await this.request(
      `/sessions/${encodeURIComponent(sessionId)}/mcp/${encodeURIComponent(name)}/disconnect`,
      { method: "POST" },
    );
    return parseJson(res);
  }

  async getBackgroundTaskOutput(
    sessionId: string,
    taskId: string,
  ): Promise<{ output: unknown }> {
    const res = await this.request(
      `/sessions/${encodeURIComponent(sessionId)}/background-tasks/${encodeURIComponent(taskId)}/output`,
    );
    return parseJson(res);
  }

  async getBackgroundTasks(
    sessionId: string,
  ): Promise<{ tasks: unknown[] }> {
    const res = await this.request(
      `/sessions/${encodeURIComponent(sessionId)}/background-tasks`,
    );
    return parseJson(res);
  }

  async getTasks(sessionId: string): Promise<{ tasks: unknown[] }> {
    const res = await this.request(
      `/sessions/${encodeURIComponent(sessionId)}/tasks`,
    );
    return parseJson(res);
  }

  async stopBackgroundTask(
    sessionId: string,
    taskId: string,
  ): Promise<{ ok: boolean }> {
    const res = await this.request(
      `/sessions/${encodeURIComponent(sessionId)}/background-tasks/${encodeURIComponent(taskId)}/stop`,
      { method: "POST" },
    );
    return parseJson(res);
  }

  async getWorkflowRuns(
    sessionId: string,
  ): Promise<{ runs: unknown[] }> {
    const res = await this.request(
      `/sessions/${encodeURIComponent(sessionId)}/workflows`,
    );
    return parseJson(res);
  }

  async stopWorkflowRun(
    sessionId: string,
    runId: string,
  ): Promise<{ ok: true }> {
    const res = await this.request(
      `/sessions/${encodeURIComponent(sessionId)}/workflows/${encodeURIComponent(runId)}/stop`,
      { method: "POST" },
    );
    return parseJson(res);
  }

  async listHostPluginSettings(): Promise<{ panels: HostPluginSettingsPanel[] }> {
    const res = await this.request("/host-plugins/settings");
    return parseJson(res);
  }

  async listIssues(): Promise<{ issues: MuseIssue[] }> {
    const res = await this.request("/issues");
    return parseJson(res);
  }

  async generateIssueSummary(id: string): Promise<string> {
    const res = await this.request(
      `/issues/${encodeURIComponent(id)}/summary`,
      { method: "POST" },
    );
    const data = (await parseJson(res)) as { summary?: unknown };
    if (typeof data.summary !== "string") {
      throw new Error("empty summary");
    }
    return data.summary;
  }

  async listClosedIssues(
    offset = 0,
    limit = 20,
  ): Promise<{
    issues: MuseClosedIssueSummary[];
    hasMore: boolean;
    total: number;
  }> {
    const params = new URLSearchParams({
      offset: String(Math.max(0, Math.floor(offset))),
      limit: String(Math.max(1, Math.floor(limit))),
    });
    const res = await this.request(`/issues/closed?${params.toString()}`);
    return parseJson(res);
  }

  async getIssue(id: string): Promise<{ issue: MuseIssue }> {
    const res = await this.request(`/issues/${encodeURIComponent(id)}`);
    return parseJson(res);
  }

  async listIssueUpdates(
    id: string,
    opts?: { limit?: number; before?: string },
  ): Promise<{ updates: MuseIssueUpdate[]; hasMore: boolean }> {
    const params = new URLSearchParams();
    if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
    if (opts?.before) params.set("before", opts.before);
    const query = params.toString();
    const res = await this.request(
      `/issues/${encodeURIComponent(id)}/updates${query ? `?${query}` : ""}`,
    );
    return parseJson(res);
  }

  async createIssue(input: {
    title: string;
    description?: string;
    priority?: MuseIssuePriority;
    type?: MuseIssueType;
  }): Promise<{ issue: MuseIssue }> {
    const res = await this.request("/issues", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    return parseJson(res);
  }

  /** 删除一条还没开过会话的待办事项。 */
  async deleteIssue(id: string): Promise<{ ok: true }> {
    const res = await this.request(`/issues/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    return parseJson(res);
  }

  async updateIssue(
    id: string,
    patch: {
      title?: string;
      description?: string;
      priority?: MuseIssuePriority;
      type?: MuseIssueType;
    },
  ): Promise<{ issue: MuseIssue }> {
    const res = await this.request(`/issues/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    });
    return parseJson(res);
  }

  async completeIssue(
    id: string,
    note: string,
  ): Promise<{ issue: MuseIssue }> {
    const res = await this.request(
      `/issues/${encodeURIComponent(id)}/complete`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ note }),
      },
    );
    return parseJson(res);
  }

  async undoIssueClose(id: string): Promise<{ issue: MuseIssue }> {
    const res = await this.request(
      `/issues/${encodeURIComponent(id)}/undo-close`,
      { method: "POST" },
    );
    return parseJson(res);
  }

  async cancelIssue(id: string, note: string): Promise<{ issue: MuseIssue }> {
    const res = await this.request(
      `/issues/${encodeURIComponent(id)}/cancel`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ note }),
      },
    );
    return parseJson(res);
  }

  async listAutomations(): Promise<{ automations: MuseAutomation[] }> {
    const res = await this.request("/automations");
    return parseJson(res);
  }

  async getAutomation(id: string): Promise<{ automation: MuseAutomation }> {
    const res = await this.request(`/automations/${encodeURIComponent(id)}`);
    return parseJson(res);
  }

  async createAutomation(
    body: MuseAutomationPatch = {},
  ): Promise<{ automation: MuseAutomation }> {
    const res = await this.request("/automations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return parseJson(res);
  }

  async patchAutomation(
    id: string,
    patch: MuseAutomationPatch,
  ): Promise<{ automation: MuseAutomation }> {
    const res = await this.request(`/automations/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    });
    return parseJson(res);
  }

  async enableAutomation(id: string): Promise<{ automation: MuseAutomation }> {
    const res = await this.request(
      `/automations/${encodeURIComponent(id)}/enable`,
      { method: "POST" },
    );
    return parseJson(res);
  }

  async disableAutomation(id: string): Promise<{ automation: MuseAutomation }> {
    const res = await this.request(
      `/automations/${encodeURIComponent(id)}/disable`,
      { method: "POST" },
    );
    return parseJson(res);
  }

  async deleteAutomation(id: string): Promise<{ ok: true }> {
    const res = await this.request(`/automations/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    return parseJson(res);
  }

  async runAutomation(id: string): Promise<{ run: MuseAutomationRun }> {
    const res = await this.request(
      `/automations/${encodeURIComponent(id)}/run`,
      { method: "POST" },
    );
    return parseJson(res);
  }

  async listAutomationRuns(
    id: string,
  ): Promise<{ runs: MuseAutomationRun[] }> {
    const res = await this.request(
      `/automations/${encodeURIComponent(id)}/runs`,
    );
    return parseJson(res);
  }

  async stopAutomationRun(
    runId: string,
  ): Promise<{ ok: true } | { run: MuseAutomationRun }> {
    const res = await this.request(
      `/automations/runs/${encodeURIComponent(runId)}/stop`,
      { method: "POST" },
    );
    return parseJson(res);
  }

  async getSession(id: string): Promise<MuseSession> {
    const res = await this.request(`/sessions/${encodeURIComponent(id)}`);
    return parseJson(res);
  }

  async openPlanningSession(
    id: string,
    body: {
      workdir: string;
      worktreeEnabled: boolean;
      baseBranch?: string;
      worktreeName?: string;
      worktreeBranch?: string;
      worktreeRepoRoot?: string;
      agentMode?: "single" | "split";
    },
  ): Promise<{ sessionId: string; workdir: string }> {
    const res = await this.request(
      `/issues/${encodeURIComponent(id)}/planning-session`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    return parseJson(res);
  }

  async setIssueItems(
    id: string,
    items: Array<{
      id?: string;
      content: string;
      status?: MuseChecklistItemStatus;
    }>,
  ): Promise<{ issue: MuseIssue }> {
    const res = await this.request(
      `/issues/${encodeURIComponent(id)}/items`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ items }),
      },
    );
    return parseJson(res);
  }

  async dispatchIssue(
    id: string,
    input: { itemId: string; prompt?: string },
  ): Promise<{ executionSessionId: string }> {
    const res = await this.request(
      `/issues/${encodeURIComponent(id)}/dispatch`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      },
    );
    return parseJson(res);
  }

  async getScenarioModels(): Promise<MuseScenarioModels> {
    const res = await this.request("/scenarios/models");
    return parseJson(res);
  }

  async putScenarioModels(payload: {
    version?: number;
    models: Partial<MuseScenarioModels["models"]>;
    repl?: Partial<Record<MuseScenarioKey, boolean>>;
  }): Promise<MuseScenarioModels> {
    const res = await this.request("/scenarios/models", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    return parseJson(res);
  }

  async getAssistantSession(): Promise<{
    sessionId: string;
    title: string;
    workdir: string;
    working: boolean;
    compacting?: boolean;
  }> {
    const res = await this.request("/assistant/session");
    return parseJson(res);
  }

  async listAssistantQueue(): Promise<{
    items: Array<{
      type: "chat" | "issue" | "automation" | "permission";
      title: string;
      retry?: true;
      active?: true;
    }>;
  }> {
    const res = await this.request("/assistant/queue");
    return parseJson(res);
  }

  async listAssistantMessages(query?: {
    before?: string;
    limit?: number;
  }): Promise<{
    messages: Array<{
      id: string;
      at: number;
      role: "user" | "assistant";
      message: string;
      issueId?: string;
    }>;
    hasMore: boolean;
  }> {
    const params = new URLSearchParams();
    if (query?.before) params.set("before", query.before);
    if (query?.limit) params.set("limit", String(query.limit));
    const qs = params.toString();
    const res = await this.request(
      `/assistant/messages${qs ? `?${qs}` : ""}`,
    );
    return parseJson(res);
  }

  async clearAssistantMessages(): Promise<{ ok: true }> {
    const res = await this.request("/assistant/clear", { method: "POST" });
    return parseJson(res);
  }

  async getAssistantHandoff(): Promise<AssistantHandoffState> {
    const res = await this.request("/assistant/handoff");
    return parseJson(res);
  }

  async setAssistantHandoff(patch: {
    enabled?: boolean;
    hour?: number;
  }): Promise<AssistantHandoffState> {
    const res = await this.request("/assistant/handoff", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    });
    return parseJson(res);
  }

  async runAssistantHandoff(): Promise<AssistantHandoffRunResult> {
    const res = await this.request("/assistant/handoff/run", {
      method: "POST",
    });
    return parseJson(res);
  }

  async sendAssistantMessage(
    message: string,
    images?: Array<{ data: string; mediaType: string }>,
  ): Promise<{
    id: string;
    at: number;
    role: "user" | "assistant";
    message: string;
    images?: Array<{ data: string; mediaType: string }>;
  }> {
    const res = await this.request("/assistant/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message,
        ...(images && images.length > 0 ? { images } : {}),
      }),
    });
    return parseJson(res);
  }

  async getMemoryDream(): Promise<MemoryDreamState> {
    const res = await this.request("/memory-dream");
    return parseJson(res);
  }

  async setMemoryDreamEnabled(
    enabled: boolean,
  ): Promise<{ ok: boolean; enabled: boolean }> {
    const res = await this.request("/memory-dream/enabled", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled }),
    });
    return parseJson(res);
  }

  async runMemoryDream(
    targetId: string,
  ): Promise<{ ok: boolean; started?: boolean; error?: string }> {
    const res = await this.request(
      `/memory-dream/targets/${encodeURIComponent(targetId)}/run`,
      { method: "POST" },
    );
    return parseJson(res);
  }

  async stopMemoryDream(
    targetId: string,
  ): Promise<{ ok: boolean; stopped: boolean }> {
    const res = await this.request(
      `/memory-dream/targets/${encodeURIComponent(targetId)}/stop`,
      { method: "POST" },
    );
    return parseJson(res);
  }

  async adoptMemoryDreamRun(
    runId: string,
    allowWarnings = false,
  ): Promise<{
    ok: boolean;
    error?: string;
    backupPath?: string;
    lint?: unknown;
  }> {
    const res = await this.request(
      `/memory-dream/runs/${encodeURIComponent(runId)}/adopt`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ allowWarnings }),
      },
    );
    const body = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      backupPath?: string;
      lint?: unknown;
    };
    if (!res.ok) {
      return { ok: false, error: body.error ?? res.statusText, lint: body.lint };
    }
    return { ok: true, ...body };
  }

  async getMemoryDreamLearning(): Promise<{
    workdir: string;
    memory: Array<{ name: string; content: string }>;
    rules: Array<{ name: string; description: string; content: string }>;
    skills: Array<{ name: string; description: string; content: string }>;
  }> {
    const res = await this.request("/memory-dream/learning");
    return parseJson(res);
  }

  async resetMemoryDreamLearning(
    targetId: string,
  ): Promise<{ ok: boolean; removed?: boolean; backupPath?: string; error?: string }> {
    const res = await this.request(
      `/memory-dream/targets/${encodeURIComponent(targetId)}/reset-learning`,
      { method: "POST" },
    );
    return parseJson(res);
  }

  async updateMemoryDreamTarget(
    targetId: string,
    patch: { model?: string; cadence?: "daily" | "weekly" | "monthly"; hour?: number },
  ): Promise<{ ok: boolean; target: MemoryDreamTargetView }> {
    const res = await this.request(
      `/memory-dream/targets/${encodeURIComponent(targetId)}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
      },
    );
    return parseJson(res);
  }

  async adoptMemoryDreamSkill(
    runId: string,
    name: string,
  ): Promise<{ ok: boolean; error?: string; backupPath?: string }> {
    const res = await this.request(
      `/memory-dream/runs/${encodeURIComponent(runId)}/skills/${encodeURIComponent(name)}/adopt`,
      { method: "POST" },
    );
    return parseJson(res);
  }

  async rejectMemoryDreamDraft(
    runId: string,
    kind: "rule" | "skill",
    name: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await this.request(
      `/memory-dream/runs/${encodeURIComponent(runId)}/reject`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, name }),
      },
    );
    return parseJson(res);
  }

  async adoptMemoryDreamRule(
    runId: string,
    name: string,
  ): Promise<{ ok: boolean; error?: string; backupPath?: string; effective?: string }> {
    const res = await this.request(
      `/memory-dream/runs/${encodeURIComponent(runId)}/rules/${encodeURIComponent(name)}/adopt`,
      { method: "POST" },
    );
    return parseJson(res);
  }

  async getMemoryDreamReport(runId: string): Promise<MemoryDreamReport> {
    const res = await this.request(
      `/memory-dream/runs/${encodeURIComponent(runId)}/report`,
    );
    return parseJson(res);
  }

  async discardMemoryDreamRun(
    runId: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await this.request(
      `/memory-dream/runs/${encodeURIComponent(runId)}`,
      { method: "DELETE" },
    );
    return parseJson(res);
  }

  async listMemoryDreamBackups(
    targetId: string,
  ): Promise<{ backups: string[] }> {
    const res = await this.request(
      `/memory-dream/backups?targetId=${encodeURIComponent(targetId)}`,
    );
    return parseJson(res);
  }

  async rollbackMemoryDream(
    targetId: string,
    backupPath: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await this.request("/memory-dream/rollback", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetId, backupPath }),
    });
    return parseJson(res);
  }
}

export type MemoryDreamRunStatus =
  | "running"
  | "succeeded"
  | "failed"
  | "skipped";

export interface MemoryDreamRunView {
  id: string;
  targetId: string;
  status: MemoryDreamRunStatus;
  trigger?: "schedule" | "manual";
  skipReason?: string;
  startedAt: number;
  endedAt?: number;
  draftDir?: string;
  draftReady: boolean;
  summary?: { files: number; orphans: number; indexChars: number };
  error?: string;
  skillError?: string;
  autoAdoptedAt?: number;
  autoAdoptError?: string;
  adoptedAt?: number;
  discardedAt?: number;
  fallbackIndex?: boolean;
  /** Transcripts still pending after this run; 0/undefined means fully caught up. */
  pending?: number;
  progress?: MemoryDreamProgress;
  learning?: { rules: number; skills: number };
  lint?: {
    ok: boolean;
    orphans: number;
    overCap: number;
    dangling: number;
    indexChars: number;
    indexLines: number;
  };
}

export interface MemoryDreamTargetView {
  id: string;
  kind: "assistant" | "project";
  workdir: string;
  label: string;
  enabled: boolean;
  mode: "draft" | "auto";
  cadence: "daily" | "weekly" | "monthly";
  hour?: number;
  model?: string;
  lastRunAt?: number;
  lastAttemptAt?: number;
  lastStatus?: MemoryDreamRunStatus;
  lastSummary?: { files: number; orphans: number; indexChars: number };
  consecutiveFailures: number;
}

export interface MemoryDreamProgress {
  phase:
    | "copy"
    | "export"
    | "analyze"
    | "organize"
    | "repair"
    | "skills"
    | "lint"
    | "done";
  index?: number;
  total?: number;
  /** Whole backlog when the run started; larger than `total` when it was capped. */
  pending?: number;
  detail?: string;
  startedAt: number;
  updatedAt: number;
}

export interface MemoryFileMeta {
  file: string;
  bytes: number;
  type: string;
  name: string;
  description: string;
}

export interface MemoryDreamLintView {
  ok: boolean;
  orphans: number;
  overCap: number;
  dangling: number;
  badFrontmatter?: number;
  badType?: number;
  indexChars: number;
  indexLines: number;
}

export interface MemoryDreamSkillView {
  name: string;
  description: string;
  action: "create" | "update";
  intent?: string;
  improves?: string;
  evidence: Array<{ day?: string; quote?: string; episodeId?: string }>;
  confidence: number;
  explicit?: boolean;
  occurrenceDays?: number;
  content: string;
  exists: boolean;
  adopted: boolean;
  lint: { ok: boolean; issues: string[] };
}

export interface MemoryDreamRuleView {
  name: string;
  action?: "create" | "update";
  description: string;
  text: string;
  intent?: string;
  evidence: Array<{ day?: string; quote?: string; episodeId?: string }>;
  confidence: number;
  explicit?: boolean;
  occurrenceDays?: number;
  exists: boolean;
  adopted: boolean;
  lint: { ok: boolean; issues: string[] };
}

export interface MemoryDreamReport {
  report: string;
  transcripts?: number;
  skills: MemoryDreamSkillView[];
  rules: MemoryDreamRuleView[];
  draftLint?: MemoryDreamLintView;
  liveLint?: MemoryDreamLintView;
  durationMs?: number;
  counts: {
    added: number;
    changed: number;
    removed: number;
    conflicts: number;
    skills: number;
    rules: number;
  };
  added: MemoryFileMeta[];
  changed: Array<MemoryFileMeta & { beforeBytes: number }>;
  removed: MemoryFileMeta[];
}

export interface MemoryDreamState {
  enabled: boolean;
  targets: MemoryDreamTargetView[];
  runs: MemoryDreamRunView[];
}
