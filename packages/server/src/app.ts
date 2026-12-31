import { createServer, type IncomingMessage, type Server } from "node:http";
import fs from "node:fs";
import path from "node:path";
import { getRequestListener } from "@hono/node-server";
import { Hono } from "hono";
import type { AppContext } from "./services/appContext.js";
import type { HonoEnv } from "./honoEnv.js";
import { getLogger } from "./utils/logger.js";
import { accessLog } from "./middleware/accessLog.js";
import { injectCtx } from "./middleware/injectCtx.js";
import {
  checkRequestOrigin,
  createPublicSurfaceGuard,
  createRequestOriginGuard,
  isPublicRequestHost,
} from "./middleware/requestGuard.js";
import { authRoutes } from "./routes/auth.js";
import { agentsRoutes } from "./routes/agents.js";
import { controlRoutes } from "./routes/control.js";
import { healthRoutes } from "./routes/health.js";
import { createProvidersRoutes } from "./routes/providers.js";
import { createProvidersCatalog } from "./services/providersCatalog.js";
import { sessionsRoutes } from "./routes/sessions.js";
import { skillsRoutes } from "./routes/skills.js";
import { createSkillMarketRoutes } from "./routes/skillMarket.js";
import { settingsRoutes } from "./routes/settings.js";
import { issuesRoutes } from "./routes/issues.js";
import { automationsRoutes } from "./routes/automations.js";
import { memoryDreamRoutes } from "./routes/memoryDream.js";
import { assistantRoutes } from "./routes/assistant.js";
import { hostPluginRoutes } from "./routes/hostPlugins.js";
import { hostFileRoutes } from "./routes/hostFiles.js";
import { hostGitRoutes } from "./routes/hostGit.js";
import { hostWorkdirRoutes } from "./routes/hostWorkdirs.js";
import { createMobileRoutes, MOBILE_COOKIE_NAME } from "./routes/mobile.js";
import {
  createMobileAuthStore,
  type MobileAuthStore,
} from "./services/mobile/authStore.js";
import {
  resolveMobileConfig,
  type MobileConfig,
} from "./services/mobile/config.js";
import { webviewAssetMiddleware } from "./services/webviewAssets.js";

export type MobileAccess = {
  config: MobileConfig;
  store: MobileAuthStore;
};

export type CreateHonoAppOptions = {
  /** Directory containing the built webview index/assets. */
  webviewDir?: string;
  /** Internal: created once by createApp and shared with the WS authorizer. */
  mobileAccess?: MobileAccess;
};

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function readCookie(
  header: string | undefined,
  name: string,
): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function createHonoApp(
  ctx: AppContext,
  options: CreateHonoAppOptions = {},
): Hono<HonoEnv> {
  const app = new Hono<HonoEnv>();
  // Some narrow tests construct a partial AppContext without a home. The real
  // server always has one; without it there is no mobile surface to expose.
  const mobileAccess =
    options.mobileAccess ??
    (typeof ctx.home === "string"
      ? {
          config: resolveMobileConfig(ctx.home),
          store: createMobileAuthStore({ home: ctx.home }),
        }
      : undefined);
  const mobileConfig: MobileConfig = mobileAccess?.config ?? { enabled: false };
  const mobileAuth = mobileAccess?.store;
  const mobilePublicOrigin = mobileConfig.enabled
    ? mobileConfig.publicOrigin
    : undefined;

  app.use("*", createRequestOriginGuard(mobilePublicOrigin));
  app.use("*", createPublicSurfaceGuard(mobilePublicOrigin));
  app.use("*", injectCtx(ctx));
  app.use("*", accessLog);
  app.use("/mobile/*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });
  app.use("/mobile-admin/api/*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });

  app.route("/", healthRoutes);
  app.route("/", settingsRoutes);
  app.route("/", controlRoutes);
  const providersCatalog = createProvidersCatalog(ctx);
  providersCatalog.start();
  app.route("/", createProvidersRoutes(ctx, providersCatalog));
  app.route("/", authRoutes);
  app.route("/", agentsRoutes);
  app.route("/", sessionsRoutes);
  app.route("/", skillsRoutes);
  app.route(
    "/",
    createSkillMarketRoutes({
      onInstalled: async () => {
        ctx.runner.invalidateSkillsListCache();
        const { refreshAllSkillCatalogs } = await import("@muse-work/agent");
        await refreshAllSkillCatalogs();
      },
    }),
  );
  app.route("/", issuesRoutes);
  app.route("/", automationsRoutes);
  app.route("/", memoryDreamRoutes);
  app.route("/", assistantRoutes);
  app.route("/", hostPluginRoutes);
  app.route("/", hostWorkdirRoutes);
  app.route("/", hostFileRoutes);
  app.route("/", hostGitRoutes);
  if (mobileAuth) {
    app.route(
      "/",
      createMobileRoutes({ store: mobileAuth, config: mobileConfig }),
    );
  }

  for (const handle of ctx.pluginRoutes ?? []) {
    app.use("*", async (c, next) => {
      const res = await handle(c.req.raw);
      if (res.status === 404) {
        await next();
        return;
      }
      return res;
    });
  }

  if (options.webviewDir) {
    app.get("/mobile-admin", (c) => {
      const file = path.join(
        options.webviewDir!,
        "mobile-admin",
        "index.html",
      );
      try {
        return c.html(fs.readFileSync(file, "utf8"));
      } catch {
        return c.json({ error: "mobile admin page not built" }, 404);
      }
    });
    for (const middleware of webviewAssetMiddleware(options.webviewDir)) {
      app.use("*", middleware);
    }
  }

  app.notFound((c) =>
    c.json({ error: `not found: ${c.req.method} ${c.req.path}` }, 404),
  );

  app.onError((err, c) => {
    const message = err instanceof Error ? err.message : String(err);
    getLogger().error("request failed", {
      method: c.req.method,
      path: c.req.path,
      error: message,
    });
    return c.json({ error: message }, 500);
  });

  return app;
}

export function createApp(
  ctx: AppContext,
  options: Omit<CreateHonoAppOptions, "mobileAccess"> = {},
): Server {
  const mobileAccess: MobileAccess | undefined =
    typeof ctx.home === "string"
      ? {
          config: resolveMobileConfig(ctx.home),
          store: createMobileAuthStore({ home: ctx.home }),
        }
      : undefined;
  const mobilePublicOrigin = mobileAccess?.config.enabled
    ? mobileAccess.config.publicOrigin
    : undefined;
  const app = createHonoApp(ctx, { ...options, mobileAccess });
  const server = createServer(getRequestListener(app.fetch));
  ctx.hub.attach(server, {
    authorizeUpgrade(req: IncomingMessage) {
      const host = headerValue(req.headers.host);
      const origin = headerValue(req.headers.origin);
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const requestedScope = url.searchParams.get("scope");

      if (isPublicRequestHost(host, mobilePublicOrigin)) {
        if (requestedScope !== "mobile") return { allowed: false };
        if (!checkRequestOrigin(host, origin, mobilePublicOrigin).ok) {
          return { allowed: false };
        }
        const token = readCookie(req.headers.cookie, MOBILE_COOKIE_NAME);
        if (!token || !mobileAccess?.store.authenticate(token)) {
          return { allowed: false };
        }
        return { allowed: true, scope: "mobile" as const };
      }

      if (!checkRequestOrigin(host, origin).ok) return { allowed: false };
      if (requestedScope === "mobile") {
        const token = readCookie(req.headers.cookie, MOBILE_COOKIE_NAME);
        if (!token || !mobileAccess?.store.authenticate(token)) {
          return { allowed: false };
        }
        return { allowed: true, scope: "mobile" as const };
      }
      return { allowed: true, scope: "full" as const };
    },
  });
  return server;
}
