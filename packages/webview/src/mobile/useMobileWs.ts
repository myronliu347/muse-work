import { useEffect, useRef, useState } from "react";
import type { MobileWsEvent } from "./types";

export type WsStatus = "connecting" | "open" | "reconnecting";

/**
 * Phone WebSocket: only assistant/issue events are sent by the server, and
 * the cookie is attached automatically by the browser. On every (re)connect
 * the screen refreshes its REST snapshot to catch up on what was missed.
 */
export function useMobileWs(options: {
  onOpen?: () => void;
  onEvent: (event: MobileWsEvent) => void;
}): WsStatus {
  const handlers = useRef(options);
  handlers.current = options;
  const [status, setStatus] = useState<WsStatus>("connecting");

  useEffect(() => {
    let closed = false;
    let socket: WebSocket | null = null;
    let retryTimer: number | undefined;
    let retryCount = 0;

    function connect() {
      if (closed) return;
      setStatus(retryCount === 0 ? "connecting" : "reconnecting");
      const protocol = window.location.protocol === "https:" ? "wss" : "ws";
      socket = new WebSocket(
        `${protocol}://${window.location.host}/ws?scope=mobile`,
      );
      socket.onopen = () => {
        if (closed) return;
        retryCount = 0;
        setStatus("open");
        handlers.current.onOpen?.();
      };
      socket.onmessage = (event) => {
        let data: MobileWsEvent;
        try {
          data = JSON.parse(String(event.data)) as MobileWsEvent;
        } catch {
          return;
        }
        handlers.current.onEvent(data);
      };
      socket.onclose = () => {
        if (closed) return;
        setStatus("reconnecting");
        const delay = Math.min(1000 * 2 ** retryCount, 8000);
        retryCount += 1;
        retryTimer = window.setTimeout(connect, delay);
      };
      socket.onerror = () => {
        try {
          socket?.close();
        } catch {
          // ignore
        }
      };
    }

    connect();
    const onVisible = () => {
      if (
        document.visibilityState === "visible" &&
        socket?.readyState !== WebSocket.OPEN
      ) {
        if (retryTimer !== undefined) window.clearTimeout(retryTimer);
        retryCount = 0;
        connect();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      closed = true;
      document.removeEventListener("visibilitychange", onVisible);
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      socket?.close();
    };
  }, []);

  return status;
}
