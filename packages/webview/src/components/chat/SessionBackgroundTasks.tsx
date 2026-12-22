import React, { useEffect, useState } from "react";
import type { BackgroundTaskSummary, VsCodeApi } from "../../types";
import "../../styles/SessionBackgroundTasks.css";

interface SessionBackgroundTasksProps {
  tasks: BackgroundTaskSummary[];
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  onStopTask?: (taskId: string) => void;
  onOpenAgentTranscript?: (task: BackgroundTaskSummary) => void;
  sessionId?: string;
  vscode?: VsCodeApi;
}

interface BackgroundTaskOutputSnapshot {
  stdout?: string;
  stderr?: string;
}

interface OutputState {
  loading: boolean;
  output?: BackgroundTaskOutputSnapshot | null;
  error?: string;
}

const taskTitle = (task: BackgroundTaskSummary): string =>
  (task.description || task.command || task.id).trim();

const relativeTime = (timestamp: number): string => {
  const elapsed = Math.max(0, Date.now() - timestamp);
  if (elapsed < 60_000) return "刚刚";
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}分钟前`;
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)}小时前`;
  if (elapsed < 7 * 86_400_000) {
    return `${Math.floor(elapsed / 86_400_000)}天前`;
  }
  return new Date(timestamp).toLocaleDateString("zh-CN", {
    month: "numeric",
    day: "numeric",
  });
};

const statusIcon = (status: BackgroundTaskSummary["status"]): string => {
  if (status === "running") return "codicon-loading codicon-modifier-spin";
  if (status === "completed") return "codicon-pass";
  if (status === "failed") return "codicon-error";
  return "codicon-circle-slash";
};

const statusLabel = (status: BackgroundTaskSummary["status"]): string => {
  if (status === "running") return "进行中";
  if (status === "completed") return "已完成";
  if (status === "failed") return "失败";
  return "已停止";
};

/**
 * The background-task section inside the conversation info card.
 *
 * Unlike the compact inline list above the composer, this keeps finished tasks
 * too so the user can inspect what ran. Shell rows expand on demand to load
 * their command and captured stdout/stderr; subagent rows open the shared
 * Agent transcript dialog.
 */
export const SessionBackgroundTasks: React.FC<SessionBackgroundTasksProps> = ({
  tasks,
  isCollapsed,
  onToggleCollapse,
  onStopTask,
  onOpenAgentTranscript,
  sessionId,
  vscode,
}) => {
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [outputs, setOutputs] = useState<Record<string, OutputState>>({});
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as {
        command?: string;
        taskId?: string;
        sessionId?: string;
        output?: unknown;
        error?: string;
      };
      if (data?.command !== "backgroundTaskOutput" || !data.taskId) return;
      if (sessionId && data.sessionId && data.sessionId !== sessionId) return;
      setOutputs((previous) => ({
        ...previous,
        [data.taskId!]: {
          loading: false,
          output:
            (data.output as BackgroundTaskOutputSnapshot | null | undefined) ??
            null,
          error: typeof data.error === "string" ? data.error : undefined,
        },
      }));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [sessionId]);

  if (tasks.length === 0) return null;

  const requestOutput = (task: BackgroundTaskSummary) => {
    if (!vscode) {
      setOutputs((previous) => ({
        ...previous,
        [task.id]: { loading: false, output: null, error: "无法读取任务输出" },
      }));
      return;
    }
    setOutputs((previous) => ({
      ...previous,
      [task.id]: { loading: true, output: previous[task.id]?.output },
    }));
    vscode.postMessage({
      command: "getBackgroundTaskOutput",
      taskId: task.id,
    });
  };

  const toggleTask = (task: BackgroundTaskSummary) => {
    if (task.type === "subagent" && onOpenAgentTranscript) {
      onOpenAgentTranscript(task);
      return;
    }
    const opening = expandedTaskId !== task.id;
    setExpandedTaskId(opening ? task.id : null);
    if (opening && !outputs[task.id] && !outputs[task.id]?.loading) {
      requestOutput(task);
    }
  };

  const copyCommand = async (task: BackgroundTaskSummary) => {
    if (!task.command) return;
    try {
      await navigator.clipboard.writeText(task.command);
      setCopiedId(task.id);
      window.setTimeout(() => {
        setCopiedId((current) => (current === task.id ? null : current));
      }, 1600);
    } catch {
      // Clipboard can be unavailable in a plain browser context; the user
      // can still select the command from the code block.
    }
  };

  const handleStop = (taskId: string) => {
    setStoppingId(taskId);
    onStopTask?.(taskId);
  };

  return (
    <div
      className="session-bg-tasks"
      data-testid="background-task-list"
      aria-label="后台任务"
    >
      <button
        type="button"
        className="session-bg-tasks-header"
        onClick={onToggleCollapse}
        aria-label={isCollapsed ? "展开后台任务" : "折叠后台任务"}
        aria-expanded={!isCollapsed}
      >
        <span className="session-bg-tasks-title">后台任务</span>
        <span className="session-bg-tasks-count">{tasks.length}</span>
        <i
          className={`codicon codicon-chevron-${
            isCollapsed ? "right" : "down"
          } session-bg-tasks-chevron`}
          aria-hidden="true"
        />
      </button>

      {!isCollapsed ? (
        <div className="session-bg-tasks-items">
          {tasks.map((task) => {
            const isExpanded = expandedTaskId === task.id;
            const isSubagent = task.type === "subagent";
            const opensAgent = isSubagent && Boolean(onOpenAgentTranscript);
            const output = outputs[task.id];
            const detail = output?.output;
            const outputText = detail
              ? [detail.stdout, detail.stderr].filter(Boolean).join("\n\n")
              : "";

            return (
              <div
                key={task.id}
                className={`session-bg-task${
                  isExpanded ? " session-bg-task--expanded" : ""
                }`}
                data-task-id={task.id}
              >
                <div className="session-bg-task-row">
                  <button
                    type="button"
                    className="session-bg-task-toggle"
                    onClick={() => toggleTask(task)}
                    aria-expanded={opensAgent ? undefined : isExpanded}
                    aria-haspopup={opensAgent ? "dialog" : undefined}
                    title={taskTitle(task)}
                    data-testid={`session-bg-task-toggle-${task.id}`}
                  >
                    <i
                      className={`codicon ${statusIcon(task.status)} session-bg-task-status`}
                      aria-hidden="true"
                      title={statusLabel(task.status)}
                    />
                    <span className="session-bg-task-title">
                      {taskTitle(task)}
                    </span>
                    <span className="session-bg-task-time">
                      {relativeTime(task.endTime ?? task.startTime)}
                    </span>
                    <i
                      className={`codicon codicon-chevron-${
                        opensAgent ? "right" : isExpanded ? "down" : "right"
                      } session-bg-task-chevron`}
                      aria-hidden="true"
                    />
                  </button>
                  {task.status === "running" && onStopTask ? (
                    <button
                      type="button"
                      className="session-bg-task-stop"
                      onClick={() => handleStop(task.id)}
                      disabled={stoppingId === task.id}
                      data-testid={`background-task-stop-${task.id}`}
                    >
                      {stoppingId === task.id ? "停止中…" : "停止"}
                    </button>
                  ) : null}
                </div>

                {isExpanded && !opensAgent ? (
                  <div className="session-bg-task-detail">
                    {task.command ? (
                      <div className="session-bg-command-row">
                        <code
                          className="session-bg-command"
                          data-testid={`session-bg-command-${task.id}`}
                        >
                          <span className="session-bg-command-prompt">$</span>{" "}
                          {task.command}
                        </code>
                        <button
                          type="button"
                          className="session-bg-copy"
                          onClick={() => void copyCommand(task)}
                        >
                          {copiedId === task.id ? "已复制" : "复制"}
                        </button>
                      </div>
                    ) : null}
                    <div className="session-bg-output">
                      {output?.loading ? (
                        <div className="session-bg-output-placeholder">
                          正在读取输出…
                        </div>
                      ) : output?.error ? (
                        <div className="session-bg-output-placeholder session-bg-output-error">
                          {output.error}
                        </div>
                      ) : outputText ? (
                        <pre
                          className="session-bg-output-text"
                          data-testid={`session-bg-output-${task.id}`}
                        >
                          {outputText}
                        </pre>
                      ) : (
                        <div className="session-bg-output-placeholder">
                          暂无输出
                        </div>
                      )}
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
};
