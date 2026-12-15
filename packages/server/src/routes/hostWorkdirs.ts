import path from "node:path";
import { Hono } from "hono";
import type { HonoEnv } from "../honoEnv.js";
import {
  loadHostWorkdirState,
  rememberHostWorkdir,
  removeRecentHostWorkdir,
} from "../services/host/workdirStore.js";

export const hostWorkdirRoutes = new Hono<HonoEnv>();

function normalizeWorkdirInput(raw: unknown, home: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const expanded = trimmed.startsWith("~/")
    ? path.join(home, trimmed.slice(2))
    : trimmed;
  return path.isAbsolute(expanded) ? path.normalize(expanded) : null;
}

function payload(home: string, state: ReturnType<typeof loadHostWorkdirState>) {
  return {
    ...(state.workdir ? { workdir: state.workdir } : {}),
    recentWorkdirs: state.recentWorkdirs,
    homeDir: home,
  };
}

hostWorkdirRoutes.get("/workdirs", (c) => {
  const ctx = c.get("ctx");
  return c.json(payload(ctx.home, loadHostWorkdirState(ctx.home)));
});

hostWorkdirRoutes.post("/workdirs", async (c) => {
  const ctx = c.get("ctx");
  let body: { workdir?: unknown } | null = null;
  try {
    body = await c.req.json<{ workdir?: unknown }>();
  } catch {
    body = null;
  }
  const workdir = normalizeWorkdirInput(body?.workdir, ctx.home);
  if (!workdir) {
    return c.json({ error: "workdir must be an absolute directory path" }, 400);
  }
  return c.json(payload(ctx.home, rememberHostWorkdir(ctx.home, workdir)));
});

hostWorkdirRoutes.delete("/workdirs", (c) => {
  const ctx = c.get("ctx");
  const target = normalizeWorkdirInput(c.req.query("path"), ctx.home);
  if (!target) {
    return c.json({ error: "path query parameter is required" }, 400);
  }
  return c.json(payload(ctx.home, removeRecentHostWorkdir(ctx.home, target)));
});
