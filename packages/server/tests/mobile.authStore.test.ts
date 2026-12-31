import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  createMobileAuthStore,
  MOBILE_PAIR_CODE_TTL_MS,
  MOBILE_SESSION_TTL_MS,
} from "../src/services/mobile/authStore.js";
import { getMuseHomeDir } from "@muse-work/provider";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempStore() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-mobile-auth-"));
  dirs.push(home);
  let at = 1_000_000;
  const store = createMobileAuthStore({ home, now: () => at });
  return {
    home,
    store,
    advance(ms: number) {
      at += ms;
    },
  };
}

describe("mobile auth store", () => {
  it("uses short-lived single-use pairing codes and hashed tokens", () => {
    const { home, store, advance } = tempStore();
    const { code } = store.createPairCode();
    expect(code).toMatch(/^[A-Z2-9]{8}$/);

    const claimed = store.claimPairCode(
      code.toLowerCase().replace(/(.{4})/, "$1-"),
      "  Pixel\n9  ",
    );
    expect(claimed.ok).toBe(true);
    if (!claimed.ok) return;
    expect(claimed.device.name).toBe("Pixel 9");
    expect(store.authenticate(claimed.token)?.id).toBe(claimed.device.id);
    expect(store.claimPairCode(code, "other").ok).toBe(false);

    const db = new DatabaseSync(
      path.join(getMuseHomeDir(home), "db", "mobile-auth.sqlite"),
    );
    const row = db
      .prepare("SELECT token_hash FROM mobile_devices WHERE id = ?")
      .get(claimed.device.id) as { token_hash?: string } | undefined;
    db.close();
    expect(row?.token_hash).toBeTruthy();
    expect(row?.token_hash).not.toBe(claimed.token);

    advance(MOBILE_SESSION_TTL_MS + 1);
    expect(store.authenticate(claimed.token)).toBeUndefined();
    store.close();
  });

  it("expires an unused pairing code", () => {
    const { store, advance } = tempStore();
    const { code } = store.createPairCode();
    advance(MOBILE_PAIR_CODE_TTL_MS + 1);
    const claimed = store.claimPairCode(code, "Pixel");
    expect(claimed.ok).toBe(false);
    expect(store.listDevices()).toEqual([]);
    store.close();
  });

  it("invalidates the previous code when a new one is generated", () => {
    const { store } = tempStore();
    const first = store.createPairCode();
    const second = store.createPairCode();
    expect(store.claimPairCode(first.code, "Pixel").ok).toBe(false);
    expect(store.claimPairCode(second.code, "Pixel").ok).toBe(true);
    store.close();
  });

  it("revokes devices by id and by token", () => {
    const { store } = tempStore();
    const first = store.createPairCode();
    const claimed = store.claimPairCode(first.code, "Pixel");
    if (!claimed.ok) throw new Error("claim failed");
    expect(store.listDevices()).toHaveLength(1);
    expect(store.revokeByToken(claimed.token)).toBe(true);
    expect(store.authenticate(claimed.token)).toBeUndefined();
    expect(store.listDevices()).toEqual([]);

    const second = store.createPairCode();
    const claimedSecond = store.claimPairCode(second.code, "Tablet");
    if (!claimedSecond.ok) throw new Error("claim failed");
    expect(store.revokeDevice(claimedSecond.device.id)).toBe(true);
    expect(store.authenticate(claimedSecond.token)).toBeUndefined();
    expect(store.revokeDevice(claimedSecond.device.id)).toBe(false);
    store.close();
  });
});
