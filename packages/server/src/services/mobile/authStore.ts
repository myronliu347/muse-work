import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getMuseHomeDir } from "@muse-work/provider";

export const MOBILE_PAIR_CODE_TTL_MS = 5 * 60 * 1000;
export const MOBILE_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;
const DEVICE_NAME_MAX = 80;

export type MobileDevice = {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
};

export type ClaimPairCodeResult =
  | { ok: true; device: MobileDevice; token: string; expiresAt: number }
  | { ok: false; error: "invalid_code" | "expired" | "used" };

export interface MobileAuthStore {
  createPairCode(): { code: string; expiresAt: number };
  claimPairCode(code: string, deviceName: string): ClaimPairCodeResult;
  authenticate(token: string): MobileDevice | undefined;
  revokeByToken(token: string): boolean;
  revokeDevice(deviceId: string): boolean;
  listDevices(): MobileDevice[];
  close(): void;
}

function hash(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function normalizeCode(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function generateCode(): string {
  let out = "";
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    out += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
  }
  return out;
}

function normalizeDeviceName(value: string): string {
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, DEVICE_NAME_MAX);
  return cleaned || "我的手机";
}

function mobileDbPath(home: string): string {
  return path.join(getMuseHomeDir(home), "db", "mobile-auth.sqlite");
}

type DeviceRow = {
  id: string;
  name: string;
  created_at: number;
  last_seen_at: number;
  expires_at: number;
};

type PairCodeRow = {
  expires_at: number;
  used_at: number | null;
};

function deviceFromRow(row: DeviceRow): MobileDevice {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    expiresAt: row.expires_at,
  };
}

export function createMobileAuthStore(options: {
  home: string;
  now?: () => number;
  dbPath?: string;
}): MobileAuthStore {
  const now = options.now ?? (() => Date.now());
  const dbFile = options.dbPath ?? mobileDbPath(options.home);
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new DatabaseSync(dbFile);
  db.exec(`
    CREATE TABLE IF NOT EXISTS mobile_devices (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS mobile_pair_codes (
      code_hash TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at INTEGER
    );
  `);
  db.prepare(
    "DELETE FROM mobile_pair_codes WHERE expires_at <= ? OR used_at IS NOT NULL",
  ).run(now());

  const insertDevice = db.prepare(`
    INSERT INTO mobile_devices
      (id, name, token_hash, created_at, last_seen_at, expires_at, revoked_at)
    VALUES (?, ?, ?, ?, ?, ?, NULL)
  `);
  const findCode = db.prepare(
    "SELECT expires_at, used_at FROM mobile_pair_codes WHERE code_hash = ?",
  );
  const insertCode = db.prepare(
    "INSERT INTO mobile_pair_codes (code_hash, created_at, expires_at, used_at) VALUES (?, ?, ?, NULL)",
  );
  const markCodeUsed = db.prepare(
    "UPDATE mobile_pair_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL",
  );
  const clearCodes = db.prepare("DELETE FROM mobile_pair_codes");
  const findDeviceByToken = db.prepare(
    "SELECT id, name, created_at, last_seen_at, expires_at FROM mobile_devices WHERE token_hash = ? AND revoked_at IS NULL",
  );
  const listDevicesStmt = db.prepare(
    "SELECT id, name, created_at, last_seen_at, expires_at FROM mobile_devices WHERE revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC",
  );
  const touchDevice = db.prepare(
    "UPDATE mobile_devices SET last_seen_at = ? WHERE id = ?",
  );
  const revokeByTokenStmt = db.prepare(
    "UPDATE mobile_devices SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL",
  );
  const revokeByIdStmt = db.prepare(
    "UPDATE mobile_devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
  );

  function readDevice(row: DeviceRow | undefined): MobileDevice | undefined {
    if (!row) return undefined;
    if (row.expires_at <= now()) return undefined;
    return deviceFromRow(row);
  }

  return {
    createPairCode() {
      const createdAt = now();
      const expiresAt = createdAt + MOBILE_PAIR_CODE_TTL_MS;
      // One active code at a time; generating a new one invalidates the old one.
      clearCodes.run();
      let code = generateCode();
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          insertCode.run(hash(code), createdAt, expiresAt);
          break;
        } catch {
          code = generateCode();
          if (attempt === 4) throw new Error("failed to create pairing code");
        }
      }
      return { code, expiresAt };
    },

    claimPairCode(rawCode, rawDeviceName) {
      const code = normalizeCode(rawCode);
      if (code.length !== CODE_LENGTH) return { ok: false, error: "invalid_code" };
      const codeHash = hash(code);
      const row = findCode.get(codeHash) as PairCodeRow | undefined;
      if (!row) return { ok: false, error: "invalid_code" };
      if (row.used_at != null) return { ok: false, error: "used" };
      if (row.expires_at <= now()) return { ok: false, error: "expired" };

      const token = crypto.randomBytes(32).toString("base64url");
      const deviceId = crypto.randomUUID();
      const createdAt = now();
      const expiresAt = createdAt + MOBILE_SESSION_TTL_MS;
      db.exec("BEGIN IMMEDIATE");
      try {
        const used = markCodeUsed.run(createdAt, codeHash);
        if (Number(used.changes) !== 1) {
          db.exec("ROLLBACK");
          return { ok: false, error: "used" };
        }
        insertDevice.run(
          deviceId,
          normalizeDeviceName(rawDeviceName),
          hash(token),
          createdAt,
          createdAt,
          expiresAt,
        );
        db.exec("COMMIT");
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // ignore rollback failure
        }
        throw error;
      }
      return {
        ok: true,
        device: {
          id: deviceId,
          name: normalizeDeviceName(rawDeviceName),
          createdAt,
          lastSeenAt: createdAt,
          expiresAt,
        },
        token,
        expiresAt,
      };
    },

    authenticate(token) {
      if (!token) return undefined;
      const row = findDeviceByToken.get(hash(token)) as DeviceRow | undefined;
      const device = readDevice(row);
      if (!device) return undefined;
      if (now() - device.lastSeenAt > 60_000) {
        const at = now();
        touchDevice.run(at, device.id);
        device.lastSeenAt = at;
      }
      return device;
    },

    revokeByToken(token) {
      if (!token) return false;
      return Number(revokeByTokenStmt.run(now(), hash(token)).changes) > 0;
    },

    revokeDevice(deviceId) {
      return Number(revokeByIdStmt.run(now(), deviceId).changes) > 0;
    },

    listDevices() {
      return (listDevicesStmt.all(now()) as unknown as DeviceRow[]).map(deviceFromRow);
    },

    close() {
      db.close();
    },
  };
}
