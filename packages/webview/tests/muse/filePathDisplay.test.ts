/** @vitest-environment node */
import { afterEach, describe, it, expect } from "vitest";
import {
  displayHomeInText,
  displayHomePath,
  displayFilePath,
  filePathCrumbs,
  middleEllipsis,
  parentDirPath,
  resolveWorkspaceFilePath,
  setDisplayHomeDir,
  workspaceDirKey,
} from "../../src/utils/filePathDisplay";

describe("displayFilePath", () => {
  it("uses relative path under workdir", () => {
    expect(displayFilePath("/a/b/c.ts", "/a/b")).toBe("c.ts");
    expect(displayFilePath("/a/b/src/x.ts", "/a/b")).toBe("src/x.ts");
  });

  it("uses absolute when outside workdir", () => {
    expect(displayFilePath("/other/x.ts", "/a/b")).toBe("/other/x.ts");
  });
});

describe("home path display", () => {
  afterEach(() => setDisplayHomeDir(undefined));

  it("collapses the home directory to ~", () => {
    expect(displayHomePath("/Users/me/proj/a.ts", "/Users/me")).toBe(
      "~/proj/a.ts",
    );
    expect(displayHomePath("/Users/me", "/Users/me")).toBe("~");
    expect(displayHomePath("/Users/me-other/a.ts", "/Users/me")).toBe(
      "/Users/me-other/a.ts",
    );
  });

  it("uses the configured home when no explicit home is passed", () => {
    setDisplayHomeDir("/Users/me");
    expect(displayHomePath("/Users/me/proj/a.ts")).toBe("~/proj/a.ts");
    expect(displayFilePath("/Users/me/report.html", "/work/proj")).toBe(
      "~/report.html",
    );
    expect(displayFilePath("/Users/me/proj/a.ts", "/Users/me/proj")).toBe(
      "a.ts",
    );
  });

  it("keeps home-relative breadcrumbs clickable with real absolute paths", () => {
    const crumbs = filePathCrumbs(
      "/Users/me/Documents/a.ts",
      "/work/proj",
      "/Users/me",
    );
    expect(crumbs.map((crumb) => crumb.label)).toEqual([
      "~",
      "Documents",
      "a.ts",
    ]);
    expect(crumbs[0].absPath).toBe("/Users/me");
    expect(crumbs[2].absPath).toBe("/Users/me/Documents/a.ts");
    expect(crumbs[2].title).toBe("~/Documents/a.ts");
  });

  it("shortens home paths embedded in UI messages", () => {
    expect(displayHomeInText("文件不存在：/Users/me/a.ts", "/Users/me")).toBe(
      "文件不存在：~/a.ts",
    );
    expect(displayHomeInText("see /tmp/Users/me/a.ts", "/Users/me")).toBe(
      "see /tmp/Users/me/a.ts",
    );
  });
});

describe("resolveWorkspaceFilePath", () => {
  it("joins relative paths with workdir", () => {
    expect(
      resolveWorkspaceFilePath("src/a.ts", "/Users/dev/proj"),
    ).toBe("/Users/dev/proj/src/a.ts");
  });

  it("keeps absolute paths unchanged", () => {
    expect(
      resolveWorkspaceFilePath("/Users/dev/proj/src/a.ts", "/Users/dev/proj"),
    ).toBe("/Users/dev/proj/src/a.ts");
  });

  it("leaves ~/ paths for the host to expand against home", () => {
    expect(
      resolveWorkspaceFilePath(
        "~/Documents/lovart-研究-2026-10-20.html",
        "/Users/liuyuyang/assistant-chat",
      ),
    ).toBe("~/Documents/lovart-研究-2026-10-20.html");
  });
});

describe("filePathCrumbs", () => {
  it("splits a workdir-relative path and carries absolute crumb paths", () => {
    const crumbs = filePathCrumbs("/a/b/src/services/x.ts", "/a/b");
    expect(crumbs.map((c) => c.label)).toEqual(["src", "services", "x.ts"]);
    expect(crumbs.map((c) => c.absPath)).toEqual([
      "/a/b/src",
      "/a/b/src/services",
      "/a/b/src/services/x.ts",
    ]);
  });

  it("keeps absolute segments outside workdir and titles each prefix", () => {
    const crumbs = filePathCrumbs("/other/dir/x.ts", "/a/b");
    expect(crumbs.map((c) => c.label)).toEqual(["other", "dir", "x.ts"]);
    expect(crumbs[2].title).toBe("other/dir/x.ts");
    expect(crumbs[2].absPath).toBe("/other/dir/x.ts");
  });

  it("collapses only the middle of a long path, keeping both ends whole", () => {
    const file =
      "/Users/me/Documents/artifacts/design-system-agent-bundle/agent-server.env.example";
    const crumbs = filePathCrumbs(file);
    expect(crumbs.map((c) => c.label)).toEqual([
      "Users",
      "…",
      "design-system-agent-bundle",
      "agent-server.env.example",
    ]);
    expect(crumbs[0].absPath).toBe("/Users");
    expect(crumbs[1].title).toBe("me/Documents/artifacts");
    expect(crumbs[1].absPath).toBeUndefined();
    // The parent folder and the file name are kept whole.
    expect(crumbs.at(-2)?.absPath).toBe(
      "/Users/me/Documents/artifacts/design-system-agent-bundle",
    );
    expect(crumbs.at(-1)?.label).toBe("agent-server.env.example");
    expect(crumbs.at(-1)?.absPath).toBe(file);
    expect(crumbs.length).toBeLessThan(5);
  });

  it("accepts an explicit character budget for width-measured callers", () => {
    const file =
      "/Users/me/Documents/artifacts/design-system-agent-bundle/agent-server.env.example";
    const all = filePathCrumbs(file, undefined, undefined, Number.POSITIVE_INFINITY);
    expect(all.map((c) => c.label)).toContain("Documents");
    expect(all.map((c) => c.label)).not.toContain("…");
  });

  it("keeps every segment whole when the path fits the budget", () => {
    const crumbs = filePathCrumbs(
      "/work/reports/hicode-sandbox-architecture-2026-12-03.html",
      "/work",
    );
    expect(crumbs.map((c) => c.label)).toEqual([
      "reports",
      "hicode-sandbox-architecture-2026-12-03.html",
    ]);
  });

  it("leaves short absolute paths intact", () => {
    expect(filePathCrumbs("/a/b/c.ts").map((c) => c.label)).toEqual([
      "a",
      "b",
      "c.ts",
    ]);
  });
});

describe("parentDirPath", () => {
  it("returns the containing directory", () => {
    expect(parentDirPath("/a/b/c.ts")).toBe("/a/b");
    expect(parentDirPath("/a")).toBe("/");
  });
});

describe("workspaceDirKey", () => {
  it("maps dirs under the workdir to relative cache keys", () => {
    expect(workspaceDirKey("/w/src", "/w")).toBe("src");
    expect(workspaceDirKey("/w", "/w")).toBe("");
  });

  it("keeps dirs outside the workdir absolute", () => {
    expect(workspaceDirKey("/other/x", "/w")).toBe("/other/x");
  });
});

describe("middleEllipsis", () => {
  it("keeps short paths intact", () => {
    expect(middleEllipsis("src/a.ts")).toBe("src/a.ts");
  });

  it("keeps the file name visible for long paths", () => {
    const path =
      "apps/a-nasl-book/src/nasl-book/KE04-example-permission--logic-override-permission-upload.ts";
    const out = middleEllipsis(path, 48);
    expect(out.endsWith("permission-upload.ts")).toBe(true);
    expect(out).toContain("…");
    expect(out.length).toBeLessThanOrEqual(48);
  });
});
