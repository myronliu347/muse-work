#!/usr/bin/env node
/**
 * One-time Tailscale Serve setup for the Muse mobile PWA.
 *
 * Requires Muse to be running (it writes ~/.muse-work/server-url) and the
 * Tailscale client to be installed and logged in on this Mac. The script only
 * changes the Serve target for the tailnet root path and writes mobile.json;
 * it never opens a public Funnel or a LAN listener.
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function museHome() {
  const parent = process.env.MUSE_HOME ?? os.homedir();
  const dirName = process.env.MUSE_HOME_DIR ?? ".muse-work";
  return path.join(parent, dirName);
}

function findTailscale() {
  const explicit = process.env.TAILSCALE_BIN;
  const candidates = [
    explicit,
    "tailscale",
    "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
    "/usr/local/bin/tailscale",
    "/opt/homebrew/bin/tailscale",
    "C:\\Program Files\\Tailscale\\tailscale.exe",
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ["version"], {
        stdio: "ignore",
        timeout: 10_000,
      });
      return candidate;
    } catch {
      // try the next candidate
    }
  }
  return undefined;
}

function run(bin, args) {
  const result = spawnSync(bin, args, {
    encoding: "utf8",
    timeout: 20_000,
  });
  if (result.error || result.status !== 0) {
    const output = [result.stdout, result.stderr]
      .filter(Boolean)
      .join("\n")
      .trim();
    const message =
      output ||
      result.error?.message ||
      `tailscale ${args[0] ?? ""} exited with ${result.status}`;
    throw new Error(message);
  }
  return result.stdout ?? "";
}

function main() {
  const home = museHome();
  const serverUrlFile = path.join(home, "server-url");
  let serverUrl;
  try {
    serverUrl = fs.readFileSync(serverUrlFile, "utf8").trim();
  } catch {
    console.error(
      `找不到 ${serverUrlFile}。请先启动 Muse，再重新运行这个脚本。`,
    );
    process.exit(1);
  }
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(serverUrl)) {
    console.error(`server-url 不是本机 Muse 地址：${serverUrl}`);
    process.exit(1);
  }

  const ts = findTailscale();
  if (!ts) {
    console.error(
      [
        "没有找到 Tailscale。",
        "请先在 Mac 上安装并登录 Tailscale：",
        "  https://tailscale.com/download",
        "安装后重新运行：pnpm mobile:setup",
      ].join("\n"),
    );
    process.exit(1);
  }

  let status;
  try {
    status = JSON.parse(run(ts, ["status", "--json"]));
  } catch (error) {
    console.error(
      `无法读取 Tailscale 状态。请确认 Tailscale 已启动并登录。\n${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    process.exit(1);
  }
  const dnsName = String(status?.Self?.DNSName ?? "").replace(/\.$/, "");
  if (!dnsName) {
    console.error(
      [
        "Tailscale 尚未登录（或这台设备还没有拿到 tailnet 域名）。",
        "请打开 Tailscale 客户端登录，并确认状态为已连接后重试。",
      ].join("\n"),
    );
    process.exit(1);
  }

  try {
    run(ts, ["serve", "--bg", serverUrl]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("Serve is not enabled")) {
      const enableUrl = message.match(/https:\/\/login\.tailscale\.com\/f\/serve\S+/)?.[0];
      console.error(
        [
          "这个 tailnet 还没有启用 Tailscale Serve。",
          enableUrl
            ? `请先在浏览器打开下面的地址并启用 Serve，然后重新运行 pnpm mobile:setup：\n  ${enableUrl}`
            : "请到 Tailscale 管理后台启用 Serve，然后重新运行 pnpm mobile:setup。",
        ].join("\n"),
      );
      process.exit(1);
    }
    console.error(
      [
        "Tailscale Serve 配置失败。",
        "请检查 Tailscale 登录状态，以及 tailnet 管理员是否允许 HTTPS。",
        message,
      ].join("\n"),
    );
    process.exit(1);
  }

  const publicOrigin = `https://${dnsName}`;
  fs.mkdirSync(home, { recursive: true });
  const configFile = path.join(home, "mobile.json");
  fs.writeFileSync(
    configFile,
    `${JSON.stringify({ enabled: true, publicOrigin }, null, 2)}\n`,
    { mode: 0o600 },
  );
  try {
    fs.chmodSync(configFile, 0o600);
  } catch {
    // not supported on every filesystem
  }

  console.log("");
  console.log("手机访问已配置：");
  console.log(`  配置：${configFile}`);
  console.log(`  手机入口：${publicOrigin}/m/`);
  console.log(`  电脑配对页：${serverUrl}/mobile-admin`);
  console.log("");
  console.log("请重启 Muse（或重启桌面应用），让 server 重新读取 mobile.json。");
  console.log(
    "然后在手机和 Mac 的 Tailscale 登录同一个账号；手机用 Chrome 打开上面的手机入口。",
  );
  if (
    process.env.MUSE_MOBILE_ENABLED !== undefined ||
    process.env.MUSE_PUBLIC_ORIGIN !== undefined
  ) {
    console.log(
      "注意：当前进程设置了 MUSE_MOBILE_ENABLED / MUSE_PUBLIC_ORIGIN，会覆盖 mobile.json。",
    );
  }
}

main();
