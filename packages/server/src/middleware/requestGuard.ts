import type { MiddlewareHandler } from "hono";

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export type OriginCheck = { ok: true } | { ok: false; error: string };

function parseHost(host: string): { hostname: string; host: string } | null {
  try {
    const url = new URL(`http://${host}`);
    return { hostname: url.hostname.toLowerCase(), host: url.host.toLowerCase() };
  } catch {
    return null;
  }
}

function parsePublicOrigin(publicOrigin: string | undefined): URL | undefined {
  if (!publicOrigin) return undefined;
  try {
    const url = new URL(publicOrigin);
    return url.protocol === "https:" ? url : undefined;
  } catch {
    return undefined;
  }
}

export function isPublicRequestHost(
  hostHeader: string | undefined,
  publicOrigin: string | undefined,
): boolean {
  const host = hostHeader?.trim();
  const publicUrl = parsePublicOrigin(publicOrigin);
  if (!host || !publicUrl) return false;
  const parsedHost = parseHost(host);
  return Boolean(
    parsedHost && parsedHost.host.toLowerCase() === publicUrl.host.toLowerCase(),
  );
}

/**
 * The server is loopback-only and has no login. Browsers still let any site
 * open a connection to 127.0.0.1, so reject a non-loopback Host (DNS
 * rebinding) and an Origin that does not exactly match the Host. Non-browser
 * clients normally omit Origin and remain usable.
 *
 * When mobile access is enabled, one exact HTTPS origin (Tailscale Serve) is
 * also accepted. The caller must still authenticate /mobile/* and keep every
 * desktop API loopback-only.
 */
export function checkRequestOrigin(
  hostHeader: string | undefined,
  originHeader: string | undefined,
  publicOrigin?: string,
): OriginCheck {
  const host = hostHeader?.trim();
  const origin = originHeader?.trim();
  if (!host) {
    return origin ? { ok: false, error: "missing host" } : { ok: true };
  }
  const parsedHost = parseHost(host);
  const loopback = Boolean(
    parsedHost && LOOPBACK_HOSTNAMES.has(parsedHost.hostname),
  );
  const publicHost = isPublicRequestHost(host, publicOrigin);
  if (!parsedHost || (!loopback && !publicHost)) {
    return { ok: false, error: "loopback host required" };
  }
  if (!origin) return { ok: true };
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return { ok: false, error: "invalid origin" };
  }
  if (loopback) {
    if (
      parsedOrigin.protocol !== "http:" ||
      !LOOPBACK_HOSTNAMES.has(parsedOrigin.hostname.toLowerCase()) ||
      parsedOrigin.host.toLowerCase() !== parsedHost.host.toLowerCase()
    ) {
      return { ok: false, error: "origin not allowed" };
    }
  } else if (
    parsedOrigin.protocol !== "https:" ||
    parsedOrigin.host.toLowerCase() !== parsedHost.host.toLowerCase()
  ) {
    return { ok: false, error: "origin not allowed" };
  }
  return { ok: true };
}

export function createRequestOriginGuard(
  publicOrigin?: string,
): MiddlewareHandler {
  return async (c, next) => {
    const check = checkRequestOrigin(
      c.req.header("host"),
      c.req.header("origin"),
      publicOrigin,
    );
    if (!check.ok) {
      return c.json({ error: check.error }, 403);
    }
    await next();
  };
}

export const requestOriginGuard: MiddlewareHandler = createRequestOriginGuard();

/**
 * Tailscale Serve forwards its public Host to Muse. When it does, only the
 * mobile surface may be reached; the desktop APIs and /mobile-admin stay
 * loopback-only.
 */
export function createPublicSurfaceGuard(
  publicOrigin?: string,
): MiddlewareHandler {
  return async (c, next) => {
    if (
      !publicOrigin ||
      !isPublicRequestHost(c.req.header("host"), publicOrigin)
    ) {
      return next();
    }
    const path = c.req.path;
    const allowed =
      path === "/m" || path.startsWith("/m/") || path.startsWith("/mobile/");
    if (!allowed) {
      return c.json({ error: "forbidden" }, 403);
    }
    await next();
  };
}

/** WebSocket handshake guard. Node clients often omit Origin. */
export function isAllowedWebSocketUpgrade(req: {
  headers: { host?: string | string[]; origin?: string | string[] };
}): boolean {
  const host = Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host;
  const origin = Array.isArray(req.headers.origin)
    ? req.headers.origin[0]
    : req.headers.origin;
  return checkRequestOrigin(host, origin).ok;
}
