import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getMuseHomeDir } from "@muse-work/provider";
import { createAppContext } from "../src/services/appContext.js";
import { closeTestApp, listenTestApp } from "./helpers.js";

const origin = "https://muse.test";
const closes: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close();
});

type TestResponse = {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  json: <T = unknown>() => T;
};

function request(
  baseUrl: string,
  pathname: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
): Promise<TestResponse> {
  return new Promise((resolve, reject) => {
    const base = new URL(baseUrl);
    const req = http.request(
      {
        hostname: base.hostname,
        port: base.port,
        path: pathname,
        method: options.method ?? "GET",
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text,
            json: <T,>() => JSON.parse(text) as T,
          });
        });
      },
    );
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function startMobileApp(options?: { webview?: boolean }) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-mobile-"));
  const ctx = createAppContext({ home });
  const dir = getMuseHomeDir(home);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "mobile.json"),
    JSON.stringify({ enabled: true, publicOrigin: origin }),
  );
  let webviewDir: string | undefined;
  if (options?.webview) {
    webviewDir = fs.mkdtempSync(path.join(os.tmpdir(), "muse-webview-mobile-"));
    fs.mkdirSync(path.join(webviewDir, "m"), { recursive: true });
    fs.mkdirSync(path.join(webviewDir, "mobile-admin"), { recursive: true });
    fs.writeFileSync(path.join(webviewDir, "index.html"), "<title>desktop</title>");
    fs.writeFileSync(path.join(webviewDir, "m", "index.html"), "<title>mobile</title>");
    fs.writeFileSync(
      path.join(webviewDir, "mobile-admin", "index.html"),
      "<title>admin</title>",
    );
  }
  const app = await listenTestApp({ home, ctx, webviewDir });
  closes.push(async () => {
    await closeTestApp(app.server, app.home);
    if (webviewDir) fs.rmSync(webviewDir, { recursive: true, force: true });
  });
  return app;
}

function publicHeaders(extra: Record<string, string> = {}) {
  return { host: "muse.test", origin, ...extra };
}

async function pair(app: Awaited<ReturnType<typeof startMobileApp>>) {
  const codeRes = await request(app.baseUrl, "/mobile-admin/api/pair-code", {
    method: "POST",
  });
  expect(codeRes.status).toBe(200);
  const pairCode = codeRes.json<{ code: string; expiresAt: number; url: string }>();
  expect(pairCode.url).toBe(`${origin}/m/#/pair?code=${pairCode.code}`);

  const claim = await request(app.baseUrl, "/mobile/pair/claim", {
    method: "POST",
    headers: publicHeaders({ "content-type": "application/json" }),
    body: JSON.stringify({ code: pairCode.code, deviceName: "Pixel 9" }),
  });
  expect(claim.status).toBe(200);
  const cookie = claim.headers["set-cookie"]?.[0] ?? "";
  expect(cookie).toContain("muse_mobile_session=");
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("Secure");
  expect(cookie).toContain("SameSite=Lax");
  const token = /muse_mobile_session=([^;]+)/.exec(cookie)?.[1];
  const device = claim.json<{ device: { id: string; name: string } }>();
  expect(device.device.name).toBe("Pixel 9");
  return {
    code: pairCode.code,
    cookie: `muse_mobile_session=${token}`,
    deviceId: device.device.id,
  };
}

describe("mobile access boundary", () => {
  it("exposes only /m and /mobile/* through the public Host", async () => {
    const app = await startMobileApp({ webview: true });

    const page = await request(app.baseUrl, "/m/", {
      headers: { host: "muse.test" },
    });
    expect(page.status).toBe(200);
    expect(page.text).toContain("<title>mobile</title>");

    for (const blockedPath of [
      "/",
      "/health",
      "/sessions",
      "/assistant/messages",
      "/fs/image?path=/etc/passwd",
      "/mobile-admin",
      "/mobile-admin/api/status",
      "/mobile-admin/admin.js",
    ]) {
      const res = await request(app.baseUrl, blockedPath, {
        headers: { host: "muse.test", origin },
      });
      expect(res.status, blockedPath).toBe(403);
    }

    const unauthenticated = await request(app.baseUrl, "/mobile/me", {
      headers: publicHeaders(),
    });
    expect(unauthenticated.status).toBe(401);

    const wrongOrigin = await request(app.baseUrl, "/mobile/me", {
      headers: { host: "muse.test", origin: "https://evil.test" },
    });
    expect(wrongOrigin.status).toBe(403);
  });

  it("still serves the desktop UI and admin page on loopback", async () => {
    const app = await startMobileApp({ webview: true });
    const page = await request(app.baseUrl, "/");
    expect(page.status).toBe(200);
    expect(page.text).toContain("<title>desktop</title>");
    const admin = await request(app.baseUrl, "/mobile-admin");
    expect(admin.status).toBe(200);
    expect(admin.text).toContain("<title>admin</title>");
  });
});

describe("mobile pairing", () => {
  it("pairs, authenticates, lists and revokes a device", async () => {
    const app = await startMobileApp();
    const paired = await pair(app);

    const me = await request(app.baseUrl, "/mobile/me", {
      headers: publicHeaders({ cookie: paired.cookie }),
    });
    expect(me.status).toBe(200);
    expect(me.json<{ device: { id: string } }>().device.id).toBe(paired.deviceId);

    const status = await request(app.baseUrl, "/mobile-admin/api/status");
    const statusBody = status.json<{
      enabled: boolean;
      publicOrigin: string;
      devices: Array<{ id: string; name: string }>;
    }>();
    expect(statusBody.enabled).toBe(true);
    expect(statusBody.publicOrigin).toBe(origin);
    expect(statusBody.devices).toHaveLength(1);

    const replay = await request(app.baseUrl, "/mobile/pair/claim", {
      method: "POST",
      headers: publicHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ code: paired.code }),
    });
    expect(replay.status).toBe(400);

    const revoke = await request(
      app.baseUrl,
      `/mobile-admin/api/devices/${paired.deviceId}/revoke`,
      { method: "POST" },
    );
    expect(revoke.status).toBe(200);
    const afterRevoke = await request(app.baseUrl, "/mobile/me", {
      headers: publicHeaders({ cookie: paired.cookie }),
    });
    expect(afterRevoke.status).toBe(401);
  });

  it("logs out the current device and clears its cookie", async () => {
    const app = await startMobileApp();
    const paired = await pair(app);
    const logout = await request(app.baseUrl, "/mobile/logout", {
      method: "POST",
      headers: publicHeaders({ cookie: paired.cookie }),
    });
    expect(logout.status).toBe(200);
    expect(logout.headers["set-cookie"]?.[0]).toContain(
      "muse_mobile_session=;",
    );
    const me = await request(app.baseUrl, "/mobile/me", {
      headers: publicHeaders({ cookie: paired.cookie }),
    });
    expect(me.status).toBe(401);
  });

  it("does not issue a pair code when mobile access is disabled", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-mobile-off-"));
    const app = await listenTestApp({ home });
    closes.push(() => closeTestApp(app.server, app.home));
    const res = await request(app.baseUrl, "/mobile-admin/api/pair-code", {
      method: "POST",
    });
    expect(res.status).toBe(409);
  });
});
