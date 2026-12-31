import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import type { AppContext } from "../src/services/appContext.js";
import { injectCtx } from "../src/middleware/injectCtx.js";
import { createMobileRoutes } from "../src/routes/mobile.js";
import type { HonoEnv } from "../src/honoEnv.js";
import {
  findMobileArtifact,
  listIssueArtifacts,
  readArtifactPreview,
  toPublicArtifact,
} from "../src/services/mobile/artifacts.js";
import { createIssueService } from "../src/services/issue/service.js";
import { createIssueStore } from "../src/services/issue/store.js";
import type {
  MobileAuthStore,
  MobileDevice,
} from "../src/services/mobile/authStore.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-mobile-artifacts-"));
  dirs.push(home);
  const issueStore = createIssueStore({ home });
  const issueService = createIssueService({ store: issueStore });
  const ctx = {
    home,
    issueStore,
    issueService,
    store: { get: () => undefined, list: () => [] },
  } as unknown as AppContext;
  return { home, issueStore, issueService, ctx };
}

describe("mobile artifacts", () => {
  it("resolves task files inside the workdir and manual absolute files", async () => {
    const { home, issueStore, ctx } = setup();
    const workdir = path.join(home, "work");
    const notesDir = path.join(home, "notes");
    fs.mkdirSync(workdir, { recursive: true });
    fs.mkdirSync(notesDir, { recursive: true });
    fs.writeFileSync(path.join(workdir, "report.md"), "# 报告\n\n回归通过。");
    fs.writeFileSync(path.join(workdir, "relative.md"), "相对路径登记。");
    fs.writeFileSync(path.join(notesDir, "summary.json"), '{"passed":12}');
    fs.writeFileSync(path.join(workdir, "blob.txt"), Buffer.from([0, 1, 2, 3]));
    fs.writeFileSync(path.join(home, "escape.md"), "should not appear");

    const issue = issueStore.createIssue({ title: "升级依赖", type: "work" });
    const worker = issueStore.createWorker({
      sessionId: "worker-1",
      issueId: issue.id,
      workdir,
    });
    const task = issueStore.createTask({
      issueId: issue.id,
      title: "生成报告",
      spec: "",
      deps: [],
    });
    issueStore.createDispatch({
      taskId: task.id,
      workerId: worker.id,
      specSnapshot: "",
    });
    issueStore.setTaskStatus(task.id, {
      status: "complete",
      result: "完成",
      files: [path.join(workdir, "report.md")],
    });
    issueStore.addDeliverable({ issueId: issue.id, path: "relative.md" });
    issueStore.addDeliverable({
      issueId: issue.id,
      path: path.join(notesDir, "summary.json"),
      note: "人工交付",
    });
    issueStore.addDeliverable({
      issueId: issue.id,
      path: "../escape.md",
    });
    issueStore.addDeliverable({
      issueId: issue.id,
      path: path.join(workdir, "blob.txt"),
    });

    const detail = ctx.issueService.getIssueDetail(issue.id);
    const artifacts = listIssueArtifacts(ctx, detail);
    expect(artifacts.map((item) => item.name)).toEqual(
      expect.arrayContaining([
        "report.md",
        "relative.md",
        "summary.json",
        "blob.txt",
        "escape.md",
      ]),
    );
    const report = artifacts.find((item) => item.name === "report.md")!;
    const summary = artifacts.find((item) => item.name === "summary.json")!;
    const relative = artifacts.find((item) => item.name === "relative.md")!;
    const escaped = artifacts.find((item) => item.name === "escape.md")!;
    const blob = artifacts.find((item) => item.name === "blob.txt")!;
    expect(report.kind).toBe("markdown");
    expect(report.source).toBe("task");
    expect(report.filePath).toBe(path.join(workdir, "report.md"));
    expect(summary.kind).toBe("text");
    expect(summary.note).toBe("人工交付");
    expect(summary.filePath).toBe(path.join(notesDir, "summary.json"));
    expect(relative.kind).toBe("markdown");
    expect(relative.filePath).toBe(path.join(workdir, "relative.md"));
    expect(escaped.kind).toBe("missing");
    expect(escaped.filePath).toBeUndefined();
    expect(toPublicArtifact(report)).not.toHaveProperty("filePath");

    const markdown = await readArtifactPreview(report);
    expect(markdown).toMatchObject({
      ok: true,
      preview: { kind: "markdown", content: "# 报告\n\n回归通过。" },
    });
    const text = await readArtifactPreview(summary);
    expect(text).toMatchObject({
      ok: true,
      preview: { kind: "text", content: '{"passed":12}' },
    });
    const binary = await readArtifactPreview(blob);
    expect(binary).toEqual({ ok: false, status: 415, code: "binary" });
  });

  it("rejects an artifact id for a path that was never delivered", () => {
    const { home, issueStore, ctx } = setup();
    const issue = issueStore.createIssue({ title: "升级依赖", type: "work" });
    fs.writeFileSync(path.join(home, "secret.txt"), "secret");
    const forged = Buffer.from(
      JSON.stringify([issue.id, path.join(home, "secret.txt")]),
      "utf8",
    ).toString("base64url");
    expect(findMobileArtifact(ctx, forged)).toBeUndefined();
  });

  it("serves issue artifacts and downloads through the mobile API", async () => {
    const { home, issueStore, ctx } = setup();
    const workdir = path.join(home, "work");
    fs.mkdirSync(workdir, { recursive: true });
    const reportPath = path.join(workdir, "report.md");
    fs.writeFileSync(reportPath, "# 报告\n\n完整正文");
    const issue = issueStore.createIssue({ title: "升级依赖", type: "work" });
    issueStore.addDeliverable({ issueId: issue.id, path: reportPath });

    const device: MobileDevice = {
      id: "device-1",
      name: "Pixel 9",
      createdAt: 1,
      lastSeenAt: 1,
      expiresAt: 9999999999999,
    };
    const auth: MobileAuthStore = {
      createPairCode: () => ({ code: "AAAAAAAA", expiresAt: 1 }),
      claimPairCode: () => ({ ok: false, error: "invalid_code" }),
      authenticate: (token) => (token === "token" ? device : undefined),
      revokeByToken: () => true,
      revokeDevice: () => true,
      listDevices: () => [device],
      close: () => undefined,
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
    const cookie = { cookie: "muse_mobile_session=token" };

    const detail = await app.request(`/mobile/issues/${issue.id}`, {
      headers: cookie,
    });
    expect(detail.status).toBe(200);
    const body = (await detail.json()) as {
      artifacts: Array<{ id: string; name: string; kind: string; filePath?: string }>;
    };
    expect(body.artifacts).toHaveLength(1);
    expect(body.artifacts[0]).toMatchObject({
      name: "report.md",
      kind: "markdown",
    });
    expect(body.artifacts[0]).not.toHaveProperty("filePath");

    const artifactId = body.artifacts[0]!.id;
    const content = await app.request(
      `/mobile/artifacts/${encodeURIComponent(artifactId)}/content`,
      { headers: cookie },
    );
    expect(content.status).toBe(200);
    expect(await content.json()).toMatchObject({
      kind: "markdown",
      content: "# 报告\n\n完整正文",
    });

    const download = await app.request(
      `/mobile/artifacts/${encodeURIComponent(artifactId)}/content?download=1`,
      { headers: cookie },
    );
    expect(download.status).toBe(200);
    expect(download.headers.get("content-disposition")).toContain("attachment");
    expect(download.headers.get("content-disposition")).toContain(
      encodeURIComponent("report.md"),
    );
    expect(await download.text()).toBe("# 报告\n\n完整正文");
  });
});
