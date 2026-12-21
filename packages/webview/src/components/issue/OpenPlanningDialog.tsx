import React, { useEffect, useRef, useState } from "react";
import { Select } from "@radix-ui/themes";
import type { MuseApiClient } from "../../muse/apiClient";
import "../../styles/ConfirmDialog.css";
import "../../styles/NewIssueDialog.css";
import "../../styles/OpenPlanningDialog.css";
import { bodyPortal, getOverlayHost } from "../../utils/bodyPortal";
import { getHostCapabilities } from "../../muse/hostCapabilities";
import { pickServerDirectory } from "../../muse/serverDirPicker";
import {
  displayHomeInText,
  displayHomePath,
} from "../../utils/filePathDisplay";

export const PICK_DIRECTORY_TIMEOUT_MS = 15_000;

export type PostToHost = (msg: Record<string, unknown>) => void;

export type WorktreeCreated = {
  name: string;
  path: string;
  branch: string;
  baseBranch: string;
  repoRoot: string;
};

export type GitBranchesResult = {
  branches: string[];
  current: string | null;
};

export interface OpenPlanningDialogProps {
  issueId: string;
  api: MuseApiClient;
  postToHost: PostToHost;
  onOpened: (result: { sessionId: string; workdir: string }) => void;
  onCancel: () => void;
  /** Recent project directories from the desktop host; click to fill workdir. */
  recentWorkdirs?: string[];
  /** Injectable for tests; default uses `desktopPickDirectory` (15s timeout). */
  pickDirectory?: () => Promise<string | null>;
  /** Injectable for tests; default uses `desktopListGitBranches`. */
  listBranches?: (workdir: string) => Promise<GitBranchesResult | null>;
}

const NOT_GIT_HINT = "非 git 目录，开关无效，将直接在该目录执行";
const WORKTREE_TIMEOUT_ERROR = "创建 worktree 超时";

type AgentMode = "single" | "split";

function isNotGitError(error: string): boolean {
  return /not a git repository|not a git repo|不是 git|非 git/i.test(error);
}

/** List git branches via Electron; timeout / non-git → null. */
export function listBranchesViaHost(
  postToHost: PostToHost,
  workdir: string,
): Promise<GitBranchesResult | null> {
  if (!getHostCapabilities().gitPanel) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      window.removeEventListener("message", onMessage);
      resolve(null);
    }, PICK_DIRECTORY_TIMEOUT_MS);
    const onMessage = (event: MessageEvent) => {
      const msg = event.data as {
        command?: string;
        workdir?: string;
        paneId?: string;
        result?: GitBranchesResult | null;
      };
      if (msg?.command !== "desktopGitBranches") return;
      // Composer panes poll with paneId; those replies must not resolve this dialog.
      if (typeof msg.paneId === "string" && msg.paneId) return;
      if (msg.workdir !== workdir) return;
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(msg.result ?? null);
    };
    window.addEventListener("message", onMessage);
    postToHost({ command: "desktopListGitBranches", workdir });
  });
}

/** Pick a directory via Electron; canceled/timeout → null. */
export function pickDirectoryViaHost(
  postToHost: PostToHost,
  initialPath?: string,
): Promise<string | null> {
  if (!getHostCapabilities().nativeDialogs) {
    return pickServerDirectory(initialPath);
  }
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      window.removeEventListener("message", onMessage);
      resolve(null);
    }, PICK_DIRECTORY_TIMEOUT_MS);
    const onMessage = (event: MessageEvent) => {
      const msg = event.data as { command?: string; path?: string };
      if (msg?.command !== "desktopPickDirectoryResult") return;
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(typeof msg.path === "string" && msg.path ? msg.path : null);
    };
    window.addEventListener("message", onMessage);
    postToHost({
      command: "desktopPickDirectory",
      ...(initialPath ? { workdir: initialPath } : {}),
    });
  });
}

function createWorktreeViaHost(
  postToHost: PostToHost,
  opts: { workdir: string; baseBranch?: string },
  signal?: AbortSignal,
): Promise<
  | { ok: true; worktree: WorktreeCreated }
  | { ok: false; error: string; aborted?: boolean }
> {
  if (!getHostCapabilities().gitPanel) {
    return Promise.resolve({ ok: false, error: "浏览器端暂不支持创建 worktree" });
  }
  const requestId = `wt_${Math.random().toString(36).slice(2, 10)}`;
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ ok: false, error: "aborted", aborted: true });
      return;
    }

    const cleanup = () => {
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      signal?.removeEventListener("abort", onAbort);
    };

    const finish = (
      result:
        | { ok: true; worktree: WorktreeCreated }
        | { ok: false; error: string; aborted?: boolean },
    ) => {
      cleanup();
      resolve(result);
    };

    const onAbort = () => {
      finish({ ok: false, error: "aborted", aborted: true });
    };

    const timer = window.setTimeout(() => {
      finish({ ok: false, error: WORKTREE_TIMEOUT_ERROR });
    }, PICK_DIRECTORY_TIMEOUT_MS);

    const onMessage = (event: MessageEvent) => {
      const msg = event.data as {
        command?: string;
        requestId?: string;
        error?: string;
        name?: string;
        path?: string;
        branch?: string;
        baseBranch?: string;
        repoRoot?: string;
      };
      if (msg?.command !== "desktopWorktreeCreated") return;
      if (msg.requestId !== requestId) return;
      if (typeof msg.error === "string" && msg.error) {
        finish({ ok: false, error: msg.error });
        return;
      }
      if (
        typeof msg.name === "string" &&
        typeof msg.path === "string" &&
        typeof msg.branch === "string" &&
        typeof msg.repoRoot === "string"
      ) {
        finish({
          ok: true,
          worktree: {
            name: msg.name,
            path: msg.path,
            branch: msg.branch,
            baseBranch:
              typeof msg.baseBranch === "string" ? msg.baseBranch : "HEAD",
            repoRoot: msg.repoRoot,
          },
        });
        return;
      }
      finish({ ok: false, error: "创建 worktree 返回不完整" });
    };

    signal?.addEventListener("abort", onAbort);
    window.addEventListener("message", onMessage);
    postToHost({
      command: "desktopCreateWorktree",
      workdir: opts.workdir,
      baseBranch: opts.baseBranch,
      requestId,
    });
  });
}

/**
 * Modal to bind an Issue session: pick workdir, work mode, optional worktree.
 * Mode is written once and cannot be changed later. The worktree is created
 * through the host bridge's server API.
 */
export const OpenPlanningDialog: React.FC<OpenPlanningDialogProps> = ({
  issueId,
  api,
  postToHost,
  onOpened,
  onCancel,
  recentWorkdirs = [],
  pickDirectory,
  listBranches,
}) => {
  const [workdir, setWorkdir] = useState("");
  const [agentMode, setAgentMode] = useState<AgentMode>("single");
  const [worktreeEnabled, setWorktreeEnabled] = useState(false);
  const [baseBranch, setBaseBranch] = useState("");
  const [gitBranches, setGitBranches] = useState<string[]>([]);
  /** 选中的目录是不是 git 仓库；null = 还没选或正在探测。 */
  const [gitRepo, setGitRepo] = useState<boolean | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelledRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    cancelledRef.current = false;
    const ac = new AbortController();
    abortRef.current = ac;
    return () => {
      cancelledRef.current = true;
      ac.abort();
      abortRef.current = null;
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      if (!submitting) onCancel();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onCancel, submitting]);

  const applyWorkdir = (path: string) => {
    setWorkdir(path);
    setBaseBranch("");
    setGitBranches([]);
    // 不把 gitRepo 清成 null：探测结果回来前保留上一次的结论，
    // 否则 worktree 那行会先消失再出现，弹窗跟着上下跳。
    setError(null);
  };

  const handlePick = async () => {
    setError(null);
    const pick =
      pickDirectory ??
      (() => pickDirectoryViaHost(postToHost, workdir.trim() || undefined));
    const path = await pick();
    if (cancelledRef.current) return;
    if (path) applyWorkdir(path);
  };

  useEffect(() => {
    const path = workdir.trim();
    if (!path) {
      setGitBranches([]);
      setGitRepo(null);
      return;
    }
    let cancelled = false;
    const load = listBranches ?? ((wd: string) => listBranchesViaHost(postToHost, wd));
    void load(path).then((result) => {
      if (cancelled) return;
      const branches = result?.branches ?? [];
      setGitBranches(branches);
      // 只有确认是 git 仓库才给 worktree 开关；非 git / 超时都不显示。
      setGitRepo(Boolean(result));
      const preferred = result?.current || branches[0] || "";
      if (preferred) {
        setBaseBranch((prev) => prev || preferred);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [workdir, listBranches, postToHost]);

  // 换到非 git 目录时，把已经打开的 worktree 开关收回去。
  useEffect(() => {
    if (gitRepo !== true) setWorktreeEnabled(false);
  }, [gitRepo]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const path = workdir.trim();
    if (!path || submitting) return;
    setSubmitting(true);
    setError(null);
    const branch = baseBranch.trim() || undefined;
    let sessionWorkdir = path;
    let enabled = worktreeEnabled;
    let worktreeName: string | undefined;
    let worktreeBranch: string | undefined;
    let worktreeRepoRoot: string | undefined;
    let resolvedBase = branch;

    if (worktreeEnabled) {
      const created = await createWorktreeViaHost(
        postToHost,
        {
          workdir: path,
          baseBranch: branch,
        },
        abortRef.current?.signal,
      );
      if (cancelledRef.current || (!created.ok && created.aborted)) return;
      if (!created.ok) {
        if (isNotGitError(created.error)) {
          enabled = false;
          setError(NOT_GIT_HINT);
        } else {
          setError(`创建 worktree 失败：${created.error}`);
          setSubmitting(false);
          return;
        }
      } else {
        sessionWorkdir = created.worktree.path;
        worktreeName = created.worktree.name;
        worktreeBranch = created.worktree.branch;
        worktreeRepoRoot = created.worktree.repoRoot;
        resolvedBase = created.worktree.baseBranch;
      }
    }

    try {
      const result = await api.openPlanningSession(issueId, {
        workdir: sessionWorkdir,
        worktreeEnabled: enabled,
        agentMode,
        ...(resolvedBase ? { baseBranch: resolvedBase } : {}),
        ...(worktreeName ? { worktreeName } : {}),
        ...(worktreeBranch ? { worktreeBranch } : {}),
        ...(worktreeRepoRoot ? { worktreeRepoRoot } : {}),
      });
      if (cancelledRef.current) return;
      onOpened(result);
    } catch (err) {
      if (cancelledRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
      setSubmitting(false);
    }
  };

  return bodyPortal(
    <div
      className="confirm-dialog-overlay"
      data-testid="open-planning-dialog-overlay"
    >
      <form
        className="confirm-dialog new-issue-dialog open-planning-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="打开会话"
        onSubmit={handleSubmit}
      >
        <div className="new-issue-dialog-head">
          <div className="confirm-dialog-title">打开会话</div>
          <p className="new-issue-dialog-lead">
            {agentMode === "single"
              ? "选定工作目录后在本会话规划并改代码"
              : "选定工作目录后再开始规划；改代码会派发到执行会话"}
          </p>
        </div>
        <fieldset className="open-planning-mode" data-testid="open-planning-mode">
          <legend className="new-issue-label">工作模式（打开后不可更改）</legend>
          <label className="open-planning-mode-option">
            <input
              type="radio"
              name="open-planning-agent-mode"
              value="single"
              checked={agentMode === "single"}
              onChange={() => setAgentMode("single")}
              data-testid="open-planning-mode-single"
              disabled={submitting}
            />
            <span>
              <span className="open-planning-switch-title">默认</span>
              <span className="open-planning-hint">
                在本会话里直接规划、改代码，不另开规划会话
              </span>
            </span>
          </label>
          <label className="open-planning-mode-option">
            <input
              type="radio"
              name="open-planning-agent-mode"
              value="split"
              checked={agentMode === "split"}
              onChange={() => setAgentMode("split")}
              data-testid="open-planning-mode-split"
              disabled={submitting}
            />
            <span>
              <span className="open-planning-switch-title">规划 + 执行</span>
              <span className="open-planning-hint">
                先开规划会话定方案和清单，改代码再派到执行会话。适用于新需求开发，
                或问题还不清晰、要先摸清方向的时候
              </span>
            </span>
          </label>
        </fieldset>
        <div className="new-issue-field">
          <span className="new-issue-label">工作目录</span>
          <button
            type="button"
            className={`open-planning-pick${workdir ? " has-path" : ""}`}
            data-testid="open-planning-pick-directory"
            onClick={() => void handlePick()}
            disabled={submitting}
          >
            <span className="codicon codicon-folder" aria-hidden="true" />
            <span
              className="open-planning-workdir"
              data-testid="open-planning-workdir"
              title={workdir ? displayHomePath(workdir) : undefined}
            >
              {workdir ? displayHomePath(workdir) : "选择项目目录…"}
            </span>
          </button>
          {recentWorkdirs.length > 0 ? (
            <div
              className="open-planning-recents"
              data-testid="open-planning-recents"
            >
              <div className="open-planning-recents-label">最近打开</div>
              <ul className="open-planning-recents-list">
                {recentWorkdirs.map((dir) => {
                  const segments = dir.split(/[\\/]/).filter(Boolean);
                  const base = segments.pop() || dir;
                  const selected = workdir === dir;
                  return (
                    <li key={dir}>
                      <button
                        type="button"
                        className={`open-planning-recent-item${selected ? " is-selected" : ""}`}
                        data-testid={`open-planning-recent-${dir}`}
                        title={displayHomePath(dir)}
                        disabled={submitting}
                        onClick={() => applyWorkdir(dir)}
                      >
                        <span
                          className="codicon codicon-folder"
                          aria-hidden="true"
                        />
                        <span className="open-planning-recent-copy">
                          <span className="open-planning-recent-name">{base}</span>
                          <span className="open-planning-recent-path">
                            {displayHomePath(dir)}
                          </span>
                        </span>
                        {selected ? (
                          <i
                            className="codicon codicon-check open-planning-recent-check"
                            aria-hidden="true"
                          />
                        ) : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
        </div>
        {gitRepo === true ? (
          <label className="open-planning-switch-row">
            <span className="open-planning-switch-copy">
              <span className="open-planning-switch-title">独立 worktree</span>
              <span className="open-planning-hint">
                为这件事单开一个 worktree，改动不碰当前目录
              </span>
            </span>
            <span className="open-planning-switch">
              <input
                type="checkbox"
                checked={worktreeEnabled}
                onChange={(e) => setWorktreeEnabled(e.target.checked)}
                data-testid="open-planning-worktree"
                disabled={submitting}
              />
              <span className="open-planning-switch-track" aria-hidden="true" />
            </span>
          </label>
        ) : null}
        {gitRepo === true && worktreeEnabled ? (
          <div className="new-issue-field">
            <span className="new-issue-label">基础分支</span>
            <div className="open-planning-branch-wrap">
              <span className="codicon codicon-git-branch" aria-hidden="true" />
              <Select.Root
                value={baseBranch || gitBranches[0] || ""}
                onValueChange={setBaseBranch}
                disabled={submitting || gitBranches.length === 0}
              >
                <Select.Trigger
                  className="open-planning-branch-trigger"
                  data-testid="open-planning-base-branch"
                  aria-label="基础分支"
                  variant="surface"
                  color="gray"
                  placeholder="读取分支…"
                />
                <Select.Content
                  position="popper"
                  className="open-planning-branch-content"
                  container={getOverlayHost()}
                >
                {gitBranches.map((branch) => (
                  <Select.Item
                    key={branch}
                    value={branch}
                    data-testid={`open-planning-base-branch-${branch}`}
                  >
                    {branch}
                  </Select.Item>
                ))}
                </Select.Content>
              </Select.Root>
            </div>
          </div>
        ) : null}
        {error ? (
          <div className="new-issue-error" data-testid="open-planning-error">
            {displayHomeInText(error)}
          </div>
        ) : null}
        <div className="confirm-dialog-actions">
          <button
            type="button"
            className="confirm-dialog-btn confirm-dialog-btn-cancel"
            data-testid="open-planning-cancel"
            onClick={onCancel}
            disabled={submitting}
          >
            取消
          </button>
          <button
            type="submit"
            className="confirm-dialog-btn confirm-dialog-btn-confirm"
            data-testid="open-planning-submit"
            disabled={submitting || !workdir.trim()}
          >
            打开
          </button>
        </div>
      </form>
    </div>
  );
};

export default OpenPlanningDialog;
