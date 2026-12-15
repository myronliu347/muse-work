import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkRequestOrigin,
  isAllowedWebSocketUpgrade,
} from "../src/middleware/requestGuard.js";
import { resolveWebviewDir } from "../src/services/webviewAssets.js";
import { closeTestApp, listenTestApp } from "./helpers.js";

const dirs: string[] = [];
const closes: Array<() => Promise<void>> = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("request origin guard", () => {
  it("accepts a loopback host without Origin (local scripts/tests)", () => {
    expect(checkRequestOrigin("127.0.0.1:8787", undefined).ok).toBe(true);
    expect(checkRequestOrigin("localhost:8787", undefined).ok).toBe(true);
  });

  it("rejects non-loopback hosts even when Origin matches", () => {
    expect(checkRequestOrigin("evil.example:8787", "http://evil.example:8787").ok).toBe(false);
  });

  it("accepts same-origin browser requests and rejects cross-origin ones", () => {
    expect(checkRequestOrigin("127.0.0.1:8787", "http://127.0.0.1:8787").ok).toBe(true);
    expect(checkRequestOrigin("127.0.0.1:8787", "http://localhost:8787").ok).toBe(false);
    expect(checkRequestOrigin("127.0.0.1:8787", "http://evil.example").ok).toBe(false);
    expect(checkRequestOrigin("127.0.0.1:8787", "null").ok).toBe(false);
  });

  it("guards the WebSocket upgrade with the same rules", () => {
    expect(
      isAllowedWebSocketUpgrade({
        headers: { host: "127.0.0.1:8787", origin: "http://evil.example" },
      }),
    ).toBe(false);
    expect(
      isAllowedWebSocketUpgrade({
        headers: { host: "127.0.0.1:8787", origin: "http://127.0.0.1:8787" },
      }),
    ).toBe(true);
    expect(
      isAllowedWebSocketUpgrade({ headers: { host: "evil.example:8787" } }),
    ).toBe(false);
  });
});

describe("webview hosting", () => {
  it("finds a webview directory only when index.html is present", () => {
    const root = tempDir("muse-webview-resolve-");
    const moduleDir = tempDir("muse-webview-module-");
    expect(
      resolveWebviewDir({ explicit: root, argv: [], env: {}, moduleDir }),
    ).toBeUndefined();
    fs.writeFileSync(path.join(root, "index.html"), "<!doctype html>");
    expect(
      resolveWebviewDir({ explicit: root, argv: [], env: {}, moduleDir }),
    ).toBe(root);
  });

  it("serves the page and assets, revalidates with ETag, and keeps API 404s JSON", async () => {
    const webview = tempDir("muse-webview-");
    fs.writeFileSync(path.join(webview, "index.html"), "<!doctype html><title>Muse</title>");
    fs.writeFileSync(path.join(webview, "chat.js"), "console.log('muse')\n");
    const app = await listenTestApp({ webviewDir: webview });
    closes.push(() => closeTestApp(app.server, app.home));

    const page = await fetch(`${app.baseUrl}/`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(await page.text()).toContain("<title>Muse</title>");
    const etag = page.headers.get("etag");
    expect(etag).toBeTruthy();

    const revalidated = await fetch(`${app.baseUrl}/`, {
      headers: { "if-none-match": etag ?? "" },
    });
    expect(revalidated.status).toBe(304);

    const asset = await fetch(`${app.baseUrl}/chat.js`);
    expect(asset.status).toBe(200);
    expect(await asset.text()).toContain("console.log('muse')");

    const missing = await fetch(`${app.baseUrl}/nope`);
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-type")).toContain("application/json");
  });

  it("rejects a cross-origin mutating request", async () => {
    const webview = tempDir("muse-webview-");
    fs.writeFileSync(path.join(webview, "index.html"), "<!doctype html>");
    const app = await listenTestApp({ webviewDir: webview });
    closes.push(() => closeTestApp(app.server, app.home));

    const res = await fetch(`${app.baseUrl}/settings/tavily`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        origin: "http://evil.example",
      },
      body: JSON.stringify({ apiKey: "test" }),
    });
    expect(res.status).toBe(403);

    const sameOrigin = await fetch(`${app.baseUrl}/health`, {
      headers: { origin: app.baseUrl },
    });
    expect(sameOrigin.status).toBe(200);
  });
});
