import { useMemo, useState } from "react";
import type { MuseApiClient, MuseDeliverable } from "../../muse/apiClient";
import { displayHomePath } from "../../utils/filePathDisplay";
import { formatIssueDateTime } from "../../utils/issueFormat";
import { FileIcon } from "../panels/FileIcon";

export interface IssueDeliverablesProps {
  deliverables: MuseDeliverable[];
  workdir?: string;
  api?: MuseApiClient;
  onOpenArtifact?: (
    path: string,
    workdir?: string,
    gallery?: string[],
  ) => void;
}

function fileName(path: string): string {
  return path.replace(/\\/g, "/").split("/").pop() || path;
}

const DELIVERABLE_PREVIEW = 3;

/** Complete Task files, deduped by path, with a 文件已失效 hint on click. */
export function IssueDeliverables({
  deliverables,
  workdir,
  api,
  onOpenArtifact,
}: IssueDeliverablesProps) {
  const [expanded, setExpanded] = useState(false);
  const [missing, setMissing] = useState<Record<string, true>>({});
  const [checking, setChecking] = useState<string | null>(null);
  const unique = useMemo(() => {
    const byPath = new Map<string, MuseDeliverable>();
    for (const item of deliverables) {
      if (!item?.path || byPath.has(item.path)) continue;
      byPath.set(item.path, item);
    }
    return [...byPath.values()];
  }, [deliverables]);
  const paths = useMemo(() => unique.map((item) => item.path), [unique]);

  if (unique.length === 0) return null;
  const visible = expanded ? unique : unique.slice(0, DELIVERABLE_PREVIEW);

  const open = async (item: MuseDeliverable) => {
    if (api) {
      setChecking(item.path);
      try {
        const result = await api.openWorkspaceFile({
          workdir: workdir ?? "",
          path: item.path,
        });
        if (result.kind === "not-found") {
          setMissing((current) => ({ ...current, [item.path]: true }));
          return;
        }
      } catch {
        setMissing((current) => ({ ...current, [item.path]: true }));
        return;
      } finally {
        setChecking(null);
      }
    }
    setMissing((current) => {
      if (!current[item.path]) return current;
      const next = { ...current };
      delete next[item.path];
      return next;
    });
    onOpenArtifact?.(item.path, workdir, paths);
  };

  return (
    <section className="issue-section" data-testid="issue-deliverables">
      <div className="issue-section-head">
        <h3>交付产物</h3>
        <span className="issue-section-count">{unique.length}</span>
      </div>
      <div className="issue-deliverable-list">
        {visible.map((item) => {
          const name = fileName(item.path);
          return (
            <div key={item.path} className="issue-deliverable-wrap">
              <button
                type="button"
                className={`issue-deliverable${missing[item.path] ? " is-missing" : ""}`}
                data-testid={`issue-deliverable-${item.path}`}
                title={item.path}
                disabled={checking === item.path}
                onClick={() => void open(item)}
              >
                <span className="issue-deliverable-icon" aria-hidden="true">
                  <FileIcon name={name} className="issue-deliverable-file-icon" />
                </span>
                <span className="issue-deliverable-main">
                  <span className="issue-deliverable-name">{name}</span>
                  <span className="issue-deliverable-path">
                    {displayHomePath(item.path)}
                  </span>
                </span>
                <span className="issue-deliverable-from">
                  <span>
                    来自{" "}
                    {item.source === "manual"
                      ? `人工跟进${item.note ? ` · ${item.note}` : ""}`
                      : item.taskTitle || item.taskId}
                  </span>
                  <span>{formatIssueDateTime(item.completedAt)}</span>
                </span>
              </button>
              {missing[item.path] ? (
                <div
                  className="issue-deliverable-missing"
                  data-testid={`issue-deliverable-missing-${item.path}`}
                >
                  文件已失效
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      {unique.length > DELIVERABLE_PREVIEW ? (
        <button
          type="button"
          className="issue-section-toggle"
          data-testid="issue-deliverables-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "收起" : `展开全部（${unique.length} 个文件）`}
        </button>
      ) : null}
    </section>
  );
}

export default IssueDeliverables;
