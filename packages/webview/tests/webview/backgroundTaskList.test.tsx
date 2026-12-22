import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  renderChatApp,
  screen,
  act,
  sendCommand,
  fireEvent,
  waitFor,
} from "./test-utils";
import type { BackgroundTaskSummary } from "../../src/types";

const runningTask: BackgroundTaskSummary = {
  id: "bg-1",
  type: "shell",
  status: "running",
  startTime: 1000,
  command: "npm run build",
  description: "构建 monorepo",
};

const completedTask: BackgroundTaskSummary = {
  id: "bg-2",
  type: "subagent",
  status: "completed",
  startTime: 1000,
  endTime: 60000,
  description: "探索代码结构",
};

describe("SessionBackgroundTasks interactions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("does not render when there are no background tasks", () => {
    renderChatApp();
    expect(screen.queryByTestId("background-task-list")).not.toBeInTheDocument();
  });

  it("posts stopBackgroundTask when the stop button of a running task is clicked", () => {
    const { vscode } = renderChatApp();
    act(() => {
      sendCommand("updateBackgroundTasks", { tasks: [runningTask] });
    });

    fireEvent.click(screen.getByTestId("background-task-stop-bg-1"));
    expect(vscode.postMessage).toHaveBeenCalledWith({
      command: "stopBackgroundTask",
      taskId: "bg-1",
    });
  });

  it("keeps completed and failed tasks as history", () => {
    renderChatApp();
    act(() => {
      sendCommand("updateBackgroundTasks", {
        tasks: [{ ...runningTask, status: "failed" }],
      });
    });
    expect(screen.getByTestId("background-task-list")).toHaveTextContent(
      "构建 monorepo",
    );

    act(() => {
      sendCommand("updateBackgroundTasks", { tasks: [completedTask] });
    });
    expect(screen.getByTestId("background-task-list")).toHaveTextContent(
      "探索代码结构",
    );
  });

  it("shows all statuses when the payload mixes them", () => {
    renderChatApp();
    act(() => {
      sendCommand("updateBackgroundTasks", {
        tasks: [runningTask, completedTask],
      });
    });
    const list = screen.getByTestId("background-task-list");
    expect(list).toHaveTextContent("后台任务2");
    expect(list).toHaveTextContent("构建 monorepo");
    expect(list).toHaveTextContent("探索代码结构");
  });

  it("expands a shell task to show its command and loads its output", async () => {
    const { vscode } = renderChatApp();
    act(() => {
      sendCommand("updateBackgroundTasks", { tasks: [runningTask] });
    });

    fireEvent.click(screen.getByTestId("session-bg-task-toggle-bg-1"));
    expect(vscode.postMessage).toHaveBeenCalledWith({
      command: "getBackgroundTaskOutput",
      taskId: "bg-1",
    });
    expect(screen.getByTestId("session-bg-command-bg-1")).toHaveTextContent(
      "npm run build",
    );
    expect(screen.getByText("正在读取输出…")).toBeInTheDocument();

    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            command: "backgroundTaskOutput",
            taskId: "bg-1",
            output: { stdout: "build ok\n", stderr: "one warning" },
          },
        }),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId("session-bg-output-bg-1")).toHaveTextContent(
        "build ok",
      );
    });
    expect(screen.getByTestId("session-bg-output-bg-1")).toHaveTextContent(
      "one warning",
    );
  });

  it("opens the agent transcript dialog for a background subagent task", async () => {
    renderChatApp();
    act(() => {
      sendCommand("updateBackgroundTasks", { tasks: [completedTask] });
    });

    fireEvent.click(screen.getByTestId("session-bg-task-toggle-bg-2"));
    await waitFor(() => {
      expect(screen.getByTestId("agent-transcript-popup")).toBeInTheDocument();
    });
    expect(screen.getByTestId("agent-transcript-popup")).toHaveTextContent(
      "探索代码结构",
    );
  });
});
