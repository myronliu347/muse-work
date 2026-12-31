import fs from "node:fs";
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Context } from "hono";
import type { HonoEnv } from "../honoEnv.js";
import { isIssueError } from "../services/issue/errors.js";
import type {
  Issue,
  IssueStatus,
  IssueTask,
} from "../services/issue/types.js";
import {
  MOBILE_SESSION_TTL_MS,
  type MobileAuthStore,
} from "../services/mobile/authStore.js";
import type { MobileConfig } from "../services/mobile/config.js";
import {
  findMobileArtifact,
  listIssueArtifacts,
  MOBILE_ARTIFACT_DOWNLOAD_BYTES,
  readArtifactPreview,
  toPublicArtifact,
} from "../services/mobile/artifacts.js";

export const MOBILE_COOKIE_NAME = "muse_mobile_session";

function pairingUrl(publicOrigin: string, code: string): string {
  return `${publicOrigin}/m/#/pair?code=${encodeURIComponent(code)}`;
}

function cookieOptions(secure: boolean) {
  return {
    path: "/",
    httpOnly: true,
    secure,
    sameSite: "Lax" as const,
    maxAge: Math.floor(MOBILE_SESSION_TTL_MS / 1000),
  };
}

function issueFailure(
  c: Context<HonoEnv>,
  err: unknown,
): Response {
  if (isIssueError(err)) {
    return c.json(
      { error: err.message, code: err.code },
      err.statusCode as 400,
    );
  }
  return c.json(
    { error: err instanceof Error ? err.message : String(err) },
    500,
  );
}

function issueSummary(ctx: HonoEnv["Variables"]["ctx"], issue: Issue) {
  const tasks = ctx.issueStore.listTasks(issue.id);
  const latest = ctx.issueStore.latestProgress(issue.id);
  return {
    id: issue.id,
    title: issue.title,
    type: issue.type,
    status: issue.status as IssueStatus,
    followMode: issue.followMode,
    ...(issue.question ? { question: issue.question } : {}),
    ...(issue.answer ? { answer: issue.answer } : {}),
    ...(issue.waitReason ? { waitReason: issue.waitReason } : {}),
    ...(issue.conclusion ? { conclusion: issue.conclusion } : {}),
    ...(issue.cancelReason ? { cancelReason: issue.cancelReason } : {}),
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    latestProgress: latest
      ? { summary: latest.summary, createdAt: latest.createdAt }
      : null,
    tasks: {
      total: tasks.length,
      complete: tasks.filter((task) => task.status === "complete").length,
      active: tasks.filter(
        (task) => task.status === "dispatched" || task.status === "ready",
      ).length,
    },
  };
}

function taskSummary(task: IssueTask) {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    ...(task.result ? { result: task.result } : {}),
    ...(task.reason ? { reason: task.reason } : {}),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}

async function readBody(c: {
  req: { json: () => Promise<unknown> };
}): Promise<Record<string, unknown>> {
  try {
    const parsed = await c.req.json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  return {};
}

export function createMobileRoutes(options: {
  store: MobileAuthStore;
  config: MobileConfig;
  now?: () => number;
  /** Test hooks; production uses the built-in global limiter. */
  claimLimit?: number;
  claimWindowMs?: number;
  secureCookies?: boolean;
}): Hono<HonoEnv> {
  const now = options.now ?? (() => Date.now());
  const claimLimit = options.claimLimit ?? 30;
  const claimWindowMs = options.claimWindowMs ?? 60_000;
  const secureCookies = options.secureCookies ?? true;
  const claimAttempts: number[] = [];
  const routes = new Hono<HonoEnv>();

  function allowClaimAttempt(): boolean {
    const at = now();
    while (claimAttempts.length > 0 && at - claimAttempts[0]! >= claimWindowMs) {
      claimAttempts.shift();
    }
    if (claimAttempts.length >= claimLimit) return false;
    claimAttempts.push(at);
    return true;
  }

  routes.post("/mobile/pair/claim", async (c) => {
    if (!allowClaimAttempt()) {
      return c.json({ error: "too many pairing attempts" }, 429);
    }
    const body = await readBody(c);
    const code = typeof body.code === "string" ? body.code : "";
    const deviceName =
      typeof body.deviceName === "string" ? body.deviceName : "";
    const claimed = options.store.claimPairCode(code, deviceName);
    if (!claimed.ok) {
      // Don't distinguish unknown / expired / used codes.
      return c.json({ error: "配对码无效或已过期" }, 400);
    }
    setCookie(
      c,
      MOBILE_COOKIE_NAME,
      claimed.token,
      cookieOptions(secureCookies),
    );
    return c.json({ device: claimed.device });
  });

  routes.use("/mobile/*", async (c, next) => {
    const token = getCookie(c, MOBILE_COOKIE_NAME);
    const device = token ? options.store.authenticate(token) : undefined;
    if (!device) {
      if (token) {
        deleteCookie(c, MOBILE_COOKIE_NAME, {
          path: "/",
          httpOnly: true,
          secure: secureCookies,
          sameSite: "Lax",
        });
      }
      return c.json({ error: "pairing required" }, 401);
    }
    c.set("mobileDevice", device);
    await next();
  });

  routes.get("/mobile/me", (c) => {
    return c.json({ device: c.get("mobileDevice") });
  });

  routes.post("/mobile/logout", (c) => {
    const token = getCookie(c, MOBILE_COOKIE_NAME);
    if (token) options.store.revokeByToken(token);
    deleteCookie(c, MOBILE_COOKIE_NAME, {
      path: "/",
      httpOnly: true,
      secure: secureCookies,
      sameSite: "Lax",
    });
    return c.json({ ok: true });
  });

  routes.get("/mobile/assistant/session", (c) => {
    const ctx = c.get("ctx");
    const session = ctx.store.list().find((item) => item.origin === "assistant");
    if (!session) return c.json({ error: "assistant session not found" }, 404);
    return c.json({
      sessionId: session.id,
      title: session.title,
      working: ctx.assistantRuntime.working(),
      compacting: ctx.runner.isCompacting(session.id),
    });
  });

  routes.get("/mobile/assistant/messages", (c) => {
    const ctx = c.get("ctx");
    const before = c.req.query("before") || undefined;
    const rawLimit = Number(c.req.query("limit") ?? "50");
    const limit = Number.isFinite(rawLimit) ? rawLimit : 50;
    return c.json(ctx.assistantLog.page({ before, limit }));
  });

  routes.post("/mobile/assistant/messages", async (c) => {
    const ctx = c.get("ctx");
    const body = await readBody(c);
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message) return c.json({ error: "message required" }, 400);
    const line = ctx.assistantLog.append("user", message);
    ctx.hub.broadcastAll({ type: "assistant:chat", line });
    ctx.assistantRuntime.enqueue({
      type: "chat",
      from: "muse",
      message,
    });
    return c.json(line);
  });

  routes.get("/mobile/assistant/queue", (c) => {
    return c.json({ items: c.get("ctx").assistantRuntime.queueItems() });
  });

  routes.get("/mobile/issues", (c) => {
    const ctx = c.get("ctx");
    try {
      const issues = ctx.issueService.listIssues({ all: true });
      return c.json({ issues: issues.map((issue) => issueSummary(ctx, issue)) });
    } catch (err) {
      return issueFailure(c, err);
    }
  });

  routes.get("/mobile/issues/:id", (c) => {
    const ctx = c.get("ctx");
    try {
      const detail = ctx.issueService.getIssueDetail(c.req.param("id"));
      return c.json({
        issue: {
          id: detail.issue.id,
          title: detail.issue.title,
          description: detail.issue.description,
          type: detail.issue.type,
          status: detail.issue.status,
          followMode: detail.issue.followMode,
          ...(detail.issue.question
            ? { question: detail.issue.question }
            : {}),
          ...(detail.issue.answer ? { answer: detail.issue.answer } : {}),
          ...(detail.issue.waitReason
            ? { waitReason: detail.issue.waitReason }
            : {}),
          ...(detail.issue.conclusion
            ? { conclusion: detail.issue.conclusion }
            : {}),
          ...(detail.issue.cancelReason
            ? { cancelReason: detail.issue.cancelReason }
            : {}),
          createdAt: detail.issue.createdAt,
          updatedAt: detail.issue.updatedAt,
        },
        tasks: detail.tasks.map(taskSummary),
        progress: detail.progress,
        progressHasMore: detail.progressHasMore,
        artifacts: listIssueArtifacts(ctx, detail).map(toPublicArtifact),
      });
    } catch (err) {
      return issueFailure(c, err);
    }
  });

  routes.get("/mobile/issues/:id/progress", (c) => {
    const ctx = c.get("ctx");
    try {
      const rawLimit = Number(c.req.query("limit") ?? "30");
      const limit = Number.isFinite(rawLimit) ? rawLimit : 30;
      const before = c.req.query("before") || undefined;
      return c.json(
        ctx.issueService.listProgress(c.req.param("id"), {
          limit,
          ...(before ? { before } : {}),
        }),
      );
    } catch (err) {
      return issueFailure(c, err);
    }
  });

  routes.post("/mobile/issues/:id/answer", async (c) => {
    const ctx = c.get("ctx");
    try {
      const body = await readBody(c);
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text) return c.json({ error: "answer required" }, 400);
      const issue = ctx.issueService.answer({
        actor: "user",
        issueId: c.req.param("id"),
        text,
      });
      return c.json({ issue: issueSummary(ctx, issue) });
    } catch (err) {
      return issueFailure(c, err);
    }
  });

  routes.get("/mobile/artifacts/:id", (c) => {
    const ctx = c.get("ctx");
    const artifact = findMobileArtifact(ctx, c.req.param("id"));
    if (!artifact) return c.json({ error: "artifact not found" }, 404);
    return c.json({ artifact: toPublicArtifact(artifact) });
  });

  routes.get("/mobile/artifacts/:id/content", async (c) => {
    const ctx = c.get("ctx");
    const artifact = findMobileArtifact(ctx, c.req.param("id"));
    if (!artifact) return c.json({ error: "artifact not found" }, 404);
    const download =
      c.req.query("download") === "1" || c.req.query("download") === "true";
    if (download) {
      if (!artifact.filePath) return c.json({ error: "missing" }, 404);
      try {
        const stat = fs.statSync(artifact.filePath);
        if (!stat.isFile()) return c.json({ error: "unsupported" }, 415);
        if (stat.size > MOBILE_ARTIFACT_DOWNLOAD_BYTES) {
          return c.json({ error: "too-large" }, 413);
        }
        const bytes = fs.readFileSync(artifact.filePath);
        const fallback = artifact.name
          .replace(/[^\x20-\x7e]/g, "_")
          .replace(/["\\]/g, "_");
        return c.body(new Uint8Array(bytes), 200, {
          "content-type": "application/octet-stream",
          "content-disposition": `attachment; filename="${fallback || "artifact"}"; filename*=UTF-8''${encodeURIComponent(artifact.name)}`,
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
        });
      } catch {
        return c.json({ error: "missing" }, 404);
      }
    }
    const preview = await readArtifactPreview(artifact);
    if (!preview.ok) {
      return c.json({ error: preview.code }, preview.status);
    }
    return c.json({
      artifact: toPublicArtifact(artifact),
      ...preview.preview,
    });
  });

  // Local-only admin surface. Public Hosts are rejected by the global surface
  // guard before these routes run, so the browser page on 127.0.0.1 is the
  // only intended caller.
  routes.get("/mobile-admin/api/status", (c) => {
    return c.json({
      enabled: options.config.enabled,
      publicOrigin: options.config.publicOrigin ?? null,
      devices: options.store.listDevices(),
      now: now(),
    });
  });

  routes.post("/mobile-admin/api/pair-code", (c) => {
    if (!options.config.enabled || !options.config.publicOrigin) {
      return c.json(
        {
          error:
            "移动端访问未开启。请先在电脑运行手机访问设置脚本并重启 Muse。",
        },
        409,
      );
    }
    const pair = options.store.createPairCode();
    return c.json({
      code: pair.code,
      expiresAt: pair.expiresAt,
      url: pairingUrl(options.config.publicOrigin, pair.code),
    });
  });

  routes.post("/mobile-admin/api/devices/:id/revoke", (c) => {
    const revoked = options.store.revokeDevice(c.req.param("id"));
    if (!revoked) return c.json({ error: "device not found" }, 404);
    return c.json({ ok: true });
  });

  return routes;
}
