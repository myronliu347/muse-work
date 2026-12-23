import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isFilesystemImagePath,
  resolveImageSrc,
} from "../../src/utils/resolveImageSrc";
import { setDisplayHomeDir } from "../../src/utils/filePathDisplay";

describe("resolveImageSrc", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setDisplayHomeDir(undefined);
    vi.restoreAllMocks();
  });

  it("detects filesystem refs", () => {
    expect(isFilesystemImagePath("/tmp/muse-work/uploads/a.png")).toBe(true);
    expect(isFilesystemImagePath("C:\\tmp\\a.png")).toBe(true);
    expect(isFilesystemImagePath("data:image/png;base64,aa")).toBe(false);
  });

  it("passes paint-ready refs through untouched", () => {
    expect(resolveImageSrc("data:image/png;base64,aa")).toBe(
      "data:image/png;base64,aa",
    );
    expect(resolveImageSrc("https://example.test/a.png")).toBe(
      "https://example.test/a.png",
    );
    expect(resolveImageSrc("file:///tmp/a.png")).toBe("file:///tmp/a.png");
  });

  it("turns a filesystem path into the same-origin image endpoint URL", () => {
    // A file: URL fails in the HTTP-hosted webview ("Not allowed to load local
    // resource"); the server serves the bytes over /fs/image instead.
    expect(resolveImageSrc("/tmp/muse-work/uploads/shot.png")).toBe(
      `/fs/image?path=${encodeURIComponent("/tmp/muse-work/uploads/shot.png")}`,
    );
    expect(resolveImageSrc("C:\\tmp\\shot.png")).toBe(
      `/fs/image?path=${encodeURIComponent("C:\\tmp\\shot.png")}`,
    );
  });

  it("expands a home-relative path before building the endpoint URL", () => {
    setDisplayHomeDir("/Users/dev");
    expect(resolveImageSrc("~/Documents/artifacts/shot.png")).toBe(
      `/fs/image?path=${encodeURIComponent("/Users/dev/Documents/artifacts/shot.png")}`,
    );
  });

  it("never fetches the image from the renderer", () => {
    // The preview paints from the URL directly; no CORS fetch is involved.
    const fetchSpy = vi.fn(() => Promise.reject(new Error("blocked")));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    expect(resolveImageSrc("/tmp/muse-work/uploads/shot.png")).toBe(
      `/fs/image?path=${encodeURIComponent("/tmp/muse-work/uploads/shot.png")}`,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
