/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import {
  BOT_PAGE_STATE_KEY,
  captureBotPanels,
  loadBotPageSnapshot,
  panelPatchesFromSnapshot,
  pruneBotWorkspace,
  readInitialBotWorkspace,
  resetBotPagePersistence,
  takeRestoredFileLoads,
  type BotPageSnapshot,
} from "../../src/muse/botPageState";
import { emptyPanelGroup } from "../../src/stores/panelGroupStore";
import type { PanelGroupState } from "../../src/stores/panelGroupStore";
import { initialBotWorkspace } from "../../src/components/desktop/botWorkspace";

function group(patch: Partial<PanelGroupState>): PanelGroupState {
  return { ...emptyPanelGroup(), ...patch };
}

afterEach(() => {
  resetBotPagePersistence();
});

describe("bot page persistence", () => {
  it("keeps layout and drops file contents, forwards, and terminals without a directory", () => {
    const captured = captureBotPanels({
      assistant: group({
        dockColumnOpen: true,
        tabOrder: ["detail", "kind:diff", "tool:term-1"],
        activeToolId: "term-1",
        tools: [
          { id: "term-1", kind: "terminal", workdir: "/work/radii" },
          { id: "term-empty", kind: "terminal" },
          {
            id: "browser-1",
            kind: "preview",
            previewUrl: "https://example.test",
            pageTitle: "Example",
            forward: { host: "remote", remotePort: 1, originalUrl: "http://x", requestId: "r" },
          },
        ],
      }),
      "/work/radii": group({
        checked: ["file", "diff", "terminal"],
        active: "file",
        fileTabs: [
          { path: "/work/radii/App.tsx", host: "local", content: "secret", pinned: true },
        ],
        activeFilePath: "/work/radii/App.tsx",
      }),
      "/work/session-only": group({
        checked: ["terminal"],
        active: "terminal",
      }),
    });

    expect(captured.assistant?.dockColumnOpen).toBe(true);
    expect(captured.assistant?.tools.map((tool) => tool.id)).toEqual(["term-1", "browser-1"]);
    expect(captured.assistant?.tools[1]).toMatchObject({
      id: "browser-1",
      previewUrl: "https://example.test",
      pageTitle: "Example",
    });
    expect(captured.assistant?.tools[1]).not.toHaveProperty("forward");
    const restored = panelPatchesFromSnapshot({
      version: 1,
      workspace: null,
      assistant: captured.assistant,
      directories: {},
    });
    expect(restored.assistant?.tools?.[1]).toMatchObject({ pageTitle: "Example" });
    expect(captured.directories["/work/radii"]?.checked).toEqual(["file", "diff"]);
    expect(captured.directories["/work/radii"]?.fileTabs).toEqual([
      { path: "/work/radii/App.tsx", host: "local", pinned: true },
    ]);
    expect(captured.directories["/work/session-only"]).toBeUndefined();
  });

  it("restores the saved issue and reloads file tabs without their old content", () => {
    const snapshot: BotPageSnapshot = {
      version: 1,
      workspace: {
        active: "manual-radii",
        openTabs: [
          {
            sessionId: "manual-radii",
            kind: "manual",
            issueId: "radii",
            title: "radii 跟进",
            workdir: "/work/radii",
          },
          {
            sessionId: "manual-gone",
            kind: "manual",
            issueId: "gone",
            title: "gone 跟进",
          },
        ],
        panel: { kind: "issue", issueId: "radii" },
        dock: "diff",
        docks: { "manual-radii": "diff" },
        lastIssueId: "radii",
      },
      assistant: {
        dockColumnOpen: true,
        tabOrder: ["detail", "kind:diff"],
        activeToolId: null,
        tools: [],
      },
      directories: {
        "/work/radii": {
          checked: ["file", "diff"],
          active: "diff",
          fileTabs: [{ path: "/work/radii/App.tsx", host: "local", pinned: true }],
          activeFilePath: "/work/radii/App.tsx",
        },
      },
    };
    localStorage.setItem(BOT_PAGE_STATE_KEY, JSON.stringify(snapshot));

    expect(loadBotPageSnapshot()?.workspace?.dock).toBe("diff");
    const restored = readInitialBotWorkspace(null, ["radii"]);
    expect(restored.active).toBe("manual-radii");
    expect(restored.openTabs.map((tab) => tab.sessionId)).toEqual(["manual-radii"]);
    expect(restored.panel).toEqual({ kind: "issue", issueId: "radii" });
    expect(restored.docks["manual-radii"]).toBe("diff");

    const patches = panelPatchesFromSnapshot(loadBotPageSnapshot()!);
    expect(patches["/work/radii"]?.fileTabs?.[0]).toMatchObject({
      path: "/work/radii/App.tsx",
      loading: true,
    });
    expect(patches["/work/radii"]?.fileTabs?.[0]).not.toHaveProperty("content");
    expect(takeRestoredFileLoads()).toEqual([
      { workdir: "/work/radii", path: "/work/radii/App.tsx", host: "local" },
    ]);
    expect(patches.assistant?.dockColumnOpen).toBe(true);
    expect(patches.assistant?.tabOrder).toEqual(["detail", "kind:diff"]);
  });

  it("keeps bot file previews on the assistant bar and reloads them", () => {
    const captured = captureBotPanels({
      assistant: group({
        fileTabs: [
          { path: "/work/radii/App.tsx", host: "local", content: "secret", pinned: true },
        ],
        activeFilePath: "/work/radii/App.tsx",
      }),
      "/work/radii": group({
        checked: ["diff"],
        active: "diff",
      }),
    });
    expect(captured.assistant?.fileTabs).toEqual([
      { path: "/work/radii/App.tsx", host: "local", pinned: true },
    ]);
    expect(captured.assistant?.activeFilePath).toBe("/work/radii/App.tsx");
    expect(captured.assistant?.fileTabs?.[0]).not.toHaveProperty("content");
    expect(captured.directories["/work/radii"]?.fileTabs).toEqual([]);

    const snapshot: BotPageSnapshot = {
      version: 1,
      workspace: null,
      assistant: {
        dockColumnOpen: true,
        tabOrder: ["detail"],
        activeToolId: null,
        tools: [],
        fileTabs: [{ path: "/work/radii/App.tsx", host: "local" }],
        activeFilePath: "/work/radii/App.tsx",
      },
      directories: {},
    };
    const patches = panelPatchesFromSnapshot(snapshot);
    expect(patches.assistant?.fileTabs?.[0]).toMatchObject({
      path: "/work/radii/App.tsx",
      loading: true,
    });
    expect(patches.assistant?.fileTabs?.[0]).not.toHaveProperty("content");
    expect(patches.assistant?.checked).toEqual(["file"]);
    expect(takeRestoredFileLoads()).toEqual([
      { workdir: "assistant", path: "/work/radii/App.tsx", host: "local" },
    ]);
  });

  it("drops a saved issue that is no longer in the list", () => {
    expect(
      pruneBotWorkspace(
        {
          ...initialBotWorkspace(null),
          active: "manual-gone",
          openTabs: [
            {
              sessionId: "manual-gone",
              kind: "manual" as const,
              issueId: "gone",
              title: "gone",
            },
          ],
          panel: { kind: "issue", issueId: "gone" },
          lastIssueId: "gone",
        },
        ["radii"],
      ),
    ).toMatchObject({
      active: "bot",
      openTabs: [],
      panel: { kind: "none" },
      lastIssueId: null,
    });
  });

  it("keeps a closed issue's follow tab and detail selection viewable", () => {
    const pruned = pruneBotWorkspace(
      {
        ...initialBotWorkspace(null),
        active: "manual-done",
        openTabs: [
          {
            sessionId: "manual-done",
            kind: "manual" as const,
            issueId: "done",
            title: "done",
          },
        ],
        panel: { kind: "issue", issueId: "done" },
        lastIssueId: "done",
      },
      ["radii"],
      ["done"],
    );
    expect(pruned.openTabs.map((tab) => tab.sessionId)).toEqual(["manual-done"]);
    expect(pruned.active).toBe("manual-done");
    expect(pruned.panel).toEqual({ kind: "issue", issueId: "done" });
    expect(pruned.lastIssueId).toBe("done");
  });

  it("keeps the visible dock tab when the saved issue is no longer in the list", () => {
    const pruned = pruneBotWorkspace(
      {
        ...initialBotWorkspace(null),
        active: "manual-gone",
        openTabs: [
          {
            sessionId: "manual-gone",
            kind: "manual" as const,
            issueId: "gone",
            title: "gone",
          },
        ],
        panel: { kind: "issue", issueId: "gone" },
        lastIssueId: "gone",
        dock: "file",
        docks: { "manual-gone": "file" },
      },
      ["radii"],
    );
    expect(pruned.active).toBe("bot");
    expect(pruned.dock).toBe("file");
    expect(pruned.docks.bot).toBe("file");
  });

  it("returns 变更 to 详情 when the removed issue leaves nothing to diff", () => {
    const pruned = pruneBotWorkspace(
      {
        ...initialBotWorkspace(null),
        active: "manual-gone",
        openTabs: [
          {
            sessionId: "manual-gone",
            kind: "manual" as const,
            issueId: "gone",
            title: "gone",
          },
        ],
        panel: { kind: "issue", issueId: "gone" },
        lastIssueId: "gone",
        dock: "diff",
        docks: { "manual-gone": "diff" },
      },
      ["radii"],
    );
    expect(pruned.active).toBe("bot");
    expect(pruned.dock).toBe("detail");
  });

  it("ignores a corrupt snapshot", () => {
    localStorage.setItem(BOT_PAGE_STATE_KEY, "{");
    expect(loadBotPageSnapshot()).toBeNull();
    expect(readInitialBotWorkspace("radii").panel).toEqual({
      kind: "issue",
      issueId: "radii",
    });
  });
});
