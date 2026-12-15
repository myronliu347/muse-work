#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { getMuseHomeDir, loadDeepSeekEnv } from "@muse-work/provider";
import { createApp } from "./app.js";
import { openHostedAppContext, resolveHome } from "./services/appContext.js";
import { configureLogger, resolveLogDir } from "./utils/logger.js";
import { installRuntimeStats } from "./utils/runtimeStats.js";
import { installGracefulShutdown } from "./utils/shutdown.js";
import { resolveWebviewDir } from "./services/webviewAssets.js";

const HOST = "127.0.0.1";

function parsePort(argv: string[]): number {
  const idx = argv.indexOf("--port");
  if (idx >= 0 && argv[idx + 1]) {
    const n = Number(argv[idx + 1]);
    if (Number.isFinite(n) && n >= 0) {
      return n;
    }
  }
  const envPort = process.env.MUSE_SERVER_PORT;
  if (envPort) {
    const n = Number(envPort);
    if (Number.isFinite(n) && n >= 0) {
      return n;
    }
  }
  return 8787;
}

const port = parsePort(process.argv.slice(2));
const webviewDir = resolveWebviewDir({ argv: process.argv.slice(2) });

function listenOn(server: ReturnType<typeof createApp>, bindPort: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("failed to resolve server address"));
        return;
      }
      resolve(addr.port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(bindPort, HOST);
  });
}

async function main(): Promise<void> {
  loadDeepSeekEnv();
  // 先按 ctx.home 配好文件 logger，再加载宿主插件：syncNeteasePlugin 和插件
  // start 的日志（popo 回调地址、绑定失败）都要写进同一个文件。
  const home = resolveHome();
  const log = configureLogger({ home });
  const ctx = await openHostedAppContext({ home });
  await ctx.startHostPlugins(port);

  const server = createApp(ctx, { webviewDir });
  installGracefulShutdown({
    runner: ctx.runner,
    hub: ctx.hub,
    server,
    log,
  });

  let actualPort: number;
  try {
    actualPort = await listenOn(server, port);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (port !== 0 && code === "EADDRINUSE") {
      log.warn("preferred server port is in use; using an ephemeral port", {
        preferred: port,
      });
      actualPort = await listenOn(server, 0);
    } else {
      log.error("main server bind failed", { error: String(err) });
      process.exit(1);
    }
  }

  process.env.MUSE_SERVER_URL = `http://${HOST}:${actualPort}`;
  process.env.MUSE_SERVER_PORT = String(actualPort);
  // 外部 shell 读不到进程内 env：把实际地址落盘到 MUSE_HOME 下固定文件。
  const serverUrlFile = path.join(getMuseHomeDir(ctx.home), "server-url");
  fs.writeFileSync(serverUrlFile, `http://${HOST}:${actualPort}`);
  // Desktop parses this single JSON line from stdout for the ready port.
  process.stdout.write(
    `${JSON.stringify({ ready: true, port: actualPort, host: HOST })}\n`,
  );
  log.info("server listening", {
    host: HOST,
    port: actualPort,
    webviewDir: webviewDir ?? null,
    logDir: resolveLogDir(ctx.home),
  });
  if (!webviewDir) {
    log.warn("webview assets not found; browser UI is unavailable", {
      hint: "set MUSE_WEBVIEW_DIR or pass --webview-dir",
    });
  }
  // 周期性打内存/存活计数，崩溃前在 server.log 里留下增长曲线（V8 OOM 观测）。
  installRuntimeStats({
    store: ctx.store,
    getAgentCount: () => ctx.runner.getAgentCount(),
    getClientCount: () => ctx.hub.clientCount(),
    log,
  });
  server.on("error", (err) => {
    log.error("main server error", { error: String(err) });
    process.exit(1);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
