import React, { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArtifactScreen } from "./ArtifactScreen";
import { AssistantScreen } from "./AssistantScreen";
import { IssueDetailScreen } from "./IssueDetailScreen";
import { IssuesScreen } from "./IssuesScreen";
import { PairScreen } from "./PairScreen";
import { api, pairCodeFromHash } from "./api";
import {
  mobileRouteHash,
  parseMobileRoute,
  type MobileRoute,
} from "./routes";
import type { Device } from "./types";
import { Logo, Spinner } from "./ui";
import "./mobile.css";

type AppState =
  | { kind: "loading" }
  | { kind: "pair" }
  | { kind: "home"; device: Device }
  | { kind: "error"; message: string };

function App() {
  const [state, setState] = useState<AppState>({ kind: "loading" });
  const [reloadKey, setReloadKey] = useState(0);
  const [pairSeed, setPairSeed] = useState(pairCodeFromHash);
  const [route, setRoute] = useState<MobileRoute>(() => parseMobileRoute());

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const result = await api<{ device?: Device }>("/mobile/me");
        if (cancelled) return;
        if (result.ok && result.data?.device) {
          setState({ kind: "home", device: result.data.device });
        } else if (result.status === 401) {
          setState({ kind: "pair" });
        } else {
          setState({
            kind: "error",
            message:
              result.status === 403
                ? "这个地址不能访问 Muse 手机端，请用 Tailscale 地址打开"
                : "无法连接到电脑上的 Muse",
          });
        }
      } catch {
        if (!cancelled) {
          setState({
            kind: "error",
            message: "无法连接到电脑上的 Muse，请检查网络和 Tailscale",
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  useEffect(() => {
    const updateHeight = () => {
      const height = window.visualViewport?.height ?? window.innerHeight;
      document.documentElement.style.setProperty("--app-height", `${height}px`);
    };
    updateHeight();
    window.visualViewport?.addEventListener("resize", updateHeight);
    window.visualViewport?.addEventListener("scroll", updateHeight);
    window.addEventListener("resize", updateHeight);
    window.addEventListener("orientationchange", updateHeight);
    return () => {
      window.visualViewport?.removeEventListener("resize", updateHeight);
      window.visualViewport?.removeEventListener("scroll", updateHeight);
      window.removeEventListener("resize", updateHeight);
      window.removeEventListener("orientationchange", updateHeight);
    };
  }, []);

  useEffect(() => {
    const onLocationChange = () => {
      const code = pairCodeFromHash();
      if (code) {
        setPairSeed(code);
        setState((previous) =>
          previous.kind === "home" ? previous : { kind: "pair" },
        );
      }
      setRoute(parseMobileRoute());
    };
    window.addEventListener("hashchange", onLocationChange);
    window.addEventListener("popstate", onLocationChange);
    return () => {
      window.removeEventListener("hashchange", onLocationChange);
      window.removeEventListener("popstate", onLocationChange);
    };
  }, []);

  useEffect(() => {
    if ("serviceWorker" in navigator) {
      void navigator.serviceWorker
        .register("/m/sw.js", { scope: "/m/" })
        .catch(() => undefined);
    }
  }, []);

  const onUnauthorized = useCallback(() => {
    setState((previous) =>
      previous.kind === "pair" ? previous : { kind: "pair" },
    );
  }, []);

  const onLogout = useCallback(async () => {
    try {
      await api("/mobile/logout", { method: "POST" });
    } finally {
      setPairSeed("");
      setRoute({ kind: "assistant" });
      setState({ kind: "pair" });
    }
  }, []);

  const navigate = useCallback((next: MobileRoute) => {
    setRoute(next);
    const hash = mobileRouteHash(next);
    if (window.location.hash === hash) return;
    try {
      window.history.pushState({ mobile: true }, "", hash);
    } catch {
      window.location.hash = hash;
    }
  }, []);

  const goBack = useCallback(() => {
    if (window.history.state?.mobile) {
      window.history.back();
    } else {
      navigate({ kind: "issues" });
    }
  }, [navigate]);

  let content: React.ReactNode;
  if (state.kind === "loading") {
    content = (
      <main className="center-page">
        <Logo />
        <Spinner />
        <p>正在连接电脑上的 Muse…</p>
      </main>
    );
  } else if (state.kind === "error") {
    content = (
      <main className="center-page">
        <Logo />
        <h1>连接不上 Muse</h1>
        <p className="center-error">{state.message}</p>
        <button
          className="primary-btn primary-btn--narrow"
          type="button"
          onClick={() => {
            setState({ kind: "loading" });
            setReloadKey((value) => value + 1);
          }}
        >
          重新连接
        </button>
      </main>
    );
  } else if (state.kind === "pair") {
    content = (
      <PairScreen
        initialCode={pairSeed}
        onPaired={(device) => {
          setPairSeed("");
          setState({ kind: "home", device });
        }}
      />
    );
  } else if (route.kind === "issues") {
    content = (
      <IssuesScreen onNavigate={navigate} onUnauthorized={onUnauthorized} />
    );
  } else if (route.kind === "issue") {
    content = (
      <IssueDetailScreen
        key={route.id}
        issueId={route.id}
        onBack={goBack}
        onUnauthorized={onUnauthorized}
        onNavigate={navigate}
      />
    );
  } else if (route.kind === "artifact") {
    content = (
      <ArtifactScreen
        key={route.id}
        artifactId={route.id}
        onBack={goBack}
        onUnauthorized={onUnauthorized}
      />
    );
  } else {
    content = (
      <AssistantScreen
        device={state.device}
        onUnauthorized={onUnauthorized}
        onLogout={onLogout}
        onNavigate={navigate}
      />
    );
  }

  return <div className="mobile-app">{content}</div>;
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<App />);
}
