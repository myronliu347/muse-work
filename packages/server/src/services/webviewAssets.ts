import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serveStatic } from "@hono/node-server/serve-static";
import type { MiddlewareHandler } from "hono";

function hasIndex(dir: string): boolean {
  try {
    return fs.statSync(path.join(dir, "index.html")).isFile();
  } catch {
    return false;
  }
}

/**
 * Locate the built webview directory. Packaged/hot builds put it next to the
 * server (`serverRoot/webview`); a workspace checkout resolves the webview
 * package's dist directly. MUSE_WEBVIEW_DIR/--webview-dir remain explicit
 * overrides for tests and unusual layouts.
 */
export function resolveWebviewDir(opts: {
  explicit?: string;
  env?: NodeJS.ProcessEnv;
  argv?: string[];
  moduleDir?: string;
} = {}): string | undefined {
  const argv = opts.argv ?? process.argv;
  const env = opts.env ?? process.env;
  const moduleDir =
    opts.moduleDir ?? path.dirname(fileURLToPath(import.meta.url));
  const flagIndex = argv.indexOf("--webview-dir");
  const fromArgv =
    flagIndex >= 0 && argv[flagIndex + 1]
      ? argv[flagIndex + 1]
      : argv.find((arg) => arg.startsWith("--webview-dir="))?.slice(
          "--webview-dir=".length,
        );
  const candidates = [
    opts.explicit,
    fromArgv,
    env.MUSE_WEBVIEW_DIR,
    path.resolve(moduleDir, "../../webview"),
    path.resolve(moduleDir, "../../../webview/dist"),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const resolved = path.resolve(candidate);
    if (hasIndex(resolved)) return resolved;
  }
  return undefined;
}

function relativeAssetPath(requestPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(requestPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  let rel = decoded.replace(/^\/+/, "");
  if (!rel) rel = "index.html";
  if (rel.endsWith("/")) rel += "index.html";
  return rel;
}

/**
 * Serve the webview from the server with ETag revalidation. Only GET/HEAD
 * are handled; API routes have already been tried before this middleware and
 * a missing asset falls through to the JSON 404 handler.
 */
export function webviewAssetMiddleware(webviewDir: string): MiddlewareHandler[] {
  const root = path.resolve(webviewDir);
  const etag: MiddlewareHandler = async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") return next();
    const rel = relativeAssetPath(c.req.path);
    if (!rel) return next();
    const file = path.resolve(root, rel);
    if (file !== root && !file.startsWith(root + path.sep)) return next();
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(file);
    } catch {
      return next();
    }
    if (!stat.isFile()) return next();
    const tag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
    c.header("ETag", tag);
    c.header("Cache-Control", "no-cache");
    if (c.req.header("if-none-match") === tag) {
      return c.body(null, 304);
    }
    await next();
  };

  const serve = serveStatic({
    root,
    onFound: (_file, c) => {
      c.header("Cache-Control", "no-cache");
    },
  });

  return [etag, serve];
}
