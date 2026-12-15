import { afterEach, describe, expect, it } from "vitest";
import {
  getHostCapabilities,
  isPanelAvailable,
  unsupportedPanelKinds,
} from "../../src/muse/hostCapabilities";

const w = window as Window & { museHostType?: string };

afterEach(() => {
  w.museHostType = "desktop";
});

describe("host capabilities", () => {
  it("desktop keeps terminal, preview, file, git and native actions", () => {
    w.museHostType = "desktop";
    const caps = getHostCapabilities();
    expect(caps.terminal).toBe(true);
    expect(caps.browserPreview).toBe(true);
    expect(caps.filePanel).toBe(true);
    expect(caps.gitPanel).toBe(true);
    expect(caps.nativeDialogs).toBe(true);
    expect(unsupportedPanelKinds()).toEqual([]);
  });

  it("browser hides desktop and not-yet-migrated panels", () => {
    delete w.museHostType;
    const caps = getHostCapabilities();
    expect(caps.terminal).toBe(false);
    expect(caps.browserPreview).toBe(false);
    expect(caps.filePanel).toBe(true);
    expect(caps.gitPanel).toBe(true);
    expect(caps.nativeDialogs).toBe(false);
    expect(unsupportedPanelKinds().sort()).toEqual(
      ["preview", "terminal"].sort(),
    );
    expect(isPanelAvailable("file")).toBe(true);
  });
});
