import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  isTransientWorkdir,
  loadHostWorkdirState,
  rememberHostWorkdir,
  removeRecentHostWorkdir,
} from "../src/services/host/workdirStore.js";
import { closeTestApp, listenTestApp } from "./helpers.js";

const dirs: string[] = [];
const closes: Array<() => Promise<void>> = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

async function appWithServer() {
  const app = await listenTestApp();
  closes.push(() => closeTestApp(app.server, app.home));
  return app;
}

afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("host workdir store", () => {
  it("filters server scratch/worktree dirs out of recents", () => {
    expect(isTransientWorkdir("/Users/me/.muse-work/projects/20260818-abc")).toBe(true);
    expect(isTransientWorkdir("/Users/me/.muse-work/worktrees/feat")).toBe(true);
    expect(isTransientWorkdir("/repo/.wave/worktrees/feat")).toBe(true);
    expect(isTransientWorkdir("/Users/me/projects/muse-work")).toBe(false);
  });

  it("remembers and removes workdirs in ~/.muse-work/workdirs.json", () => {
    const home = tempDir("muse-home-");
    const project = tempDir("muse-project-");
    expect(loadHostWorkdirState(home)).toEqual({ recentWorkdirs: [] });
    expect(rememberHostWorkdir(home, project)).toEqual({
      workdir: project,
      recentWorkdirs: [project],
    });
    expect(loadHostWorkdirState(home).recentWorkdirs).toEqual([project]);
    const scratch = path.join(home, ".muse-work", "projects", "20260818-abc");
    const state = rememberHostWorkdir(home, scratch);
    expect(state.workdir).toBe(scratch);
    expect(state.recentWorkdirs).toEqual([project]);
    expect(removeRecentHostWorkdir(home, project)).toEqual({
      workdir: scratch,
      recentWorkdirs: [],
    });
  });
});

describe("host workdirs API", () => {
  it("reads, remembers and removes recent directories", async () => {
    const app = await appWithServer();
    const project = tempDir("muse-api-project-");
    let state = await (await fetch(`${app.baseUrl}/workdirs`)).json();
    expect(state).toMatchObject({ recentWorkdirs: [], homeDir: app.home });

    const saved = await (
      await fetch(`${app.baseUrl}/workdirs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workdir: project }),
      })
    ).json();
    expect(saved).toMatchObject({
      workdir: project,
      recentWorkdirs: [project],
      homeDir: app.home,
    });

    state = await (
      await fetch(`${app.baseUrl}/workdirs?path=${encodeURIComponent(project)}`, {
        method: "DELETE",
      })
    ).json();
    expect(state.recentWorkdirs).toEqual([]);
  });
});

describe("host fs API", () => {
  it("lists directories, tree entries, search results and probe links", async () => {
    const app = await appWithServer();
    const workdir = path.join(app.home, "Documents", "project");
    fs.mkdirSync(path.join(workdir, "src"), { recursive: true });
    fs.writeFileSync(path.join(workdir, "README.md"), "# hello\n");
    fs.writeFileSync(path.join(workdir, "src", "hello.ts"), "export const a = 1\n");

    const dirs = await (
      await fetch(`${app.baseUrl}/fs/dirs?path=${encodeURIComponent(workdir)}`)
    ).json();
    expect(dirs.dirs.map((d: { name: string }) => d.name)).toContain("src");

    const tree = await (
      await fetch(
        `${app.baseUrl}/fs/tree?workdir=${encodeURIComponent(workdir)}&dir=`,
      )
    ).json();
    expect(tree.entries.map((e: { name: string }) => e.name)).toEqual(
      expect.arrayContaining(["README.md", "src"]),
    );

    const found = await (
      await fetch(
        `${app.baseUrl}/fs/find?workdir=${encodeURIComponent(workdir)}&q=hello`,
      )
    ).json();
    expect(found.suggestions.map((s: { name: string }) => s.name)).toContain(
      "hello.ts",
    );

    const searched = await (
      await fetch(
        `${app.baseUrl}/fs/search?workdir=${encodeURIComponent(workdir)}&q=const`,
      )
    ).json();
    expect(searched.totalMatches).toBeGreaterThan(0);
    expect(searched.results[0].relativePath).toBe("src/hello.ts");

    const probe = await (
      await fetch(`${app.baseUrl}/fs/probe-links`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          workdir,
          paths: ["README.md", "missing.ts"],
        }),
      })
    ).json();
    expect(probe.openable).toEqual(["README.md"]);
  });

  it("keeps the web directory picker inside ~/Documents", async () => {
    const app = await appWithServer();
    const root = path.join(app.home, "Documents");
    const project = path.join(root, "project");
    const nested = path.join(project, "nested");
    fs.mkdirSync(nested, { recursive: true });
    const outside = tempDir("muse-outside-");
    fs.mkdirSync(path.join(outside, "secret"));

    const listing = await (
      await fetch(`${app.baseUrl}/fs/dirs`)
    ).json();
    expect(listing).toMatchObject({ path: root, parent: root, root });
    expect(listing.dirs.map((d: { name: string }) => d.name)).toEqual([
      "project",
    ]);

    const requested = await (
      await fetch(
        `${app.baseUrl}/fs/dirs?path=${encodeURIComponent(project)}`,
      )
    ).json();
    expect(requested).toMatchObject({
      path: project,
      parent: root,
      root,
      dirs: [expect.objectContaining({ name: "nested" })],
    });

    const escaped = await (
      await fetch(
        `${app.baseUrl}/fs/dirs?path=${encodeURIComponent(outside)}`,
      )
    ).json();
    expect(escaped).toMatchObject({ path: root, parent: root, root });
    expect(escaped.dirs.map((d: { name: string }) => d.name)).not.toContain(
      "secret",
    );

    const above = await (
      await fetch(
        `${app.baseUrl}/fs/dirs?path=${encodeURIComponent(path.join(root, ".."))}`,
      )
    ).json();
    expect(above).toMatchObject({ path: root, parent: root, root });
  });

  it("does not follow a symlinked directory out of Documents", async () => {
    if (process.platform === "win32") return;
    const app = await appWithServer();
    const root = path.join(app.home, "Documents");
    fs.mkdirSync(root, { recursive: true });
    const outside = tempDir("muse-outside-link-");
    fs.mkdirSync(path.join(outside, "secret"));
    const link = path.join(root, "escape");
    fs.symlinkSync(outside, link, "dir");

    const listing = await (
      await fetch(`${app.baseUrl}/fs/dirs`)
    ).json();
    expect(listing.dirs.map((d: { name: string }) => d.name)).not.toContain(
      "escape",
    );

    const direct = await (
      await fetch(`${app.baseUrl}/fs/dirs?path=${encodeURIComponent(link)}`)
    ).json();
    expect(direct).toMatchObject({ path: root, parent: root, root });
  });

  it("opens direct, relative, ~/ and search-resolved files", async () => {
    const app = await appWithServer();
    const workdir = tempDir("muse-fs-open-");
    fs.mkdirSync(path.join(workdir, "src"));
    fs.writeFileSync(path.join(workdir, "README.md"), "# hello\n");
    fs.writeFileSync(path.join(workdir, "src", "hello.ts"), "export const a = 1\n");
    fs.writeFileSync(path.join(app.home, "dotfile.txt"), "from home\n");

    const read = async (body: Record<string, unknown>) =>
      (await (
        await fetch(`${app.baseUrl}/fs/open`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        })
      ).json()) as {
        kind: string;
        fileView?: { path: string; content?: string; error?: string };
        query?: string;
      };

    const relative = await read({ workdir, path: "README.md" });
    expect(relative.kind).toBe("file");
    expect(relative.fileView?.content).toContain("# hello");

    const unique = await read({ workdir, path: "hello.ts" });
    expect(unique.kind).toBe("file");
    expect(unique.fileView?.path).toBe(path.join(workdir, "src", "hello.ts"));

    const home = await read({ path: "~/dotfile.txt" });
    expect(home.kind).toBe("file");
    expect(home.fileView?.content).toContain("from home");

    const missing = await read({ workdir, path: "nope.ts" });
    expect(missing.kind).toBe("not-found");
    expect(missing.fileView?.error).toContain("文件不存在");
  });

  it("serves local images over same-origin HTTP for the preview modal", async () => {
    const app = await appWithServer();
    const dir = tempDir("muse-fs-image-");
    const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    const png = path.join(dir, "shot.png");
    fs.writeFileSync(png, bytes);

    const res = await fetch(
      `${app.baseUrl}/fs/image?path=${encodeURIComponent(png)}`,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(
      new Uint8Array(bytes),
    );

    const homePng = path.join(app.home, "home-shot.png");
    fs.writeFileSync(homePng, bytes);
    const viaHome = await fetch(
      `${app.baseUrl}/fs/image?path=${encodeURIComponent("~/home-shot.png")}`,
    );
    expect(viaHome.status).toBe(200);

    const missing = await fetch(
      `${app.baseUrl}/fs/image?path=${encodeURIComponent(path.join(dir, "nope.png"))}`,
    );
    expect(missing.status).toBe(404);

    const txt = path.join(dir, "notes.txt");
    fs.writeFileSync(txt, "hello");
    const notImage = await fetch(
      `${app.baseUrl}/fs/image?path=${encodeURIComponent(txt)}`,
    );
    expect(notImage.status).toBe(415);
  });

  it("reports multiple path hits as quick-open and embeds markdown images", async () => {
    const app = await appWithServer();
    const workdir = tempDir("muse-fs-open2-");
    fs.mkdirSync(path.join(workdir, "a"));
    fs.mkdirSync(path.join(workdir, "b"));
    fs.mkdirSync(path.join(workdir, "docs"));
    fs.writeFileSync(path.join(workdir, "a", "hello.ts"), "a\n");
    fs.writeFileSync(path.join(workdir, "b", "hello.ts"), "b\n");
    fs.writeFileSync(path.join(workdir, "docs", "img.png"), Buffer.from([1, 2, 3]));
    fs.writeFileSync(path.join(workdir, "README.md"), "![shot](docs/img.png)\n");

    const quick = await (
      await fetch(`${app.baseUrl}/fs/open`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workdir, path: "hello.ts" }),
      })
    ).json();
    expect(quick.kind).toBe("quick-open");

    const image = await (
      await fetch(`${app.baseUrl}/fs/open`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workdir, path: "README.md" }),
      })
    ).json();
    expect(image.kind).toBe("file");
    expect(image.fileView.content).toContain("data:image/png;base64,AQID");
  });
});
