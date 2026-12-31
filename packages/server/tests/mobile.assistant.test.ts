import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { injectCtx } from "../src/middleware/injectCtx.js";
import { createMobileRoutes } from "../src/routes/mobile.js";
import type { AppContext } from "../src/services/appContext.js";
import type { HonoEnv } from "../src/honoEnv.js";
import type {
  MobileAuthStore,
  MobileDevice,
} from "../src/services/mobile/authStore.js";

const device: MobileDevice = {
  id: "device-1",
  name: "Pixel 9",
  createdAt: 1,
  lastSeenAt: 1,
  expiresAt: 9999999999999,
};

function setup() {
  const line = {
    id: "line-1",
    at: 100,
    role: "user" as const,
    message: "你好",
  };
  const page = { messages: [line], hasMore: false };
  const assistantLog = {
    page: vi.fn(() => page),
    append: vi.fn(() => line),
    clear: vi.fn(),
  };
  const assistantRuntime = {
    working: () => true,
    queueItems: () => [{ type: "chat", title: "排队中", active: true }],
    enqueue: vi.fn(),
  };
  const hub = { broadcastAll: vi.fn() };
  const ctx = {
    assistantLog,
    assistantRuntime,
    hub,
    store: {
      list: () => [
        { id: "assistant-session", origin: "assistant", title: "小盏" },
      ],
    },
    runner: { isCompacting: () => false },
  } as unknown as AppContext;
  const auth: MobileAuthStore = {
    createPairCode: vi.fn(),
    claimPairCode: vi.fn(),
    authenticate: (token) => (token === "token" ? device : undefined),
    revokeByToken: vi.fn(() => true),
    revokeDevice: vi.fn(() => true),
    listDevices: vi.fn(() => [device]),
    close: vi.fn(),
  };
  const app = new Hono<HonoEnv>();
  app.use("*", injectCtx(ctx));
  app.route(
    "/",
    createMobileRoutes({
      store: auth,
      config: { enabled: true, publicOrigin: "https://muse.test" },
    }),
  );
  return { app, assistantLog, assistantRuntime, hub, line, page };
}

const authHeaders = { cookie: "muse_mobile_session=token" };

describe("mobile assistant routes", () => {
  it("requires a phone session", async () => {
    const { app } = setup();
    const res = await app.request("/mobile/assistant/messages");
    expect(res.status).toBe(401);
  });

  it("returns the assistant session, queue and paged messages", async () => {
    const { app, assistantLog, page } = setup();
    const session = await app.request("/mobile/assistant/session", {
      headers: authHeaders,
    });
    expect(session.status).toBe(200);
    expect(await session.json()).toMatchObject({
      sessionId: "assistant-session",
      working: true,
      compacting: false,
    });

    const queue = await app.request("/mobile/assistant/queue", {
      headers: authHeaders,
    });
    expect(await queue.json()).toEqual({
      items: [{ type: "chat", title: "排队中", active: true }],
    });

    const messages = await app.request(
      "/mobile/assistant/messages?before=old&limit=10",
      { headers: authHeaders },
    );
    expect(messages.status).toBe(200);
    expect(await messages.json()).toEqual(page);
    expect(assistantLog.page).toHaveBeenCalledWith({ before: "old", limit: 10 });
  });

  it("appends and enqueues a mobile chat message", async () => {
    const { app, assistantLog, assistantRuntime, hub, line } = setup();
    const res = await app.request("/mobile/assistant/messages", {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({ message: "  你好  " }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(line);
    expect(assistantLog.append).toHaveBeenCalledWith("user", "你好");
    expect(hub.broadcastAll).toHaveBeenCalledWith({
      type: "assistant:chat",
      line,
    });
    expect(assistantRuntime.enqueue).toHaveBeenCalledWith({
      type: "chat",
      from: "muse",
      message: "你好",
    });
  });

  it("rejects an empty message", async () => {
    const { app, assistantLog } = setup();
    const res = await app.request("/mobile/assistant/messages", {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({ message: "   " }),
    });
    expect(res.status).toBe(400);
    expect(assistantLog.append).not.toHaveBeenCalled();
  });
});
