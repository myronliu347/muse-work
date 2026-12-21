import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  adoptSkillDraft,
  cursorsPath,
  digestTranscript,
  exportIncrementalSkillTranscripts,
  lintSkillContent,
  listPendingTranscripts,
  loadSkillCursors,
  loadSuppressed,
  loadSuppressedEntries,
  suppressLearningContent,
  observationsPath,
  parseSkillCandidates,
  readSkillDrafts,
  resetLearningCursors,
  saveSkillCursors,
  skillRootForWorkdir,
  transcriptDirForWorkdir,
  writeSkillDrafts,
} from "../src/services/skillDream.js";
import { countLearningDrafts } from "../src/routes/memoryDream.js";
import {
  adoptRuleDraft,
  writeRuleDrafts,
} from "../src/services/ruleDream.js";
import { createMemoryDreamEngine } from "../src/services/memoryDreamEngine.js";
import { buildSkillExtractorPrompt } from "../src/prompts/skillDream.js";
import type { SessionStore } from "../src/services/sessionStore.js";
import type { SessionRunner } from "../src/services/sessionRunner/ctx.js";
import type { MemoryDreamTarget } from "../src/services/memoryDreams.js";

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function skillContent(name: string, description = "Use when testing."): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n## 触发\n测试。\n\n## 步骤\n1. 做一件事。\n`;
}

function writeTranscript(dir: string, file: string, lines: string[]): string {
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, file);
  fs.writeFileSync(
    target,
    [
      JSON.stringify({ type: "metadata", workdir: "/tmp/work", createdAt: 1 }),
      ...lines,
      "",
    ].join("\n"),
    "utf-8",
  );
  return target;
}

describe("skillDream candidates", () => {
  it("parses fenced JSON and normalizes a candidate", () => {
    const text = `说明\n\`\`\`json\n${JSON.stringify({
      candidates: [
        {
          action: "create",
          name: "progress-review",
          intent: "progress_review",
          description: "Use when the user asks for a progress review.",
          content: skillContent("progress-review"),
          evidence: [{ day: "2026-11-17", quote: "汇总上周" }],
          confidence: 0.8,
        },
      ],
    })}\n\`\`\``;
    const candidates = parseSkillCandidates(text);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.name).toBe("progress-review");
    expect(candidates[0]?.confidence).toBe(0.8);
  });

  it("rejects invalid names, bad frontmatter, oversized descriptions and secrets", () => {
    expect(lintSkillContent("Bad Name", skillContent("bad-name")).ok).toBe(false);
    expect(lintSkillContent("x", "no frontmatter").ok).toBe(false);
    expect(
      lintSkillContent("x", skillContent("x", "a".repeat(201))).ok,
    ).toBe(false);
    expect(
      lintSkillContent("x", `${skillContent("x")}sk-${"a".repeat(30)}`).ok,
    ).toBe(false);
  });

  it("does not draft a single-occurrence skill unless the user asked for it", () => {
    const draftDir = tempDir("muse-skill-gate-");
    const base = {
      action: "create" as const,
      name: "progress-review",
      description: "Use when the user asks for a progress review.",
      content: skillContent("progress-review"),
      evidence: [{ day: "2026-11-24" }],
      confidence: 0.7,
    };
    const drafts = writeSkillDrafts({
      draftDir,
      candidates: [{ ...base, occurrenceDays: 1 }],
      runId: "run-1",
      day: "2026-11-24",
    });
    expect(drafts).toHaveLength(0);
    expect(
      writeSkillDrafts({
        draftDir,
        candidates: [{ ...base, occurrenceDays: 1, explicit: true }],
        runId: "run-1",
        day: "2026-11-24",
      }),
    ).toHaveLength(1);
  });

  it("suppresses a rejected skill so it is not drafted again", () => {
    const draftDir = tempDir("muse-skill-suppressed-");
    const file = path.join(tempDir("muse-skill-suppressed-store-"), "suppressed.json");
    const candidate = {
      action: "create" as const,
      name: "progress-review",
      description: "Use when the user asks for a progress review.",
      content: skillContent("progress-review"),
      evidence: [{ day: "2026-11-24" }],
      confidence: 0.7,
      occurrenceDays: 2,
    };
    suppressLearningContent({
      file,
      kind: "skill",
      name: candidate.name,
      content: candidate.content,
    });
    expect(loadSuppressed(file).size).toBe(1);
    const ignored = loadSuppressedEntries(file);
    expect(ignored).toHaveLength(1);
    expect(ignored[0]).toMatchObject({
      kind: "skill",
      name: "progress-review",
      description: "Use when testing.",
    });
    expect(
      writeSkillDrafts({
        draftDir,
        candidates: [candidate],
        suppressed: loadSuppressed(file),
        runId: "run-1",
        day: "2026-11-24",
      }),
    ).toHaveLength(0);
    expect(
      writeSkillDrafts({
        draftDir,
        candidates: [
          {
            ...candidate,
            content: skillContent("progress-review", "A rephrased description."),
          },
        ],
        suppressedNames: new Set(["progress-review"]),
        runId: "run-1",
        day: "2026-11-24",
      }),
    ).toHaveLength(0);
  });

  it("tells the extractor which skills and rules were ignored", () => {
    const prompt = buildSkillExtractorPrompt({
      transcriptPaths: ["/tmp/transcript.jsonl"],
      existingSkills: [],
      existingRules: [],
      agentsMd: "",
      memoryIndex: "",
      memoryDir: "/tmp/assistant-chat/memory",
      observations: "",
      workdir: "/tmp/assistant-chat",
      skillRoot: "/tmp/assistant-chat/.muse-work/skills",
      maxCandidates: 5,
      ignored: [
        {
          kind: "skill",
          name: "progress-review",
          description: "旧的不想要的汇总技能。",
        },
      ],
    });
    expect(prompt).toContain("用户已忽略");
    expect(prompt).toContain("progress-review");
    expect(prompt).toContain("不要再次输出");
    expect(prompt).toContain("记忆目录：/tmp/assistant-chat/memory");
    expect(prompt).toContain("用 Read 打开");
  });

  it("asks for trigger-first descriptions and short executable skills", () => {
    const prompt = buildSkillExtractorPrompt({
      transcriptPaths: ["/tmp/transcript.jsonl"],
      existingSkills: [],
      existingRules: [],
      agentsMd: "",
      memoryIndex: "",
      memoryDir: "/tmp/assistant-chat/memory",
      observations: "",
      workdir: "/tmp/assistant-chat",
      skillRoot: "/tmp/assistant-chat/.muse-work/skills",
      maxCandidates: 5,
      ignored: [],
    });
    expect(prompt).toContain("description 是触发条件");
    expect(prompt).toContain("当……时使用");
    expect(prompt).toContain("快速开始");
    expect(prompt).toContain("关键词");
    expect(prompt).toContain("不要把 SKILL.md 写成手册");
  });

  it("only asks for skills that fix a long, repeatedly-guided flow", () => {
    const prompt = buildSkillExtractorPrompt({
      transcriptPaths: ["/tmp/transcript.jsonl"],
      existingSkills: [],
      existingRules: [],
      agentsMd: "",
      memoryIndex: "",
      memoryDir: "/tmp/assistant-chat/memory",
      observations: "",
      workdir: "/tmp/assistant-chat",
      skillRoot: "/tmp/assistant-chat/.muse-work/skills",
      maxCandidates: 5,
      ignored: [],
    });
    expect(prompt).toContain("能提升什么");
    expect(prompt).toContain("长流程");
    expect(prompt).toContain("多次调度");
    expect(prompt).toContain("不要提炼成技能");
    expect(prompt).toContain("improves");
    // The coordinator example used to teach generic progress reports; the
    // example must now be a dispatch-heavy business flow.
    expect(prompt).not.toContain("progress-review");
  });

  it("explains what makes a rule and how to write it", () => {
    const prompt = buildSkillExtractorPrompt({
      transcriptPaths: ["/tmp/transcript.jsonl"],
      existingSkills: [],
      existingRules: [],
      agentsMd: "",
      memoryIndex: "",
      memoryDir: "/tmp/assistant-chat/memory",
      observations: "",
      workdir: "/tmp/assistant-chat",
      skillRoot: "/tmp/assistant-chat/.muse-work/skills",
      maxCandidates: 5,
      ignored: [],
    });
    expect(prompt).toContain("规则是每一轮都生效的行为指令");
    expect(prompt).toContain("祈使句");
    expect(prompt).toContain("提炼成一条 always-on 规则");
    expect(prompt).toContain("不要提成规则");
    expect(prompt).toContain("长期记忆里的 feedback 文件");
  });

  it("asks for generalizable skills and rejects one-off incident flows", () => {
    const prompt = buildSkillExtractorPrompt({
      transcriptPaths: ["/tmp/transcript.jsonl"],
      existingSkills: [],
      existingRules: [],
      agentsMd: "",
      memoryIndex: "",
      memoryDir: "/tmp/assistant-chat/memory",
      observations: "",
      workdir: "/tmp/assistant-chat",
      skillRoot: "/tmp/assistant-chat/.muse-work/skills",
      maxCandidates: 5,
      ignored: [],
    });
    expect(prompt).toContain("先做通用性审查");
    expect(prompt).toContain("通用性检查");
    expect(prompt).toContain("只发生一次的完整长流程不要出候选");
    expect(prompt).toContain("只出现过 1 天、只对应一个任务的长流程不要提");
    expect(prompt).toContain("先从长期记忆归纳规则");
  });

  it("defines the assistant as a coordinator that does not execute tasks itself", () => {
    const prompt = buildSkillExtractorPrompt({
      transcriptPaths: ["/tmp/transcript.jsonl"],
      existingSkills: [],
      existingRules: [],
      agentsMd: "",
      memoryIndex: "",
      memoryDir: "/tmp/assistant-chat/memory",
      observations: "",
      workdir: "/tmp/assistant-chat",
      skillRoot: "/tmp/assistant-chat/.muse-work/skills",
      maxCandidates: 5,
      ignored: [],
    });
    expect(prompt).toContain("助手不自己执行任务");
    expect(prompt).not.toContain("助手不亲自改代码");
    expect(prompt).toContain("围绕 Issue 事项做多轮闭环");
    expect(prompt).not.toContain("再派人修");
    expect(prompt).toContain("occurrenceDays（不同日期数）≥ 2");
    expect(prompt).toContain("所有候选的 JSON 总长度 ≤18000 字符");
  });

  it("forces create to update when the live skill exists, and downgrades a missing update", () => {
    const draftDir = tempDir("muse-skill-action-");
    const existing = [
      {
        name: "progress-review",
        description: "old",
        content: skillContent("progress-review"),
      },
    ];
    const base = {
      action: "create" as const,
      name: "progress-review",
      description: "new",
      content: skillContent("progress-review", "new"),
      evidence: [],
      confidence: 0.8,
      occurrenceDays: 2,
    };
    const updated = writeSkillDrafts({
      draftDir,
      candidates: [base],
      existingSkills: existing,
      runId: "r1",
      day: "2026-11-24",
    });
    expect(updated[0]?.action).toBe("update");

    const missing = writeSkillDrafts({
      draftDir: tempDir("muse-skill-action2-"),
      candidates: [
        {
          ...base,
          action: "update",
          name: "new-skill",
          content: skillContent("new-skill"),
        },
      ],
      existingSkills: existing,
      runId: "r2",
      day: "2026-11-24",
    });
    expect(missing[0]?.action).toBe("create");
  });

  it("writes drafts and reads them back", () => {
    const draftDir = tempDir("muse-skill-draft-");
    const drafts = writeSkillDrafts({
      draftDir,
      candidates: [
        {
          action: "create",
          name: "progress-review",
          intent: "progress_review",
          description: "Use when the user asks for a progress review.",
          improves: "先核会话状态再汇报，不再把执行会话的完成回执当成已验证。",
          content: skillContent("progress-review"),
          evidence: [{ day: "2026-11-17" }],
          confidence: 0.7,
          occurrenceDays: 2,
        },
      ],
      runId: "run-1",
      day: "2026-11-24",
    });
    expect(drafts).toHaveLength(1);
    const read = readSkillDrafts(draftDir);
    expect(read).toHaveLength(1);
    expect(read[0]?.name).toBe("progress-review");
    expect(read[0]?.improves).toBe(
      "先核会话状态再汇报，不再把执行会话的完成回执当成已验证。",
    );
    expect(read[0]?.lint.ok).toBe(true);
  });
});

describe("skillDream digests", () => {
  it("drops reasoning and usage but keeps dialogue and tool results", () => {
    const raw = [
      JSON.stringify({ type: "metadata", workdir: "/tmp/work", createdAt: 1 }),
      JSON.stringify({
        timestamp: "2026-11-26T01:00:00Z",
        role: "user",
        blocks: [{ type: "text", content: "看看日志" }],
        usage: { prompt_tokens: 10 },
      }),
      JSON.stringify({
        timestamp: "2026-11-26T01:01:00Z",
        role: "assistant",
        blocks: [
          { type: "reasoning", content: "THINKING-NOISE" },
          { type: "text", content: "好，我查一下" },
          { type: "tool", name: "Bash", parameters: "grep x", result: "LOG-LINE" },
          { type: "compact", content: "COMPACT-SUMMARY" },
        ],
      }),
    ].join("\n");
    const digest = digestTranscript(raw);
    expect(digest).toContain("看看日志");
    expect(digest).toContain("好，我查一下");
    expect(digest).toContain("LOG-LINE");
    expect(digest).toContain("COMPACT-SUMMARY");
    expect(digest).not.toContain("THINKING-NOISE");
    expect(digest).not.toContain("prompt_tokens");
  });

  it("re-opens a large transcript that an older run only tail-read", () => {
    const home = tempDir("muse-legacy-home-");
    const workdir = tempDir("muse-legacy-work-");
    const dir = transcriptDirForWorkdir(home, workdir);
    const lines: string[] = [];
    for (let i = 0; i < 40; i += 1) {
      lines.push(
        JSON.stringify({
          timestamp: `2026-11-20T01:${String(i % 60).padStart(2, "0")}:00Z`,
          role: "user",
          blocks: [{ type: "text", content: `EARLY-${i} ` + "x".repeat(120) }],
        }),
      );
    }
    const file = writeTranscript(dir, "legacy.jsonl", lines);
    const stat = fs.statSync(file);
    // What the old code wrote: tail read done, no digest offset.
    const legacy = {
      version: 1 as const,
      transcripts: {
        [file]: { inode: stat.ino, offset: stat.size, size: stat.size, mtimeMs: stat.mtimeMs },
      },
    };
    const maxBytes = 2048;
    expect(
      listPendingTranscripts({
        home,
        workdir,
        cursors: legacy,
        legacyBytes: maxBytes,
      }),
    ).toHaveLength(1);
    const exported = exportIncrementalSkillTranscripts({
      home,
      workdir,
      since: 0,
      outDir: tempDir("muse-legacy-out-"),
      cursors: legacy,
      maxBytes,
      legacyBytes: maxBytes,
    });
    expect(exported.files).toHaveLength(1);
    // Digest starts at the beginning, not at the tail the old run has seen.
    expect(fs.readFileSync(exported.files[0]!.path, "utf-8")).toContain("EARLY-0 ");
  });

  it("reopens a digest written by an older rendering", () => {
    const home = tempDir("muse-stale-home-");
    const workdir = tempDir("muse-stale-work-");
    const dir = transcriptDirForWorkdir(home, workdir);
    const file = writeTranscript(dir, "stale.jsonl", [
      JSON.stringify({ role: "user", content: "hello" }),
    ]);
    const stat = fs.statSync(file);
    const cursors = {
      version: 1 as const,
      transcripts: {
        [file]: {
          inode: stat.ino,
          // Mid-digest when the rendering changed: offset stays 0.
          offset: 0,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          digestOffset: 100,
          // No digestVersion: written before the plain-text rendering.
        },
      },
    };
    expect(
      listPendingTranscripts({ home, workdir, cursors, legacyBytes: 1_000_000 }),
    ).toHaveLength(1);
    // A file already marked done stays done after the rendering change.
    const done = {
      version: 1 as const,
      transcripts: {
        [file]: {
          inode: stat.ino,
          offset: stat.size,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          digestOffset: 100,
        },
      },
    };
    expect(
      listPendingTranscripts({ home, workdir, cursors: done, legacyBytes: 1_000_000 }),
    ).toHaveLength(0);
  });

  it("only reads the transcripts an allowlist names", () => {
    const home = tempDir("muse-include-home-");
    const workdir = tempDir("muse-include-work-");
    const dir = transcriptDirForWorkdir(home, workdir);
    writeTranscript(dir, "assistant.jsonl", [
      JSON.stringify({ role: "user", content: "hello" }),
    ]);
    writeTranscript(dir, "manual.jsonl", [
      JSON.stringify({ role: "user", content: "other chat" }),
    ]);
    const cursors = { version: 1 as const, transcripts: {} };
    const include = new Set(["assistant.jsonl"]);
    expect(listPendingTranscripts({ home, workdir, cursors })).toHaveLength(2);
    expect(
      listPendingTranscripts({ home, workdir, cursors, include }),
    ).toHaveLength(1);

    const exported = exportIncrementalSkillTranscripts({
      home,
      workdir,
      since: 0,
      outDir: tempDir("muse-include-out-"),
      cursors,
      include,
    });
    expect(exported.files.map((file) => path.basename(file.source))).toEqual([
      "assistant.jsonl",
    ]);
    // The skipped file gets no cursor either; it is simply not part of learning.
    expect(Object.keys(exported.cursors.transcripts)).toHaveLength(1);
  });

  it("reads an oversized transcript in chunks without losing any text", () => {
    const home = tempDir("muse-digest-home-");
    const workdir = tempDir("muse-digest-work-");
    const dir = transcriptDirForWorkdir(home, workdir);
    const lines: string[] = [];
    for (let i = 0; i < 120; i += 1) {
      lines.push(
        JSON.stringify({
          timestamp: `2026-11-26T01:${String(i % 60).padStart(2, "0")}:00Z`,
          role: i % 2 === 0 ? "user" : "assistant",
          blocks: [
            { type: "reasoning", content: `REASONING-${i}-`.repeat(60) },
            { type: "text", content: `MESSAGE-${i} something happened` },
          ],
        }),
      );
    }
    const file = writeTranscript(dir, "big.jsonl", lines);
    const out = tempDir("muse-digest-out-");
    let cursors = loadSkillCursors(path.join(home, "cursors.json"));
    const seen: string[] = [];
    for (let round = 0; round < 40; round += 1) {
      const exported = exportIncrementalSkillTranscripts({
        home,
        workdir,
        since: 0,
        outDir: out,
        cursors,
        maxBytes: 2048,
      });
      if (exported.files.length === 0) break;
      for (const item of exported.files) {
        seen.push(fs.readFileSync(item.path, "utf-8"));
      }
      cursors = exported.cursors;
    }
    const joined = seen.join("\n");
    // Every chunk after the first starts on a message header, never mid-message.
    seen.slice(1).forEach((slice) => {
      expect(slice.startsWith("## ")).toBe(true);
    });
    for (let i = 0; i < 120; i += 1) {
      expect(joined).toContain(`MESSAGE-${i} `);
    }
    expect(joined).not.toContain("REASONING-");
    const total = fs.statSync(file).size;
    const entry = cursors.transcripts[file];
    expect(entry?.offset).toBe(total);
    expect(entry?.digestOffset).toBeGreaterThan(0);
  });
});

describe("skillDream incremental transcripts", () => {
  it("exports only new or changed transcript bytes", () => {
    const home = tempDir("muse-skill-home-");
    const workdir = tempDir("muse-skill-work-");
    const dir = transcriptDirForWorkdir(home, workdir);
    const file = writeTranscript(dir, "assistant.jsonl", [
      JSON.stringify({ role: "user", content: "one", timestamp: "2026-11-23T01:00:00Z" }),
      JSON.stringify({ role: "assistant", content: "two", timestamp: "2026-11-23T01:01:00Z" }),
    ]);
    const out = tempDir("muse-skill-out-");
    const cursors = loadSkillCursors(path.join(home, "cursors.json"));

    const first = exportIncrementalSkillTranscripts({
      home,
      workdir,
      since: 0,
      outDir: out,
      cursors,
    });
    expect(first.files).toHaveLength(1);
    expect(fs.readFileSync(first.files[0]!.path, "utf-8")).toContain("one");

    const second = exportIncrementalSkillTranscripts({
      home,
      workdir,
      since: 0,
      outDir: out,
      cursors: first.cursors,
    });
    expect(second.files).toHaveLength(0);

    fs.appendFileSync(
      file,
      `${JSON.stringify({ role: "user", content: "three", timestamp: "2026-11-24T01:00:00Z" })}\n`,
      "utf-8",
    );
    const third = exportIncrementalSkillTranscripts({
      home,
      workdir,
      since: 0,
      outDir: out,
      cursors: first.cursors,
    });
    expect(third.files).toHaveLength(1);
    const appended = fs.readFileSync(third.files[0]!.path, "utf-8");
    expect(appended).toContain("three");
    expect(appended).not.toContain("one");
  });

  it("processes the oldest unprocessed transcripts instead of the newest batch", () => {
    const home = tempDir("muse-skill-home-");
    const workdir = tempDir("muse-skill-work-");
    const dir = transcriptDirForWorkdir(home, workdir);
    for (let i = 0; i < 8; i += 1) {
      const file = writeTranscript(dir, `t${i}.jsonl`, [
        JSON.stringify({
          role: "user",
          content: `msg-${i}`,
          timestamp: `2026-11-2${i}T01:00:00Z`,
        }),
      ]);
      const at = new Date(2026, 10, 20, 0, i, 0);
      fs.utimesSync(file, at, at);
    }
    const out = tempDir("muse-skill-out-");
    const cursors = { version: 1 as const, transcripts: {} };

    const first = exportIncrementalSkillTranscripts({
      home,
      workdir,
      since: 0,
      outDir: out,
      cursors,
    });
    expect(first.files).toHaveLength(6);
    const firstText = first.files
      .map((file) => fs.readFileSync(file.path, "utf-8"))
      .join("\n");
    for (let i = 0; i < 6; i += 1) expect(firstText).toContain(`msg-${i}`);
    expect(firstText).not.toContain("msg-7");

    const second = exportIncrementalSkillTranscripts({
      home,
      workdir,
      since: 0,
      outDir: out,
      cursors: first.cursors,
    });
    expect(second.files).toHaveLength(2);
    const secondText = second.files
      .map((file) => fs.readFileSync(file.path, "utf-8"))
      .join("\n");
    expect(secondText).toContain("msg-6");
    expect(secondText).toContain("msg-7");
  });

  it("backs up and removes the cursor on reset", () => {
    const home = tempDir("muse-skill-reset-");
    const file = cursorsPath(home);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, transcripts: {} }), "utf-8");
    const result = resetLearningCursors({ home });
    expect(result.removed).toBe(true);
    expect(fs.existsSync(file)).toBe(false);
    expect(result.backupPath && fs.existsSync(result.backupPath)).toBe(true);
  });

  it("re-reads a rewritten transcript", () => {
    const home = tempDir("muse-skill-home-");
    const workdir = tempDir("muse-skill-work-");
    const dir = transcriptDirForWorkdir(home, workdir);
    const file = writeTranscript(dir, "assistant.jsonl", [
      JSON.stringify({ role: "user", content: "old", timestamp: "2026-11-23T01:00:00Z" }),
    ]);
    const out = tempDir("muse-skill-out-");
    const first = exportIncrementalSkillTranscripts({
      home,
      workdir,
      since: 0,
      outDir: out,
      cursors: { version: 1, transcripts: {} },
    });
    expect(first.files).toHaveLength(1);
    fs.writeFileSync(
      file,
      `${JSON.stringify({ type: "metadata", workdir: "/tmp/work" })}\n${JSON.stringify({ role: "user", content: "new", timestamp: "2026-11-24T01:00:00Z" })}\n`,
      "utf-8",
    );
    const second = exportIncrementalSkillTranscripts({
      home,
      workdir,
      since: 0,
      outDir: out,
      cursors: first.cursors,
    });
    expect(second.files).toHaveLength(1);
    expect(fs.readFileSync(second.files[0]!.path, "utf-8")).toContain("new");
  });
});

describe("skillDream adopt", () => {
  it("copies a draft into the assistant workdir and backs up an existing skill", () => {
    const draftDir = tempDir("muse-skill-draft-");
    const workdir = tempDir("muse-skill-work-");
    const backupRoot = tempDir("muse-skill-backup-");
    expect(
      writeSkillDrafts({
        draftDir,
        candidates: [
          {
            action: "create",
            name: "progress-review",
            description: "Use when the user asks for a progress review.",
            content: skillContent("progress-review"),
            evidence: [],
            confidence: 0.8,
            occurrenceDays: 2,
          },
        ],
        runId: "run-1",
        day: "2026-11-24",
      }),
    ).toHaveLength(1);

    const first = adoptSkillDraft({
      draftDir,
      name: "progress-review",
      workdir,
      backupRoot,
    });
    expect(first.ok).toBe(true);
    const live = path.join(skillRootForWorkdir(workdir), "progress-review", "SKILL.md");
    expect(fs.readFileSync(live, "utf-8")).toContain("测试");
    expect(
      fs.existsSync(path.join(skillRootForWorkdir(workdir), "progress-review", "meta.json")),
    ).toBe(false);

    fs.writeFileSync(
      path.join(draftDir, "skills", "progress-review", "SKILL.md"),
      skillContent("progress-review", "Updated."),
      "utf-8",
    );
    const second = adoptSkillDraft({
      draftDir,
      name: "progress-review",
      workdir,
      backupRoot,
    });
    expect(second.ok).toBe(true);
    expect(second.backupPath).toBeTruthy();
    expect(
      fs.readFileSync(path.join(second.backupPath!, "SKILL.md"), "utf-8"),
    ).toContain("测试");
    expect(fs.readFileSync(live, "utf-8")).toContain("Updated.");
  });
});

describe("memoryDreamEngine skill pass", () => {
  it("writes an assistant-only draft from the extractor JSON", async () => {
    const home = tempDir("muse-skill-dream-home-");
    const workdir = tempDir("muse-skill-dream-work-");
    const memoryDir = tempDir("muse-skill-dream-memory-");
    fs.writeFileSync(
      path.join(memoryDir, "MEMORY.md"),
      "# Memory\n\n- [a](a.md) — a\n",
      "utf-8",
    );
    fs.writeFileSync(
      path.join(memoryDir, "a.md"),
      "---\nname: a\ndescription: a\ntype: feedback\n---\n\n- rule\n",
      "utf-8",
    );
    const transcriptDir = transcriptDirForWorkdir(home, workdir);
    writeTranscript(transcriptDir, "assistant.jsonl", [
      JSON.stringify({
        role: "user",
        content: "汇总上周进展",
        timestamp: "2026-11-20T01:00:00Z",
      }),
    ]);

    const created: Array<{ id: string; title?: string }> = [];
    let engine: ReturnType<typeof createMemoryDreamEngine>;
    const sessions = {
      create(input: { title?: string }) {
        const session = { id: `s-${created.length + 1}`, ...input };
        created.push(session);
        return session;
      },
      list() {
        return [{ id: "assistant", origin: "assistant", workdir }];
      },
    } as unknown as SessionStore;
    const skillJson = JSON.stringify({
      rules: [
        {
          name: "report-timing",
          description: "只在需要拍板时主动发消息。",
          text: "只有失败、卡住或需要用户拍板时才主动发消息。",
          evidence: [{ day: "2026-11-24" }],
          occurrenceDays: 2,
          confidence: 0.8,
        },
      ],
      candidates: [
        {
          action: "create",
          name: "progress-review",
          intent: "progress_review",
          description: "Use when the user asks for a progress review.",
          content: skillContent("progress-review"),
          evidence: [{ day: "2026-11-24" }],
          confidence: 0.8,
          occurrenceDays: 2,
        },
      ],
    });
    const runner = {
      async sendMessage(sessionId: string) {
        queueMicrotask(() => engine.handleTurnSettled(sessionId, { ok: true }));
        return { accepted: true as const };
      },
      async abortMessage() {
        return { ok: true as const };
      },
      async getMessages(sessionId: string) {
        const session = created.find((item) => item.id === sessionId);
        const text = session?.title?.includes("技能") ? skillJson : "summary";
        return [{ role: "assistant", blocks: [{ type: "text", content: text }] }];
      },
      async disposeSession() {},
    } as unknown as SessionRunner;

    engine = createMemoryDreamEngine({
      home,
      sessions,
      runner,
      draftRoot: path.join(home, "dreams"),
      memoryDirFor: () => memoryDir,
      skillPass: true,
    });
    const target: MemoryDreamTarget = {
      id: "assistant",
      kind: "assistant",
      workdir,
      label: "助手记忆",
      enabled: true,
      mode: "auto",
      cadence: "daily",
      withIssueProgress: true,
      consecutiveFailures: 0,
      createdAt: 0,
      updatedAt: 0,
    };

    const result = await engine.run({ target, runId: "run-1", since: 0 });
    expect(result.ok, result.error).toBe(true);
    expect(result.skills).toHaveLength(1);
    expect(result.rules).toHaveLength(1);
    expect(
      fs.existsSync(path.join(result.draftDir, "rules", "report-timing.md")),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(result.draftDir, "skills", "progress-review", "SKILL.md"),
      ),
    ).toBe(true);
    expect(fs.readFileSync(observationsPath(home), "utf-8")).toContain(
      "progress-review",
    );

    // The same run window is everything before 2026-11-21; asking for a
    // newer window must yield no transcripts for either memory or skills.
    const second = await engine.run({
      target,
      runId: "run-2",
      since: Date.parse("2026-11-21T00:00:00Z"),
    });
    expect(second.ok).toBe(true);
    expect(second.skills ?? []).toHaveLength(0);
    expect(created.filter((item) => item.title?.includes("技能"))).toHaveLength(1);
  });
});

describe("learning draft counts", () => {
  it("stops counting a draft once it has been adopted", () => {
    const draftDir = tempDir("muse-learning-draft-");
    const workdir = tempDir("muse-learning-work-");
    const backupRoot = tempDir("muse-learning-backup-");
    writeSkillDrafts({
      draftDir,
      candidates: [
        {
          action: "create",
          name: "progress-review",
          description: "Use when the user asks for a progress review.",
          content: skillContent("progress-review"),
          evidence: [],
          confidence: 0.8,
          occurrenceDays: 2,
        },
      ],
      runId: "run-1",
      day: "2026-11-24",
    });
    writeRuleDrafts({
      draftDir,
      candidates: [
        {
          name: "report-timing",
          description: "只在需要拍板时主动发消息。",
          text: "只有失败、卡住或需要用户拍板时才主动发消息。",
          evidence: [{ day: "2026-11-20" }],
          confidence: 0.8,
          occurrenceDays: 2,
        },
      ],
      runId: "run-1",
      day: "2026-11-24",
    });

    expect(countLearningDrafts(draftDir, workdir)).toEqual({
      rules: 1,
      skills: 1,
    });

    expect(
      adoptSkillDraft({
        draftDir,
        name: "progress-review",
        workdir,
        backupRoot,
      }).ok,
    ).toBe(true);
    expect(countLearningDrafts(draftDir, workdir)).toEqual({
      rules: 1,
      skills: 0,
    });

    expect(
      adoptRuleDraft({
        draftDir,
        name: "report-timing",
        workdir,
        backupRoot,
      }).ok,
    ).toBe(true);
    expect(countLearningDrafts(draftDir, workdir)).toEqual({
      rules: 0,
      skills: 0,
    });
  });
});
