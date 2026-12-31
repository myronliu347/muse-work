import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type {
  MuseApiClient,
  MuseIssue,
  MuseIssueDetail,
  MuseIssueProgressNode,
} from "../../muse/apiClient";
import type { DesktopIssueGroup, DesktopSessionEntry } from "../../types";
import {
  formatIssueClock,
  visibleIssueProgressDetail,
  issueProgressKindLabel,
  shortId,
} from "../../utils/issueFormat";
import { issueStatusLabel } from "../../utils/issueStatusLabel";
import { issueTypeMeta } from "../../utils/issueType";
import { ConfirmDialog } from "../dialogs/ConfirmDialog";
import { Tooltip } from "../shared/Tooltip";
import type { ConversationTab } from "../desktop/botWorkspace";
import { IssueDeliverables } from "./IssueDeliverables";
import { IssueFollowModeSwitch } from "./IssueFollowModeSwitch";
import { IssueMarkdown } from "./IssueMarkdown";
import { IssueProgressTimeline } from "./IssueProgressTimeline";
import { IssueQuestionForm } from "./IssueQuestionForm";
import { IssueTaskList } from "./IssueTaskList";
import { IssueWorkers } from "./IssueWorkers";
import { IssueTypeIcon } from "./IssueTypeIcon";
import "../../styles/IssueDetail.css";

const PROGRESS_PAGE_SIZE = 30;

export interface IssueDetailProps {
  issueId: string;
  api: MuseApiClient;
  /** Fast list summary used until the detail request lands. */
  summary?: DesktopIssueGroup;
  /** Follow + worker sessions belonging to this Issue. */
  issueSessions?: DesktopSessionEntry[];
  /** Ordinary sessions that can be bound as the manual follow session. */
  candidateSessions?: DesktopSessionEntry[];
  recentWorkdirs?: string[];
  workdirFallback?: string;
  onChanged?: (issue?: MuseIssue) => void;
  onOpenConversation?: (tab: ConversationTab) => void;
  /** Open the worker's workspace in the file tree or a terminal. */
  onOpenWorkerWorkspace?: (
    tab: ConversationTab,
    target: "file" | "diff" | "terminal",
  ) => void;
  onFocusAssistant?: () => void;
  onOpenArtifact?: (
    path: string,
    workdir?: string,
    gallery?: string[],
  ) => void;
  /** Old dock top bar: expand/collapse the issue list beside the detail. */
  issueListVisible?: boolean;
  onToggleIssueList?: () => void;
  /** A full-width dock slot above both columns; the toolbar portals there. */
  headerHost?: HTMLElement | null;
}

function mergeProgress(
  base: MuseIssueProgressNode[],
  extra: MuseIssueProgressNode[],
): MuseIssueProgressNode[] {
  const byId = new Map<string, MuseIssueProgressNode>();
  for (const node of [...base, ...extra]) {
    if (!byId.has(node.id)) byId.set(node.id, node);
  }
  return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt);
}

function summaryAsIssue(
  issueId: string,
  summary: DesktopIssueGroup | undefined,
): MuseIssue {
  return {
    id: issueId,
    title: summary?.title ?? "",
    description: summary?.description ?? summary?.descriptionPreview ?? "",
    type: (summary?.type as MuseIssue["type"]) ?? "work",
    status: (summary?.status as MuseIssue["status"]) ?? "pending",
    followMode: summary?.followMode ?? "assistant",
    followSessionId: summary?.followSessionId,
    question: summary?.question,
    answer: summary?.answer,
    waitReason: summary?.waitReason,
    conclusion: summary?.conclusion,
    cancelReason: summary?.cancelReason,
    createdAt: summary?.createdAt ?? 0,
    updatedAt: summary?.updatedAt ?? 0,
  };
}

/** Issue detail: header, state section, auto progress, Tasks, deliverables, actions. */
export function IssueDetail({
  issueId,
  api,
  summary,
  issueSessions,
  candidateSessions,
  recentWorkdirs,
  workdirFallback,
  onChanged,
  onOpenConversation,
  onOpenWorkerWorkspace,
  onFocusAssistant,
  onOpenArtifact,
  issueListVisible = false,
  onToggleIssueList,
  headerHost,
}: IssueDetailProps) {
  const [detail, setDetail] = useState<MuseIssueDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [olderProgress, setOlderProgress] = useState<MuseIssueProgressNode[]>([]);
  const [hasMoreProgress, setHasMoreProgress] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [answerBusy, setAnswerBusy] = useState(false);
  const [answerError, setAnswerError] = useState<string | null>(null);
  const [action, setAction] = useState<"complete" | "cancel" | null>(null);
  const [actionNote, setActionNote] = useState("");
  const [actionPreview, setActionPreview] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reopenBusy, setReopenBusy] = useState(false);
  const actionRequestRef = useRef(0);

  const summaryUpdatedAt = summary?.updatedAt;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void api
      .getIssue(issueId)
      .then((next) => {
        if (cancelled) return;
        setDetail(next);
        setOlderProgress([]);
        setHasMoreProgress(next.progressHasMore);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

  return () => {
      cancelled = true;
    };
  }, [api, issueId, summaryUpdatedAt, reloadKey]);

  useEffect(() => {
    setDetail(null);
    setOlderProgress([]);
    setHasMoreProgress(false);
    setError(null);
    setAnswerError(null);
    actionRequestRef.current += 1;
    setAction(null);
    setActionPreview(true);
    setActionLoading(false);
    setActionError(null);
  }, [issueId]);

  const issue = detail?.issue ?? summaryAsIssue(issueId, summary);
  const terminal = issue.status === "done" || issue.status === "canceled";
  const progress = useMemo(
    () => mergeProgress(detail?.progress ?? [], olderProgress),
    [detail?.progress, olderProgress],
  );
  const taskLabels = useMemo(() => {
    const labels: Record<string, string> = {};
    (detail?.tasks ?? []).forEach((task, index) => {
      labels[task.id] = `#${index + 1}`;
    });
    return labels;
  }, [detail?.tasks]);

  const deliverables = useMemo(() => {
    if (detail?.deliverables?.length) return detail.deliverables;
    // Fallback for a detail payload that omitted the aggregate: build it from
    // complete Tasks, deduped later by the deliverables component.
    return (detail?.tasks ?? [])
      .filter((task) => task.status === "complete")
      .flatMap((task) =>
        (task.files ?? []).map((path) => ({
          path,
          taskId: task.id,
          taskTitle: task.title,
          completedAt: task.updatedAt,
        })),
      );
  }, [detail?.deliverables, detail?.tasks]);

  const followSession = issueSessions?.find(
    (session) => session.sessionId === issue.followSessionId,
  );
  const workdir =
    detail?.workers.find((worker) => worker.workdir)?.workdir ??
    followSession?.workdir ??
    workdirFallback;

  const latest = progress[0];
  const hiddenProgressDetails = [issue.conclusion, issue.cancelReason].filter(
    (text): text is string => Boolean(text?.trim()),
  );
  const lastCompletedResult = [...(detail?.tasks ?? [])]
    .filter((task) => task.status === "complete" && task.result?.trim())
    .sort((a, b) => b.updatedAt - a.updatedAt)[0]?.result?.trim();
  const suggestedCloseNote =
    lastCompletedResult ??
    (latest?.kind === "issue-status" ? undefined : latest?.summary?.trim()) ??
    "已完成";
  const typeMeta = issueTypeMeta(issue.type);

  const applyIssue = useCallback(
    (next: MuseIssue) => {
      setDetail((current) =>
        current ? { ...current, issue: next } : current,
      );
      onChanged?.(next);
    },
    [onChanged],
  );

  const refresh = useCallback(() => {
    setReloadKey((value) => value + 1);
  }, []);

  const submitAnswer = async (text: string) => {
    if (answerBusy) return;
    setAnswerBusy(true);
    setAnswerError(null);
    try {
      const result = await api.answerIssue(issueId, text);
      applyIssue(result.issue);
    } catch (err) {
      setAnswerError(err instanceof Error ? err.message : String(err));
    } finally {
      setAnswerBusy(false);
    }
  };

  const openAction = (kind: "complete" | "cancel") => {
    const requestId = actionRequestRef.current + 1;
    actionRequestRef.current = requestId;
    setAction(kind);
    setActionError(null);
    setActionBusy(false);
    if (kind === "cancel") {
      setActionNote("");
      setActionPreview(false);
      setActionLoading(false);
      return;
    }
    const fallback = suggestedCloseNote;
    setActionNote(fallback);
    setActionPreview(true);
    setActionLoading(true);
    if (typeof api.generateIssueSummary !== "function") {
      setActionLoading(false);
      return;
    }
    void api
      .generateIssueSummary(issueId)
      .then((summary) => {
        if (actionRequestRef.current !== requestId) return;
        const next = summary.trim();
        if (!next) return;
        setActionNote((current) => (current === fallback ? next : current));
      })
      .catch(() => {
        // Keep the fallback; the dialog stays usable/editable.
      })
      .finally(() => {
        if (actionRequestRef.current === requestId) setActionLoading(false);
      });
  };

  const confirmAction = async () => {
    if (!action || actionBusy || actionLoading) return;
    const note = actionNote.trim();
    if (!note) return;
    setActionBusy(true);
    setActionError(null);
    try {
      const result =
        action === "complete"
          ? await api.completeIssue(issueId, note)
          : await api.cancelIssue(issueId, note);
      setDetail((current) =>
        current ? { ...current, issue: result.issue } : current,
      );
      setAction(null);
      onChanged?.(result.issue);
      refresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setActionBusy(false);
    }
  };

  const reopen = async () => {
    if (reopenBusy) return;
    setReopenBusy(true);
    setError(null);
    try {
      const result = await api.reopenIssue(issueId);
      setDetail((current) =>
        current ? { ...current, issue: result.issue } : current,
      );
      onChanged?.(result.issue);
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setReopenBusy(false);
    }
  };

  const loadMoreProgress = async () => {
    if (loadingMore) return;
    const oldest = progress[progress.length - 1];
    if (!oldest) return;
    setLoadingMore(true);
    try {
      const page = await api.listIssueProgress(issueId, {
        limit: PROGRESS_PAGE_SIZE,
        before: oldest.id,
      });
      setOlderProgress((current) => [...current, ...page.nodes]);
      setHasMoreProgress(page.hasMore && page.nodes.length > 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingMore(false);
    }
  };

  const applyFollowIssue = (next: MuseIssue) => {
    applyIssue(next);
    refresh();
  };


    const toolbarNode = (
      <header className="issue-detail-head issue-detail-toolbar">
        <div className="issue-title-row">
          <h2
            className="issue-detail-title"
            data-testid="issue-detail-title"
            title={issue.title}
          >
            {issue.title || "加载中…"}
          </h2>
          <span
            className={`issue-status-pill issue-status-pill--${issue.status}`}
            data-testid="issue-status-pill"
          >
            {issueStatusLabel(issue.status)}
          </span>
        </div>
        <div className="issue-detail-toolbar-actions">
          <IssueFollowModeSwitch
            issue={issue}
            api={api}
            candidateSessions={candidateSessions}
            recentWorkdirs={recentWorkdirs}
            onUpdated={applyFollowIssue}
            onOpenManualSession={(tab) => onOpenConversation?.(tab)}
            onFocusAssistant={onFocusAssistant}
            disabled={terminal}
          />
          {terminal ? (
            <Tooltip text="重开事项" position="bottom" wrap={false}>
              <button
                type="button"
                className="issue-icon-button"
                data-testid="issue-reopen"
                aria-label="重开事项"
                disabled={reopenBusy}
                onClick={() => void reopen()}
              >
                <i className="codicon codicon-debug-restart" aria-hidden />
              </button>
            </Tooltip>
          ) : (
            <>
              <Tooltip text="完成事项" position="bottom" wrap={false}>
                <button
                  type="button"
                  className="issue-icon-button"
                  data-testid="issue-complete"
                  aria-label="完成事项"
                  onClick={() => openAction("complete")}
                >
                  <i className="codicon codicon-check" aria-hidden />
                </button>
              </Tooltip>
              <Tooltip text="取消事项" position="bottom" wrap={false}>
                <button
                  type="button"
                  className="issue-icon-button"
                  data-testid="issue-cancel"
                  aria-label="取消事项"
                  onClick={() => openAction("cancel")}
                >
                  <i className="codicon codicon-close" aria-hidden />
                </button>
              </Tooltip>
            </>
          )}
          {onToggleIssueList ? (
            <Tooltip
              text={issueListVisible ? "收起事项列表" : "展开事项列表"}
              position="bottom"
              wrap={false}
            >
              <button
                type="button"
                className="issue-icon-button"
                data-testid="issue-list-toggle"
                aria-label={issueListVisible ? "收起事项列表" : "展开事项列表"}
                aria-pressed={issueListVisible}
                onClick={onToggleIssueList}
              >
                <i className="codicon codicon-list-tree" aria-hidden />
              </button>
            </Tooltip>
          ) : null}
        </div>
      </header>
  );


  return (
    <div
      className={`issue-detail issue-detail--${issue.status}`}
      data-testid="issue-detail"
      data-status={issue.status}
    >
      {headerHost ? createPortal(toolbarNode, headerHost) : toolbarNode}
      <div className="issue-detail-meta">
        <span className={`issue-tag issue-tag--${issue.type}`}>
          <IssueTypeIcon type={issue.type} />
          {typeMeta.label}
        </span>
        {detail ? (
          <>
            <span className="issue-tag">
              {detail.tasks.filter((task) => task.status === "complete").length} /{" "}
              {detail.tasks.length} 个任务
            </span>
            <span className="issue-tag">{deliverables.length} 个交付文件</span>
          </>
        ) : null}
      </div>

      {issue.description?.trim() ? (
        <div className="issue-detail-description" data-testid="issue-detail-description">
          <IssueMarkdown text={issue.description} />
        </div>
      ) : null}

      {error ? (
        <div className="issue-error issue-detail-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="issue-btn issue-btn--ghost"
            onClick={() => {
              setError(null);
              refresh();
            }}
          >
            重试
          </button>
        </div>
      ) : null}

      {issue.status === "needs_you" ? (
        issue.question ? (
          <IssueQuestionForm
            question={issue.question}
            answer={issue.answer}
            busy={answerBusy}
            error={answerError}
            onSubmit={(text) => void submitAnswer(text)}
          />
        ) : (
          <div className="issue-empty">这个事项在等你回答，但问题内容缺失。</div>
        )
      ) : null}

      {issue.status === "waiting" ? (
        <section className="issue-section issue-waiting-card" data-testid="issue-wait-reason">
          <div className="issue-state-kicker">等待外部</div>
          <div className="issue-state-text">
            {issue.waitReason || "未填写等待原因"}
          </div>
        </section>
      ) : null}

      {issue.status === "done" ? (
        <section className="issue-section issue-done-card" data-testid="issue-conclusion">
          <div className="issue-state-kicker">完成结论</div>
          <div className="issue-state-text">
            {issue.conclusion ? (
              <IssueMarkdown text={issue.conclusion} />
            ) : (
              "未填写完成结论"
            )}
          </div>
        </section>
      ) : null}

      {issue.status === "canceled" ? (
        <section className="issue-section issue-canceled-card" data-testid="issue-cancel-reason">
          <div className="issue-state-kicker">取消原因</div>
          <div className="issue-state-text">
            {issue.cancelReason || "未填写取消原因"}
          </div>
        </section>
      ) : null}

      {!terminal && latest ? (
        <section className="issue-section" data-testid="issue-latest-progress">
          <div className="issue-section-head">
            <h3>最新进展</h3>
            <span className="issue-section-auto">自动记录</span>
          </div>
          <div className={`issue-latest-progress issue-latest-progress--${latest.kind}`}>
            <div className="issue-latest-head">
              <span>{issueProgressKindLabel(latest.kind)}</span>
              <span className="issue-latest-time">
                {formatIssueClock(latest.createdAt)}
              </span>
            </div>
            <div className="issue-latest-summary">{latest.summary}</div>
            {visibleIssueProgressDetail(latest, hiddenProgressDetails) ? (
              <div className="issue-latest-detail">
                {visibleIssueProgressDetail(latest, hiddenProgressDetails)}
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      <section className="issue-section" data-testid="issue-progress-section">
        <div className="issue-section-head">
          <h3>进展</h3>
          {progress.length > 0 ? (
            <span className="issue-section-count">
              {formatIssueClock(progress[progress.length - 1].createdAt)} —{" "}
              {formatIssueClock(progress[0].createdAt)}
            </span>
          ) : null}
        </div>
        {loading && !detail ? (
          <div className="issue-empty">加载事项详情…</div>
        ) : (
          <IssueProgressTimeline
            key={issueId}
            nodes={progress}
            taskTitleById={taskLabels}
            hasMore={hasMoreProgress}
            loadingMore={loadingMore}
            onLoadMore={() => void loadMoreProgress()}
            hiddenDetailTexts={hiddenProgressDetails}
          />
        )}
      </section>

      {detail ? (
        <IssueWorkers
          workers={detail.workers}
          tasks={detail.tasks}
          dispatches={detail.dispatches}
          onOpenWorker={(tab) => onOpenConversation?.(tab)}
          onOpenWorkerWorkspace={onOpenWorkerWorkspace}
        />
      ) : null}

      {detail ? (
        <IssueTaskList
          key={issueId}
          tasks={detail.tasks}
          dispatches={detail.dispatches}
          workers={detail.workers}
          progress={progress}
          workdir={workdir}
          onOpenWorker={(tab) => onOpenConversation?.(tab)}
        />
      ) : null}

      {detail ? (
        <IssueDeliverables
          deliverables={deliverables}
          workdir={workdir}
          api={api}
          onOpenArtifact={onOpenArtifact}
        />
      ) : null}
      {action ? (
        <ConfirmDialog
          title={
            action === "complete"
              ? `完成「${issue.title}」？`
              : `取消「${issue.title}」？`
          }
          description={
            action === "complete"
              ? "结果说明会写进这条事项的最终进展。"
              : "取消原因会写进这条事项的最终进展。"
          }
          confirmText={
            actionBusy
              ? "提交中…"
              : action === "complete"
                ? "完成"
                : "取消事项"
          }
          confirmDisabled={
            actionBusy || actionLoading || !actionNote.trim()
          }
          onCancel={() => {
            actionRequestRef.current += 1;
            setActionLoading(false);
            if (!actionBusy) setAction(null);
          }}
          onConfirm={() => void confirmAction()}
        >
          <div className="dock-detail-close-tabs">
            <button
              type="button"
              className={actionPreview ? "is-active" : undefined}
              aria-pressed={actionPreview}
              onClick={() => setActionPreview(true)}
            >
              预览
            </button>
            <button
              type="button"
              className={!actionPreview ? "is-active" : undefined}
              aria-pressed={!actionPreview}
              onClick={() => setActionPreview(false)}
            >
              编辑
            </button>
          </div>
          {actionPreview ? (
            <div
              className="dock-detail-close-preview"
              data-testid="issue-close-preview"
            >
              {actionNote.trim() ? (
                <IssueMarkdown text={actionNote} />
              ) : (
                <p className="dock-detail-close-empty">
                  {action === "complete" ? "还没有结果说明" : "还没有取消原因"}
                </p>
              )}
            </div>
          ) : (
            <textarea
              className="dock-detail-close-note"
              data-testid="issue-action-note"
              value={actionNote}
              onChange={(event) => setActionNote(event.target.value)}
              placeholder={
                action === "complete" ? "一句结果结论" : "一句取消原因"
              }
              autoFocus
            />
          )}
          {actionLoading ? (
            <p className="dock-detail-close-loading" data-testid="issue-close-loading">
              <span className="dock-detail-close-spinner" aria-hidden />
              正在让事项 AI 生成总结…
            </p>
          ) : null}
          {actionError ? (
            <p className="dock-detail-close-error" role="alert">
              {actionError}
            </p>
          ) : null}
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

export default IssueDetail;
