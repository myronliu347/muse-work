import React, { useEffect, useRef, useState } from "react";
import {
  api,
  clearPairHash,
  detectDeviceName,
  normalizeCode,
} from "./api";
import type { Device } from "./types";
import { Logo, Spinner } from "./ui";

export function PairScreen(props: {
  initialCode: string;
  onPaired: (device: Device) => void;
}) {
  const { initialCode, onPaired } = props;
  const [code, setCode] = useState(initialCode);
  const [focused, setFocused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const normalized = normalizeCode(code);
  const complete = normalized.length === 8;
  const https = window.location.protocol === "https:";

  useEffect(() => {
    if (initialCode) {
      setCode(initialCode);
      inputRef.current?.focus();
    }
  }, [initialCode]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!complete) {
      setError("请输入 8 位配对码");
      return;
    }
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ device?: Device; error?: string }>(
        "/mobile/pair/claim",
        {
          method: "POST",
          body: JSON.stringify({
            code: normalized,
            deviceName: detectDeviceName(),
          }),
        },
      );
      if (result.ok && result.data?.device) {
        clearPairHash();
        onPaired(result.data.device);
        return;
      }
      const message =
        result.status === 429
          ? "尝试次数太多，请一分钟后再试"
          : result.data?.error || "配对码无效或已过期";
      setError(message);
    } catch {
      setError("无法连接电脑，请检查 Tailscale 和 Muse 是否在线");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="pair-page">
      <form className="pair-inner" onSubmit={submit}>
        <Logo />
        <h1>连接你的 Muse</h1>
        <p className="pair-lead">
          在电脑上打开 Muse 的「手机访问」页面，生成配对码后填在这里。
        </p>

        <div className={`code-wrap ${focused ? "is-focused" : ""}`}>
          <div className="code-label">配对码</div>
          <div
            className="code-boxes"
            onClick={() => inputRef.current?.focus()}
            aria-hidden="true"
          >
            {Array.from({ length: 8 }).map((_, index) => {
              const active =
                focused &&
                (normalized.length === index ||
                  (normalized.length === 8 && index === 7));
              return (
                <React.Fragment key={index}>
                  {index === 4 ? <span className="code-gap" /> : null}
                  <span className={`code-box ${active ? "is-active" : ""}`}>
                    {normalized[index] ?? ""}
                  </span>
                </React.Fragment>
              );
            })}
          </div>
          <input
            ref={inputRef}
            className="code-input"
            value={code}
            onChange={(event) => {
              setCode(normalizeCode(event.target.value));
              setError(null);
            }}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            inputMode="text"
            autoCapitalize="characters"
            autoComplete="one-time-code"
            spellCheck={false}
            maxLength={12}
            aria-label="8 位配对码"
          />
        </div>

        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : (
          <p className="form-hint">配对码 5 分钟内有效，只能使用一次</p>
        )}

        <button
          className="primary-btn"
          type="submit"
          disabled={busy || !complete}
        >
          {busy ? (
            <>
              <Spinner light /> 正在配对…
            </>
          ) : (
            "连接这台手机"
          )}
        </button>

        <div className="pair-foot">
          <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
            <rect x="3" y="11" width="18" height="11" rx="2" />
            <path d="M7 11V7a5 5 0 0 1 10 0v4" />
          </svg>
          仅通过 Tailscale 私有网络访问
        </div>

        {!https ? (
          <p className="pair-warning">
            当前不是 HTTPS 地址。请用电脑配好的 Tailscale 地址（https://…）打开本页。
          </p>
        ) : null}

        <p className="pair-note">
          连接失败时，检查电脑上的 Muse 和 Tailscale 是否在线。
        </p>
      </form>
    </main>
  );
}
