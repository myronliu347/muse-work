/**
 * Desktop IPC host: native OS actions, git diff, terminal, and native pickers.
 * Workdir recents and file operations live on the server now.
 */

import { BrowserWindow, dialog, ipcMain, shell } from "electron";
import { spawn } from "node:child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { TerminalManager } from "./terminal.js";

export const FROM_WEBVIEW = "muse:from-webview";
export const TO_WEBVIEW = "muse:to-webview";

export type WorkdirHost = {
  dispose: () => void;
};

export type WorkdirHostDeps = {
  getWindow: () => BrowserWindow | null;
  defaultWorkdir?: string;
  ipc?: Pick<typeof ipcMain, "on" | "removeListener">;
  showOpenDialog?: typeof dialog.showOpenDialog;
  fromWebContents?: typeof BrowserWindow.fromWebContents;
  /** Reveal a file in the OS file manager. Injected in tests. */
  showItemInFolder?: (filePath: string) => void;
  /** Open a folder in VS Code (`code <workdir>`). Injected in tests. */
  openInEditor?: (workdir: string) => void;
  /** Open a folder in the system terminal. Injected in tests. */
  openInTerminal?: (workdir: string) => void;
  /** Run one vetted install command in the system terminal. Injected in tests. */
  runInTerminal?: (command: string) => void;
  /** Webview reports whether any agent turn is in flight. */
  onAgentBusyChange?: (busy: boolean) => void;
};

function defaultOpenInEditor(workdir: string): void {
  const child = spawn("code", [workdir], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    shell: process.platform === "win32",
  });
  child.on("error", () => {
    // `code` CLI missing from PATH — ignore.
  });
  child.unref();
}

function escapeForAppleScriptString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

const ITERM_BUNDLE_NAMES = ["iTerm.app", "iTerm2.app"] as const;

/** Prefer iTerm2 when installed; otherwise Terminal.app. */
export function resolveDarwinTerminalApp(
  existsSync: (filePath: string) => boolean = fs.existsSync,
  homedir: () => string = os.homedir,
): "iTerm" | "Terminal" {
  const dirs = ["/Applications", path.join(homedir(), "Applications")];
  for (const dir of dirs) {
    for (const bundle of ITERM_BUNDLE_NAMES) {
      if (existsSync(path.join(dir, bundle))) {
        return "iTerm";
      }
    }
  }
  return "Terminal";
}

function darwinTerminalScript(workdir: string): string {
  const escaped = escapeForAppleScriptString(workdir);
  if (resolveDarwinTerminalApp() === "iTerm") {
    return [
      'tell application "iTerm"',
      "activate",
      "set newWindow to (create window with default profile)",
      "tell current session of newWindow",
      `write text "cd \\"${escaped}\\""`,
      "end tell",
      "end tell",
    ].join("\n");
  }
  return `tell application "Terminal" to do script "cd \\"${escaped}\\"; clear"`;
}

function defaultOpenInTerminal(workdir: string): void {
  const platform = process.platform;
  const spawnOpts = {
    detached: true,
    stdio: "ignore" as const,
    windowsHide: true,
  };
  let child: ReturnType<typeof spawn> | null = null;

  if (platform === "darwin") {
    child = spawn(
      "/usr/bin/osascript",
      ["-e", darwinTerminalScript(workdir)],
      spawnOpts,
    );
  } else if (platform === "win32") {
    child = spawn(
      "cmd.exe",
      ["/c", "start", "cmd.exe", "/K", `cd /d "${workdir}"`],
      { ...spawnOpts, shell: true },
    );
  } else {
    child = spawn(
      "x-terminal-emulator",
      ["--working-directory", workdir],
      spawnOpts,
    );
  }

  child.on("error", () => {
    // Terminal app / emulator missing — ignore.
  });
  child.unref();
}

const CLI_INSTALL =
  /^npx skills add https:\/\/[A-Za-z0-9._/-]+ --skill [A-Za-z0-9._-]+$/;

export function isCliInstallCommand(command: string): boolean {
  return CLI_INSTALL.test(command);
}

function darwinCommandScript(command: string): string {
  const escaped = escapeForAppleScriptString(command);
  if (resolveDarwinTerminalApp() === "iTerm") {
    return [
      'tell application "iTerm"',
      "activate",
      "set newWindow to (create window with default profile)",
      "tell current session of newWindow",
      `write text "${escaped}"`,
      "end tell",
      "end tell",
    ].join("\n");
  }
  return `tell application "Terminal" to do script "${escaped}"`;
}

function defaultRunInTerminal(command: string): void {
  if (!isCliInstallCommand(command)) return;
  const platform = process.platform;
  const spawnOpts = {
    detached: true,
    stdio: "ignore" as const,
    windowsHide: true,
  };
  let child: ReturnType<typeof spawn> | null = null;
  if (platform === "darwin") {
    child = spawn("/usr/bin/osascript", ["-e", darwinCommandScript(command)], spawnOpts);
  } else if (platform === "win32") {
    child = spawn(`start cmd.exe /K "${command}"`, {
      ...spawnOpts,
      shell: true,
    });
  } else {
    child = spawn("x-terminal-emulator", ["-e", "bash", "-lc", command], spawnOpts);
  }
  child.on("error", () => {});
  child.unref();
}

function pushToWebview(win: BrowserWindow | null, data: unknown): void {
  if (!win || win.isDestroyed()) return;
  win.webContents.send(TO_WEBVIEW, data);
}

/**
 * Wire IPC handlers for desktop workdir + panels.
 */
export function installWorkdirHost(options: WorkdirHostDeps): WorkdirHost {
  const ipc = options.ipc ?? ipcMain;
  const showOpenDialog =
    options.showOpenDialog ?? dialog.showOpenDialog.bind(dialog);
  const fromWebContents =
    options.fromWebContents ?? BrowserWindow.fromWebContents.bind(BrowserWindow);
  const showItemInFolder =
    options.showItemInFolder ??
    (typeof shell?.showItemInFolder === "function"
      ? shell.showItemInFolder.bind(shell)
      : () => {});
  const openInEditor = options.openInEditor ?? defaultOpenInEditor;
  const openInTerminal = options.openInTerminal ?? defaultOpenInTerminal;
  const runInTerminal = options.runInTerminal ?? defaultRunInTerminal;
  const state = {
    workdir: options.defaultWorkdir,
  };

  const terminalManager = new TerminalManager({
    onData: (termId, data) => {
      pushToWebview(options.getWindow(), {
        command: "desktopTerminalData",
        termId,
        data,
      });
    },
    onExit: (termId, info) => {
      pushToWebview(options.getWindow(), {
        command: "desktopTerminalExit",
        termId,
        ...info,
      });
    },
  });

  const handler = async (
    event: Electron.IpcMainEvent,
    raw: unknown,
  ): Promise<void> => {
    const msg = raw as {
      command?: string;
      path?: string;
      host?: string;
      url?: string;
      requestId?: string;
      sessionId?: string;
      paneId?: string;
      termId?: string;
      data?: string;
      cols?: number;
      rows?: number;
      startLine?: number;
      endLine?: number;
      filterText?: string;
      dir?: string;
      workdir?: string;
      fileGroupKey?: string;
      oldRev?: string;
      newRev?: string;
      oldPath?: string;
      snapshotPath?: string;
      source?: string;
      query?: string;
      caseSensitive?: boolean;
      wholeWord?: boolean;
      regex?: boolean;
      baseBranch?: string;
      name?: string;
      text?: string;
      images?: unknown;
      branch?: string;
      repoRoot?: string;
      paths?: string[];
      busy?: boolean;
      rev?: string;
    };
    const command = msg?.command;
    if (!command) return;

    const win = fromWebContents(event.sender) ?? options.getWindow();

    if (command === "desktopAgentBusy") {
      options.onAgentBusyChange?.(Boolean(msg.busy));
      return;
    }

    if (command === "desktopOpenInEditor") {
      const workdir = typeof msg.workdir === "string" ? msg.workdir.trim() : "";
      if (workdir) openInEditor(workdir);
      return;
    }

    if (command === "desktopOpenInTerminal") {
      const workdir = typeof msg.workdir === "string" ? msg.workdir.trim() : "";
      if (workdir) openInTerminal(workdir);
      return;
    }

    if (command === "desktopRunInTerminal") {
      const text = typeof msg.text === "string" ? msg.text.trim() : "";
      if (isCliInstallCommand(text)) runInTerminal(text);
      return;
    }

    if (command === "desktopSelectWorkdir") {
      if (!win) return;
      const current =
        typeof msg.workdir === "string" && msg.workdir.trim()
          ? msg.workdir.trim()
          : state.workdir;
      const result = await showOpenDialog(win, {
        properties: ["openDirectory", "createDirectory"],
        ...(current ? { defaultPath: current } : {}),
      });
      if (result.canceled || !result.filePaths[0]) return;
      state.workdir = result.filePaths[0];
      pushToWebview(win, {
        command: "desktopWorkdirSelected",
        workdir: state.workdir,
      });
      return;
    }

    if (command === "desktopSelectFiles") {
      if (!win) return;
      const initial =
        typeof msg.workdir === "string" && msg.workdir.trim()
          ? msg.workdir.trim()
          : state.workdir;
      const result = await showOpenDialog(win, {
        properties: ["openFile", "multiSelections"],
        ...(initial ? { defaultPath: initial } : {}),
      });
      if (result.canceled || !result.filePaths?.length) return;
      pushToWebview(win, {
        command: "desktopSelectFilesResult",
        paths: result.filePaths,
      });
      return;
    }

    if (command === "desktopPickDirectory") {
      // 只选目录回传路径，不动工作目录状态
      if (!win) return;
      const initial =
        typeof msg.workdir === "string" && msg.workdir.trim()
          ? msg.workdir.trim()
          : state.workdir;
      const result = await showOpenDialog(win, {
        properties: ["openDirectory", "createDirectory"],
        ...(initial ? { defaultPath: initial } : {}),
      });
      if (result.canceled || !result.filePaths[0]) return;
      pushToWebview(win, {
        command: "desktopPickDirectoryResult",
        path: result.filePaths[0],
      });
      return;
    }

    if (command === "revealInFinder" && typeof msg.path === "string" && msg.path) {
      showItemInFolder(msg.path);
      return;
    }

    if (command === "desktopForwardPort") {
      // Local-only MVP: no SSH tunnel — echo the localhost URL back.
      pushToWebview(win, {
        command: "desktopForwardPortResult",
        paneId: msg.paneId,
        requestId: msg.requestId,
        url: msg.url,
        originalUrl: msg.url,
      });
      return;
    }

    if (command === "desktopTerminalCreate") {
      const cwd =
        (typeof msg.workdir === "string" && msg.workdir) || state.workdir;
      const termId = typeof msg.termId === "string" ? msg.termId : "";
      if (!termId) return;
      if (!cwd) {
        pushToWebview(win, {
          command: "desktopTerminalExit",
          termId,
          error: "无法确定终端工作目录",
        });
        return;
      }
      await terminalManager.create(
        termId,
        cwd,
        msg.cols || 80,
        msg.rows || 24,
      );
      return;
    }

    if (command === "desktopTerminalInput") {
      if (typeof msg.termId === "string" && typeof msg.data === "string") {
        terminalManager.write(msg.termId, msg.data);
      }
      return;
    }

    if (command === "desktopTerminalResize") {
      if (typeof msg.termId === "string") {
        terminalManager.resize(msg.termId, msg.cols || 80, msg.rows || 24);
      }
      return;
    }

    if (command === "desktopTerminalKill") {
      if (typeof msg.termId === "string") {
        terminalManager.kill(msg.termId);
      }
    }

    if (command === "desktopTerminalClear") {
      if (typeof msg.termId === "string") {
        terminalManager.clear(msg.termId);
      }
    }
  };

  ipc.on(FROM_WEBVIEW, handler);

  return {
    dispose: () => {
      ipc.removeListener(FROM_WEBVIEW, handler);
      terminalManager.killAll();
    },
  };
}
