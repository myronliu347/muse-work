import React, { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { formatBytes } from "./issueUi";
import { Markdown } from "./Markdown";
import { Spinner } from "./ui";
import type { ArtifactPreviewResponse, MobileArtifact } from "./types";

function previewErrorMessage(code: string | undefined): string {
  switch (code) {
    case "missing":
      return "文件已失效，可能已被移动或删除。";
    case "too-large":
      return "文件太大，无法在手机里直接预览，请下载后查看。";
    case "binary":
      return "这个文件是二进制文件，不能直接预览，请下载后查看。";
    case "unsupported":
      return "这个文件不能直接预览，请下载后查看。";
    default:
      return "暂时无法读取这个文件，请稍后重试。";
  }
}

export function ArtifactScreen(props: {
  artifactId: string;
  onBack: () => void;
  onUnauthorized: () => void;
}) {
  const { artifactId, onBack, onUnauthorized } = props;
  const [artifact, setArtifact] = useState<MobileArtifact | null>(null);
  const [content, setContent] = useState<ArtifactPreviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setPreviewError(null);
    setContent(null);
    try {
      const meta = await api<{ artifact?: MobileArtifact; error?: string }>(
        `/mobile/artifacts/${encodeURIComponent(artifactId)}`,
      );
      if (meta.status === 401) {
        onUnauthorized();
        return;
      }
      if (!meta.ok || !meta.data?.artifact) {
        throw new Error(meta.data?.error || "artifact unavailable");
      }
      setArtifact(meta.data.artifact);
      const loaded = meta.data.artifact;
      if (
        loaded.kind !== "text" &&
        loaded.kind !== "markdown" &&
        loaded.kind !== "image"
      ) {
        setPreviewError(previewErrorMessage(loaded.kind));
        return;
      }
      const preview = await api<
        (ArtifactPreviewResponse & { error?: string }) | { error?: string }
      >(`/mobile/artifacts/${encodeURIComponent(artifactId)}/content`);
      if (preview.status === 401) {
        onUnauthorized();
        return;
      }
      if (!preview.ok || !preview.data || !("kind" in preview.data)) {
        setPreviewError(
          previewErrorMessage(
            (preview.data as { error?: string } | undefined)?.error,
          ),
        );
        return;
      }
      setContent(preview.data as ArtifactPreviewResponse);
    } catch {
      setError("无法读取产物，请检查电脑和 Tailscale 是否在线");
    } finally {
      setLoading(false);
    }
  }, [artifactId, onUnauthorized]);

  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  const downloadHref = `/mobile/artifacts/${encodeURIComponent(artifactId)}/content?download=1`;

  return (
    <main className="artifact-page">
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
        <span className="topbar-title">产物</span>
        {artifact ? (
          <a
            className="icon-btn"
            href={downloadHref}
            download={artifact.name}
            aria-label="下载"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <path d="m7 10 5 5 5-5" />
              <path d="M12 15V3" />
            </svg>
          </a>
        ) : (
          <span className="topbar-spacer" />
        )}
      </header>

      {loading ? (
        <div className="screen-loading screen-loading--page">
          <Spinner />
          <span>正在读取产物…</span>
        </div>
      ) : error || !artifact ? (
        <div className="screen-loading screen-loading--page">
          <p>{error || "产物不存在"}</p>
          <button
            className="secondary-btn"
            type="button"
            onClick={() => {
              setReloadKey((value) => value + 1);
            }}
          >
            重试
          </button>
        </div>
      ) : (
        <>
          <div className="artifact-meta">
            <h1>{artifact.name}</h1>
            <p>
              来自「{artifact.issueTitle}」 ·{" "}
              {artifact.source === "manual"
                ? artifact.note || "人工登记"
                : artifact.taskTitle || "Task 产物"}{" "}
              · {formatBytes(artifact.sizeBytes)}
            </p>
          </div>

          <div className="artifact-scroll">
            {content?.kind === "markdown" ? (
              <article className="artifact-card">
                <Markdown text={content.content} />
              </article>
            ) : content?.kind === "text" ? (
              <article className="artifact-card artifact-card--code">
                <pre>{content.content}</pre>
              </article>
            ) : content?.kind === "image" ? (
              <div className="artifact-image">
                <img src={content.dataUrl} alt={artifact.name} draggable={false} />
              </div>
            ) : (
              <div className="artifact-unavailable">
                <strong>无法直接预览</strong>
                <p>{previewError || "请下载后查看。"}</p>
                <a
                  className="secondary-btn"
                  href={downloadHref}
                  download={artifact.name}
                >
                  下载文件
                </a>
              </div>
            )}
            <div className="artifact-foot">
              <span>只读 · 来自电脑上的交付产物</span>
              <span>不缓存</span>
            </div>
          </div>
        </>
      )}
    </main>
  );
}
