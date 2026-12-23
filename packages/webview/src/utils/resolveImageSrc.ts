import { expandHomePath } from "./filePathDisplay";
import { resolveMuseServerUrl } from "../muse/hostBridge";

/** Absolute filesystem path (POSIX or Windows), not a URL scheme. */
export function isFilesystemImagePath(src: string): boolean {
  return src.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(src);
}

/**
 * Resolve a transcript image ref to something `<img>` can paint.
 *
 * The webview is hosted from the HTTP server, where Chromium refuses to load
 * `file:` URLs from a page (`Not allowed to load local resource`) and the CSP
 * only allows same-origin images. Filesystem paths therefore point at the
 * server's `/fs/image` endpoint (same origin), which reads and serves the
 * bytes for the preview modal. Data / https refs pass through untouched.
 */
export function resolveImageSrc(src: string): string {
  if (!src) return src;
  const expanded = expandHomePath(src);
  if (!isFilesystemImagePath(expanded)) return src;
  // Node-side unit tests have no window; relative URLs still describe the
  // same same-origin request.
  const origin = typeof window !== "undefined" ? resolveMuseServerUrl() : "";
  return `${origin}/fs/image?path=${encodeURIComponent(expanded)}`;
}
