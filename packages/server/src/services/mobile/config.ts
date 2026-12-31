import fs from "node:fs";
import path from "node:path";
import { getMuseHomeDir } from "@muse-work/provider";

export type MobileConfig = {
  enabled: boolean;
  publicOrigin?: string;
};

export function mobileConfigPath(home: string): string {
  return path.join(getMuseHomeDir(home), "mobile.json");
}

/**
 * Tailscale Serve exposes Muse at an HTTPS origin. Only a bare origin is
 * accepted here; paths would make the mobile surface guard ambiguous.
 */
export function normalizePublicOrigin(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const raw = value.trim();
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    ) {
      return undefined;
    }
    return url.origin;
  } catch {
    return undefined;
  }
}

export function resolveMobileConfig(
  home: string,
  env: NodeJS.ProcessEnv = process.env,
): MobileConfig {
  let file: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(
      fs.readFileSync(mobileConfigPath(home), "utf8"),
    );
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      file = parsed as Record<string, unknown>;
    }
  } catch {
    // Missing or malformed config means mobile access is off.
  }

  const envEnabled = env.MUSE_MOBILE_ENABLED;
  const enabled =
    envEnabled !== undefined
      ? envEnabled === "1" || envEnabled.toLowerCase() === "true"
      : file.enabled === true;
  const publicOrigin =
    normalizePublicOrigin(env.MUSE_PUBLIC_ORIGIN) ??
    normalizePublicOrigin(file.publicOrigin);

  if (!enabled || !publicOrigin) {
    return {
      enabled: false,
      ...(publicOrigin ? { publicOrigin } : {}),
    };
  }
  return { enabled: true, publicOrigin };
}
