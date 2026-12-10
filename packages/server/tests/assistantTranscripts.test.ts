import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSessionStore } from "../src/services/sessionStore.js";
import {
  assistantTranscriptNames,
  backfillAssistantTranscripts,
} from "../src/services/assistantTranscripts.js";
import { transcriptDirForWorkdir } from "../src/services/skillDream.js";

function tempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "muse-assistant-tx-"));
}

function writeTranscript(dir: string, name: string, firstUser: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, name),
    [
      JSON.stringify({ type: "metadata", workdir: "/assistant-chat", createdAt: 1 }),
      JSON.stringify({
        role: "user",
        blocks: [{ type: "text", content: firstUser }],
      }),
      "",
    ].join("\n"),
    "utf-8",
  );
}

describe("assistant transcript scope", () => {
  it("collects live, historical and session ids for the assistant only", () => {
    const sessions = [
      {
        id: "assistant",
        origin: "assistant" as const,
        workdir: "/a",
        museSessionId: "live",
        museSessionIds: ["old"],
      },
      {
        id: "manual",
        origin: "user" as const,
        workdir: "/a",
        museSessionId: "manual",
      },
      {
        id: "run",
        origin: "automation" as const,
        workdir: "/a",
        museSessionId: "auto",
      },
    ];
    expect(assistantTranscriptNames(sessions)).toEqual(
      new Set(["assistant.jsonl", "live.jsonl", "old.jsonl"]),
    );
  });

  it("adopts rotated segments once and leaves other transcripts alone", () => {
    const home = tempHome();
    const workdir = "/assistant-chat";
    const store = createSessionStore({ home });
    const session = store.create({ workdir, model: "m", origin: "assistant" });
    store.setMuseSessionId(session.id, "live");

    const dir = transcriptDirForWorkdir(home, workdir);
    writeTranscript(dir, "live.jsonl", "hello");
    writeTranscript(dir, "seg1.jsonl", "<system-inject>【收工交接】旧的一天");
    writeTranscript(dir, "manual.jsonl", "拉沙箱");

    backfillAssistantTranscripts({ home, store });
    expect(store.get(session.id)?.museSessionIds).toEqual(["seg1"]);

    // Idempotent: a second start does not append the same segment again.
    backfillAssistantTranscripts({ home, store });
    expect(store.get(session.id)?.museSessionIds).toEqual(["seg1"]);
  });
});
