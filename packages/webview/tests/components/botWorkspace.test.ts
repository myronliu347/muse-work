import { describe, expect, it } from "vitest";
import {
  closeSessionTab,
  findSessionTab,
  focusTab,
  initialBotWorkspace,
  issueFollowTab,
  openSessionTab,
  selectDock,
  selectPanel,
  type ConversationTab,
} from "../../src/components/desktop/botWorkspace";

function tab(sessionId: string, issueId = "radii"): ConversationTab {
  return {
    sessionId,
    kind: "manual",
    issueId,
    title: sessionId,
    workdir: "/tmp/work",
  };
}

describe("botWorkspace", () => {
  it("opens on Muse Bot with the first issue only in the detail panel", () => {
    const state = initialBotWorkspace("radii");
    expect(state.active).toBe("bot");
    expect(state.openTabs).toEqual([]);
    expect(state.panel).toEqual({ kind: "issue", issueId: "radii" });
    expect(state.dock).toBe("detail");
    expect(state.lastIssueId).toBe("radii");
  });

  it("selecting a list item never opens or switches a conversation tab", () => {
    const opened = openSessionTab(initialBotWorkspace("radii"), tab("manual-1"));
    const next = selectPanel(opened, { kind: "issue", issueId: "a11y" });
    expect(next.active).toBe("manual-1");
    expect(next.openTabs).toEqual([tab("manual-1")]);
    expect(next.panel).toEqual({ kind: "issue", issueId: "a11y" });
    expect(next.lastIssueId).toBe("a11y");
  });

  it("opens a manual follow / worker session as a sessionId-keyed tab", () => {
    const onFile = selectDock(initialBotWorkspace("radii"), "file");
    const next = openSessionTab(onFile, tab("worker-1"));
    expect(next.active).toBe("worker-1");
    expect(next.openTabs.map((item) => item.sessionId)).toEqual(["worker-1"]);
    expect(next.dock).toBe("detail");
    expect(next.docks.bot).toBe("file");
    expect(findSessionTab(next, "worker-1")?.kind).toBe("manual");
    expect(issueFollowTab(next, "radii")?.sessionId).toBe("worker-1");
  });

  it("focus restores each tab's dock chrome without touching the issue panel", () => {
    const opened = openSessionTab(initialBotWorkspace("radii"), tab("manual-1"));
    const onFile = selectDock(opened, "file");
    const onBot = focusTab(onFile, "bot");
    expect(onBot.active).toBe("bot");
    expect(onBot.dock).toBe("detail");
    expect(onBot.docks).toMatchObject({ "manual-1": "file", bot: "detail" });
    const back = focusTab(onBot, "manual-1");
    expect(back.active).toBe("manual-1");
    expect(back.dock).toBe("file");
    expect(back.panel).toEqual({ kind: "issue", issueId: "radii" });
  });

  it("closing a session tab falls back to 小盏 and keeps the issue detail", () => {
    const opened = selectDock(
      focusTab(
        openSessionTab(initialBotWorkspace("radii"), tab("manual-1")),
        "manual-1",
      ),
      "file",
    );
    const closed = closeSessionTab(opened, "manual-1");
    expect(closed.active).toBe("bot");
    expect(closed.openTabs).toEqual([]);
    expect(closed.panel).toEqual({ kind: "issue", issueId: "radii" });
    expect(closed.lastIssueId).toBe("radii");
    expect(closed.dock).toBe("file");
    expect(closed.docks.bot).toBe("file");
  });

  it("focus rejects session ids that are not open", () => {
    const state = initialBotWorkspace("radii");
    expect(focusTab(state, "missing")).toBe(state);
  });
});
