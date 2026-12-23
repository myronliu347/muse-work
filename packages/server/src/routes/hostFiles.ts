import fs from "node:fs";
import path from "node:path";
import { Hono, type Context } from "hono";
import type { HonoEnv } from "../honoEnv.js";
import {
  listWorkspaceAbsoluteDir,
  listWorkspaceDir,
  searchContentInWorkspace,
  searchWorkspaceFiles,
} from "../services/host/fileSearch.js";
import {
  clickedFileWillOpen,
  openFileInWorkspace,
} from "../services/host/fileOpen.js";
import { readLocalFileForPanel } from "../services/host/filePanel.js";
import {
  isWebDirEntryAllowed,
  resolveWebDirPickerLocation,
} from "../services/host/webDirPicker.js";

export const hostFileRoutes = new Hono<HonoEnv>();

function workdirQuery(c: Context<HonoEnv>): string {
  return c.req.query("workdir")?.trim() ?? "";
}

function boolQuery(c: Context<HonoEnv>, name: string): boolean {
  const value = c.req.query(name);
  return value === "1" || value === "true";
}

function mapEntries(
  entries: ReturnType<typeof listWorkspaceDir>,
): Array<{ name: string; path: string; relativePath: string; isDirectory: boolean }> {
  return entries.map((e) => ({
    name: e.name,
    path: e.path,
    relativePath: e.relativePath.replace(/\/$/, ""),
    isDirectory: e.isDirectory,
  }));
}

hostFileRoutes.get("/fs/dirs", (c) => {
  const ctx = c.get("ctx");
  const raw = c.req.query("path")?.trim() ?? "";
  const { root, dir } = resolveWebDirPickerLocation(ctx.home, raw);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(dir);
  } catch {
    return c.json({ error: `目录不存在：${dir}` }, 400);
  }
  if (!stat.isDirectory()) {
    return c.json({ error: `不是目录：${dir}` }, 400);
  }
  const dirs = listWorkspaceAbsoluteDir(dir)
    .filter((entry) => entry.isDirectory)
    .filter((entry) => isWebDirEntryAllowed(root, entry.path))
    .map((entry) => ({ name: entry.name, path: entry.path }));
  return c.json({
    path: dir,
    parent: dir === root ? root : path.dirname(dir),
    root,
    dirs,
  });
});

hostFileRoutes.get("/fs/tree", (c) => {
  const workdir = workdirQuery(c);
  const dir = c.req.query("dir") ?? "";
  if (!workdir && !path.isAbsolute(dir)) {
    return c.json({ error: "workdir query parameter is required" }, 400);
  }
  const entries = path.isAbsolute(dir)
    ? listWorkspaceAbsoluteDir(dir)
    : listWorkspaceDir(workdir, dir, {
        includeIgnored: boolQuery(c, "includeIgnored"),
      });
  return c.json({ entries: mapEntries(entries) });
});

hostFileRoutes.get("/fs/abs-list", (c) => {
  const raw = c.req.query("path")?.trim() ?? "";
  if (!raw) return c.json({ error: "path query parameter is required" }, 400);
  return c.json({ entries: mapEntries(listWorkspaceAbsoluteDir(raw)) });
});

hostFileRoutes.get("/fs/find", (c) => {
  const workdir = workdirQuery(c);
  if (!workdir) return c.json({ error: "workdir query parameter is required" }, 400);
  const query = (c.req.query("q") ?? "").trim();
  const dir = c.req.query("dir") ?? "";
  const quickOpen = c.req.query("source") === "quickOpen";
  if (!query) {
    return c.json({ suggestions: listWorkspaceDir(workdir, dir) });
  }
  const suggestions = searchWorkspaceFiles(workdir, {
    query,
    maxResults: quickOpen ? 50 : 20,
    respectGitignore: quickOpen || boolQuery(c, "respectGitignore"),
    filesOnly: quickOpen || boolQuery(c, "filesOnly"),
  });
  return c.json({ suggestions });
});

hostFileRoutes.get("/fs/search", (c) => {
  const workdir = workdirQuery(c);
  if (!workdir) return c.json({ error: "workdir query parameter is required" }, 400);
  const out = searchContentInWorkspace(workdir, {
    query: c.req.query("q") ?? "",
    caseSensitive: boolQuery(c, "caseSensitive"),
    wholeWord: boolQuery(c, "wholeWord"),
    regex: boolQuery(c, "regex"),
  });
  return c.json(out);
});

/**
 * Serve a local image over same-origin HTTP. The webview is hosted from
 * http://127.0.0.1:<port>, where Chromium refuses to load `file:` URLs
 * ("Not allowed to load local resource") and the CSP only allows `self`.
 * The preview modal therefore points at this endpoint instead of file://.
 */
hostFileRoutes.get("/fs/image", async (c) => {
  const ctx = c.get("ctx");
  const raw = c.req.query("path")?.trim() ?? "";
  if (!raw) return c.json({ error: "path is required" }, 400);
  const expanded = raw.startsWith("~/")
    ? path.join(ctx.home, raw.slice(2))
    : raw;
  if (!path.isAbsolute(expanded)) {
    return c.json({ error: "path must be absolute" }, 400);
  }
  const view = await readLocalFileForPanel(expanded);
  if (!view.imageBase64) {
    if (view.error) return c.json({ error: view.error }, 404);
    return c.json({ error: "not an image" }, 415);
  }
  const comma = view.imageBase64.indexOf(",");
  const meta = view.imageBase64.slice(0, comma);
  const mime = /^data:([^;]+);/.exec(meta)?.[1] ?? "application/octet-stream";
  const bytes = Buffer.from(view.imageBase64.slice(comma + 1), "base64");
  return c.body(new Uint8Array(bytes), 200, {
    "content-type": mime,
    "cache-control": "private, no-store",
  });
});

hostFileRoutes.post("/fs/open", async (c) => {
  const ctx = c.get("ctx");
  let body:
    | {
        workdir?: unknown;
        path?: unknown;
        startLine?: unknown;
        endLine?: unknown;
      }
    | null = null;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  const workdir = typeof body?.workdir === "string" ? body.workdir.trim() : "";
  const filePath = typeof body?.path === "string" ? body.path : "";
  if (!filePath) return c.json({ error: "path is required" }, 400);
  if (!workdir && !path.isAbsolute(filePath) && !filePath.startsWith("~/")) {
    return c.json(
      { error: "workdir is required for relative paths" },
      400,
    );
  }
  const result = await openFileInWorkspace({
    workdir,
    path: filePath,
    home: ctx.home,
    ...(typeof body?.startLine === "number" ? { startLine: body.startLine } : {}),
    ...(typeof body?.endLine === "number" ? { endLine: body.endLine } : {}),
  });
  return c.json(result);
});

hostFileRoutes.post("/fs/probe-links", async (c) => {
  const ctx = c.get("ctx");
  let body: { workdir?: unknown; paths?: unknown } | null = null;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  const workdir = typeof body?.workdir === "string" ? body.workdir.trim() : "";
  if (!workdir) return c.json({ error: "workdir is required" }, 400);
  const paths = Array.isArray(body?.paths)
    ? body.paths.filter(
        (item): item is string => typeof item === "string" && item.length > 0,
      )
    : [];
  return c.json({
    openable: paths.filter((item) => clickedFileWillOpen(workdir, item, ctx.home)),
  });
});
