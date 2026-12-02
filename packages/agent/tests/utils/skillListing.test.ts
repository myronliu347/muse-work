import { describe, it, expect } from "vitest";
import {
  buildSkillListingAnnouncement,
  collectSkillListingState,
  formatSkillsWithinBudget,
  MAX_LISTING_DESC_CHARS,
} from "../../src/utils/skillListing.js";
import type { Message } from "../../src/types/messaging.js";
import type { SkillMetadata } from "../../src/types/skills.js";

function skill(
  name: string,
  description: string,
  type: SkillMetadata["type"] = "project",
): SkillMetadata {
  return { name, description, type, skillPath: `/skills/${name}` };
}

describe("skill listing", () => {
  it("sorts by name and caps each description", () => {
    const { body } = formatSkillsWithinBudget(
      [
        skill("zeta", "z"),
        skill("alpha", "a".repeat(MAX_LISTING_DESC_CHARS + 50)),
      ],
      10_000,
    );

    const lines = body.split("\n");
    expect(lines[1]).toContain("alpha:");
    expect(lines[2]).toContain("zeta:");
    expect(lines[1].length).toBeLessThanOrEqual(
      "- alpha: ".length + MAX_LISTING_DESC_CHARS,
    );
  });

  it("drops descriptions before dropping names under a tight budget", () => {
    const skills = Array.from({ length: 8 }, (_, index) =>
      skill(`skill-${index}`, "x".repeat(200)),
    );

    const { body, omitted } = formatSkillsWithinBudget(skills, 400);

    expect(omitted).toBe(0);
    expect(body).toContain("- skill-0");
    // Names survive; descriptions were squeezed into a shared allowance.
    for (const line of body.split("\n").filter((l) => l.startsWith("- skill-"))) {
      expect(line.length).toBeLessThan(60);
    }
  });

  it("reports the tail it had to drop", () => {
    const skills = Array.from({ length: 200 }, (_, index) =>
      skill(`skill-${index}`, "x"),
    );

    const { omitted } = formatSkillsWithinBudget(skills, 500);

    expect(omitted).toBeGreaterThan(0);
  });

  it("announces once, then stays silent while the hash is unchanged", () => {
    const skills = [skill("alpha", "first")];
    const first = buildSkillListingAnnouncement(null, skills);
    expect(first).toContain("alpha");

    const marker = collectSkillListingState([
      message(first as string),
    ]);
    expect(marker).not.toBeNull();
    expect(buildSkillListingAnnouncement(marker, skills)).toBeNull();

    const changed = buildSkillListingAnnouncement(marker, [
      skill("alpha", "first"),
      skill("beta", "second"),
    ]);
    expect(changed).toContain("beta");
  });

  it("says a previously announced list is gone when no skills remain", () => {
    const marker = collectSkillListingState([
      message(buildSkillListingAnnouncement(null, [skill("alpha", "a")])!),
    ]);

    const text = buildSkillListingAnnouncement(marker, []);

    expect(text).toContain("no longer current");
  });

  it("ignores a quoted marker in a non-meta message", () => {
    const text = buildSkillListingAnnouncement(null, [skill("alpha", "a")])!;
    const quoted: Message = {
      id: "m1",
      role: "assistant",
      timestamp: "2026-01-01T00:00:00.000Z",
      blocks: [{ type: "text", content: text }],
    };

    expect(collectSkillListingState([quoted])).toBeNull();
  });
});

function message(content: string): Message {
  return {
    id: `m-${content.length}`,
    role: "user",
    timestamp: "2026-01-01T00:00:00.000Z",
    isMeta: true,
    blocks: [{ type: "text", content }],
  };
}
