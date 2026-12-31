import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import {
  compactText,
  ISSUE_STATUS_LABEL,
  ISSUE_STATUS_TONE,
  issueTypeLabel,
  relativeTime,
} from "./issueUi";
import { Spinner, TabBar } from "./ui";
import type { IssueSummary } from "./types";
import type { MobileRoute } from "./routes";
import { useMobileWs } from "./useMobileWs";

type Filter = "all" | "needs_you" | "active" | "done";

const ACTIVE_STATUSES = new Set(["pending", "working", "waiting", "needs_you"]);

function preview(issue: IssueSummary): string {
  if (issue.status === "needs_you" && issue.question) {
    return `${issue.answer ? "已回复" : "要你决定"}：${compactText(issue.question.text)}`;
  }
  if (issue.status === "waiting" && issue.waitReason) {
    return `等待：${compactText(issue.waitReason)}`;
  }
  if (issue.status === "done" && issue.conclusion) {
    return compactText(issue.conclusion);
  }
  if (issue.status === "canceled" && issue.cancelReason) {
    return compactText(issue.cancelReason);
  }
  if (issue.latestProgress) return compactText(issue.latestProgress.summary);
  return "还没有进展";
}

export function IssuesScreen(props: {
  onNavigate: (route: MobileRoute) => void;
  onUnauthorized: () => void;
}) {
  const { onNavigate, onUnauthorized } = props;
  const [issues, setIssues] = useState<IssueSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const refreshTimer = useRef<number | undefined>(undefined);

  const refresh = useCallback(async () => {
    const result = await api<{ issues?: IssueSummary[]; error?: string }>(
      "/mobile/issues",
    );
    if (result.status === 401) {
      onUnauthorized();
      return;
    }
    if (!result.ok || !result.data?.issues) {
      throw new Error(result.data?.error || "issues unavailable");
    }
    setIssues(result.data.issues);
    setError(null);
  }, [onUnauthorized]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void refresh()
      .catch(() => {
        if (!cancelled) setError("无法读取事项，请检查电脑和 Tailscale 是否在线");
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
      }, 180);
    },
  });

  useEffect(() => {
    return () => {
      if (refreshTimer.current !== undefined) {
        window.clearTimeout(refreshTimer.current);
      }
    };
  }, []);

  const counts = useMemo(
    () => ({
      all: issues.length,
      needs_you: issues.filter((issue) => issue.status === "needs_you").length,
      active: issues.filter((issue) => ACTIVE_STATUSES.has(issue.status)).length,
      done: issues.filter(
        (issue) => issue.status === "done" || issue.status === "canceled",
      ).length,
    }),
    [issues],
  );

  const filtered = useMemo(() => {
    switch (filter) {
      case "needs_you":
        return issues.filter((issue) => issue.status === "needs_you");
      case "active":
        return issues.filter((issue) => ACTIVE_STATUSES.has(issue.status));
      case "done":
        return issues.filter(
          (issue) => issue.status === "done" || issue.status === "canceled",
        );
      default:
        return issues;
    }
  }, [issues, filter]);

  const subtitle =
    counts.needs_you > 0
      ? `${counts.needs_you} 件需要你 · ${counts.active} 件在推进`
      : counts.active > 0
        ? `${counts.active} 件在推进`
        : issues.length > 0
          ? "暂无进行中的事项"
          : "还没有事项";

  const filters: Array<{ key: Filter; label: string; count: number }> = [
    { key: "all", label: "全部", count: counts.all },
    { key: "needs_you", label: "待你处理", count: counts.needs_you },
    { key: "active", label: "进行中", count: counts.active },
    { key: "done", label: "已完成", count: counts.done },
  ];

  return (
    <main className="issues-page">
      <header className="issues-header">
        <h1>事项</h1>
        <p>
          {counts.needs_you > 0 ? (
            <b>{counts.needs_you} 件需要你</b>
          ) : (
            <span>{subtitle}</span>
          )}
          {counts.needs_you > 0 ? ` · ${counts.active} 件在推进` : ""}
        </p>
      </header>

      <div className="filter-row" role="tablist" aria-label="事项筛选">
        {filters.map((item) => (
          <button
            key={item.key}
            className={`chip ${filter === item.key ? "active" : ""}`}
            type="button"
            role="tab"
            aria-selected={filter === item.key}
            onClick={() => setFilter(item.key)}
          >
            {item.label} <b>{item.count}</b>
          </button>
        ))}
      </div>

      <div className="issues-scroll">
        {loading ? (
          <div className="screen-loading">
            <Spinner />
            <span>正在读取事项…</span>
          </div>
        ) : error ? (
          <div className="screen-loading">
            <p>{error}</p>
            <button
              className="secondary-btn"
              type="button"
              onClick={() => {
                setLoading(true);
                setError(null);
                void refresh()
                  .catch(() =>
                    setError("无法读取事项，请检查电脑和 Tailscale 是否在线"),
                  )
                  .finally(() => setLoading(false));
              }}
            >
              重试
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="empty-state">
            <strong>{issues.length === 0 ? "还没有事项" : "这个筛选下没有事项"}</strong>
            <p>
              {issues.length === 0
                ? "在助手对话里说出你想推进的事，小盏会把它们记成事项。"
                : "换一个筛选看看。"}
            </p>
          </div>
        ) : (
          filtered.map((issue) => {
            const percent =
              issue.tasks.total > 0
                ? Math.round((issue.tasks.complete / issue.tasks.total) * 100)
                : 0;
            return (
              <button
                key={issue.id}
                className={`issue-card status-${issue.status}`}
                type="button"
                onClick={() => onNavigate({ kind: "issue", id: issue.id })}
              >
                <div className="issue-top">
                  <span className={`pill ${ISSUE_STATUS_TONE[issue.status]}`}>
                    {ISSUE_STATUS_LABEL[issue.status]}
                  </span>
                  <span className="issue-type">{issueTypeLabel(issue.type)}</span>
                  <span className="issue-time">{relativeTime(issue.updatedAt)}</span>
                </div>
                <h2 className="issue-title">{issue.title}</h2>
                <p className="issue-progress">{preview(issue)}</p>
                <div className="issue-foot">
                  {issue.tasks.total > 0 ? (
                    <>
                      <span className="bar">
                        <i style={{ width: `${percent}%` }} />
                      </span>
                      <span>
                        {issue.tasks.complete} / {issue.tasks.total} Task
                      </span>
                    </>
                  ) : (
                    <span>查看详情</span>
                  )}
                  <span className="spacer" />
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m9 18 6-6-6-6" />
                  </svg>
                </div>
              </button>
            );
          })
        )}
      </div>

      <TabBar
        active="issues"
        issueBadge={counts.needs_you}
        onSelect={(tab) => onNavigate({ kind: tab })}
      />
    </main>
  );
}
