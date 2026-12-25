import { describe, expect, it } from "vitest";
import { visibleIssueProgressDetail } from "../../src/utils/issueFormat";

describe("visibleIssueProgressDetail", () => {
  it("hides a conclusion repeated in an issue-status progress row", () => {
    const conclusion = "## 最终结论\n\n已修复并交付。";
    const node = {
      kind: "issue-status",
      summary: "Issue 状态：进行中 → 已完成",
      detail: conclusion,
    };

    expect(visibleIssueProgressDetail(node)).toBe(conclusion);
    expect(visibleIssueProgressDetail(node, [conclusion])).toBeUndefined();
  });
});
