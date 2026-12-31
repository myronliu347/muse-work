import { test, expect } from "../utils/desktopTestHarness.js";
import { MessageInjector } from "../utils/messageInjector.js";
import { screenshotWebp } from "../utils/screenshot.js";

/** README: assistant page with issues — chat on the left, 事项 on the right. */
test("capture assistant page with issues", async ({ webviewPage }) => {
  const injector = new MessageInjector(webviewPage);
  await webviewPage.setViewportSize({ width: 1680, height: 1000 });

  const now = Date.now();
  const at = (minutesAgo: number): number => now - minutesAgo * 60_000;
  const feed = [
    {
      id: "line-1",
      at: at(46),
      role: "user",
      message:
        "把这三件事都推进一下：登录页输入框对齐、依赖升级到最新 minor、今天的 PR 汇总。",
    },
    {
      id: "line-2",
      at: at(45),
      role: "assistant",
      message:
        "收到，三件都开单了。登录页对齐我先看完再报；依赖升级交给执行会话；PR 汇总走 9:00 的定时任务。",
    },
    {
      id: "line-3",
      at: at(44),
      role: "assistant",
      message: "",
      event: {
        kind: "issue-created",
        issueId: "issue-login",
        title: "登录页输入框对齐",
        type: "bug",
      },
    },
    {
      id: "line-5",
      at: at(21),
      role: "assistant",
      message: "",
      event: {
        kind: "issue-turn",
        issueId: "issue-login",
        title: "登录页输入框对齐",
        done: 5,
        total: 5,
      },
    },
    {
      id: "line-6",
      at: at(12),
      role: "assistant",
      message:
        "登录页对齐 5 项全部完成：42/32 两档输入框统一到 32px，按钮 32/28/22 与编辑/停用态已对齐，尺寸改用 token，回归截图通过。验收记录已放入 docs/login-alignment-review.md。",
      issueId: "issue-login",
    },
    {
      id: "line-8",
      at: at(1),
      role: "assistant",
      message: "",
      event: {
        kind: "automation",
        automationId: "auto-pr",
        name: "每天 9:00 看 PR",
        status: "succeeded",
        summary: "3 个 PR 有更新，1 个等你 review",
      },
    },
  ];

  // Registered after the harness stub, so it wins for the assistant transcript.
  await webviewPage.route("**/assistant/messages**", async (route) => {
    if (route.request().method() !== "GET") {
      await route.fallback();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ messages: feed, hasMore: false }),
    });
  });

  const issueConclusion =
    "登录页 5 项对齐全部完成：输入框高度统一为 32px，按钮尺寸与编辑/停用态已对齐，尺寸改用 token，回归截图已通过验收。";
  const issueTasks = [
    {
      id: "task-1",
      issueId: "issue-login",
      title: "统一输入框高度 42/32 → 32px",
      spec: "统一登录页两档输入框高度与基线。",
      deps: [],
      status: "complete",
      result: "已统一为 32px，并通过视觉回归。",
      files: ["src/components/LoginForm.css"],
      createdAt: at(40),
      updatedAt: at(18),
    },
    {
      id: "task-2",
      issueId: "issue-login",
      title: "按钮高度统一到 32/28/22",
      spec: "主按钮 32、次按钮 28、紧凑按钮 22。",
      deps: ["task-1"],
      status: "complete",
      result: "三档按钮高度与行内对齐已完成。",
      files: ["src/components/LoginForm.tsx"],
      createdAt: at(38),
      updatedAt: at(14),
    },
    {
      id: "task-3",
      issueId: "issue-login",
      title: "编辑 / 停用边框对齐",
      spec: "编辑态和停用态沿用统一边框与高度。",
      deps: ["task-1", "task-2"],
      status: "complete",
      result: "边界状态已对齐。",
      files: ["src/components/LoginForm.css"],
      createdAt: at(36),
      updatedAt: at(12),
    },
    {
      id: "task-4",
      issueId: "issue-login",
      title: "尺寸引用 token",
      spec: "去掉硬编码高度，改用设计 token。",
      deps: ["task-2"],
      status: "complete",
      result: "尺寸变量已收敛到 tokens.css。",
      files: ["src/styles/tokens.css"],
      createdAt: at(34),
      updatedAt: at(8),
    },
    {
      id: "task-5",
      issueId: "issue-login",
      title: "回归截图",
      spec: "覆盖桌面与窄窗口两套回归截图。",
      deps: ["task-2", "task-3", "task-4"],
      status: "complete",
      result: "回归用例全部通过，截图已归档。",
      files: ["docs/login-alignment-review.md"],
      createdAt: at(30),
      updatedAt: at(2),
    },
  ];
  const issueProgress = [
    {
      id: "progress-final",
      issueId: "issue-login",
      kind: "worker-progress",
      summary: "5/5 项对齐完成，回归截图已归档。",
      detail: "验收记录：docs/login-alignment-review.md",
      taskId: "task-5",
      createdAt: at(2),
    },
    {
      id: "progress-finished",
      issueId: "issue-login",
      kind: "dispatch-finished",
      summary: "执行会话完成全部任务，进入验收。",
      createdAt: at(5),
    },
    {
      id: "progress-tasks",
      issueId: "issue-login",
      kind: "task-status",
      summary: "5 个任务全部完成（5/5）。",
      createdAt: at(8),
    },
    {
      id: "progress-done",
      issueId: "issue-login",
      kind: "issue-status",
      summary: "Issue 状态：进行中 → 已完成",
      detail: issueConclusion,
      createdAt: at(1),
    },
  ];
  const issueDetail = {
    issue: {
      id: "issue-login",
      title: "登录页输入框对齐",
      description:
        "现象：登录页 42 / 32 两档输入框高度不一致，按钮也没有落在整行中心。",
      type: "bug",
      status: "done",
      followMode: "assistant",
      conclusion: issueConclusion,
      createdAt: at(60),
      updatedAt: at(1),
    },
    tasks: issueTasks,
    workers: [],
    dispatches: [],
    progress: issueProgress,
    progressHasMore: false,
    deliverables: [
      {
        path: "docs/login-alignment-review.md",
        taskId: "task-5",
        taskTitle: "回归截图",
        completedAt: at(2),
        note: "最终验收记录",
      },
    ],
    questions: [],
    permissions: [],
  };

  // IssueDetail reads the detail endpoint directly. Pass-through mode has no
  // server, so fulfill it with the finished implementation shown in the feed.
  await webviewPage.route("**/issues/issue-login*", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET") {
      await route.fallback();
      return;
    }
    if (url.pathname.endsWith("/progress")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          nodes: issueProgress,
          hasMore: false,
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(issueDetail),
    });
  });

  await injector.simulateExtensionMessage("desktopWorkdirState", {
    recentWorkdirs: [],
  });
  await injector.waitForChatAppReady();
  await injector.simulateExtensionMessage("desktopSessionTree", {
    groups: [],
    issueGroups: [
      {
        issueId: "issue-pr",
        title: "今日 PR 汇总",
        description:
          "整理今天有更新的 PR，标出需要 review 的条目与风险点。",
        priority: "p2",
        type: "work",
        status: "executing",
        agentMode: "split",
        planningSessionId: "plan-pr",
        items: [
          { id: "pr-item-1", content: "汇总今日 PR 更新", status: "done" },
          { id: "pr-item-2", content: "标出需要 review 的条目", status: "done" },
          { id: "pr-item-3", content: "等待人工确认", status: "pending" },
        ],
        latestUpdate: {
          summary: "3 个 PR 有更新，1 个等你 review",
          at: at(1),
        },
        updates: [
          {
            id: "pr-upd-1",
            at: at(2),
            kind: "turn",
            summary: "3 个 PR 有更新，1 个等你 review",
          },
        ],
        updateCount: 1,
        sessions: [],
      },
    ],
    closedIssueGroups: [
      {
        issueId: "issue-login",
        title: "登录页输入框对齐",
        description:
          "现象：登录页 42 / 32 两档输入框高度不一致，按钮也没有落在整行中心。",
        priority: "p1",
        type: "bug",
        status: "done",
        followMode: "assistant",
        conclusion: issueConclusion,
        agentMode: "split",
        planningSessionId: "plan-login",
        executionSessionId: "exec-login",
        items: [
          {
            id: "item-1",
            content: "统一输入框高度 42/32 → 32px",
            status: "done",
          },
          {
            id: "item-2",
            content: "按钮高度统一到 32/28/22",
            status: "done",
          },
          { id: "item-3", content: "编辑 / 停用边框对齐", status: "done" },
          { id: "item-4", content: "尺寸引用 token", status: "done" },
          { id: "item-5", content: "回归截图", status: "done" },
        ],
        latestUpdate: {
          summary: "5 项对齐全部完成，回归截图已归档",
          at: at(2),
        },
        updates: [
          { id: "upd-1", at: at(30), kind: "status", summary: "规划 → 执行中" },
          {
            id: "upd-2",
            at: at(21),
            kind: "turn",
            summary: "执行会话完成首轮，清单 2/5",
          },
          {
            id: "upd-3",
            at: at(8),
            kind: "assistant",
            summary:
              "按钮与弹窗边界对齐完成，5 个任务全部通过验收，开始归档回归结果。",
            changedFiles: [
              "src/components/LoginForm.tsx",
              "src/components/LoginForm.css",
              "src/styles/tokens.css",
            ],
          },
          {
            id: "upd-4",
            at: at(2),
            kind: "turn",
            summary: "执行会话完成全部任务，验收通过",
          },
        ],
        updateCount: 4,
        sessions: [
          {
            sessionId: "plan-login",
            title: "登录页输入框对齐",
            workdir: "/Users/dev/.muse-work/worktrees/bold-breeze-322",
            hasWorktree: true,
            worktreeName: "bold-breeze-322",
            worktreeBranch: "worktree-bold-breeze-322",
            baseBranch: "origin/test",
            lastActiveAt: at(2),
          },
        ],
        closedAt: at(1),
        closeNote: issueConclusion,
      },
      {
        issueId: "closed-1",
        title: "依赖升级到最新 minor",
        priority: "p2",
        type: "work",
        status: "done",
        items: [],
        sessions: [],
        closedAt: at(180),
        closeNote: "已升级并跑通回归。",
      },
      {
        issueId: "closed-2",
        title: "统一登录页按钮圆角",
        priority: "p2",
        type: "work",
        status: "done",
        items: [],
        sessions: [],
        closedAt: at(1300),
        closeNote: "已合并。",
      },
      {
        issueId: "closed-3",
        title: "排查构建缓存失效",
        priority: "p1",
        type: "bug",
        status: "done",
        items: [],
        sessions: [],
        closedAt: at(2900),
        closeNote: "根因是缓存 key 少了 lockfile 哈希。",
      },
    ],
  });
  await injector.simulateExtensionMessage("setInitialState", {
    messages: [],
    isStreaming: false,
    sessions: [],
    isAuthenticated: true,
    configurationData: {
      baseURL: "https://api.openai.com/v1",
      model: "gpt-4.1",
    },
    permissionMode: "default",
    session: {
      id: "__draft__",
      sessionType: "main",
      createdAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
      latestTotalTokens: 0,
    },
  });
  await injector.simulateExtensionMessage("configuredModels", {
    models: ["gpt-4.1"],
    currentModel: "gpt-4.1",
  });

  await webviewPage.getByTestId("desktop-assistant-menu").click();
  await expect(webviewPage.getByTestId("desktop-assistant-menu")).toHaveClass(
    /active/,
  );

  await webviewPage.evaluate(() => {
    document.body.classList.add("vscode-dark");
    document.body.classList.remove("vscode-light");
    window.postMessage(
      { command: "desktopThemeChange", effective: "dark" },
      "*",
    );
  });
  await expect(webviewPage.locator("html")).toHaveAttribute("data-theme", "dark");

  // The assistant fetched its transcript before this demo could stub the route;
  // remount it (sessions → assistant) so the stubbed feed is loaded.
  await webviewPage.getByTestId("desktop-sessions-menu").click();
  await webviewPage.getByTestId("desktop-assistant-menu").click();
  await expect(webviewPage.getByTestId("desktop-assistant-menu")).toHaveClass(
    /active/,
  );

  // The feed cards prove the transcript (and issue events) painted.
  await expect(webviewPage.getByTestId("assistant-event").first()).toBeVisible();
  await expect(webviewPage.getByText("登录页输入框对齐").first()).toBeVisible();

  // Open the right dock; at this width the 事项 rail is a full column beside
  // the issue detail, so the page reads as chat on the left, issues on the right.
  await webviewPage.getByTestId("panel-toggle-btn").click();
  await expect(webviewPage.getByTestId("dock-detail")).toBeVisible();
  // Widen the dock so it carries the detail + 事项 column and the chat column
  // is no longer half of the window.
  const dockHandle = webviewPage.getByTestId("desktop-panel-dock-resize");
  const handleBox = await dockHandle.boundingBox();
  if (handleBox) {
    const y = handleBox.y + handleBox.height / 2;
    await webviewPage.mouse.move(handleBox.x + handleBox.width / 2, y);
    await webviewPage.mouse.down();
    await webviewPage.mouse.move(handleBox.x - 500, y, { steps: 20 });
    await webviewPage.mouse.up();
    await webviewPage.waitForTimeout(300);
  }
  const rail = webviewPage.getByTestId("dock-detail-rail");
  await expect(rail).toBeVisible();
  await expect(webviewPage.locator(".dock-detail-rail--peek")).toHaveCount(0);
  // The rail is sized by its panel, so its inner column must never be wider
  // than the panel (that clips the issue rows until the width is dragged).
  const railBox = await rail.boundingBox();
  const railInnerBox = await rail
    .locator("xpath=ancestor::aside[contains(@class,'dock-detail-rail')][1]")
    .boundingBox();
  expect(railBox?.width ?? 0).toBeLessThanOrEqual(
    (railInnerBox?.width ?? 0) + 1,
  );

  // The README screenshot shows the finished issue. Open it from the closed
  // group and wait for the detail endpoint to fill conclusion, progress, tasks
  // and the deliverable instead of leaving the pane at "Failed to fetch".
  await webviewPage.getByTestId("dock-detail-rail-issue-issue-login").click();
  await expect(webviewPage.getByTestId("issue-status-pill")).toContainText(
    "已完成",
  );
  await expect(webviewPage.getByTestId("issue-conclusion")).toContainText(
    "5 项对齐全部完成",
  );
  await expect(webviewPage.getByTestId("issue-detail")).not.toContainText(
    "Failed to fetch",
  );
  await expect(webviewPage.getByTestId("issue-task-list")).toContainText(
    "5 / 5 完成",
  );

  // Show the feed from the top (the load auto-scrolls to the tail).
  await webviewPage.evaluate(() => {
    const log = document.querySelector<HTMLElement>(".assistant-log");
    if (log) log.scrollTop = 0;
  });
  await webviewPage.evaluate(
    () => (document.activeElement as HTMLElement | null)?.blur(),
  );
  await webviewPage.waitForTimeout(300);

  await screenshotWebp(
    webviewPage,
    "../../docs/public/screenshots/desktop-assistant-issues.webp",
  );
});
