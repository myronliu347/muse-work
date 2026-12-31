import { useEffect, useMemo, useState } from "react";
import type {
  MuseApiClient,
  MuseIssue,
  MuseIssueWorkerWorktree,
} from "../../muse/apiClient";
import type { DesktopSessionEntry } from "../../types";
import { displayHomePath } from "../../utils/filePathDisplay";
import { ConfirmDialog } from "../dialogs/ConfirmDialog";
import { Tooltip } from "../shared/Tooltip";
import type { ConversationTab } from "../desktop/botWorkspace";

type FollowIssue = Pick<
  MuseIssue,
  "id" | "title" | "followMode" | "followSessionId"
>;

export interface IssueFollowModeSwitchProps {
  issue: FollowIssue;
  api: MuseApiClient;
  /** Ordinary sessions that could become the manual follow session. */
  candidateSessions?: DesktopSessionEntry[];
  recentWorkdirs?: string[];
  onUpdated: (issue: MuseIssue, session?: { id: string }) => void;
  onOpenManualSession: (tab: ConversationTab) => void;
  onFocusAssistant?: () => void;
  onError?: (message: string) => void;
  /** Closed Issues keep their binding viewable but cannot switch mode. */
  disabled?: boolean;
}

type Phase = "confirm" | "bind" | null;

const NEW_SESSION = "__new__";

/** Filled chat bubble with cutout dots for opening the bound follow session. */
function FollowSessionGlyph() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M3.2 2.6h9.6A2.2 2.2 0 0 1 15 4.8v4.9a2.2 2.2 0 0 1-2.2 2.2H8.4l-3.2 2.4v-2.4h-2A2.2 2.2 0 0 1 1 9.7V4.8a2.2 2.2 0 0 1 2.2-2.2Zm2 3.2a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8Zm2.8 0a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8Zm2.8 0a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8Z"
      />
    </svg>
  );
}

export function IssueFollowModeSwitch({
  issue,
  api,
  candidateSessions = [],
  recentWorkdirs = [],
  onUpdated,
  onOpenManualSession,
  onFocusAssistant,
  onError,
  disabled = false,
}: IssueFollowModeSwitchProps) {
  const [phase, setPhase] = useState<Phase>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sessionChoice, setSessionChoice] = useState(NEW_SESSION);
  const [workdir, setWorkdir] = useState(recentWorkdirs[0] ?? "");
  const [useWorktree, setUseWorktree] = useState(false);
  const [worktreeName, setWorktreeName] = useState("");
  const [worktreeBranch, setWorktreeBranch] = useState("");
  const [worktreeBase, setWorktreeBase] = useState("");
  const [worktreeRepo, setWorktreeRepo] = useState("");

  const manual = issue.followMode === "manual";
  useEffect(() => {
    if (disabled) setMenuOpen(false);
  }, [disabled]);
  const candidates = useMemo(
    () => candidateSessions.filter((session) => Boolean(session.sessionId)),
    [candidateSessions],
  );

  const fail = (message: string) => {
    setError(message);
    onError?.(message);
  };

  const openManual = (
    sessionId: string,
    session?: { title?: string; workdir?: string },
  ) => {
    const known = candidates.find((item) => item.sessionId === sessionId);
    onOpenManualSession({
      sessionId,
      kind: "manual",
      issueId: issue.id,
      title: session?.title || known?.title || issue.title,
      ...(session?.workdir || known?.workdir || workdir
        ? { workdir: session?.workdir || known?.workdir || workdir }
        : {}),
    });
  };

  const runSwitch = async (
    mode: "assistant" | "manual",
    binding?: {
      sessionId?: string;
      workdir?: string;
      worktree?: MuseIssueWorkerWorktree;
    },
  ) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.setIssueFollowMode(issue.id, { mode, ...binding });
      onUpdated(result.issue, result.session);
      setPhase(null);
      if (mode === "assistant") {
        onFocusAssistant?.();
      } else {
        const sid = binding?.sessionId ?? result.session?.id;
        if (sid) {
          openManual(sid, result.session);
        }
      }
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const beginManual = () => {
    setError(null);
    if (manual) {
      if (issue.followSessionId) openManual(issue.followSessionId);
      else setPhase("bind");
      return;
    }
    setPhase("confirm");
  };

  const confirmBind = () => {
    if (sessionChoice !== NEW_SESSION) {
      void runSwitch("manual", { sessionId: sessionChoice });
      return;
    }
    const path = workdir.trim();
    if (!path) return;
    if (useWorktree) {
      if (!worktreeName.trim() || !worktreeBranch.trim() || !worktreeRepo.trim()) {
        setError("工作树需要名称、分支和仓库根目录");
        return;
      }
      void runSwitch("manual", {
        workdir: path,
        worktree: {
          name: worktreeName.trim(),
          branch: worktreeBranch.trim(),
          ...(worktreeBase.trim() ? { baseBranch: worktreeBase.trim() } : {}),
          repoRoot: worktreeRepo.trim(),
        },
      });
      return;
    }
    void runSwitch("manual", { workdir: path });
  };

  const bindDisabled =
    busy ||
    (sessionChoice === NEW_SESSION &&
      (!workdir.trim() ||
        (useWorktree &&
          (!worktreeName.trim() ||
            !worktreeBranch.trim() ||
            !worktreeRepo.trim()))));

  return (
    <div className="issue-follow" data-testid="issue-follow-switch">
      {!disabled ? (
        <>
      <Tooltip
        text={`跟进方式：${manual ? "人工跟进" : "助手跟进"}`}
        position="bottom"
        wrap={false}
      >
        <button
          type="button"
          className="issue-icon-button issue-follow-trigger"
          data-testid="issue-follow-menu"
          data-mode={manual ? "manual" : "assistant"}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label={`跟进方式：${manual ? "人工跟进" : "助手跟进"}`}
          disabled={busy || disabled}
          onClick={() => setMenuOpen((value) => !value)}
        >
          <i className="codicon codicon-arrow-swap" aria-hidden="true" />
        </button>
      </Tooltip>
      {menuOpen ? (
        <>
          <button
            type="button"
            className="issue-follow-popover-backdrop"
            aria-label="关闭跟进方式菜单"
            tabIndex={-1}
            onClick={() => setMenuOpen(false)}
          />
          <div
            className="issue-follow-popover"
            role="menu"
            aria-label="跟进方式"
            data-testid="issue-follow-menu-content"
          >
            <div className="issue-follow-popover-label">跟进方式</div>
            <button
              type="button"
              role="menuitemradio"
              aria-checked={!manual}
              className="issue-follow-menu-item"
              data-testid="issue-follow-assistant"
              disabled={busy || disabled || !manual}
              onClick={() => {
                setMenuOpen(false);
                if (manual) void runSwitch("assistant");
              }}
            >
              <span className="issue-follow-menu-mark" aria-hidden="true">
                {!manual ? "✓" : ""}
              </span>
              助手跟进
            </button>
            <button
              type="button"
              role="menuitemradio"
              aria-checked={manual}
              className="issue-follow-menu-item"
              data-testid="issue-follow-manual"
              disabled={busy || disabled || manual}
              onClick={() => {
                setMenuOpen(false);
                beginManual();
              }}
            >
              <span className="issue-follow-menu-mark" aria-hidden="true">
                {manual ? "✓" : ""}
              </span>
              人工跟进
            </button>
          </div>
        </>
      ) : null}

        </>
      ) : null}
      {!disabled && manual && issue.followSessionId ? (
        <Tooltip text="打开人工跟进会话" position="bottom" wrap={false}>
          <button
            type="button"
            className="issue-icon-button"
            data-testid="issue-open-manual-session"
            aria-label="打开人工跟进会话"
            onClick={() => openManual(issue.followSessionId!)}
          >
            <FollowSessionGlyph />
          </button>
        </Tooltip>
      ) : null}
      {manual && !issue.followSessionId && !disabled ? (
        <Tooltip text="选择人工跟进会话" position="bottom" wrap={false}>
          <button
            type="button"
            className="issue-icon-button"
            data-testid="issue-bind-manual-session"
            aria-label="选择人工跟进会话"
            onClick={() => setPhase("bind")}
          >
            <i className="codicon codicon-comment-add" aria-hidden="true" />
          </button>
        </Tooltip>
      ) : null}
      {error && !phase ? (
        <div className="issue-error" role="alert">
          {error}
        </div>
      ) : null}

      {phase === "confirm" ? (
        <ConfirmDialog
          title="切换到人工跟进？"
          description="切换后由绑定的人工跟进会话跟进，助手不再接收这个问题后续的工作会话事件。"
          confirmText={busy ? "切换中…" : "确认切换"}
          confirmDisabled={busy}
          onCancel={() => setPhase(null)}
          onConfirm={() => {
            if (issue.followSessionId) {
              void runSwitch("manual");
            } else {
              setPhase("bind");
            }
          }}
        >
          <p className="issue-follow-confirm-sub">
            进行中的工作会话不受影响；你仍可以随时切回助手跟进。
          </p>
        </ConfirmDialog>
      ) : null}

      {phase === "bind" ? (
        <ConfirmDialog
          title="选择人工跟进会话"
          description="选一个未绑定其他事项的已有会话，或用工作目录新建一个会话来跟进这个事项。"
          confirmText={busy ? "绑定中…" : "确认绑定"}
          confirmDisabled={bindDisabled}
          onCancel={() => setPhase(null)}
          onConfirm={confirmBind}
        >
          <div className="issue-follow-bind" data-testid="issue-follow-bind">
            <label className="issue-follow-field">
              <span>已有会话</span>
              <select
                data-testid="issue-follow-session-select"
                value={sessionChoice}
                onChange={(event) => setSessionChoice(event.target.value)}
              >
                <option value={NEW_SESSION}>新建会话（用下面的工作目录）</option>
                {candidates.map((session) => (
                  <option key={session.sessionId} value={session.sessionId}>
                    {session.title} · {displayHomePath(session.workdir ?? "")}
                  </option>
                ))}
              </select>
            </label>
            {sessionChoice === NEW_SESSION ? (
              <>
                <label className="issue-follow-field">
                  <span>工作目录</span>
                  <input
                    data-testid="issue-follow-workdir"
                    list="issue-follow-workdirs"
                    value={workdir}
                    placeholder="/path/to/project"
                    onChange={(event) => setWorkdir(event.target.value)}
                  />
                  <datalist id="issue-follow-workdirs">
                    {recentWorkdirs.map((path) => (
                      <option key={path} value={path} />
                    ))}
                  </datalist>
                </label>
                <label className="issue-follow-checkbox">
                  <input
                    type="checkbox"
                    data-testid="issue-follow-use-worktree"
                    checked={useWorktree}
                    onChange={(event) => setUseWorktree(event.target.checked)}
                  />
                  <span>在工作树中新建会话（可选）</span>
                </label>
                {useWorktree ? (
                  <div className="issue-follow-worktree">
                    <label className="issue-follow-field">
                      <span>名称</span>
                      <input
                        data-testid="issue-follow-worktree-name"
                        value={worktreeName}
                        onChange={(event) => setWorktreeName(event.target.value)}
                      />
                    </label>
                    <label className="issue-follow-field">
                      <span>分支</span>
                      <input
                        data-testid="issue-follow-worktree-branch"
                        value={worktreeBranch}
                        onChange={(event) => setWorktreeBranch(event.target.value)}
                      />
                    </label>
                    <label className="issue-follow-field">
                      <span>基准分支</span>
                      <input
                        data-testid="issue-follow-worktree-base"
                        value={worktreeBase}
                        onChange={(event) => setWorktreeBase(event.target.value)}
                      />
                    </label>
                    <label className="issue-follow-field">
                      <span>仓库根目录</span>
                      <input
                        data-testid="issue-follow-worktree-repo"
                        value={worktreeRepo}
                        onChange={(event) => setWorktreeRepo(event.target.value)}
                      />
                    </label>
                  </div>
                ) : null}
              </>
            ) : null}
            {error ? (
              <div className="issue-error" role="alert">
                {error}
              </div>
            ) : null}
          </div>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

export default IssueFollowModeSwitch;
