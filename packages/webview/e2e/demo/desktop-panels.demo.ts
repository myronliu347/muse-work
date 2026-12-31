import { test, expect } from "../utils/desktopTestHarness.js";
import { MessageInjector } from "../utils/messageInjector.js";
import { MockDataGenerator } from "../fixtures/mockData.js";
import { screenshotWebp } from "../utils/screenshot.js";

const DIR_A = "/Users/dev/projects/muse-work";

const initialState = {
  messages: [],
  isStreaming: false,
  sessions: [],
  isAuthenticated: true,
  configurationData: {
    baseURL: "https://api.anthropic.com/v1",
    model: "claude-sonnet-4-20250514",
    fastModel: "claude-haiku-4-20250514",
  },
  permissionMode: "default",
};

// Shared setup: single-pane desktop layout with one conversation so the panel
// toggle and the side panels make sense. Panel toggles are LOCAL React state
// (no host round-trip to mount a panel); only the diff/terminal panels then
// ask the host for their data, which the demo injects back.
async function setupSinglePane(injector: MessageInjector) {
  await injector.simulateExtensionMessage("desktopWorkdirState", {
    workdir: DIR_A,
    recentWorkdirs: [DIR_A],
  });
  await injector.waitForChatAppReady();
  await injector.simulateExtensionMessage("setInitialState", {
    ...initialState,
    workdir: DIR_A,
    session: {
      id: "sess-a1",
      sessionType: "main",
      workdir: DIR_A,
      createdAt: "2026-07-27T10:12:00Z",
      lastActiveAt: "2026-07-27T10:12:00Z",
      firstMessage: "帮我修复登录页的样式问题",
    },
  });
  await injector.updateMessages([
    MockDataGenerator.createUserMessage("帮我修复登录页的样式问题", "msg-u1"),
    MockDataGenerator.createAssistantMessage(
      "我先看一下登录页组件的样式文件，找出对齐问题的原因。",
      "msg-a1",
    ),
  ]);
}

test.describe("Desktop conversation-level panels", () => {
  test("panel picker lists browser / diff / terminal", async ({
    webviewPage,
  }) => {
    const injector = new MessageInjector(webviewPage);
    await webviewPage.setViewportSize({ width: 1280, height: 720 });
    await setupSinglePane(injector);

    await webviewPage.getByTestId("panel-toggle-btn").click();
    await webviewPage.getByTestId("desktop-panel-add-btn").click();
    await expect(webviewPage.getByTestId("panel-picker")).toBeVisible();
    await expect(
      webviewPage.getByTestId("panel-add-item-preview"),
    ).toBeVisible();
    await expect(
      webviewPage.getByTestId("panel-add-item-diff"),
    ).toBeVisible();
    await expect(
      webviewPage.getByTestId("panel-add-item-terminal"),
    ).toBeVisible();
    await screenshotWebp(
      webviewPage,
      "../../docs/public/screenshots/desktop-panel-toggle.webp",
    );
  });

  test("diff pane renders an accordion of git workspace changes", async ({
    webviewPage,
  }) => {
    const injector = new MessageInjector(webviewPage);
    await webviewPage.setViewportSize({ width: 1280, height: 720 });
    await setupSinglePane(injector);

    // Open the dock, pick the diff panel from the add-panel picker.
    await webviewPage.getByTestId("panel-toggle-btn").click();
    await webviewPage.getByTestId("desktop-panel-add-btn").click();
    await webviewPage.getByTestId("panel-add-item-diff").click();
    await webviewPage.getByTestId("diff-mode-select").click();
    await webviewPage.getByTestId("diff-mode-unstaged").click();

    // DiffPane asks the host for the workspace diff; reply with a sample.
    await injector.waitForMessage("desktopGetWorkspaceDiff");
    await injector.simulateExtensionMessage("desktopWorkspaceDiff", {
      result: {
        kind: "ok",
        files: [
          {
            path: "src/components/Login.tsx",
            status: "modified",
            additions: 8,
            deletions: 2,
            hunks:
              "@@ -12,4 +12,10 @@\n function Login() {\n-  const [user, setUser] = useState(null);\n+  const [user, setUser] = useState(null);\n+  const [error, setError] = useState(null);\n+  // 表单提交前校验\n   return (",
            truncated: false,
            binary: false,
          },
          {
            path: "src/utils/auth.ts",
            status: "added",
            additions: 15,
            deletions: 0,
            hunks:
              "@@ -0,0 +1,15 @@\n+export function authenticate(user, pass) {\n+  // 校验用户名密码后请求登录接口\n+  return fetch('/api/login', { method: 'POST', body: JSON.stringify({ user, pass }) });\n+}",
            truncated: false,
            binary: false,
          },
          {
            path: "old/config.ts",
            status: "deleted",
            additions: 0,
            deletions: 12,
            hunks: "",
            truncated: false,
            binary: false,
          },
          {
            path: "public/logo.png",
            status: "untracked",
            additions: 0,
            deletions: 0,
            hunks: "",
            truncated: false,
            binary: true,
          },
        ],
      },
    });

    await expect(webviewPage.getByTestId("diff-pane")).toBeVisible();
    await expect(webviewPage.getByTestId("diff-file-modified")).toBeVisible();
    await expect(webviewPage.getByTestId("diff-file-added")).toBeVisible();
    await expect(webviewPage.getByTestId("diff-file-deleted")).toBeVisible();
    await expect(webviewPage.getByTestId("diff-file-untracked")).toBeVisible();
    await screenshotWebp(
      webviewPage,
      "../../docs/public/screenshots/desktop-diff-pane.webp",
    );
  });

  test("terminal pane mounts an embedded xterm.js terminal", async ({
    webviewPage,
  }) => {
    const injector = new MessageInjector(webviewPage);
    await webviewPage.setViewportSize({ width: 1280, height: 720 });
    await setupSinglePane(injector);

    await webviewPage.getByTestId("panel-toggle-btn").click();
    await webviewPage.getByTestId("desktop-panel-add-btn").click();
    await webviewPage.getByTestId("panel-add-item-terminal").click();

    // TerminalPane lazily loads the terminal chunk, builds the xterm instance,
    // then asks the host to create a PTY (term-main for the single pane).
    await injector.waitForMessage("desktopTerminalCreate");
    await injector.simulateExtensionMessage("desktopTerminalData", {
      termId: "term-main",
      data: "user@host:~/muse-work$ ls -la\r\n",
    });

    await expect(webviewPage.getByTestId("terminal-pane")).toBeVisible();
    await expect(webviewPage.getByTestId("terminal-restart")).toBeVisible();
    await screenshotWebp(
      webviewPage,
      "../../docs/public/screenshots/desktop-terminal-pane.webp",
    );
  });
});
