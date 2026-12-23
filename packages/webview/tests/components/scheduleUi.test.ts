import { describe, expect, it } from "vitest";
import {
  compileIssueTrigger,
  nextAutomationRunAt,
  nextCronAt,
} from "../../src/components/automation/scheduleUi";

describe("compileIssueTrigger", () => {
  it("keeps tags and priority so editor autosave cannot drop skill filters", () => {
    expect(
      compileIssueTrigger({
        events: ["created", "review"],
        tags: ["ops"],
        priority: "p0",
      }),
    ).toEqual({
      type: "issue",
      events: ["created", "review"],
      tags: ["ops"],
      priority: "p0",
    });
  });
});


describe("nextCronAt", () => {
  it("finds the next minute/hour interval boundary", () => {
    const from = new Date(2026, 11, 23, 11, 32, 10).getTime();
    expect(nextCronAt("*/5 * * * *", from)).toBe(
      new Date(2026, 11, 23, 11, 35, 0).getTime(),
    );
    expect(nextCronAt("0 */2 * * *", from)).toBe(
      new Date(2026, 11, 23, 12, 0, 0).getTime(),
    );
  });

  it("finds the next weekday and weekly cycle", () => {
    const monday = new Date(2026, 11, 21, 11, 30, 0).getTime();
    expect(nextCronAt("30 9 * * 1-5", monday)).toBe(
      new Date(2026, 11, 22, 9, 30, 0).getTime(),
    );
    expect(nextCronAt("0 11 * * 1", monday)).toBe(
      new Date(2026, 11, 28, 11, 0, 0).getTime(),
    );
  });

  it("skips time in the past for today's cycle", () => {
    const from = new Date(2026, 11, 23, 11, 30, 0).getTime();
    expect(nextCronAt("0 9 * * *", from)).toBe(
      new Date(2026, 11, 24, 9, 0, 0).getTime(),
    );
  });
});

describe("nextAutomationRunAt", () => {
  it("returns null for issue triggers and only accepts unfired one-shots", () => {
    const from = 1000;
    expect(
      nextAutomationRunAt(
        [{ type: "issue", events: ["created"] }],
        from,
      ),
    ).toBeNull();
    expect(
      nextAutomationRunAt([{ type: "once", at: 2000 }], from),
    ).toBe(2000);
    expect(
      nextAutomationRunAt([{ type: "once", at: 2000, firedAt: 1500 }], from),
    ).toBeNull();
  });

  it("takes the earliest upcoming trigger", () => {
    const from = new Date(2026, 11, 23, 11, 30, 0).getTime();
    expect(
      nextAutomationRunAt(
        [
          { type: "cron", expr: "0 11 * * 1" },
          { type: "cron", expr: "30 9 * * 1-5" },
        ],
        from,
      ),
    ).toBe(new Date(2026, 11, 24, 9, 30, 0).getTime());
  });
});
