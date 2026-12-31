import React, { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import {
  compactText,
  formatBytes,
  ISSUE_STATUS_LABEL,
  ISSUE_STATUS_TONE,
  issueTypeLabel,
  relativeTime,
  TASK_STATUS_LABEL,
  TASK_STATUS_TONE,
  timeOfDay,
} from "./issueUi";
import { Markdown } from "./Markdown";
import { Spinner } from "./ui";
import type {
  IssueDetail,
  IssueProgressNode,
  IssueQuestion,
} from "./types";
import { useMobileWs } from "./useMobileWs";
import type { MobileRoute } from "./routes";

type DetailTab = "progress" | "tasks" | "artifacts";

export function IssueDetailScreen(props: {
  issueId: string;
  onBack: () => void;
  onUnauthorized: () => void;
  onNavigate: (route: MobileRoute) => void;
}) {
  const { issueId, onBack, onUnauthorized, onNavigate } = props;
  const [detail, setDetail] = useState<IssueDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<DetailTab>("progress");
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [answerText, setAnswerText] = useState("");
  const [answering, setAnswering] = useState(false);
  const [answerError, setAnswerError] = useState<string | null>(null);
  const [localAnswer, setLocalAnswer] = useState<string | null>(null);
  const refreshTimer = useRef<number | undefined>(undefined);

  const refresh = useCallback(async () => {
    const result = await api<IssueDetail & { error?: string }>(
      `/mobile/issues/${encodeURIComponent(issueId)}`,
    );
    if (result.status === 401) {
      onUnauthorized();
      return;
    }
    if (!result.ok || !result.data?.issue) {
      throw new Error(
        result.status === 404
          ? "事项不存在或已被删除"
          : result.data?.error || "issues unavailable",
      );
    }
    setDetail(result.data);
    setError(null);
  }, [issueId, onUnauthorized]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void refresh()
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "无法读取事项，请检查电脑和 Tailscale 是否在线",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  useMobileWs({
    onOpen: () => {
      void refresh().catch(() => undefined);
    },
    onEvent: (event) => {
      if (event.type !== "issue:changed") return;
      if (refreshTimer.current !== undefined) {
        window.clearTimeout(refreshTimer.current);
      }
      refreshTimer.current = window.setTimeout(() => {
        void refresh().catch(() => undefined);
      }, 150);
    },
  });

  useEffect(() => {
    return () => {
      if (refreshTimer.current !== undefined) {
        window.clearTimeout(refreshTimer.current);
      }
    };
  }, []);

  async function submitAnswer(text: string) {
    const answer = text.trim();
    if (!answer || answering) return;
    setAnswering(true);
    setAnswerError(null);
    try {
      const result = await api<{ error?: string }>(
        `/mobile/issues/${encodeURIComponent(issueId)}/answer`,
        {
          method: "POST",
          body: JSON.stringify({ text: answer }),
        },
      );
      if (result.status === 401) {
        onUnauthorized();
        return;
      }
      if (!result.ok) {
        setAnswerError(result.data?.error || "提交回答失败，请重试");
        return;
      }
      setLocalAnswer(answer);
      setAnswerText("");
      await refresh();
    } catch {
      setAnswerError("无法连接电脑，请检查 Tailscale 和 Muse 是否在线");
    } finally {
      setAnswering(false);
    }
  }

  async function loadOlderProgress() {
    if (!detail || loadingOlder || !detail.progressHasMore) return;
    const oldest = detail.progress[detail.progress.length - 1];
    if (!oldest) return;
    setLoadingOlder(true);
    try {
      const result = await api<{
        nodes?: IssueProgressNode[];
        hasMore?: boolean;
        error?: string;
      }>(
        `/mobile/issues/${encodeURIComponent(issueId)}/progress?before=${encodeURIComponent(oldest.id)}&limit=30`,
      );
      if (result.status === 401) {
        onUnauthorized();
        return;
      }
      if (result.ok && result.data?.nodes) {
        setDetail((previous) => {
          if (!previous) return previous;
          const known = new Set(previous.progress.map((item) => item.id));
          return {
            ...previous,
            progress: [
              ...previous.progress,
              ...result.data!.nodes!.filter((item) => !known.has(item.id)),
            ],
            progressHasMore: Boolean(result.data!.hasMore),
          };
        });
      }
    } catch {
      setAnswerError("加载更早的进展失败，请重试");
    } finally {
      setLoadingOlder(false);
    }
  }

  const latest = detail?.progress[0];
  const isNeedsYou =
    detail?.issue.status === "needs_you" && Boolean(detail.issue.question);
  const answer = localAnswer ?? detail?.issue.answer ?? "";
  const answered = Boolean(answer);

  return (
    <main className="issue-page">
      <header className="topbar">
        <button
          className="icon-btn"
          type="button"
          aria-label="返回"
          onClick={onBack}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m15 18-6-6 6-6" />
          </svg>
        </button>
        <span className="topbar-title">事项</span>
        <span className="topbar-spacer" />
      </header>

      {loading ? (
        <div className="screen-loading screen-loading--page">
          <Spinner />
          <span>正在读取事项…</span>
        </div>
      ) : error || !detail ? (
        <div className="screen-loading screen-loading--page">
          <p>{error || "事项不存在"}</p>
          <button
            className="secondary-btn"
            type="button"
            onClick={() => {
              setLoading(true);
              setError(null);
              void refresh()
                .catch((err: unknown) =>
                  setError(
                    err instanceof Error
                      ? err.message
                      : "无法读取事项，请检查电脑和 Tailscale 是否在线",
                  ),
                )
                .finally(() => setLoading(false));
            }}
          >
            重试
          </button>
        </div>
      ) : (
        <>
          <div className="detail-head">
            <h1>{detail.issue.title}</h1>
            <div className="detail-meta">
              <span
                className={`pill ${ISSUE_STATUS_TONE[detail.issue.status]}`}
              >
                {ISSUE_STATUS_LABEL[detail.issue.status]}
              </span>
              <span>{issueTypeLabel(detail.issue.type)}</span>
              <span>更新于 {relativeTime(detail.issue.updatedAt)}</span>
            </div>
          </div>

          {isNeedsYou && detail.issue.question ? (
            <QuestionCard
              question={detail.issue.question}
              answered={answered}
              answer={answer}
              input={answerText}
              onInput={setAnswerText}
              busy={answering}
              error={answerError}
              onSubmit={(text) => void submitAnswer(text)}
            />
          ) : null}

          <div className="detail-tabs" role="tablist" aria-label="事项详情">
            <button
              className={`detail-tab ${tab === "progress" ? "active" : ""}`}
              type="button"
              role="tab"
              aria-selected={tab === "progress"}
              onClick={() => setTab("progress")}
            >
              进展
            </button>
            <button
              className={`detail-tab ${tab === "tasks" ? "active" : ""}`}
              type="button"
              role="tab"
              aria-selected={tab === "tasks"}
              onClick={() => setTab("tasks")}
            >
              任务 <b>{detail.tasks.length}</b>
            </button>
            <button
              className={`detail-tab ${tab === "artifacts" ? "active" : ""}`}
              type="button"
              role="tab"
              aria-selected={tab === "artifacts"}
              onClick={() => setTab("artifacts")}
            >
              产物 <b>{detail.artifacts.length}</b>
            </button>
          </div>

          <div className="detail-scroll">
            {tab === "progress" ? (
              <>
                {detail.issue.description.trim() ? (
                  <section className="description-card">
                    <div className="section-kicker">事项说明</div>
                    <Markdown text={detail.issue.description} />
                  </section>
                ) : null}

                {latest ? (
                  <section className="latest-card">
                    <div className="section-kicker section-kicker--accent">
                      最新进展 · {timeOfDay(latest.createdAt)}
                    </div>
                    <h2>{compactText(latest.summary)}</h2>
                    {latest.detail?.trim() ? (
                      <div className="latest-detail">
                        <Markdown text={latest.detail} />
                      </div>
                    ) : null}
                  </section>
                ) : null}

                {detail.progress.length > 1 ? (
                  <>
                    <div className="section-row">
                      <strong>进展</strong>
                      <span>最新在前</span>
                    </div>
                    <Timeline nodes={detail.progress.slice(1)} />
                  </>
                ) : detail.progress.length === 0 ? (
                  <p className="muted-note">还没有进展。</p>
                ) : null}

                {detail.progressHasMore ? (
                  <button
                    className="load-older"
                    type="button"
                    disabled={loadingOlder}
                    onClick={() => void loadOlderProgress()}
                  >
                    {loadingOlder ? "正在加载…" : "加载更早的进展"}
                  </button>
                ) : null}
              </>
            ) : tab === "tasks" ? (
              detail.tasks.length === 0 ? (
              <p className="muted-note">这个事项还没有拆分 Task。</p>
              ) : (
              <div className="task-list">
                {detail.tasks.map((task) => (
                  <div className="task-row" key={task.id}>
                    <div className="task-row-head">
                      <span
                        className={`pill ${TASK_STATUS_TONE[task.status] ?? "muted"}`}
                      >
                        {TASK_STATUS_LABEL[task.status] ?? task.status}
                      </span>
                      <span>{relativeTime(task.updatedAt)}</span>
                    </div>
                    <strong>{task.title}</strong>
                    {task.result ? (
                      <p>{compactText(task.result)}</p>
                    ) : task.reason ? (
                      <p className="task-reason">{compactText(task.reason)}</p>
                    ) : null}
                  </div>
                ))}
              </div>
              )
            ) : detail.artifacts.length === 0 ? (
              <p className="muted-note">这个事项还没有交付产物。</p>
            ) : (
              <div className="artifact-list">
                {detail.artifacts.map((artifact) => (
                  <button
                    key={artifact.id}
                    className={`artifact-row ${artifact.kind === "missing" ? "is-missing" : ""}`}
                    type="button"
                    onClick={() =>
                      onNavigate({ kind: "artifact", id: artifact.id })
                    }
                  >
                    <span className="artifact-row-icon" aria-hidden="true">
                      <svg viewBox="0 0 24 24">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                        <path d="M14 2v6h6" />
                      </svg>
                    </span>
                    <span className="artifact-main">
                      <strong>{artifact.name}</strong>
                      <small>
                        {artifact.source === "manual"
                          ? artifact.note || "人工登记"
                          : artifact.taskTitle || "Task 产物"}{" "}
                        · {formatBytes(artifact.sizeBytes)}
                        {artifact.kind === "missing" ? " · 文件已失效" : ""}
                      </small>
                    </span>
                    <svg
                      className="artifact-chevron"
                      viewBox="0 0 24 24"
                      aria-hidden="true"
                    >
                      <path d="m9 18 6-6-6-6" />
                    </svg>
                  </button>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </main>
  );
}

function Timeline({ nodes }: { nodes: IssueProgressNode[] }) {
  return (
    <div className="timeline">
      {nodes.map((node, index) => (
        <div
          key={node.id}
          className={`timeline-item ${index === 0 ? "current" : ""}`}
        >
          <div className="timeline-time">{timeOfDay(node.createdAt)}</div>
          <p>{compactText(node.summary)}</p>
          {node.detail?.trim() ? (
            <small>{compactText(node.detail).slice(0, 220)}</small>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function QuestionCard(props: {
  question: IssueQuestion;
  answered: boolean;
  answer: string;
  input: string;
  onInput: (value: string) => void;
  busy: boolean;
  error: string | null;
  onSubmit: (text: string) => void;
}) {
  return (
    <section className={`question-card ${props.answered ? "is-answered" : ""}`}>
      <div className="section-kicker">需要你决定</div>
      <h2>{props.question.text}</h2>
      {props.answered ? (
        <div className="answered-result">
          <strong>已回复</strong>
          <p>{props.answer}</p>
          <small>等待助手继续处理。</small>
        </div>
      ) : (
        <>
          {props.question.options.length > 0 ? (
            <div className="answer-options">
              {props.question.options.map((option, index) => (
                <button
                  key={option}
                  className={`answer-option ${index === 0 ? "primary" : ""}`}
                  type="button"
                  disabled={props.busy}
                  onClick={() => props.onSubmit(option)}
                >
                  {option}
                </button>
              ))}
            </div>
          ) : null}
          <div className="answer-input-row">
            <textarea
              rows={2}
              value={props.input}
              onChange={(event) => props.onInput(event.target.value)}
              placeholder="或者自己写回答…"
              aria-label="自己写回答"
            />
            <button
              className="answer-send"
              type="button"
              aria-label="提交回答"
              disabled={props.busy || !props.input.trim()}
              onClick={() => props.onSubmit(props.input)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 19V5" />
                <path d="m5 12 7-7 7 7" />
              </svg>
            </button>
          </div>
          {props.error ? (
            <p className="form-error" role="alert">
              {props.error}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
