import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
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
};

function request(
  baseUrl: string,
  pathname: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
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
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function startMobileApp() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-mobile-ws-"));
  const ctx = createAppContext({ home });
  const dir = getMuseHomeDir(home);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "mobile.json"),
    JSON.stringify({ enabled: true, publicOrigin: origin }),
  );
  const app = await listenTestApp({ home, ctx });
  closes.push(() => closeTestApp(app.server, app.home));
  return app;
}

async function pairCookie(app: Awaited<ReturnType<typeof startMobileApp>>) {
  const codeRes = await request(app.baseUrl, "/mobile-admin/api/pair-code", {
    method: "POST",
  });
  const { code } = JSON.parse(codeRes.text) as { code: string };
  const claim = await request(app.baseUrl, "/mobile/pair/claim", {
    method: "POST",
    headers: {
      host: "muse.test",
      origin,
      "content-type": "application/json",
    },
    body: JSON.stringify({ code, deviceName: "Pixel 9" }),
  });
  expect(claim.status).toBe(200);
  const setCookie = claim.headers["set-cookie"]?.[0] ?? "";
  const token = /muse_mobile_session=([^;]+)/.exec(setCookie)?.[1];
  if (!token) throw new Error("missing session cookie");
  return `muse_mobile_session=${token}`;
}

function openOutcome(ws: WebSocket): Promise<"open" | "closed"> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (outcome: "open" | "closed") => {
      if (settled) return;
      settled = true;
      resolve(outcome);
    };
    ws.once("open", () => done("open"));
    ws.once("error", () => done("closed"));
    ws.once("unexpected-response", () => done("closed"));
    setTimeout(() => done("closed"), 1500);
  });
}

function waitOpen(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    if (ws.readyState === WebSocket.OPEN) return resolve();
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
}

describe("mobile WebSocket", () => {
  it("requires the phone cookie and mobile scope on the public Host", async () => {
    const app = await startMobileApp();
    const url = `${app.baseUrl.replace(/^http/, "ws")}/ws?scope=mobile`;

    const noCookie = new WebSocket(url, {
      headers: { host: "muse.test", origin },
    });
    expect(await openOutcome(noCookie)).toBe("closed");
    noCookie.terminate();

    const cookie = await pairCookie(app);
    const wrongOrigin = new WebSocket(url, {
      headers: { host: "muse.test", origin: "https://evil.test", cookie },
    });
    expect(await openOutcome(wrongOrigin)).toBe("closed");
    wrongOrigin.terminate();
  });

  it("forwards only assistant/issue events to a mobile connection", async () => {
    const app = await startMobileApp();
    const cookie = await pairCookie(app);
    const ws = new WebSocket(`${app.baseUrl.replace(/^http/, "ws")}/ws?scope=mobile`, {
      headers: { host: "muse.test", origin, cookie },
    });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (raw) => {
      messages.push(JSON.parse(String(raw)) as Record<string, unknown>);
    });
    await waitOpen(ws);

    app.ctx.hub.broadcastAll({
      type: "assistant:chat",
      line: {
        id: "line-1",
        at: 1,
        role: "assistant",
        message: "你好",
      },
    });
    app.ctx.hub.broadcastAll({ type: "providers:changed" });
    app.ctx.hub.broadcastAll({ type: "message:delta", text: "secret" });
    app.ctx.hub.broadcastAll({ type: "issue:changed" });
    app.ctx.hub.broadcast("session-x", {
      type: "message:delta",
      text: "session secret",
    });
    await new Promise((resolve) => setTimeout(resolve, 120));

    const types = messages.map((message) => message.type);
    expect(types).toContain("assistant:chat");
    expect(types).toContain("issue:changed");
    expect(types).not.toContain("providers:changed");
    expect(types).not.toContain("message:delta");
    expect(messages.some((message) => message.text === "secret")).toBe(false);
    expect(
      messages.some((message) => message.text === "session secret"),
    ).toBe(false);
    ws.close();
  });

  it("keeps the loopback desktop WebSocket unfiltered", async () => {
    const app = await startMobileApp();
    const ws = new WebSocket(
      `${app.baseUrl.replace(/^http/, "ws")}/ws?sessionId=session-x`,
    );
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (raw) => {
      messages.push(JSON.parse(String(raw)) as Record<string, unknown>);
    });
    await waitOpen(ws);
    app.ctx.hub.broadcast("session-x", {
      type: "message:delta",
      text: "desktop",
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(
      messages.some(
        (message) =>
          message.type === "message:delta" && message.text === "desktop",
      ),
    ).toBe(true);
    ws.close();
  });
});
