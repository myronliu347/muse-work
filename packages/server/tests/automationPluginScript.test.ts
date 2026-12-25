import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Server } from "node:http";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeTestApp, listenTestApp } from "./helpers.js";

const execFileAsync = promisify(execFile);

const SCRIPT = path.join(
  import.meta.dirname,
  "..",
  "plugins",
  "issue",
  "skills",
  "issue-management",
  "scripts",
  "mw.mjs",
);

async function runAutomation<T = unknown>(
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<T> {
  // Must be async execFile: execFileSync would block the event loop and
  // deadlock the in-process listenTestApp HTTP server.
  const { stdout } = await execFileAsync(
    process.execPath,
    [SCRIPT, "automation", ...args, "--json"],
    { encoding: "utf8", env },
  );
  const parsed = JSON.parse(stdout) as { ok?: boolean; result?: T };
  if (!parsed.ok || parsed.result === undefined) {
    throw new Error(stdout);
  }
  return parsed.result;
}

describe("automation via mw automation", () => {
  let server: Server | undefined;
  let home: string | undefined;

  afterEach(async () => {
    if (server) await closeTestApp(server, home);
    server = undefined;
    home = undefined;
  });

  it("create prints JSON with name via MUSE_SERVER_URL", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;

    const { automation: parsed } = await runAutomation<{
      automation: {
        name?: string;
        prompt?: string;
        workdir?: string;
        triggers?: Array<{ type: string; expr?: string }>;
      };
    }>(
      [
        "create",
        "--name",
        "巡检",
        "--prompt",
        "检查 changelog",
        "--workdir",
        app.home,
        "--cron",
        "0 9 * * *",
      ],
      { ...process.env, MUSE_SERVER_URL: app.baseUrl },
    );
    expect(parsed.name).toBe("巡检");
    expect(parsed.prompt).toBe("检查 changelog");
    expect(parsed.workdir).toBe(app.home);
    expect(parsed.triggers).toEqual([{ type: "cron", expr: "0 9 * * *" }]);
  });

  it("无 MUSE_SERVER_URL 时回退读 MUSE_HOME 下 server-url 端口文件", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;

    const museHome = path.join(home, ".muse-work");
    fs.mkdirSync(museHome, { recursive: true });
    fs.writeFileSync(path.join(museHome, "server-url"), app.baseUrl);

    const {
      MUSE_SERVER_URL: _u,
      MUSE_HOME: _h,
      MUSE_HOME_DIR: _hd,
      ...rest
    } = process.env;
    const { automation: parsed } = await runAutomation<{
      automation: { name?: string };
    }>(
      [
        "create",
        "--name",
        "端口文件自动化",
        "--prompt",
        "x",
        "--workdir",
        app.home,
        "--cron",
        "0 9 * * *",
      ],
      { ...rest, MUSE_HOME: home },
    );
    expect(parsed.name).toBe("端口文件自动化");
  });

  it("create 可叠加多个 --cron 与 --issue-events，list/enable/disable/run/runs 打测服 HTTP", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;
    const env = { ...process.env, MUSE_SERVER_URL: app.baseUrl };

    const { automation: created } = await runAutomation<{
      automation: {
        id: string;
        enabled: boolean;
        description: string;
        model?: string;
        agentName?: string;
        triggers: Array<{ type: string }>;
      };
    }>(
      [
        "create",
        "--name",
        "巡检",
        "--prompt",
        "x",
        "--workdir",
        app.home,
        "--description",
        "每日",
        "--cron",
        "0 9 * * *",
        "--cron",
        "0 18 * * *",
        "--issue-events",
        "created,working",
        "--model",
        "fast",
        "--agent",
        "muse",
      ],
      env,
    );
    expect(created.enabled).toBe(true);
    expect(created.description).toBe("每日");
    expect(created.model).toBe("fast");
    expect(created.agentName).toBe("muse");
    expect(created.triggers).toEqual([
      { type: "cron", expr: "0 9 * * *" },
      { type: "cron", expr: "0 18 * * *" },
      { type: "issue", events: ["created", "working"] },
    ]);

    const listed = await runAutomation<{
      automations: Array<{ id: string }>;
    }>(["list"], env);
    expect(listed.automations.map((a) => a.id)).toContain(created.id);

    const { automation: got } = await runAutomation<{
      automation: { id: string };
    }>(["get", "--id", created.id], env);
    expect(got.id).toBe(created.id);

    const { automation: disabled } = await runAutomation<{
      automation: { enabled: boolean };
    }>(["disable", "--id", created.id], env);
    expect(disabled.enabled).toBe(false);

    const { automation: enabled } = await runAutomation<{
      automation: { enabled: boolean };
    }>(["enable", "--id", created.id], env);
    expect(enabled.enabled).toBe(true);

    const { run } = await runAutomation<{
      run: { status?: string; trigger?: { type?: string } };
    }>(["run", "--id", created.id], env);
    expect(run.status).toBe("running");
    expect(run.trigger?.type).toBe("manual");

    const { runs } = await runAutomation<{
      runs: Array<{ id: string }>;
    }>(["runs", "--id", created.id], env);
    expect(runs).toHaveLength(1);
  });

  it("create --remind --hint 不需要 prompt 和 workdir", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;
    const env = { ...process.env, MUSE_SERVER_URL: app.baseUrl };

    const { automation: parsed } = await runAutomation<{
      automation: {
        mode?: string;
        assistantHint?: string;
        enabled?: boolean;
        prompt?: string;
      };
    }>(
      [
        "create",
        "--remind",
        "--name",
        "站会",
        "--hint",
        "提醒用户开站会",
        "--cron",
        "30 9 * * 1-5",
      ],
      env,
    );
    expect(parsed.mode).toBe("remind");
    expect(parsed.assistantHint).toBe("提醒用户开站会");
    expect(parsed.enabled).toBe(true);
    expect(parsed.prompt).toBe("");
  });

  it("create --issue-events persists the new issue lifecycle events", async () => {
    const app = await listenTestApp();
    server = app.server;
    home = app.home;
    const env = { ...process.env, MUSE_SERVER_URL: app.baseUrl };

    const { automation: parsed } = await runAutomation<{
      automation: {
        triggers: Array<{
          type: string;
          events?: string[];
          tags?: string[];
          priority?: string;
        }>;
      };
    }>(
      [
        "create",
        "--name",
        "跟进完成",
        "--prompt",
        "检查",
        "--workdir",
        app.home,
        "--issue-events",
        "working,done,reopened",
      ],
      env,
    );
    expect(parsed.triggers).toEqual([
      { type: "issue", events: ["working", "done", "reopened"] },
    ]);
    expect(parsed.triggers[0]?.tags).toBeUndefined();
    expect(parsed.triggers[0]?.priority).toBeUndefined();
  });
});
