import fs from "node:fs";
import path from "node:path";
import { pathEncoder, resolveAutoMemoryDirectory } from "@muse-work/agent";
import { DEFAULT_ACTIVE_MODEL_ID, getMuseHomeDir } from "@muse-work/provider";
import type { SessionRunner } from "./sessionRunner/ctx.js";
import type { SessionStore } from "./sessionStore.js";
import {
  dreamDraftDir,
  type MemoryDreamTarget,
} from "./memoryDreams.js";
import {
  hasCriticalMemoryLint,
  lintMemoryDir,
  memoryDirStats,
  MEMORY_INDEX_NAME,
  type MemoryLintResult,
} from "./memoryDreamLint.js";
import { rebuildFlatIndex } from "./memoryDreamIndex.js";
import { lastAssistantText } from "./issue/events.js";
import {
  buildAnalyzerSystemPrompt,
  buildAnalyzerTask,
  buildOrganizerSystemPrompt,
  buildOrganizerTask,
  buildRepairSystemPrompt,
  buildRepairTask,
} from "../prompts/memoryDream.js";
import {
  buildSkillExtractorPrompt,
  buildSkillExtractorTask,
  summarizeSkillDrafts,
} from "../prompts/skillDream.js";
import {
  appendRuleObservations,
  parseRuleCandidates,
  readAssistantRules,
  summarizeRuleDrafts,
  writeRuleDrafts,
  type RuleDraft,
} from "./ruleDream.js";
import {
  appendSkillObservations,
  countPendingTranscripts,
  cursorsPath,
  exportIncrementalSkillTranscripts,
  loadSkillCursors,
  loadSuppressed,
  loadSuppressedEntries,
  suppressedPath,
  observationsPath,
  parseSkillCandidates,
  readAssistantSkills,
  readOptionalText,
  readRecentObservations,
  saveSkillCursors,
  skillRootForWorkdir,
  writeSkillDrafts,
  TRANSCRIPT_CHUNK_BYTES,
  type SkillCursors,
  type SkillDraft,
} from "./skillDream.js";
import { assistantTranscriptNames } from "./assistantTranscripts.js";

/**
 * The dream engine: one analyzer per transcript (serial), then one organizer.
 *
 * It only ever writes a draft store under `<draftRoot>/<target>/<runId>/`.
 * Adoption is a separate, deterministic step (`memoryDreamApplier`) so an
 * unattended run can never rewrite live memory by itself.
 */

const DEFAULT_TURN_TIMEOUT_MS = 20 * 60 * 1000;
const MAX_TRANSCRIPT_BYTES = TRANSCRIPT_CHUNK_BYTES;
/**
 * Analyzers per batch. This is a per-LLM-call cost cap, not a coverage cap: one
 * triggered run keeps taking batches until the cursor backlog is empty, so
 * nothing is skipped and nobody has to press "continue".
 */
const MAX_TRANSCRIPTS_PER_RUN = 8;
const MAX_SESSIONS_PER_RUN = 12;
/**
 * Ceiling for one drain. Only pathological model latency should reach it; the
 * normal path drains whatever backlog exists in one run.
 */
const MAX_DRAIN_MS = 6 * 60 * 60 * 1000;
/** A transcript whose analyzer keeps failing is retried this many times. */
const MAX_ANALYZER_ATTEMPTS = 3;
/** Snapshot of the shared transcript cursors, restored when a draft is discarded. */
const CURSOR_SNAPSHOT = "transcript-cursors.before.json";
/** One initial pass plus this many repair passes, bounded by wall clock too. */
const MAX_REPAIR_PASSES = 2;
const MAX_RUN_DURATION_MS = 45 * 60 * 1000;
/** The child has no delete tool; it asks the engine to remove files in this manifest. */
const DELETIONS_FILE = "memory-deletions.json";

const MEMORY_TOOLS = ["Read", "Write", "Edit", "Glob", "Grep"];
const DENIED_TOOLS = ["Bash", "Workflow", "AskUserQuestion", "WebFetch", "WebSearch"];

export interface DreamProgress {
  phase: "copy" | "export" | "analyze" | "organize" | "repair" | "skills" | "lint" | "done";
  /** 1-based index for the analyze phase. */
  index?: number;
  total?: number;
  /** Whole backlog at the start of this run, so 4/6 is not mistaken for 4/6 total. */
  pending?: number;
  detail?: string;
  startedAt: number;
  updatedAt: number;
}

export interface DreamRunResult {
  ok: boolean;
  draftDir: string;
  transcripts: number;
  /** Transcripts still waiting behind their cursors after this run. */
  pending?: number;
  summaries: string[];
  /** True when the AI did not finish the index and code had to rebuild it. */
  fallbackIndex?: boolean;
  /** Files moved to archive pages by the mechanical fallback rebuild. */
  fallbackArchived?: number;
  stats?: ReturnType<typeof memoryDirStats>;
  lint?: MemoryLintResult;
  /** Assistant-only SOP drafts. Never written live by the engine. */
  skills?: ReturnType<typeof summarizeSkillDrafts>;
  /** Assistant-only always-on rule drafts. Never written live by the engine. */
  rules?: ReturnType<typeof summarizeRuleDrafts>;
  /** Best-effort skill pass failure; the memory draft can still be usable. */
  skillError?: string;
  error?: string;
}

export interface DreamEngine {
  run(input: {
    target: MemoryDreamTarget;
    runId: string;
    /** Only transcripts/memory since this timestamp take part. */
    since: number;
  }): Promise<DreamRunResult>;
  /** Wire into the runner's single turn-settled callback. */
  handleTurnSettled(sessionId: string, result: { ok: boolean; error?: string }): void;
  /** Stop the current run after the batch in flight; aborts its live session. */
  cancel?(): void;
}

interface PendingTurn {
  resolve: (result: { ok: boolean; error?: string }) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Apply the organizer's explicit deletion manifest inside the draft memory
 * directory. Dream sessions only have Read/Write/Edit/Glob/Grep, so without
 * this bridge the prompts asking them to delete merged files can never be
 * followed.
 */
export function applyMemoryDeletions(
  draftDir: string,
  memoryDir: string,
): { deleted: string[]; error?: string } {
  const manifest = path.join(draftDir, DELETIONS_FILE);
  if (!fs.existsSync(manifest)) return { deleted: [] };
  const clear = () => fs.rmSync(manifest, { force: true });
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(manifest, "utf-8"));
  } catch {
    clear();
    return { deleted: [], error: "deletion manifest is not valid JSON" };
  }
  const items = Array.isArray(parsed)
    ? parsed
    : parsed &&
        typeof parsed === "object" &&
        Array.isArray((parsed as { files?: unknown }).files)
      ? (parsed as { files: unknown[] }).files
      : undefined;
  if (!items) {
    clear();
    return { deleted: [], error: "deletion manifest must be a JSON string array" };
  }
  const root = path.resolve(memoryDir);
  const deleted: string[] = [];
  for (const item of items) {
    if (typeof item !== "string") continue;
    const name = item.trim();
    if (!name || path.isAbsolute(name)) continue;
    const resolved = path.resolve(root, name);
    if (resolved === root || !resolved.startsWith(`${root}${path.sep}`)) continue;
    const relative = path.relative(root, resolved);
    if (
      !relative.endsWith(".md") ||
      relative === MEMORY_INDEX_NAME ||
      relative.startsWith("index_")
    ) {
      continue;
    }
    try {
      if (!fs.statSync(resolved).isFile()) continue;
      fs.rmSync(resolved, { force: true });
      deleted.push(relative);
    } catch {
      // A missing or weird entry is ignored; lint reports whatever remains.
    }
  }
  clear();
  return { deleted };
}

export function createMemoryDreamEngine(options: {
  home: string;
  sessions: SessionStore;
  runner: SessionRunner;
  draftRoot: string;
  model?: string;
  /** Override for tests / custom homes; defaults to the agent memory resolver. */
  memoryDirFor?: (workdir: string) => string;
  /** Assistant-target skill extraction. Off by default so older callers are unchanged. */
  skillPass?: boolean;
}): DreamEngine {
  const { home, sessions, runner, draftRoot } = options;
  const pending = new Map<string, PendingTurn>();
  const activeSessions = new Set<string>();
  let cancelRequested = false;
  let sessionBudget = 0;
  /** Grows with the backlog so one run can drain it; see `run`. */
  let sessionBudgetLimit = MAX_SESSIONS_PER_RUN;

  function waitForTurn(
    sessionId: string,
    content: string,
  ): Promise<{ ok: boolean; error?: string }> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const entry = pending.get(sessionId);
        if (!entry) return;
        pending.delete(sessionId);
        void runner.abortMessage(sessionId).catch(() => {
          /* best effort */
        });
        resolve({ ok: false, error: "dream turn timed out" });
      }, DEFAULT_TURN_TIMEOUT_MS);
      timer.unref?.();
      pending.set(sessionId, { resolve, timer });
      runner.sendMessage(sessionId, content).catch((error: unknown) => {
        const entry = pending.get(sessionId);
        if (!entry) return;
        pending.delete(sessionId);
        clearTimeout(entry.timer);
        resolve({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    });
  }

  function handleTurnSettled(
    sessionId: string,
    result: { ok: boolean; error?: string },
  ): void {
    const entry = pending.get(sessionId);
    if (!entry) return;
    pending.delete(sessionId);
    clearTimeout(entry.timer);
    entry.resolve(result);
  }

  async function runChildSession(input: {
    title: string;
    workdir: string;
    systemPrompt: string;
    task: string;
    model?: string;
    tools?: string[];
    disallowedTools?: string[];
    maxTextChars?: number;
  }): Promise<{ ok: boolean; text: string; error?: string }> {
    if (sessionBudget >= sessionBudgetLimit) {
      return { ok: false, text: "", error: "dream session budget exhausted" };
    }
    sessionBudget += 1;
    const session = sessions.create({
      origin: "automation",
      workdir: input.workdir,
      permissionMode: "bypassPermissions",
      title: input.title,
      // The dream must not see or write the live memory: its own copy is the
      // only store it works on.
      autoMemoryEnabled: false,
      model: input.model || options.model || DEFAULT_ACTIVE_MODEL_ID,
    });
    runner.setSessionPolicy?.(session.id, {
      systemPrompt: input.systemPrompt,
      tools: [...(input.tools ?? MEMORY_TOOLS)],
      disallowedTools: [...(input.disallowedTools ?? DENIED_TOOLS)],
    });
    activeSessions.add(session.id);
    try {
      const turn = await waitForTurn(session.id, input.task);
      let text = "";
      try {
        text = lastAssistantText(
          await runner.getMessages(session.id),
          input.maxTextChars ?? 4000,
        );
      } catch {
        text = "";
      }
      return { ok: turn.ok, text, error: turn.error };
    } finally {
      activeSessions.delete(session.id);
      try {
        await runner.disposeSession(session.id);
      } catch {
        /* the session is hidden; failing to clean it up must not fail the dream */
      }
    }
  }

  async function runLearningPass(input: {
    target: MemoryDreamTarget;
    runId: string;
    draftDir: string;
    sessionWorkdir: string;
    memoryDir: string;
    /** The exact transcript slices this run fed to the memory analyzers. */
    transcriptPaths: string[];
  }): Promise<{ drafts: SkillDraft[]; ruleDrafts: RuleDraft[]; error?: string }> {
    if (!options.skillPass || input.target.kind !== "assistant") {
      return { drafts: [], ruleDrafts: [] };
    }
    if (input.transcriptPaths.length === 0) {
      return { drafts: [], ruleDrafts: [] };
    }

    writeProgress(input.draftDir, {
      phase: "skills",
      startedAt: Date.now(),
      detail: `${input.transcriptPaths.length} 份新会话`,
    });

    const agentsMd = readOptionalText(
      path.join(input.target.workdir, "AGENTS.md"),
      8000,
    );
    const existingSkills = readAssistantSkills(input.target.workdir);
    const existingRules = readAssistantRules(input.target.workdir);
    const suppressed = loadSuppressed(suppressedPath(home));
    const ignored = loadSuppressedEntries(suppressedPath(home));
    const prompt = buildSkillExtractorPrompt({
      transcriptPaths: input.transcriptPaths,
      existingSkills,
      existingRules,
      agentsMd,
      memoryIndex: readOptionalText(path.join(input.memoryDir, "MEMORY.md"), 20_000),
      memoryDir: input.memoryDir,
      observations: readRecentObservations(observationsPath(home)),
      workdir: input.target.workdir,
      skillRoot: skillRootForWorkdir(input.target.workdir),
      maxCandidates: 5,
      ignored: ignored.map((entry) => ({
        kind: entry.kind,
        name: entry.name,
        description: entry.description,
      })),
    });

    const extract = () =>
      runChildSession({
        title: `学习整理 · ${input.target.label} · 技能`,
        workdir: input.sessionWorkdir,
        systemPrompt: prompt,
        task: buildSkillExtractorTask(input.transcriptPaths),
        model: input.target.model,
        tools: ["Read", "Grep", "Glob"],
        disallowedTools: [
          "Bash",
          "Write",
          "Edit",
          "Workflow",
          "AskUserQuestion",
          "WebFetch",
          "WebSearch",
        ],
        maxTextChars: 24_000,
      });
    const unparsable = (turn: { ok: boolean; text: string }) =>
      turn.ok &&
      turn.text.trim().length > 0 &&
      !turn.text.includes('"candidates"') &&
      !turn.text.includes('"rules"');

    let turn = await extract();
    // One retry. The transcript cursors advance after this pass whether or not
    // the extractor succeeded, so a single failed or prose-only turn would
    // silently drop the skills and rules of this whole window.
    if (!turn.ok || unparsable(turn)) {
      turn = await extract();
    }

    if (!turn.ok) {
      return {
        drafts: [],
        ruleDrafts: [],
        error: turn.error ?? "learning extractor failed",
      };
    }

    if (unparsable(turn)) {
      // Still prose after the retry: report it instead of pretending the window
      // produced no candidates.
      return {
        drafts: [],
        ruleDrafts: [],
        error: "learning extractor returned no candidates JSON",
      };
    }
    const candidates = parseSkillCandidates(turn.text);
    const ruleCandidates = parseRuleCandidates(turn.text);
    const ignoredSkillNames = new Set(
      ignored.filter((entry) => entry.kind === "skill").map((entry) => entry.name),
    );
    const ignoredRuleNames = new Set(
      ignored.filter((entry) => entry.kind === "rule").map((entry) => entry.name),
    );
    const day = new Date().toISOString().slice(0, 10);
    const drafts = writeSkillDrafts({
      draftDir: input.draftDir,
      candidates,
      existingSkills,
      suppressed,
      suppressedNames: ignoredSkillNames,
      runId: input.runId,
      day,
    });
    const ruleDrafts = writeRuleDrafts({
      draftDir: input.draftDir,
      candidates: ruleCandidates,
      agentsMd,
      existingRules,
      suppressed,
      suppressedNames: ignoredRuleNames,
      runId: input.runId,
      day,
    });
    appendSkillObservations({
      file: observationsPath(home),
      candidates,
      drafts,
      runId: input.runId,
      day,
    });
    appendRuleObservations({
      file: observationsPath(home),
      candidates: ruleCandidates,
      drafts: ruleDrafts,
      runId: input.runId,
      day,
    });
    return { drafts, ruleDrafts };
  }

  function writeProgress(
    draftDir: string,
    progress: Omit<DreamProgress, "updatedAt">,
  ): void {
    try {
      fs.writeFileSync(
        path.join(draftDir, "progress.json"),
        JSON.stringify({ ...progress, updatedAt: Date.now() }, null, 2),
        "utf-8",
      );
    } catch {
      // Progress is cosmetic; never fail a dream because it could not be written.
    }
  }

  function transcriptDir(workdir: string): string {
    return path.join(
      getMuseHomeDir(home),
      "projects",
      pathEncoder.encodeSync(workdir),
    );
  }

  function writeCursorSnapshot(draftDir: string, cursors: SkillCursors): void {
    try {
      fs.writeFileSync(
        path.join(draftDir, CURSOR_SNAPSHOT),
        JSON.stringify(cursors, null, 2),
        "utf-8",
      );
    } catch {
      // A missing snapshot only means discard cannot rewind the cursor.
    }
  }

  /**
   * Slice a transcript to the messages after `since`.
   *
   * The assistant keeps one long-lived session, so "one file per session" does
   * not hold for it: the same JSONL is cut into a per-run window instead. The
   * metadata line is kept so the analyzer can tell which workdir it came from.
   */
  function sliceTranscript(raw: string, since: number): string | undefined {
    const lines = raw.split("\n");
    let metadata: string | undefined;
    const kept: string[] = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      let parsed: { type?: string; timestamp?: string };
      try {
        parsed = JSON.parse(line) as { type?: string; timestamp?: string };
      } catch {
        continue;
      }
      if (parsed.type === "metadata") {
        metadata = line;
        continue;
      }
      const at = parsed.timestamp ? Date.parse(parsed.timestamp) : Number.NaN;
      if (!Number.isFinite(at) || at >= since) kept.push(line);
    }
    if (kept.length === 0) return undefined;
    return `${metadata ? `${metadata}\n` : ""}${kept.join("\n")}\n`;
  }

  function exportTranscripts(input: {
    target: MemoryDreamTarget;
    since: number;
    outDir: string;
  }): Array<{ path: string; name: string }> {
    const dirs = new Set<string>([transcriptDir(input.target.workdir)]);
    for (const session of sessions.list()) {
      if (session.workdir === input.target.workdir) {
        dirs.add(transcriptDir(session.workdir));
      }
      if (session.worktreeRepoRoot === input.target.workdir) {
        dirs.add(transcriptDir(session.workdir));
      }
    }

    const exported: Array<{ path: string; name: string }> = [];
    for (const dir of dirs) {
      let entries: string[];
      try {
        entries = fs.readdirSync(dir);
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.endsWith(".jsonl")) continue;
        const source = path.join(dir, entry);
        let raw: string;
        try {
          raw = fs.readFileSync(source, "utf-8");
        } catch {
          continue;
        }
        const sliced = sliceTranscript(raw, input.since);
        if (!sliced) continue;
        const bounded =
          Buffer.byteLength(sliced, "utf-8") > MAX_TRANSCRIPT_BYTES
            ? sliced.slice(-MAX_TRANSCRIPT_BYTES)
            : sliced;
        const target = path.join(input.outDir, entry);
        fs.writeFileSync(target, bounded, "utf-8");
        exported.push({ path: target, name: entry });
        if (exported.length >= MAX_TRANSCRIPTS_PER_RUN) return exported;
      }
    }
    return exported;
  }

  function writeReport(input: {
    draftDir: string;
    target: MemoryDreamTarget;
    since: number;
    transcripts: number;
    summaries: string[];
    lint: MemoryLintResult;
    passes: number;
    fallbackIndex: boolean;
    fallbackArchived: number;
  }): void {
    const lines = [
      `# 记忆整理报告 · ${input.target.label}`,
      "",
      `- 目标：${input.target.workdir}`,
      `- 窗口起点：${new Date(input.since).toISOString()}`,
      `- transcript：${input.transcripts} 份`,
      `- 整理轮次：${input.passes}`,
      `- 文件数：${input.lint.files}`,
      `- 索引维护：${
        input.fallbackIndex
          ? `程序按优先级重建索引，归档 ${input.fallbackArchived} 个低优先级文件`
          : "AI 维护"
      }`,
      `- 孤儿：${input.lint.orphans}`,
      `- 索引：${input.lint.indexChars} 字符 / ${input.lint.indexLines} 行`,
      `- lint：${input.lint.ok ? "通过" : "未通过"}`,
      "",
      "## analyzer 摘要",
      "",
      ...(input.summaries.length > 0
        ? input.summaries.map((summary, index) => `${index + 1}. ${summary}`)
        : ["（本次没有 transcript，只跑了 organizer）"]),
      "",
    ];
    if (!input.lint.ok) {
      lines.push("## lint 问题", "");
      if (input.lint.dangling.length) {
        lines.push(`- 断链：${input.lint.dangling.join(", ")}`);
      }
      if (input.lint.orphanFiles.length) {
        lines.push(`- 孤儿：${input.lint.orphanFiles.join(", ")}`);
      }
      if (input.lint.overCap.length) {
        lines.push(`- 超 4KB：${input.lint.overCap.join(", ")}`);
      }
      if (input.lint.archiveOverCap.length) {
        lines.push(`- 归档页超限：${input.lint.archiveOverCap.join(", ")}`);
      }
      if (input.lint.packedLines.length) {
        lines.push(`- 一行多链接：${input.lint.packedLines.join(", ")}`);
      }
      if (input.lint.badType.length) {
        lines.push(`- type 非法：${input.lint.badType.join(", ")}`);
      }
      if (input.lint.badFrontmatter.length) {
        lines.push(`- frontmatter 缺失：${input.lint.badFrontmatter.join(", ")}`);
      }
      if (input.lint.indexOverChars || input.lint.indexOverLines) {
        lines.push(
          `- 索引超限：${input.lint.indexChars} 字符 / ${input.lint.indexLines} 行`,
        );
      }
      lines.push("");
    }
    fs.writeFileSync(
      path.join(input.draftDir, "DREAM.md"),
      lines.join("\n"),
      "utf-8",
    );
  }

  /** Only blocking problems drive repair passes; orphans/over-cap are warnings. */
  function lintScore(lint: MemoryLintResult): number {
    return (
      lint.dangling.length * 5 +
      lint.badFrontmatter.length * 2 +
      lint.badType.length * 2 +
      lint.archiveOverCap.length * 2 +
      lint.packedLines.length * 2 +
      (lint.indexMissing ? 100 : 0) +
      (lint.indexOverChars ? 50 : 0) +
      (lint.indexOverLines ? 50 : 0)
    );
  }

  async function run(input: {
    target: MemoryDreamTarget;
    runId: string;
    since: number;
  }): Promise<DreamRunResult> {
    sessionBudget = 0;
    sessionBudgetLimit = MAX_SESSIONS_PER_RUN;
    cancelRequested = false;
    const draftDir = dreamDraftDir(draftRoot, input.target.id, input.runId);
    const draftMemory = path.join(draftDir, "memory");
    const deletionsPath = path.join(draftDir, DELETIONS_FILE);
    const result: DreamRunResult = {
      ok: false,
      draftDir,
      transcripts: 0,
      summaries: [],
    };
    const applyDeletions = (): void => {
      const outcome = applyMemoryDeletions(draftDir, draftMemory);
      if (outcome.deleted.length > 0) {
        result.summaries.push(
          `（已按删除清单删除 ${outcome.deleted.length} 个记忆文件）`,
        );
      }
      if (outcome.error) {
        result.summaries.push(`（删除清单无效，已忽略：${outcome.error}）`);
      }
    };

    const liveMemory = options.memoryDirFor
      ? options.memoryDirFor(input.target.workdir)
      : resolveAutoMemoryDirectory(input.target.workdir);
    if (!fs.existsSync(liveMemory)) {
      return { ...result, error: `memory directory missing: ${liveMemory}` };
    }

    try {
      fs.rmSync(draftDir, { recursive: true, force: true });
      fs.mkdirSync(draftDir, { recursive: true });
      // Assistant targets read transcripts through a per-file cursor. The
      // cursor is what makes the per-run batch lossless: files this run does
      // not reach stay pending instead of falling behind a moving timestamp.
      // Project targets have no learning cursor; they keep the window export.
      const cursorFile =
        input.target.kind === "assistant" ? cursorsPath(home) : undefined;
      const cursorsBefore = cursorFile ? loadSkillCursors(cursorFile) : undefined;
      if (cursorsBefore) writeCursorSnapshot(draftDir, cursorsBefore);
      // Dream sessions run in a scratch workdir, so their own transcripts do
      // not land next to the real ones and get re-analyzed the next night.
      const sessionWorkdir = path.join(draftDir, "workdir");
      fs.mkdirSync(sessionWorkdir, { recursive: true });
      const startedAt = Date.now();
      writeProgress(draftDir, { phase: "copy", startedAt });
      fs.cpSync(liveMemory, draftMemory, { recursive: true });
      const transcriptsDir = path.join(draftDir, "transcripts");
      fs.mkdirSync(transcriptsDir, { recursive: true });

      // Only the assistant's own transcripts take part. Automation runs, user
      // chats in the same workdir and deleted sessions stay on disk untouched;
      // the backlog is then "the assistant's days", not every JSONL.
      const assistantTranscripts = assistantTranscriptNames(sessions.list());

      let batchNo = 0;
      const exportBatch = (cursors: SkillCursors | undefined): {
        files: Array<{ path: string; name: string; source?: string }>;
        cursors?: SkillCursors;
        total: number;
        bytes?: number;
      } =>
        cursors
          ? exportIncrementalSkillTranscripts({
              home,
              workdir: input.target.workdir,
              since: input.since,
              outDir: transcriptsDir,
              cursors,
              limit: MAX_TRANSCRIPTS_PER_RUN,
              maxBytes: MAX_TRANSCRIPT_BYTES,
              batch: ++batchNo,
              include: assistantTranscripts,
              // A transcript no cursor has seen yet is read in full. The cutoff
              // is a "don't re-read history you already processed" guard, not a
              // reason to skip a whole session the first time it shows up.
              filterSince: false,
            })
          : {
              files: exportTranscripts({
                target: input.target,
                since: input.since,
                outDir: transcriptsDir,
              }),
              cursors: undefined,
              total: 0,
            };

      // One triggered run drains the whole backlog: analyze a batch, persist
      // the cursors, then take the next batch, until nothing is left. The
      // per-batch cap bounds a single LLM call, not the coverage of the run.
      let cursorsState = cursorsBefore;
      let exported = exportBatch(cursorsState);
      const backlog = cursorsBefore ? exported.total : exported.files.length;
      // One analyzer and one extractor per chunk, plus the organizer and
      // repairs. Basing this on the file count alone stops a long digest after
      // a handful of chunks.
      sessionBudgetLimit =
        Math.max(MAX_SESSIONS_PER_RUN, backlog + 24) +
        2 * Math.ceil((exported.bytes ?? 0) / MAX_TRANSCRIPT_BYTES);
      const drainDeadline = startedAt + MAX_DRAIN_MS;
      let analyzed = 0;
      /** Distinct transcripts touched; retries must not inflate the count. */
      const analyzedFiles = new Set<string>();
      // With nothing to do the backlog is already zero, not "unknown".
      let pending: number | undefined = cursorsBefore ? backlog : undefined;
      let stopReason: string | undefined;
      result.pending = pending;
      writeProgress(draftDir, {
        phase: "export",
        startedAt,
        index: 0,
        total: backlog,
        pending: backlog,
        detail: `${backlog} 份 transcript 待整理`,
      });

      while (exported.files.length > 0) {
        // Analyzers of one batch run concurrently (8 at a time). They share the
        // draft memory copy, which the analyzer prompt tells them to extend
        // rather than overwrite; the organizer fixes any overlap afterwards.
        const analyzeOne = async (
          index: number,
          transcript: (typeof exported.files)[number],
        ): Promise<void> => {
          writeProgress(draftDir, {
            phase: "analyze",
            startedAt,
            index: Math.min(backlog, analyzed + index + 1),
            total: backlog,
            pending: backlog,
          });
          analyzedFiles.add(transcript.source ?? transcript.path);
          const analyzer = await runChildSession({
            title: `记忆整理 · ${input.target.label}`,
            workdir: sessionWorkdir,
            systemPrompt: buildAnalyzerSystemPrompt({
              memoryDir: draftMemory,
              transcriptPath: transcript.path,
            }),
            task: buildAnalyzerTask(transcript.path),
            model: input.target.model,
          });
          if (cancelRequested) return;
          if (analyzer.ok) {
            if (analyzer.text) result.summaries.push(analyzer.text);
            return;
          }
          // Running out of sessions is a stop, not a transcript failure: the
          // batch must not advance its cursors or every remaining chunk would
          // be marked read without being analysed.
          if ((analyzer.error ?? "").includes("budget")) {
            stopReason = "已停止：会话预算用尽";
            cancelRequested = true;
            return;
          }
          // Keep the failed transcript pending and retry it (the loop may pick
          // it up again); after a few attempts, move on and say so.
          const source = transcript.source;
          if (!source || !exported.cursors) return;
          const before = cursorsState?.transcripts[source];
          const attempts = (before?.attempts ?? 0) + 1;
          if (attempts >= MAX_ANALYZER_ATTEMPTS) {
            result.summaries.push(
              `（${path.basename(source)} 连续 ${attempts} 次分析失败，已跳过）`,
            );
            return;
          }
          try {
            const stat = fs.statSync(source);
            exported.cursors.transcripts[source] = before
              ? { ...before, attempts }
              : {
                  inode: stat.ino,
                  offset: 0,
                  size: stat.size,
                  mtimeMs: stat.mtimeMs,
                  attempts,
                };
          } catch {
            // Unreadable now; the cursor stays advanced and the next run moves on.
          }
        };
        await Promise.all(
          exported.files.map((transcript, index) => analyzeOne(index, transcript)),
        );
        analyzed += exported.files.length;
        result.transcripts = analyzedFiles.size;
        // A cancelled batch must not advance its cursors: the analyzers that
        // already ran would otherwise be marked read with no draft to show for
        // it. Leaving the cursors alone redoes at most this batch next run.
        if (cancelRequested) break;

        // Skills/rules read this batch's slices. One extractor per batch keeps
        // the 5+5 candidate cap scoped to a batch instead of one call for 52.
        if (!cancelRequested) try {
          const skillPass = await runLearningPass({
            target: input.target,
            runId: input.runId,
            draftDir,
            sessionWorkdir,
            memoryDir: liveMemory,
            transcriptPaths: exported.files.map((file) => file.path),
          });
          if (skillPass.drafts.length > 0) {
            result.skills = summarizeSkillDrafts(skillPass.drafts);
          }
          if (skillPass.ruleDrafts.length > 0) {
            result.rules = summarizeRuleDrafts(skillPass.ruleDrafts);
          }
          if (skillPass.error) result.skillError = skillPass.error;
        } catch (error) {
          result.skillError =
            error instanceof Error ? error.message : String(error);
        }

        // Persist after every batch so a crash resumes from here, not from the
        // beginning of the drain.
        if (!cursorFile || !exported.cursors) break;
        try {
          saveSkillCursors(cursorFile, exported.cursors);
          pending = countPendingTranscripts({
            home,
            workdir: input.target.workdir,
            cursors: exported.cursors,
            include: assistantTranscripts,
          });
          result.pending = pending;
        } catch {
          // Failing to persist the cursor only repeats this batch next run.
          break;
        }
        if (cancelRequested) break;
        if ((pending ?? 0) === 0) break;
        if (Date.now() > drainDeadline) break;
        cursorsState = exported.cursors;
        exported = exportBatch(cursorsState);
      }

      if (cancelRequested) {
        writeProgress(draftDir, {
          phase: "done",
          startedAt,
          index: Math.min(backlog, analyzed),
          total: backlog,
          pending: result.pending ?? backlog,
          detail: "已停止",
        });
        return { ...result, ok: false, error: "已停止" };
      }

      writeProgress(draftDir, {
        phase: "organize",
        startedAt,
        index: Math.min(backlog, analyzed),
        total: backlog,
      });
      const organizer = await runChildSession({
        title: `记忆整理 · ${input.target.label} · 汇总`,
        workdir: sessionWorkdir,
        systemPrompt: buildOrganizerSystemPrompt({
          memoryDir: draftMemory,
          deletionsPath,
        }),
        task: buildOrganizerTask(),
        model: input.target.model,
      });
      applyDeletions();
      if (organizer.text) result.summaries.push(organizer.text);

      writeProgress(draftDir, {
        phase: "lint",
        startedAt,
        index: Math.min(backlog, analyzed),
        total: backlog,
      });
      // The AI owns the index. Code only checks it and, when the AI cannot
      // finish, rebuilds it as a visible fallback.
      let lint = lintMemoryDir(draftMemory);
      let passes = 1;
      let score = lintScore(lint);
      let fallbackIndex = false;

      // One organizer pass rarely finishes a large store: it still has orphans
      // and over-cap files. Keep repairing while the lint score improves, with
      // a hard pass and wall-clock budget so a night cannot run forever.
      const repairStartedAt = Date.now();
      while (
        hasCriticalMemoryLint(lint) &&
        passes <= MAX_REPAIR_PASSES &&
        Date.now() - repairStartedAt < MAX_RUN_DURATION_MS
      ) {
        writeProgress(draftDir, {
          phase: "repair",
          startedAt,
          index: passes,
          total: MAX_REPAIR_PASSES + 1,
        });
        const repair = await runChildSession({
          title: `记忆整理 · ${input.target.label} · 修复 ${passes}`,
          workdir: sessionWorkdir,
          systemPrompt: buildRepairSystemPrompt({
            memoryDir: draftMemory,
            deletionsPath,
            orphans: lint.orphans,
            overCap: lint.overCap.length,
            indexChars: lint.indexChars,
            indexLines: lint.indexLines,
            files: lint.files,
            packedLines: lint.packedLines.slice(0, 20),
            archiveOverCap: lint.archiveOverCap.slice(0, 20),
            sampleOrphans: lint.orphanFiles.slice(0, 20),
            badFrontmatter: lint.badFrontmatter.slice(0, 20),
            badType: lint.badType.slice(0, 20),
          }),
          task: buildRepairTask(),
          model: input.target.model,
        });
        applyDeletions();
        if (repair.text) result.summaries.push(repair.text);
        const next = lintMemoryDir(draftMemory);
        const nextScore = lintScore(next);
        passes += 1;
        lint = next;
        if (hasCriticalMemoryLint(next) && nextScore >= score) break; // no progress
        score = nextScore;
      }

      let fallbackArchived = 0;
      if (hasCriticalMemoryLint(lint)) {
        // The model owns the index, but if it ran out of passes/turn budget we
        // rebuild mechanically: most important units stay in MEMORY.md, the
        // overflow moves to bounded type archive pages. This is the same
        // type-then-recency policy the index maintenance path already uses, so
        // a large store does not fail just because one run did not finish.
        const rebuilt = rebuildFlatIndex(draftMemory);
        fallbackIndex = true;
        fallbackArchived = rebuilt.archived;
        lint = lintMemoryDir(draftMemory);
      }

      result.lint = lint;
      result.fallbackIndex = fallbackIndex;
      result.fallbackArchived = fallbackArchived;
      result.stats = memoryDirStats(draftMemory);

      writeReport({
        draftDir,
        target: input.target,
        since: input.since,
        transcripts: analyzedFiles.size,
        summaries: result.summaries,
        lint,
        passes,
        fallbackIndex,
        fallbackArchived,
      });
      result.ok = !hasCriticalMemoryLint(lint);
      if (!result.ok) result.error = "draft index is unusable";
      writeProgress(draftDir, {
        phase: "done",
        startedAt,
        index: Math.min(backlog, analyzed),
        total: backlog,
        pending: result.pending ?? backlog,
        detail: lint.ok ? "draft ready" : "lint failed",
      });
      return result;
    } catch (error) {
      return {
        ...result,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  function cancel(): void {
    cancelRequested = true;
    for (const sessionId of activeSessions) {
      void runner.abortMessage(sessionId).catch((error) => {
        /* the turn settles anyway */
      });
    }
  }

  return { run, handleTurnSettled, cancel };
}
