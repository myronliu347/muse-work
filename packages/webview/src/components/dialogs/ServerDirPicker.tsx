import React, { useCallback, useEffect, useRef, useState } from "react";
import type { MuseApiClient, MuseFsDirListing } from "../../muse/apiClient";
import { registerServerDirPicker } from "../../muse/serverDirPicker";
import {
  displayHomeInText,
  displayHomePath,
} from "../../utils/filePathDisplay";
import "../../styles/ServerDirPicker.css";

type PendingRequest = {
  initialPath?: string;
  resolve: (path: string | null) => void;
};

/**
 * Browser-side replacement for Electron's folder dialog. Desktop keeps the
 * native picker; the browser walks the server filesystem through /fs/dirs.
 */
export const ServerDirPickerHost: React.FC<{ api: MuseApiClient }> = ({
  api,
}) => {
  const [request, setRequest] = useState<PendingRequest | null>(null);
  const [listing, setListing] = useState<MuseFsDirListing | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef<PendingRequest | null>(null);
  const loadSeqRef = useRef(0);

  const finish = useCallback((value: string | null) => {
    const current = requestRef.current;
    requestRef.current = null;
    loadSeqRef.current += 1;
    current?.resolve(value);
    setRequest(null);
    setListing(null);
    setError(null);
    setLoading(false);
  }, []);

  useEffect(() => {
    registerServerDirPicker(
      (initialPath) =>
        new Promise<string | null>((resolve) => {
          const previous = requestRef.current;
          previous?.resolve(null);
          const next: PendingRequest = { initialPath, resolve };
          requestRef.current = next;
          setRequest(next);
        }),
    );
    return () => {
      registerServerDirPicker(null);
      const pending = requestRef.current;
      requestRef.current = null;
      pending?.resolve(null);
    };
  }, []);

  const load = useCallback(
    async (path?: string) => {
      const seq = ++loadSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const next = await api.listDirs(path);
        if (seq !== loadSeqRef.current) return;
        setListing(next);
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        setListing(null);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (seq === loadSeqRef.current) setLoading(false);
      }
    },
    [api],
  );

  useEffect(() => {
    if (!request) return;
    void load(request.initialPath);
  }, [request, load]);

  useEffect(() => {
    if (!request) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      finish(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [request, finish]);

  if (!request) return null;

  const parent = listing?.parent;
  const canGoUp = Boolean(
    listing &&
      parent &&
      parent !== listing.path &&
      listing.path !== listing.root,
  );
  const title = listing?.path || request.initialPath || "选择工作目录";

  return (
    <div className="server-dir-picker-overlay">
      <div
        className="server-dir-picker"
        role="dialog"
        aria-modal="true"
        aria-label="选择工作目录"
      >
        <div className="server-dir-picker-head">
          <strong>选择工作目录</strong>
          <button
            type="button"
            className="server-dir-picker-close"
            aria-label="关闭"
            onClick={() => finish(null)}
          >
            <i className="codicon codicon-close" aria-hidden />
          </button>
        </div>
        <div className="server-dir-picker-path" title={displayHomePath(title)}>
          {displayHomePath(title)}
        </div>
        {listing?.root ? (
          <div
            className="server-dir-picker-root"
            title={displayHomePath(listing.root)}
          >
            可选范围：{displayHomePath(listing.root)}
          </div>
        ) : null}
        <div className="server-dir-picker-toolbar">
          <button
            type="button"
            onClick={() => parent && void load(parent)}
            disabled={!canGoUp || loading}
          >
            上一级
          </button>
          <button
            type="button"
            onClick={() => listing && void load(listing.path)}
            disabled={!listing || loading}
          >
            刷新
          </button>
        </div>
        <div className="server-dir-picker-list" role="listbox">
          {loading ? (
            <div className="server-dir-picker-state">加载中…</div>
          ) : error ? (
            <div className="server-dir-picker-state is-error">
              {displayHomeInText(error)}
            </div>
          ) : listing && listing.dirs.length === 0 ? (
            <div className="server-dir-picker-state">没有子目录</div>
          ) : (
            listing?.dirs.map((dir) => (
              <button
                key={dir.path}
                type="button"
                className="server-dir-picker-item"
                role="option"
                title={displayHomePath(dir.path)}
                onClick={() => void load(dir.path)}
              >
                <i
                  className="codicon codicon-folder server-dir-picker-item-icon"
                  aria-hidden
                />
                <span>{dir.name}</span>
              </button>
            ))
          )}
        </div>
        <div className="server-dir-picker-actions">
          <button type="button" onClick={() => finish(null)}>
            取消
          </button>
          <button
            type="button"
            className="server-dir-picker-primary"
            disabled={!listing || loading}
            onClick={() => finish(listing?.path ?? null)}
          >
            选择当前目录
          </button>
        </div>
      </div>
    </div>
  );
};

export default ServerDirPickerHost;
