import { test as base, expect, Page } from "@playwright/test";
import path from "path";
import fs from "fs";

declare global {
  interface Window {
    simulateExtensionMessage: (message: Record<string, unknown>) => void;
    getTestMessages: () => Record<string, unknown>[];
    clearTestMessages: () => void;
    testMessages: Record<string, unknown>[];
    sentMessages: Record<string, unknown>[];
    capturePermissionMessage: (msg: Record<string, unknown>) => void;
    captureModelMessage: (msg: Record<string, unknown>) => void;
    captureQueueMessage: (msg: Record<string, unknown>) => void;
    captureRichInputMessage: (msg: Record<string, unknown>) => void;
    captureSlashMessage: (msg: Record<string, unknown>) => void;
    captureTagMessage: (msg: Record<string, unknown>) => void;
    captureToolMessage: (msg: Record<string, unknown>) => void;
    captureUploadMessage: (msg: Record<string, unknown>) => void;
    captureFilterMessage: (msg: Record<string, unknown>) => void;
    captureMessage: (msg: Record<string, unknown>) => void;
    captureMessageForTag: (msg: Record<string, unknown>) => void;
    captureMessageForImageTag: (msg: Record<string, unknown>) => void;
    capturePreviewMessage: (msg: Record<string, unknown>) => void;
    vscode: {
      postMessage: (message: Record<string, unknown>) => void;
    };
  }
}

/**
 * Extended test context for webview testing
 */
type WebviewTestContext = {
  webviewPage: Page;
};

/**
 * Custom test fixture that loads the chat webview in isolation
 */
export const test = base.extend<WebviewTestContext>({
  webviewPage: async ({ page }, use) => {
    // Enable error tracking
    page.on("pageerror", (error) => {
      console.error("Page error:", error);
    });

    // Load the React webview app for testing
    const webviewDistPath = path.join(process.cwd(), "dist");

    // Resolve codicons paths for local serving (avoid CDN)
    const codiconsCssPath = path.join(
      process.cwd(),
      "node_modules",
      "@vscode",
      "codicons",
      "dist",
      "codicon.css",
    );
    const codiconsTtfPath = path.join(
      process.cwd(),
      "node_modules",
      "@vscode",
      "codicons",
      "dist",
      "codicon.ttf",
    );

    // Serve the webview files through a mock server that simulates vscode-webview:// protocol
    await page.route("vscode-webview://**", (route, request) => {
      const url = new URL(request.url());
      const pathname = url.pathname;

      // Remove leading slash and map to actual file
      const filename = pathname.substring(1);

      // Serve codicons from local node_modules instead of CDN
      if (
        filename === "codicons/codicon.css" &&
        fs.existsSync(codiconsCssPath)
      ) {
        route.fulfill({
          status: 200,
          contentType: "text/css",
          headers: { "Access-Control-Allow-Origin": "*" },
          body: fs.readFileSync(codiconsCssPath),
        });
        return;
      }
      if (
        filename === "codicons/codicon.ttf" &&
        fs.existsSync(codiconsTtfPath)
      ) {
        route.fulfill({
          status: 200,
          contentType: "font/ttf",
          headers: { "Access-Control-Allow-Origin": "*" },
          body: fs.readFileSync(codiconsTtfPath),
        });
        return;
      }

      const filePath = path.join(webviewDistPath, filename);

      if (fs.existsSync(filePath)) {
        const content = fs.readFileSync(filePath);
        const ext = path.extname(filename);

        let contentType = "application/octet-stream";
        if (ext === ".js") contentType = "application/javascript";
        else if (ext === ".css") contentType = "text/css";
        else if (ext === ".ttf") contentType = "font/ttf";
        else if (ext === ".woff") contentType = "font/woff";
        else if (ext === ".woff2") contentType = "font/woff2";

        route.fulfill({
          status: 200,
          contentType,
          headers: {
            "Access-Control-Allow-Origin": "*",
          },
          body: content,
        });
      } else {
        route.fulfill({
          status: 404,
          body: `File not found: ${filename}`,
        });
      }
    });

    // Create a minimal HTML page that matches the React app structure
    const testHtml = `
<!DOCTYPE html>
<html lang="zh-CN" data-theme="dark">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Muse</title>
    <base href="vscode-webview://mock-extension-id/">
    <link rel="stylesheet" href="vscode-webview://mock-extension-id/codicons/codicon.css">
    <link rel="stylesheet" href="vscode-webview://mock-extension-id/chat.css">
    <link rel="stylesheet" href="vscode-webview://mock-extension-id/terminal.css">
    <style>
        body {
            margin: 0;
        }

        #root {
            width: 100%;
            height: 100vh;
        }
    </style>
</head>
<body>
    <div id="root"></div>
    <script>
        ${mockVscodeApiJs}
    </script>
    <script src="vscode-webview://mock-extension-id/chat.js"></script>
</body>
</html>`;

    // Load the HTML content
    await page.setContent(testHtml);

    // DesktopApp needs the host's workdir state before it can mount ChatApp.
    // The mock host replies to desktopReady just like desktopTestHarness, then
    // we switch from the default Muse Bot rail to the sessions rail so legacy
    // chat demos render the conversation column.
    await page.waitForSelector('[data-testid="desktop-sidebar"]', {
      timeout: 5000,
    });
    await page.getByTestId("desktop-sessions-menu").click();
    await page.mouse.move(2, 2);
    await page.waitForFunction(
      () =>
        (
          window as unknown as {
            getTestMessages?: () => Array<{ command?: string }>;
          }
        ).getTestMessages?.().some((message) => message.command === "webviewReady"),
      null,
      { timeout: 5000 },
    );
    await page.waitForSelector('[data-testid="chat-container"]', {
      timeout: 5000,
    });

    await use(page);
  },
});

/**
 * Mock VS Code API for testing
 */
const mockVscodeApiJs = `
    // Mock Node.js globals that React bundle expects
    window.process = {
        env: {
            NODE_ENV: 'production'
        }
    };

    // Skip Muse HTTP/WS hostBridge — tests drive the UI via injected messages.
    window.__MUSE_E2E_PASS_THROUGH__ = true;
    
    // Mock VS Code API
    let messageHandlers = [];
    
    window.acquireVsCodeApi = () => ({
        postMessage: (message) => {
            
            // Store messages for test verification
            if (!window.testMessages) window.testMessages = [];
            window.testMessages.push(message);
            
            // Emit event for test listening
            window.dispatchEvent(new CustomEvent('vscode-message', { detail: message }));

            // DesktopApp waits for the host's workdir state before mounting
            // ChatApp. Pass-through mode has no real host, so answer the
            // bootstrap request the same way desktopTestHarness does.
            if (message && message.command === 'desktopReady') {
                queueMicrotask(() => {
                    window.simulateExtensionMessage({
                        command: 'desktopWorkdirState',
                        recentWorkdirs: [],
                    });
                });
            }
        },
        setState: (state) => {
            // Mock setState
        },
        getState: () => {
            return {};
        }
    });

    const e2eSession = {
        id: "e2e-session",
        sessionType: "main",
        workdir: "/Users/dev/projects/muse-work",
        createdAt: new Date().toISOString(),
        lastActiveAt: new Date().toISOString(),
        latestTotalTokens: 0,
        firstMessage: "E2E session",
    };
    const deriveFirstMessage = (messages) => {
        const firstUser = Array.isArray(messages)
            ? messages.find((item) => item && item.role === "user")
            : undefined;
        const textBlock = Array.isArray(firstUser?.blocks)
            ? firstUser.blocks.find(
                  (block) => block && block.type === "text" && block.content,
              )
            : undefined;
        const text =
            typeof textBlock?.content === "string"
                ? textBlock.content.replace(/\\s+/g, " ").trim()
                : "";
        return text ? text.slice(0, 80) : e2eSession.firstMessage;
    };
    const sessionWithTitle = (messages) => ({
        ...e2eSession,
        firstMessage: deriveFirstMessage(messages),
    });
    let e2eInitialized = false;
    let e2eSessionBound = false;
    let e2eWorkdirSet = false;

    // Helper to simulate messages from extension. Older chat demos only
    // injected messages and relied on the chat column rendering without a
    // session snapshot. Bind a test session (and mark the app initialized)
    // when that legacy shape is used; demos that send their own session keep
    // full control.
    const simulateRawMessage = (message) => {
        window.dispatchEvent(new MessageEvent('message', {
            data: message
        }));
    };
    window.simulateExtensionMessage = (message) => {
        if (!message || typeof message !== "object") {
            simulateRawMessage(message);
            return;
        }
        let next = message;
        if (next.command === "setInitialState") {
            e2eInitialized = true;
            if (next.workdir) e2eWorkdirSet = true;
            if (next.session) {
                e2eSessionBound = true;
            } else if (Array.isArray(next.messages) && next.messages.length > 0) {
                next = {
                    ...next,
                    session: sessionWithTitle(next.messages),
                    ...(next.workdir ? {} : { workdir: e2eSession.workdir }),
                };
                e2eSessionBound = true;
                e2eWorkdirSet = true;
            }
        } else if (next.command === "updateMessages") {
            if (!e2eInitialized) {
                e2eInitialized = true;
                simulateRawMessage({
                    command: "setInitialState",
                    messages: [],
                    isStreaming: false,
                    sessions: [],
                    isAuthenticated: true,
                    session: sessionWithTitle(next.messages),
                    workdir: e2eSession.workdir,
                });
                e2eSessionBound = true;
                e2eWorkdirSet = true;
            }
            if (!e2eWorkdirSet) {
                simulateRawMessage({
                    command: "updateWorkdir",
                    workdir: e2eSession.workdir,
                });
                e2eWorkdirSet = true;
            }
            if (
                !e2eSessionBound &&
                Array.isArray(next.messages) &&
                next.messages.length > 0
            ) {
                simulateRawMessage({
                    command: "updateCurrentSession",
                    session: sessionWithTitle(next.messages),
                });
                e2eSessionBound = true;
            }
        } else if (next.command === "updateCurrentSession" && next.session) {
            e2eSessionBound = true;
        } else if (next.command === "updateWorkdir" && next.workdir) {
            e2eWorkdirSet = true;
        } else if (next.command === "desktopWorkdirState" && next.workdir) {
            e2eWorkdirSet = true;
        }
        simulateRawMessage(next);
    };

    // Helper to get messages sent to extension
    window.getTestMessages = () => {
        return window.testMessages || [];
    };

    // Helper to clear test messages
    window.clearTestMessages = () => {
        window.testMessages = [];
    };
`;

export { expect };
