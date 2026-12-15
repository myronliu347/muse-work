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

/**
 * The server is loopback-only and has no login. Browsers still let any site
 * open a connection to 127.0.0.1, so reject a non-loopback Host (DNS
 * rebinding) and an Origin that does not exactly match the Host. Non-browser
 * clients normally omit Origin and remain usable.
 */
export function checkRequestOrigin(
  hostHeader: string | undefined,
  originHeader: string | undefined,
): OriginCheck {
  const host = hostHeader?.trim();
  const origin = originHeader?.trim();
  if (!host) {
    return origin ? { ok: false, error: "missing host" } : { ok: true };
  }
  const parsedHost = parseHost(host);
  if (!parsedHost || !LOOPBACK_HOSTNAMES.has(parsedHost.hostname)) {
    return { ok: false, error: "loopback host required" };
  }
  if (!origin) return { ok: true };
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return { ok: false, error: "invalid origin" };
  }
  if (
    parsedOrigin.protocol !== "http:" ||
    !LOOPBACK_HOSTNAMES.has(parsedOrigin.hostname.toLowerCase()) ||
    parsedOrigin.host.toLowerCase() !== parsedHost.host
  ) {
    return { ok: false, error: "origin not allowed" };
  }
  return { ok: true };
}

export const requestOriginGuard: MiddlewareHandler = async (c, next) => {
  const check = checkRequestOrigin(c.req.header("host"), c.req.header("origin"));
  if (!check.ok) {
    return c.json({ error: check.error }, 403);
  }
  await next();
};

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
