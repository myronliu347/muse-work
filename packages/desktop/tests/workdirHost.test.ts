import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  FROM_WEBVIEW,
  installWorkdirHost,
  resolveDarwinTerminalApp,
  TO_WEBVIEW,
} from "../src/main/workdirHost.js";



describe("installWorkdirHost", () => {



  it("desktopSelectWorkdir returns the picked path for the bridge to persist", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "muse-wd-native-"));
    const sent: unknown[] = [];
    let handler:
      | ((event: { sender: unknown }, raw: unknown) => void | Promise<void>)
      | undefined;
    const showOpenDialog = vi.fn(async () => ({
      canceled: false,
      filePaths: ["/picked/project"],
    }));
    const fakeWin = {
      isDestroyed: () => false,
      webContents: {
        send: (channel: string, data: unknown) => {
          if (channel === TO_WEBVIEW) sent.push(data);
        },
      },
    };
    installWorkdirHost({
      getWindow: () => fakeWin as never,
      defaultWorkdir: "/tmp/default-wd",
      ipc: {
        on: (_channel, listener) => {
          handler = listener as typeof handler;
        },
        removeListener: () => {},
      },
      fromWebContents: () => fakeWin as never,
      showOpenDialog,
    });

    await handler!(
      { sender: {} },
      { command: "desktopSelectWorkdir", workdir: "/current/project" },
    );
    expect(showOpenDialog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ defaultPath: "/current/project" }),
    );
    expect(sent).toContainEqual({
      command: "desktopWorkdirSelected",
      workdir: "/picked/project",
    });
    expect(sent).not.toContainEqual(
      expect.objectContaining({ command: "desktopWorkdirState" }),
    );
    fs.rmSync(userData, { recursive: true, force: true });
  });

  it("desktopPickDirectory replies with picked path without touching workdir state", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "muse-wd-pickdir-"));
    const sent: unknown[] = [];
    let handler:
      | ((event: { sender: unknown }, raw: unknown) => void | Promise<void>)
      | undefined;

    const fakeWin = {
      isDestroyed: () => false,
      webContents: {
        send: (channel: string, data: unknown) => {
          if (channel === TO_WEBVIEW) sent.push(data);
        },
      },
    };

    installWorkdirHost({
      getWindow: () => fakeWin as never,
      defaultWorkdir: "/tmp/default-wd",
      ipc: {
        on: (_channel, listener) => {
          handler = listener as typeof handler;
        },
        removeListener: () => {},
      },
      fromWebContents: () => fakeWin as never,
      showOpenDialog: async () => ({
        canceled: false,
        filePaths: ["/picked/todo-repo"],
      }),
    });

    await handler!({ sender: {} }, { command: "desktopPickDirectory" });
    // 只回传路径，不改工作目录状态（recentWorkdirs/workdir 不动）
    expect(sent).toContainEqual({
      command: "desktopPickDirectoryResult",
      path: "/picked/todo-repo",
    });
    expect(sent).not.toContainEqual(
      expect.objectContaining({ command: "desktopWorkdirState" }),
    );
    fs.rmSync(userData, { recursive: true, force: true });
  });

  it("desktopPickDirectory canceled → no push", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "muse-wd-pickdir-cancel-"));
    const sent: unknown[] = [];
    let handler:
      | ((event: { sender: unknown }, raw: unknown) => void | Promise<void>)
      | undefined;

    const fakeWin = {
      isDestroyed: () => false,
      webContents: {
        send: (channel: string, data: unknown) => {
          if (channel === TO_WEBVIEW) sent.push(data);
        },
      },
    };

    installWorkdirHost({
      getWindow: () => fakeWin as never,
      ipc: {
        on: (_channel, listener) => {
          handler = listener as typeof handler;
        },
        removeListener: () => {},
      },
      fromWebContents: () => fakeWin as never,
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    });

    await handler!({ sender: {} }, { command: "desktopPickDirectory" });
    expect(sent).toEqual([]);
    fs.rmSync(userData, { recursive: true, force: true });
  });











  it("revealInFinder calls showItemInFolder", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "muse-wd-reveal-"));
    const showItemInFolder = vi.fn();
    let handler:
      | ((event: { sender: unknown }, raw: unknown) => void | Promise<void>)
      | undefined;

    const fakeWin = {
      isDestroyed: () => false,
      webContents: { send: () => {} },
    };

    const host = installWorkdirHost({
      getWindow: () => fakeWin as never,
      ipc: {
        on: (_channel, listener) => {
          handler = listener as typeof handler;
        },
        removeListener: () => {},
      },
      fromWebContents: () => fakeWin as never,
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      showItemInFolder,
    });

    await handler!(
      { sender: {} },
      { command: "revealInFinder", path: "/tmp/a.ts" },
    );
    expect(showItemInFolder).toHaveBeenCalledWith("/tmp/a.ts");

    host.dispose();
    fs.rmSync(userData, { recursive: true, force: true });
  });











  it("desktopOpenInEditor runs code with the workdir", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "muse-wd-code-"));
    const opened: string[] = [];
    let handler:
      | ((event: { sender: unknown }, raw: unknown) => void | Promise<void>)
      | undefined;

    const fakeWin = {
      isDestroyed: () => false,
      webContents: { send: () => {} },
    };

    const host = installWorkdirHost({
      getWindow: () => fakeWin as never,
      ipc: {
        on: (_channel, listener) => {
          handler = listener as typeof handler;
        },
        removeListener: () => {},
      },
      fromWebContents: () => fakeWin as never,
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      openInEditor: (workdir) => {
        opened.push(workdir);
      },
    });

    await handler!(
      { sender: {} },
      { command: "desktopOpenInEditor", workdir: "/repo/beta" },
    );
    expect(opened).toEqual(["/repo/beta"]);

    opened.length = 0;
    await handler!({ sender: {} }, { command: "desktopOpenInEditor" });
    expect(opened).toEqual([]);

    host.dispose();
    fs.rmSync(userData, { recursive: true, force: true });
  });

  it("desktopOpenInTerminal runs openInTerminal with the workdir", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "muse-wd-term-"));
    const opened: string[] = [];
    let handler:
      | ((event: { sender: unknown }, raw: unknown) => void | Promise<void>)
      | undefined;

    const fakeWin = {
      isDestroyed: () => false,
      webContents: { send: () => {} },
    };

    const host = installWorkdirHost({
      getWindow: () => fakeWin as never,
      ipc: {
        on: (_channel, listener) => {
          handler = listener as typeof handler;
        },
        removeListener: () => {},
      },
      fromWebContents: () => fakeWin as never,
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      openInTerminal: (workdir) => {
        opened.push(workdir);
      },
    });

    await handler!(
      { sender: {} },
      { command: "desktopOpenInTerminal", workdir: "/repo/beta" },
    );
    expect(opened).toEqual(["/repo/beta"]);

    opened.length = 0;
    await handler!({ sender: {} }, { command: "desktopOpenInTerminal" });
    expect(opened).toEqual([]);

    host.dispose();
    fs.rmSync(userData, { recursive: true, force: true });
  });

  it("desktopRunInTerminal only runs a skills install command", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "muse-wd-run-"));
    const ran: string[] = [];
    let handler:
      | ((event: { sender: unknown }, raw: unknown) => void | Promise<void>)
      | undefined;

    const fakeWin = {
      isDestroyed: () => false,
      webContents: { send: () => {} },
    };

    const host = installWorkdirHost({
      getWindow: () => fakeWin as never,
      ipc: {
        on: (_channel, listener) => {
          handler = listener as typeof handler;
        },
        removeListener: () => {},
      },
      fromWebContents: () => fakeWin as never,
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      runInTerminal: (command) => {
        ran.push(command);
      },
    });

    const command =
      "npx skills add https://open.feishu.cn/lark-cli/skills/regular --skill lark-attendance";
    await handler!(
      { sender: {} },
      { command: "desktopRunInTerminal", text: command },
    );
    expect(ran).toEqual([command]);

    ran.length = 0;
    await handler!(
      { sender: {} },
      { command: "desktopRunInTerminal", text: `${command}; rm -rf /` },
    );
    expect(ran).toEqual([]);

    host.dispose();
    fs.rmSync(userData, { recursive: true, force: true });
  });

  it("desktopSelectFiles opens multi file dialog and pushes paths", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "muse-wd-files-"));
    const sent: unknown[] = [];
    let handler:
      | ((event: { sender: unknown }, raw: unknown) => void | Promise<void>)
      | undefined;
    const showOpenDialog = vi.fn(async () => ({
      canceled: false,
      filePaths: ["/tmp/a.ts", "/tmp/b.md"],
    }));

    const fakeWin = {
      isDestroyed: () => false,
      webContents: {
        send: (channel: string, data: unknown) => {
          if (channel === TO_WEBVIEW) sent.push(data);
        },
      },
    };

    const host = installWorkdirHost({
      getWindow: () => fakeWin as never,
      defaultWorkdir: "/proj",
      ipc: {
        on: (_channel, listener) => {
          handler = listener as typeof handler;
        },
        removeListener: () => {},
      },
      fromWebContents: () => fakeWin as never,
      showOpenDialog,
    });

    await handler!({ sender: {} }, { command: "desktopSelectFiles" });

    expect(showOpenDialog).toHaveBeenCalledWith(
      fakeWin,
      expect.objectContaining({
        properties: expect.arrayContaining(["openFile", "multiSelections"]),
        defaultPath: "/proj",
      }),
    );
    expect(sent).toContainEqual({
      command: "desktopSelectFilesResult",
      paths: ["/tmp/a.ts", "/tmp/b.md"],
    });

    sent.length = 0;
    showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    await handler!({ sender: {} }, { command: "desktopSelectFiles" });
    expect(sent).toEqual([]);

    (host as { dispose: () => void }).dispose();
    fs.rmSync(userData, { recursive: true, force: true });
  });
});

describe("resolveDarwinTerminalApp", () => {
  it("prefers iTerm when /Applications/iTerm.app exists", () => {
    expect(
      resolveDarwinTerminalApp((p) => p === "/Applications/iTerm.app"),
    ).toBe("iTerm");
  });

  it("prefers iTerm when iTerm2.app is in ~/Applications", () => {
    const home = "/Users/me";
    expect(
      resolveDarwinTerminalApp(
        (p) => p === path.join(home, "Applications", "iTerm2.app"),
        () => home,
      ),
    ).toBe("iTerm");
  });

  it("falls back to Terminal when iTerm is not installed", () => {
    expect(resolveDarwinTerminalApp(() => false, () => "/Users/me")).toBe(
      "Terminal",
    );
  });
});
