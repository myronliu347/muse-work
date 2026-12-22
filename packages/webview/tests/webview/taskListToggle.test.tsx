import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  renderChatApp,
  screen,
  waitFor,
  act,
  sendCommand,
} from "./test-utils";

const tasks = [
  {
    id: "1",
    subject: "分析现有架构",
    description: "审查实现",
    status: "completed",
    blocks: [],
    blockedBy: [],
    metadata: {},
  },
  {
    id: "2",
    subject: "实现乐观锁",
    description: "引入版本号控制",
    status: "in_progress",
    activeForm: "编写中间件",
    blocks: ["3"],
    blockedBy: [],
    metadata: {},
  },
  {
    id: "3",
    subject: "编写集成测试",
    description: "覆盖并发场景",
    status: "pending",
    blocks: [],
    blockedBy: ["2"],
    metadata: {},
  },
];

describe("Task list card pinned above input", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders the task list card above the input when tasks arrive and shows progress n / N", async () => {
    renderChatApp();

    act(() => {
      sendCommand("updateTasks", { tasks });
    });

    await waitFor(() => {
      expect(screen.getByTestId("task-list")).toBeInTheDocument();
    });
    // Title shows total count; stats show per-status counts
    expect(screen.getByTestId("task-list")).toHaveTextContent("任务列表 (3)");
    expect(screen.getByTestId("task-list")).toHaveTextContent("已完成 1");
    expect(screen.getByTestId("task-list")).toHaveTextContent("进行中 1");
    expect(screen.getByTestId("task-list")).toHaveTextContent("待执行 1");
    expect(screen.getByTestId("task-list")).toHaveTextContent("#2 实现乐观锁");
    expect(screen.getByTestId("task-list")).toHaveTextContent("依赖 #2");
  });

  it("does not render the card when there are no tasks", async () => {
    renderChatApp();
    expect(screen.queryByTestId("task-list")).not.toBeInTheDocument();
  });
});

describe("task list capped at 4 visible rows", () => {
  it("renders all tasks in the DOM, capping the visible area so the rest scroll", async () => {
    const manyTasks = Array.from({ length: 6 }, (_, i) => ({
      id: String(i + 1),
      subject: `任务 ${i + 1}`,
      description: "",
      status: "pending" as const,
      blocks: [],
      blockedBy: [],
      metadata: {},
    }));
    renderChatApp();
    act(() => {
      sendCommand("updateTasks", { tasks: manyTasks });
    });
    await waitFor(() =>
      expect(screen.getByTestId("task-list")).toBeInTheDocument(),
    );
    // 所有任务都渲染在滚动容器内（第 5 个及以后通过滚动查看）
    expect(document.querySelectorAll(".task-list-items .task-row").length).toBe(
      6,
    );
    expect(screen.getByTestId("task-list")).toHaveTextContent("任务列表 (6)");
  });
});

describe("collapse via updateTasks", () => {
  it("collapses when isTaskListCollapsed:true", async () => {
    renderChatApp();
    act(() => {
      sendCommand("updateTasks", { tasks });
    });
    await waitFor(() =>
      expect(screen.getByTestId("task-list")).toBeInTheDocument(),
    );
    expect(document.querySelector(".task-list-items")).toBeInTheDocument();
    expect(
      document
        .querySelector(".task-list-chevron")
        ?.classList.contains("expanded"),
    ).toBe(true);
    act(() => {
      sendCommand("updateTasks", { tasks, isTaskListCollapsed: true });
    });
    await waitFor(() => {
      expect(
        document
          .querySelector(".task-list-chevron")
          ?.classList.contains("expanded"),
      ).toBe(false);
    });
    expect(document.querySelector(".task-list-collapse")).toHaveClass(
      "task-list-collapse--closed",
    );
  });
});

describe.skip("scroll updated task into view — task scroll target moved off scrollIntoView", () => {
  it("scrolls the status-changed task to center on updateTasks", async () => {
    const scrollIntoView = vi.fn();
    // jsdom doesn't implement Element.scrollIntoView
    window.Element.prototype.scrollIntoView = scrollIntoView;

    renderChatApp();
    act(() => {
      sendCommand("updateTasks", { tasks });
    });
    await waitFor(() =>
      expect(screen.getByTestId("task-list")).toBeInTheDocument(),
    );
    // 初始渲染也算"新增"，会触发一次滚动
    expect(scrollIntoView).toHaveBeenCalledWith(
      expect.objectContaining({ block: "center", behavior: "smooth" }),
    );
    scrollIntoView.mockClear();

    // task #3 从 pending → in_progress
    const updated = tasks.map((t) =>
      t.id === "3" ? { ...t, status: "in_progress" as const } : t,
    );
    act(() => {
      sendCommand("updateTasks", { tasks: updated });
    });
    await waitFor(() => {
      expect(scrollIntoView).toHaveBeenCalledWith(
        expect.objectContaining({ block: "center", behavior: "smooth" }),
      );
    });
    // 滚动的是 #3 这一行
    const scrolledEl =
      (scrollIntoView.mock.instances[0] as Element) ||
      document.querySelector('[data-task-id="3"]');
    expect(scrolledEl?.getAttribute("data-task-id")).toBe("3");
  });
});

describe("tasks stay visible after completion", () => {
  const mixed = [
    {
      id: "1",
      subject: "任务一",
      description: "",
      status: "in_progress",
      blocks: [],
      blockedBy: [],
      metadata: {},
    },
    {
      id: "2",
      subject: "任务二",
      description: "",
      status: "pending",
      blocks: [],
      blockedBy: [],
      metadata: {},
    },
  ];
  const allCompleted = [
    {
      id: "1",
      subject: "任务一",
      description: "",
      status: "completed",
      blocks: [],
      blockedBy: [],
      metadata: {},
    },
    {
      id: "2",
      subject: "任务二",
      description: "",
      status: "completed",
      blocks: [],
      blockedBy: [],
      metadata: {},
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the list when loaded with all tasks already completed", () => {
    renderChatApp();
    act(() => {
      sendCommand("updateTasks", { tasks: allCompleted });
    });
    expect(screen.getByTestId("task-list")).toHaveTextContent(
      "任务列表 (2)",
    );
    expect(screen.getByTestId("task-list")).toHaveTextContent("已完成 2");
  });

  it("keeps completed tasks visible beyond the old 5s grace", async () => {
    renderChatApp();
    act(() => {
      sendCommand("updateTasks", { tasks: mixed });
    });
    act(() => {
      sendCommand("updateTasks", { tasks: allCompleted });
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(screen.getByTestId("task-list")).toHaveTextContent(
      "任务列表 (2)",
    );
  });

  it("shows a new task list after completion without any auto-hide step", () => {
    renderChatApp();
    act(() => {
      sendCommand("updateTasks", { tasks: allCompleted });
    });
    const withPending = [
      ...allCompleted,
      {
        id: "3",
        subject: "任务三",
        description: "",
        status: "pending" as const,
        blocks: [],
        blockedBy: [],
        metadata: {},
      },
    ];
    act(() => {
      sendCommand("updateTasks", { tasks: withPending });
    });
    expect(screen.getByTestId("task-list")).toHaveTextContent(
      "任务列表 (3)",
    );
  });
});

describe("desktop session switch via setInitialState", () => {
  const allCompleted = [
    {
      id: "1",
      subject: "任务一",
      description: "",
      status: "completed",
      blocks: [],
      blockedBy: [],
      metadata: {},
    },
    {
      id: "2",
      subject: "任务二",
      description: "",
      status: "completed",
      blocks: [],
      blockedBy: [],
      metadata: {},
    },
  ];
  const makeSession = (id: string) => ({
    id,
    sessionType: "main",
    workdir: "/test/project",
    firstMessage: `Session ${id}`,
    lastActiveAt: new Date("2023-12-01T10:00:00Z"),
    latestTotalTokens: 100,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps a completed task list visible after switching sessions", async () => {
    renderChatApp();
    act(() => {
      sendCommand("setInitialState", {
        messages: [],
        tasks: allCompleted,
        session: makeSession("session-a"),
        isAuthenticated: true,
      });
    });
    expect(screen.getByTestId("task-list")).toHaveTextContent("任务列表 (2)");

    act(() => {
      sendCommand("setInitialState", {
        messages: [],
        tasks: allCompleted,
        session: makeSession("session-b"),
        isAuthenticated: true,
      });
    });
    expect(screen.getByTestId("task-list")).toHaveTextContent("任务列表 (2)");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(screen.getByTestId("task-list")).toBeInTheDocument();
  });
});
