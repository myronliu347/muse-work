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
        done: 3,
        total: 5,
      },
    },
    {
      id: "line-6",
      at: at(12),
      role: "assistant",
      message:
        "登录页对齐改完 3 项：42/32 两档输入框高度已经统一到 32px，按钮对齐也收口了。还剩按钮 32/28/22 和 token 引用，下一轮接着做。",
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

  await injector.simulateExtensionMessage("desktopWorkdirState", {
    recentWorkdirs: [],
  });
  await injector.waitForChatAppReady();
  await injector.simulateExtensionMessage("desktopSessionTree", {
    groups: [],
    issueGroups: [
      {
        issueId: "issue-login",
        title: "登录页输入框对齐",
        description:
          "现象：登录页 42 / 32 两档输入框高度不一致，按钮也没有落在整行中心。",
        priority: "p1",
        type: "bug",
        status: "executing",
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
          { id: "item-3", content: "编辑 / 停用边框对齐", status: "pending" },
          { id: "item-4", content: "尺寸引用 token", status: "pending" },
          { id: "item-5", content: "回归截图", status: "pending" },
        ],
        latestUpdate: {
          summary: "输入框高度已统一到 32px，剩 token 引用",
          at: at(12),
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
            at: at(12),
            kind: "assistant",
            summary: "输入框高度已统一到 32px，剩 token 引用",
            changedFiles: [
              "src/components/LoginForm.tsx",
              "src/components/LoginForm.css",
              "src/styles/tokens.css",
            ],
          },
          {
            id: "upd-4",
            at: at(8),
            kind: "turn",
            summary: "执行会话完成首轮，清单 2/5",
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
            lastActiveAt: at(12),
          },
        ],
      },
    ],
    closedIssueGroups: [
      {
        issueId: "closed-1",
        title: "依赖升级到最新 minor",
        priority: "p2",
        type: "work",
        status: "completed",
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
        status: "completed",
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
        status: "completed",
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
  await expect(rail).toHaveAttribute("data-mode", "column");
  await expect(rail).toHaveAttribute("data-open", "true");
  await expect(webviewPage.getByTestId("dock-detail-checklist")).toBeVisible();
  // The rail is sized by its panel, so its inner column must never be wider
  // than the panel (that clips the issue rows until the width is dragged).
  const railBox = await rail.boundingBox();
  const railInnerBox = await rail
    .locator(".dock-detail-rail-inner")
    .boundingBox();
  expect(railInnerBox?.width ?? 0).toBeLessThanOrEqual(
    (railBox?.width ?? 0) + 1,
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
