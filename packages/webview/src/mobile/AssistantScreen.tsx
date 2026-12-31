import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { api, formatExpiry } from "./api";
import { Markdown } from "./Markdown";
import type {
  AssistantChatEvent,
  AssistantLine,
  AssistantPage,
  AssistantQueueItem,
  Device,
  MuseChatImage,
} from "./types";
import { Logo, Spinner, TabBar } from "./ui";
import { useMobileWs } from "./useMobileWs";
import type { MobileRoute } from "./routes";

function imageSrc(image: MuseChatImage): string {
  return image.data.startsWith("data:")
    ? image.data
    : `data:${image.mediaType};base64,${image.data}`;
}

function baseName(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || filePath;
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function dayLabel(at: number): string {
  const date = new Date(at);
  const today = new Date();
  if (
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate()
  ) {
    return "今天";
  }
  return date.toLocaleDateString("zh-CN", { month: "long", day: "numeric" });
}

function eventView(event: AssistantChatEvent): {
  label: string;
  title: string;
  meta?: string;
  tone: "accent" | "green" | "amber" | "muted";
} {
  switch (event.kind) {
    case "issue-created":
      return {
        label: "创建事项",
        title: event.title,
        meta: event.type,
        tone: "accent",
      };
    case "issue-closed":
      return {
        label: event.status === "completed" ? "事项完成" : "事项取消",
        title: event.title,
        meta: event.note || event.type,
        tone: event.status === "completed" ? "green" : "muted",
      };
    case "issue-turn":
      return {
        label: "事项回合",
        title: event.title,
        meta: `执行清单 ${event.done} / ${event.total}${
          event.rounds && event.rounds > 1 ? ` · ${event.rounds} 轮` : ""
        }`,
        tone: "green",
      };
    case "automation": {
      const status =
        event.status === "succeeded"
          ? "成功"
          : event.status === "failed"
            ? "失败"
            : event.status === "stopped"
              ? "已停止"
              : "已跳过";
      return {
        label: "自动化",
        title: event.name,
        meta: [status, event.summary || event.error].filter(Boolean).join(" · "),
        tone: event.status === "failed" ? "amber" : "muted",
      };
    }
  }
}

function EventCard({ line }: { line: AssistantLine }) {
  if (!line.event) return null;
  const view = eventView(line.event);
  return (
    <div className={`event-card tone-${view.tone}`}>
      <span className="event-mark" aria-hidden="true" />
      <div className="event-copy">
        <span className="event-label">{view.label}</span>
        <strong>{view.title}</strong>
        {view.meta ? <small>{view.meta}</small> : null}
      </div>
      <span className="event-time">{clock(line.at)}</span>
    </div>
  );
}

function MessageLine({
  line,
  showDay,
}: {
  line: AssistantLine;
  showDay: boolean;
}) {
  const content = line.message.trim();
  const isEvent = Boolean(line.event);
  const images = line.images ?? [];
  const files = line.files ?? [];
  if (!content && !isEvent && images.length === 0 && files.length === 0) {
    return null;
  }

  return (
    <>
      {showDay ? <div className="chat-day">{dayLabel(line.at)}</div> : null}
      {isEvent ? <EventCard line={line} /> : null}
      {content ? (
        <div className={`msg-row ${line.role === "user" ? "user" : "bot"}`}>
          {line.role === "assistant" ? (
            <span className="msg-avatar" aria-hidden="true">
              <img src="/m/assets/muse-mark.png" alt="" />
            </span>
          ) : null}
          <div className="msg-body">
            <div className="bubble">
              {line.role === "assistant" ? (
                <Markdown text={line.message} />
              ) : (
                <p className="plain-message">{line.message}</p>
              )}
            </div>
            {line.role === "user" ? (
              <div className="msg-meta">{clock(line.at)}</div>
            ) : null}
          </div>
        </div>
      ) : null}
      {images.length > 0 ? (
        <div className="msg-images">
          {images.map((image, index) => (
            <img
              key={index}
              src={imageSrc(image)}
              alt=""
              loading="lazy"
              draggable={false}
            />
          ))}
        </div>
      ) : null}
      {files.length > 0 ? (
        <div className="line-files">
          {files.map((file) => (
            <span className="file-chip" key={file} title={file}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <path d="M14 2v6h6" />
              </svg>
              {baseName(file)}
            </span>
          ))}
        </div>
      ) : null}
    </>
  );
}

function MeSheet(props: {
  device: Device;
  onClose: () => void;
  onLogout: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <div
      className="sheet-backdrop"
      role="presentation"
      onClick={props.onClose}
    >
      <section
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label="我的"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="sheet-handle" aria-hidden="true" />
        <div className="sheet-head">
          <div>
            <strong>我的</strong>
            <small>这台手机 · {props.device.name}</small>
          </div>
          <button
            className="sheet-close"
            type="button"
            onClick={props.onClose}
            aria-label="关闭"
          >
            ×
          </button>
        </div>

        <div className="sheet-group">
          <div className="sheet-row">
            <span>设备</span>
            <strong>{props.device.name}</strong>
          </div>
          <div className="sheet-row">
            <span>连接</span>
            <strong><span className="status-dot" />Tailscale 私有网络</strong>
          </div>
          <div className="sheet-row">
            <span>配对有效期</span>
            <strong>至 {formatExpiry(props.device.expiresAt)}</strong>
          </div>
        </div>

        <p className="sheet-note">
          手机只访问助手、事项和产物相关的移动端接口。需要撤销访问时，可以在这里退出，或在电脑端的「手机访问」里撤销设备。
        </p>

        <button
          className="sheet-logout"
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await props.onLogout();
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "正在退出…" : "退出这台手机"}
        </button>
      </section>
    </div>
  );
}

export function AssistantScreen(props: {
  device: Device;
  onUnauthorized: () => void;
  onLogout: () => Promise<void>;
  onNavigate: (route: MobileRoute) => void;
}) {
  const { device, onUnauthorized, onLogout, onNavigate } = props;
  const [lines, setLines] = useState<AssistantLine[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [working, setWorking] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [queue, setQueue] = useState<AssistantQueueItem[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [meOpen, setMeOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const atBottomRef = useRef(true);
  const lineCountRef = useRef(0);

  const refresh = useCallback(async () => {
    const [messageResult, sessionResult, queueResult] = await Promise.all([
      api<AssistantPage>("/mobile/assistant/messages?limit=50"),
      api<{ working?: boolean; compacting?: boolean }>(
        "/mobile/assistant/session",
      ),
      api<{ items?: AssistantQueueItem[] }>("/mobile/assistant/queue"),
    ]);
    if (
      messageResult.status === 401 ||
      sessionResult.status === 401 ||
      queueResult.status === 401
    ) {
      onUnauthorized();
      return;
    }
    if (!messageResult.ok || !messageResult.data) {
      throw new Error("assistant messages unavailable");
    }
    setLines(messageResult.data.messages);
    setHasMore(messageResult.data.hasMore);
    if (sessionResult.ok && sessionResult.data) {
      setWorking(Boolean(sessionResult.data.working));
      setCompacting(Boolean(sessionResult.data.compacting));
    }
    if (queueResult.ok && queueResult.data) {
      setQueue(queueResult.data.items ?? []);
    }
  }, [onUnauthorized]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    void refresh()
      .catch(() => {
        if (!cancelled) {
          setLoadError("无法读取助手消息，请检查电脑和 Tailscale 是否在线");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  const wsStatus = useMobileWs({
    onOpen: () => {
      void refresh().catch(() => undefined);
    },
    onEvent: (data) => {
      if (data.type === "assistant:chat" && "line" in data) {
        const line = data.line;
        if (!line) return;
        setLines((previous) =>
          previous.some((item) => item.id === line.id)
            ? previous
            : [...previous, line],
        );
      } else if (data.type === "assistant:cleared") {
        setLines([]);
        setHasMore(false);
      } else if (data.type === "assistant:status") {
        const status = data as { working?: boolean; compacting?: boolean };
        setWorking(Boolean(status.working));
        if (typeof status.compacting === "boolean") {
          setCompacting(status.compacting);
        } else if (!status.working) {
          setCompacting(false);
        }
      } else if (data.type === "assistant:queue") {
        const queueData = data as { items?: AssistantQueueItem[] };
        if (Array.isArray(queueData.items)) setQueue(queueData.items);
      }
    },
  });

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const grew = lines.length > lineCountRef.current;
    lineCountRef.current = lines.length;
    if (grew && atBottomRef.current) {
      scroller.scrollTop = scroller.scrollHeight;
    }
  }, [lines]);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 112)}px`;
  }, [input]);

  async function loadOlder() {
    if (loadingOlder || !hasMore) return;
    const first = lines[0];
    const scroller = scrollRef.current;
    if (!first || !scroller) return;
    const previousHeight = scroller.scrollHeight;
    const previousTop = scroller.scrollTop;
    setLoadingOlder(true);
    try {
      const result = await api<AssistantPage>(
        `/mobile/assistant/messages?before=${encodeURIComponent(first.id)}&limit=50`,
      );
      if (result.status === 401) {
        onUnauthorized();
        return;
      }
      if (result.ok && result.data) {
        setLines((previous) => {
          const known = new Set(previous.map((item) => item.id));
          return [...result.data!.messages.filter((item) => !known.has(item.id)), ...previous];
        });
        setHasMore(result.data.hasMore);
        window.requestAnimationFrame(() => {
          if (!scrollRef.current) return;
          scrollRef.current.scrollTop =
            scrollRef.current.scrollHeight - previousHeight + previousTop;
        });
      }
    } catch {
      setSendError("加载更早消息失败，请重试");
    } finally {
      setLoadingOlder(false);
    }
  }

  async function send() {
    const message = input.trim();
    if (!message || sending) return;
    const temporary: AssistantLine = {
      id: `local-${Date.now()}`,
      at: Date.now(),
      role: "user",
      message,
    };
    setLines((previous) => [...previous, temporary]);
    setInput("");
    setSendError(null);
    setSending(true);
    atBottomRef.current = true;
    try {
      const result = await api<AssistantLine & { error?: string }>(
        "/mobile/assistant/messages",
        {
          method: "POST",
          body: JSON.stringify({ message }),
        },
      );
      if (result.status === 401) {
        onUnauthorized();
        return;
      }
      if (!result.ok || !result.data) {
        setLines((previous) => previous.filter((item) => item.id !== temporary.id));
        setInput(message);
        setSendError(result.data?.error || "发送失败，请重试");
        return;
      }
      const saved = result.data;
      setLines((previous) => {
        const withoutTemporary = previous.filter((item) => item.id !== temporary.id);
        if (withoutTemporary.some((item) => item.id === saved.id)) {
          return withoutTemporary;
        }
        return [...withoutTemporary, saved];
      });
    } catch {
      setLines((previous) => previous.filter((item) => item.id !== temporary.id));
      setInput(message);
      setSendError("无法连接电脑，请检查 Tailscale 和 Muse 是否在线");
    } finally {
      setSending(false);
    }
  }

  const waiting = queue.filter((item) => !item.active).length;
  const showWorking = working || compacting || waiting > 0;
  const statusText = working
    ? waiting > 0
      ? `小盏正在处理 · 还有 ${waiting} 条在排队`
      : "小盏正在处理"
    : compacting
      ? "小盏正在整理上下文"
      : waiting > 0
        ? `还有 ${waiting} 条在排队`
        : "";

  return (
    <main className="assistant-page">
      <header className="home-header">
        <div className="home-identity">
          <Logo size="small" />
          <div>
            <div className="home-name">小盏</div>
            <div className="home-sub">
              <span className={`live-dot ${wsStatus === "open" ? "" : "is-offline"}`} />
              {wsStatus === "open"
                ? "助手在线 · 已连接电脑"
                : wsStatus === "connecting"
                  ? "正在连接电脑…"
                  : "连接中断，正在重连…"}
            </div>
          </div>
        </div>
        <button
          className="avatar-btn avatar-btn--text"
          type="button"
          aria-label="我的"
          onClick={() => setMeOpen(true)}
        >
          我
        </button>
      </header>

      <div className="chat-scroll" ref={scrollRef}>
        {loading ? (
          <div className="chat-loading">
            <Spinner />
            <span>正在读取对话…</span>
          </div>
        ) : loadError ? (
          <div className="chat-loading">
            <p>{loadError}</p>
            <button
              className="secondary-btn"
              type="button"
              onClick={() => {
                setLoading(true);
                setLoadError(null);
                void refresh()
                  .catch(() => setLoadError("无法读取助手消息，请检查电脑和 Tailscale 是否在线"))
                  .finally(() => setLoading(false));
              }}
            >
              重试
            </button>
          </div>
        ) : (
          <>
            {hasMore ? (
              <button
                className="load-older"
                type="button"
                disabled={loadingOlder}
                onClick={() => void loadOlder()}
              >
                {loadingOlder ? "正在加载…" : "加载更早的消息"}
              </button>
            ) : null}
            {lines.length === 0 ? (
              <div className="empty-chat">
                <Logo size="small" />
                <strong>还没有对话</strong>
                <p>告诉小盏你想推进的事，它会开始跟进。</p>
              </div>
            ) : (
              <div className="chat-thread">
                {lines.map((line, index) => (
                  <MessageLine
                    key={line.id}
                    line={line}
                    showDay={
                      index === 0 || dayLabel(line.at) !== dayLabel(lines[index - 1].at)
                    }
                  />
                ))}
              </div>
            )}
          </>
        )}
      </div>

      <div className="composer-wrap">
        {sendError ? <p className="send-error" role="alert">{sendError}</p> : null}
        {showWorking ? (
          <div className="working-pill">
            <Spinner />
            {statusText}
          </div>
        ) : null}
        <div className="composer">
          <textarea
            ref={textareaRef}
            rows={1}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                (event.metaKey || event.ctrlKey) &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                void send();
              }
            }}
            placeholder="想做点什么，写在这里"
            aria-label="给助手发消息"
            autoComplete="off"
          />
          <button
            className="send-btn"
            type="button"
            disabled={sending || !input.trim()}
            onClick={() => void send()}
            aria-label="发送"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 19V5" />
              <path d="m5 12 7-7 7 7" />
            </svg>
          </button>
        </div>
      </div>

      <TabBar
        active="assistant"
        onSelect={(tab) => onNavigate({ kind: tab })}
      />

      {meOpen ? (
        <MeSheet
          device={device}
          onClose={() => setMeOpen(false)}
          onLogout={onLogout}
        />
      ) : null}
    </main>
  );
}
