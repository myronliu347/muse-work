import { useCallback, useEffect, useState } from "react";
import type {
  MuseApiClient,
  MuseAutomation,
  MuseAutomationRun,
} from "../../muse/apiClient";
import { AutomationEditor } from "./AutomationEditor";
import { blankAutomation, isNewAutomation } from "./automationDraft";
import {
  nextAutomationRunAt,
  summarizeTrigger,
} from "./scheduleUi";
import { displayHomeInText } from "../../utils/filePathDisplay";
import "../../styles/AutomationsPage.css";
import "../../styles/ConfirmDialog.css";

type PostToHost = (msg: Record<string, unknown>) => void;

export interface AutomationsPageProps {
  api: MuseApiClient;
  postToHost: PostToHost;
  recentWorkdirs: string[];
}

function lastMeta(automation: MuseAutomation): string {
  if (automation.mode === "remind") return "提醒助手";
  if (!automation.workdir) return "未选工作目录";
  return (
    automation.workdir.split(/[\\/]/).filter(Boolean).pop() || automation.workdir
  );
}

function formatRunTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const RUN_STATUS_LABEL: Record<MuseAutomationRun["status"], string> = {
  running: "正在运行",
  succeeded: "成功",
  failed: "失败",
  stopped: "已停止",
  skipped: "已跳过",
};

function lastRunLabel(run: MuseAutomationRun): string {
  return `上次 ${formatRunTime(run.startedAt)} ${RUN_STATUS_LABEL[run.status]}`;
}

export const AutomationsPage: React.FC<AutomationsPageProps> = ({
  api,
  postToHost,
  recentWorkdirs,
}) => {
  const [automations, setAutomations] = useState<MuseAutomation[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastRuns, setLastRuns] = useState<
    Record<string, MuseAutomationRun | undefined>
  >({});

  const load = useCallback(async () => {
    const res = await api.listAutomations();
    setAutomations(res.automations);
    const entries = await Promise.all(
      res.automations.map(async (automation) => {
        try {
          const runs = await api.listAutomationRuns(automation.id);
          return [automation.id, runs.runs?.[0]] as const;
        } catch {
          return [automation.id, undefined] as const;
        }
      }),
    );
    setLastRuns(Object.fromEntries(entries));
  }, [api]);

  useEffect(() => {
    void load().catch((err) => {
      setError(err instanceof Error ? err.message : String(err));
    });
  }, [load]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.data?.command !== "automation:changed") return;
      void load().catch(() => undefined);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [load]);

  const selected = isNewAutomation(selectedId ?? "")
    ? blankAutomation()
    : (automations.find((item) => item.id === selectedId) ?? null);

  const toggle = async (automation: MuseAutomation, event: React.MouseEvent) => {
    event.stopPropagation();
    try {
      setError(null);
      const res = automation.enabled
        ? await api.disableAutomation(automation.id)
        : await api.enableAutomation(automation.id);
      setAutomations((prev) =>
        prev.map((item) => (item.id === res.automation.id ? res.automation : item)),
      );
    } catch (err) {
      const raw = err instanceof Error ? err.message : "无法切换启用状态";
      setError(
        raw.includes("incomplete")
          ? automation.mode === "remind"
            ? "启用前需要写给助手的话，和至少一个触发器。"
            : "启用前需要指令、工作目录和至少一个触发器。"
          : raw.replace(/^Muse API \d+:\s*/, ""),
      );
    }
  };

  const createDraft = () => {
    setError(null);
    setSelectedId(blankAutomation().id);
  };

  return (
    <div
      className={`automations-page${selected ? " automations-page--editor" : ""}`}
      data-testid="automations-page"
    >
      {selected ? (
        <AutomationEditor
          key={selected.id}
          api={api}
          automation={selected}
          recentWorkdirs={recentWorkdirs}
          postToHost={postToHost}
          onBack={() => {
            setSelectedId(null);
            void load();
          }}
          onChanged={(next) => {
            setSelectedId(next.id);
            setAutomations((prev) => {
              const rest = prev.filter((item) => item.id !== next.id);
              return [next, ...rest];
            });
          }}
          onDeleted={() => {
            setSelectedId(null);
            void load();
          }}
        />
      ) : (
        <>
        <header className="automations-page-bar">
          <h1>自动化</h1>
        </header>
        <div className="automations-page-scroll">
          <div className="automations-page-inner">
            <div className="automations-page-head">
              <div>
                <p>创建规则，按时间或条件自动运行 Agent。</p>
              </div>
              <span className="automations-grow" />
              {automations.length > 0 ? (
                <button
                  type="button"
                  className="automations-btn automations-btn-primary"
                  onClick={() => createDraft()}
                >
                  新建自动化
                </button>
              ) : null}
            </div>
            {error ? (
              <div className="automations-error">
                {displayHomeInText(error)}
              </div>
            ) : null}
            {automations.length === 0 && !error ? (
              <div className="automations-empty" data-testid="automations-empty">
                <div className="automations-empty-preview" aria-hidden="true">
                  <div className="automations-list">
                    <div className="automations-card">
                      <span className="automations-switch">
                        <i />
                      </span>
                      <div className="automations-card-body">
                        <div className="automations-card-title">
                          工作日早上同步 changelog
                        </div>
                        <div className="automations-card-sub">
                          <span>工作日 09:00</span>
                          <span>muse-work</span>
                        </div>
                      </div>
                    </div>
                    <div className="automations-card">
                      <span className="automations-switch">
                        <i />
                      </span>
                      <div className="automations-card-body">
                        <div className="automations-card-title">PR 合并后跑测试</div>
                        <div className="automations-card-sub">
                          <span>条件触发</span>
                          <span>未选工作目录</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
                <h2>还没有自动化</h2>
                <p>建一条规则，到点或满足条件时自动跑 Agent。</p>
                <button
                  type="button"
                  className="automations-btn automations-btn-primary"
                  onClick={() => createDraft()}
                >
                  新建自动化
                </button>
              </div>
            ) : (
              <div className="automations-list">
                {automations.map((automation) => {
                  const lastRun = lastRuns[automation.id];
                  const nextAt = automation.enabled
                    ? nextAutomationRunAt(automation.triggers, Date.now())
                    : null;
                  return (
                  <div
                    key={automation.id}
                    className={`automations-card${automation.enabled ? "" : " off"}`}
                  >
                    <button
                      type="button"
                      className={`automations-switch${automation.enabled ? " on" : ""}`}
                      aria-label="启用"
                      aria-checked={automation.enabled}
                      role="switch"
                      onClick={(event) => void toggle(automation, event)}
                    >
                      <i />
                    </button>
                    <div className="automations-card-body">
                      <button
                        type="button"
                        className="automations-card-title-button"
                        data-testid={`automation-open-${automation.id}`}
                        onClick={() => setSelectedId(automation.id)}
                      >
                        <span className="automations-card-title">
                          {automation.name.trim() || "未命名"}
                        </span>
                        <span className="automations-card-hover-edit">编辑</span>
                        <i
                          className="codicon codicon-chevron-right automations-card-chevron"
                          aria-hidden="true"
                        />
                      </button>
                      <div className="automations-card-sub">
                        <span>
                          {automation.triggers.length
                            ? automation.triggers.map(summarizeTrigger).join(" · ")
                            : "未设置触发器"}
                        </span>
                        <span>{lastMeta(automation)}</span>
                      </div>
                      {lastRun || nextAt ? (
                        <div
                          className={`automations-card-run${
                            lastRun
                              ? ` automations-card-run--${lastRun.status}`
                              : ""
                          }`}
                          data-testid={`automation-last-run-${automation.id}`}
                          title={lastRun?.error}
                        >
                          {lastRun ? lastRunLabel(lastRun) : null}
                          {nextAt ? (
                            <span data-testid={`automation-next-run-${automation.id}`}>
                              {lastRun ? " · " : ""}下次 {formatRunTime(nextAt)}
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
        </>
      )}
    </div>
  );
};
