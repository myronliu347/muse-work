import React, { useEffect, useState } from "react";
import type { MuseApiClient, MuseIssuePriority, MuseIssueType } from "../../muse/apiClient";
import "../../styles/ConfirmDialog.css";
import "../../styles/NewIssueDialog.css";
import { bodyPortal } from "../../utils/bodyPortal";
import { IssueTypeIcon } from "./IssueTypeIcon";
import { ISSUE_TYPES } from "../../utils/issueType";
import { displayHomeInText } from "../../utils/filePathDisplay";

export interface NewIssueDialogProps {
  api: MuseApiClient;
  /** 传了就是编辑这条事项：预填现有字段，保存走 PATCH。 */
  issueId?: string;
  onCreated: () => void;
  /** 编辑保存后回调；缺省复用 onCreated。 */
  onSaved?: () => void;
  onCancel: () => void;
}

/**
 * Modal form to create a pending Issue (title required; description / priority / type optional).
 * 带 issueId 时变成编辑表单，字段与新建一致。
 */
export const NewIssueDialog: React.FC<NewIssueDialogProps> = ({
  api,
  issueId,
  onCreated,
  onSaved,
  onCancel,
}) => {
  const editing = Boolean(issueId);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<MuseIssuePriority>("p1");
  const [type, setType] = useState<MuseIssueType>("work");
  const [submitting, setSubmitting] = useState(false);
  // 编辑时先拉一次现有字段；新建没有这个阶段。
  const [loading, setLoading] = useState(editing);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!issueId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .getIssue(issueId)
      .then(({ issue }) => {
        if (cancelled) return;
        setTitle(issue.title ?? "");
        setDescription(issue.description ?? "");
        setPriority(issue.priority ?? "p1");
        setType(issue.type ?? "work");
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
  }, [api, issueId]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onCancel]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || submitting || loading) return;
    setSubmitting(true);
    setError(null);
    try {
      if (issueId) {
        await api.updateIssue(issueId, {
          title: trimmed,
          description: description.trim(),
          priority,
          type,
        });
        (onSaved ?? onCreated)();
      } else {
        await api.createIssue({
          title: trimmed,
          description: description.trim() || undefined,
          priority,
          type,
        });
        onCreated();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSubmitting(false);
    }
  };

  return bodyPortal(
    <div
      className="confirm-dialog-overlay"
      data-testid="new-issue-dialog-overlay"
    >
      <form
        className="confirm-dialog new-issue-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={editing ? "编辑事项" : "新建事项"}
        onSubmit={handleSubmit}
      >
        <div className="new-issue-dialog-head">
          <div className="confirm-dialog-title">
            {editing ? "编辑事项" : "新建事项"}
          </div>
          <p className="new-issue-dialog-lead">
            {editing ? "改标题、描述、优先级和类型，不会动会话" : "登记一件要做成的事，稍后打开会话"}
          </p>
        </div>
        <label className="new-issue-field">
          <span className="new-issue-label">标题</span>
          <input
            className="new-issue-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            data-testid="new-issue-title"
            autoFocus
            required
            disabled={submitting || loading}
            placeholder="例如：修复登录校验"
          />
        </label>
        <label className="new-issue-field">
          <span className="new-issue-label">描述</span>
          <textarea
            className="new-issue-textarea"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            data-testid="new-issue-description"
            rows={5}
            disabled={submitting || loading}
            placeholder="可选，补充背景或验收标准"
          />
        </label>
        <fieldset className="new-issue-field new-issue-priority" disabled={submitting}>
          <legend className="new-issue-label">优先级</legend>
          <div className="new-issue-priority-chips">
            {(
              [
                { id: "p0", name: "紧急" },
                { id: "p1", name: "普通" },
                { id: "p2", name: "较低" },
              ] as const
            ).map((p) => (
              <label
                key={p.id}
                className={`new-issue-priority-chip new-issue-priority-chip-${p.id}${priority === p.id ? " is-selected" : ""}`}
              >
                <input
                  type="radio"
                  name="new-issue-priority"
                  value={p.id}
                  checked={priority === p.id}
                  onChange={() => setPriority(p.id)}
                  data-testid={`new-issue-priority-${p.id}`}
                />
                <span className="new-issue-priority-key">{p.id.toUpperCase()}</span>
                <span className="new-issue-priority-name">{p.name}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="new-issue-field new-issue-priority" disabled={submitting}>
          <legend className="new-issue-label">类型</legend>
          <div className="new-issue-priority-chips">
            {ISSUE_TYPES.map((item) => (
              <label
                key={item.id}
                className={`new-issue-priority-chip${type === item.id ? " is-selected" : ""}`}
              >
                <input
                  type="radio"
                  name="new-issue-type"
                  value={item.id}
                  checked={type === item.id}
                  onChange={() => setType(item.id)}
                  data-testid={`new-issue-type-${item.id}`}
                />
                <IssueTypeIcon type={item.id} />
                <span className="new-issue-priority-name">{item.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
        {error ? (
          <div className="new-issue-error" data-testid="new-issue-error">
            {displayHomeInText(error)}
          </div>
        ) : null}
        <div className="confirm-dialog-actions">
          <button
            type="button"
            className="confirm-dialog-btn confirm-dialog-btn-cancel"
            data-testid="new-issue-cancel"
            onClick={onCancel}
            disabled={submitting || loading}
          >
            取消
          </button>
          <button
            type="submit"
            className="confirm-dialog-btn confirm-dialog-btn-confirm"
            data-testid="new-issue-submit"
            disabled={submitting || loading || !title.trim()}
          >
            {editing ? "保存" : "创建"}
          </button>
        </div>
      </form>
    </div>
  );
};
