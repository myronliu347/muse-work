#!/usr/bin/env node
/**
 * Generate dist/index.html for server-hosted webview. CSS is linked as
 * separate files so watch rebuilds of chat.css/terminal.css stay live; only
 * the page bootstrap is inline.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const webviewRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const dist = path.join(webviewRoot, "dist");

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "font-src 'self' data:",
  "connect-src http://127.0.0.1:* ws://127.0.0.1:* http://localhost:* ws://localhost:*",
].join("; ");

for (const file of ["chat.js", "chat.css"]) {
  if (!fs.existsSync(path.join(dist, file))) {
    console.error(
      `[buildIndex] Missing ${file} in ${dist}. Run the esbuild build first.`,
    );
    process.exit(1);
  }
}

const hasTerminal =
  fs.existsSync(path.join(dist, "terminal.js")) &&
  fs.existsSync(path.join(dist, "terminal.css"));

const html = `<!DOCTYPE html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${CSP}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Muse</title>
  <style>
    html, body, #root { background: #111111; color-scheme: dark; }
    html[data-theme="light"], html[data-theme="light"] body, html[data-theme="light"] #root {
      background: #fcfcfc; color-scheme: light;
    }
  </style>
  <link rel="stylesheet" href="./chat.css" />
${hasTerminal ? '  <link rel="stylesheet" href="./terminal.css" />\n' : ""}</head>
<body>
  <div id="root"></div>
  <script src="./chat.js"></script>
</body>
</html>
`;
fs.writeFileSync(path.join(dist, "index.html"), html, "utf-8");
console.log("[buildIndex] wrote", path.join(dist, "index.html"));

// Static files for the mobile PWA and the loopback-only pairing admin page.
const publicDir = path.join(webviewRoot, "public");
if (fs.existsSync(publicDir)) {
  fs.cpSync(publicDir, dist, { recursive: true, force: true });
  console.log("[buildIndex] copied public/ to", dist);
}
