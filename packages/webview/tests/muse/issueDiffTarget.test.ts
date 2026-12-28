/** @vitest-environment node */
import { beforeEach, describe, expect, it } from "vitest";
import { clearIssueDiffTarget } from "../../src/muse/issueDiffTarget";
import { ASSISTANT_PANEL_GROUP_KEY, usePanelGroupStore } from "../../src/stores";

function seedDiffView() {
  const store = usePanelGroupStore.getState();
  store.ensureGroup(ASSISTANT_PANEL_GROUP_KEY);
  store.patchGroup(ASSISTANT_PANEL_GROUP_KEY, {
    diffView: { mode: "recent", file: { path: "/old/plan.html" } },
  });
}

function diffView() {
  return usePanelGroupStore.getState().groups[ASSISTANT_PANEL_GROUP_KEY]
    ?.diffView;
}

beforeEach(() => {
  usePanelGroupStore.getState().reset();
});

describe("clearIssueDiffTarget", () => {
  it("drops the stale recent target when switching to another issue", () => {
    seedDiffView();
    clearIssueDiffTarget("issue-a", { kind: "issue", issueId: "issue-b" });
    expect(diffView()).toBeNull();
  });

  it("keeps the target when re-selecting the same issue", () => {
    seedDiffView();
    clearIssueDiffTarget("issue-a", { kind: "issue", issueId: "issue-a" });
    expect(diffView()).toEqual({
      mode: "recent",
      file: { path: "/old/plan.html" },
    });
  });

  it("does nothing for non-issue panels", () => {
    seedDiffView();
    clearIssueDiffTarget("issue-a", { kind: "queue", id: "q1" });
    expect(diffView()).not.toBeNull();
  });
});
