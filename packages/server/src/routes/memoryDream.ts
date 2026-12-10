import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveAutoMemoryDirectory } from "@muse-work/agent";
import { Hono } from "hono";
import type { HonoEnv } from "../honoEnv.js";
import {
  adoptDreamRun,
  discardDreamRun,
  listDreamBackups,
  rollbackDream,
} from "../services/memoryDreamAdopt.js";
import { defaultDreamBackupRoot } from "../services/memoryDreams.js";
import { lintMemoryDir } from "../services/memoryDreamLint.js";
import { evaluateDreamGate } from "../services/memoryDreamGate.js";
import { assistantTranscriptNames } from "../services/assistantTranscripts.js";
import {
  adoptSkillDraft,
  readAssistantSkills,
  readSkillDrafts,
  resetLearningCursors,
  skillRootForWorkdir,
  suppressLearningContent,
  suppressedPath,
} from "../services/skillDream.js";
import {
  adoptRuleDraft,
  readAssistantRules,
  readRuleDrafts,
  ruleRootForWorkdir,
} from "../services/ruleDream.js";

/**
 * Backend for the settings page's "memory tidying" section.
 *
 * Deliberately small: enable/disable, read state, trigger a run by hand. The
 * nightly schedule is owned by the scheduler, not by this route.
 */
export const memoryDreamRoutes = new Hono<HonoEnv>();

memoryDreamRoutes.get("/memory-dream", (c) => {
  const ctx = c.get("ctx");
  const assistantWorkdir = ctx.store
    .list()
    .find((session) => session.origin === "assistant")?.workdir;
  if (assistantWorkdir) {
    ctx.memoryDreamStore.ensureAssistantTarget(assistantWorkdir);
  }
  return c.json({
    enabled: ctx.memoryDreamStore.isEnabled(),
    targets: ctx.memoryDreamStore.listTargets(),
    runs: ctx.memoryDreamStore.listRuns(undefined, 20).map((run) => {
      const target = ctx.memoryDreamStore.getTarget(run.targetId);
      return {
        ...run,
        draftReady: Boolean(
          run.draftDir && fs.existsSync(path.join(run.draftDir, "memory")),
        ),
        progress: readProgress(run.draftDir),
        learning: countLearningDrafts(run.draftDir, target?.workdir),
      };
    }),
  });
});

memoryDreamRoutes.put("/memory-dream/enabled", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    enabled?: unknown;
  };
  if (typeof body.enabled !== "boolean") {
    return c.json({ error: "enabled must be a boolean" }, 400);
  }
  const ctx = c.get("ctx");
  if (body.enabled) {
    const assistantWorkdir = ctx.store
      .list()
      .find((session) => session.origin === "assistant")?.workdir;
    if (assistantWorkdir) {
      const target = ctx.memoryDreamStore.ensureAssistantTarget(assistantWorkdir);
      // Turning it on mid-day should not immediately fire a catch-up run; the
      // scheduler starts with the next 03:00. "立即整理" is the explicit path.
      ctx.memoryDreamStore.patchTarget(target.id, {
        lastAttemptAt: Date.now(),
      });
    }
  }
  ctx.memoryDreamStore.setEnabled(body.enabled);
  ctx.hub.broadcastAll({ type: "memory-dream:changed" });
  return c.json({ ok: true, enabled: body.enabled });
});

memoryDreamRoutes.put("/memory-dream/targets/:id", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    model?: unknown;
    cadence?: unknown;
    hour?: unknown;
  };
  if (body.model !== undefined && typeof body.model !== "string") {
    return c.json({ error: "model must be a string" }, 400);
  }
  if (
    body.cadence !== undefined &&
    body.cadence !== "daily" &&
    body.cadence !== "weekly" &&
    body.cadence !== "monthly"
  ) {
    return c.json({ error: "cadence must be daily, weekly or monthly" }, 400);
  }
  if (
    body.hour !== undefined &&
    (!Number.isInteger(body.hour) || (body.hour as number) < 0 || (body.hour as number) > 23)
  ) {
    return c.json({ error: "hour must be an integer 0-23" }, 400);
  }
  const ctx = c.get("ctx");
  const id = c.req.param("id");
  if (!ctx.memoryDreamStore.getTarget(id)) {
    return c.json({ error: "target not found" }, 404);
  }
  const target = ctx.memoryDreamStore.patchTarget(id, {
    model: typeof body.model === "string" ? body.model.trim() : undefined,
    ...(body.cadence !== undefined
      ? { cadence: body.cadence as "daily" | "weekly" | "monthly" }
      : {}),
    ...(body.hour !== undefined ? { hour: body.hour as number } : {}),
  });
  ctx.hub.broadcastAll({ type: "memory-dream:changed" });
  return c.json({ ok: true, target });
});

memoryDreamRoutes.post("/memory-dream/targets/:id/run", (c) => {
  const ctx = c.get("ctx");
  const target = ctx.memoryDreamStore.getTarget(c.req.param("id"));
  if (!target) return c.json({ error: "target not found" }, 404);
  if (ctx.memoryDreamStore.hasRunning(target.id)) {
    return c.json({ error: "target is already running" }, 409);
  }
  const decision = evaluateDreamGate({
    home: ctx.home,
    target,
    memoryDir: resolveAutoMemoryDirectory(target.workdir),
    now: Date.now(),
    assistantTranscripts: assistantTranscriptNames(ctx.store.list()),
  });
  if (!decision.shouldRun) {
    return c.json({
      ok: true,
      started: false,
      skipped: decision.skipReason ?? "no_change",
    });
  }
  // A dream takes minutes; the run record carries the result.
  void ctx.memoryDreamScheduler.runNow(target.id).catch(() => {
    /* the run record already holds the failure */
  });
  return c.json({ ok: true, started: true });
});

memoryDreamRoutes.post("/memory-dream/targets/:id/stop", (c) => {
  const ctx = c.get("ctx");
  const id = c.req.param("id");
  if (!ctx.memoryDreamStore.getTarget(id)) {
    return c.json({ error: "target not found" }, 404);
  }
  const stopped = ctx.memoryDreamScheduler.cancel(id);
  ctx.hub.broadcastAll({ type: "memory-dream:changed" });
  return c.json({ ok: true, stopped });
});

memoryDreamRoutes.post(
  "/memory-dream/targets/:id/reset-learning",
  (c) => {
    const ctx = c.get("ctx");
    const target = ctx.memoryDreamStore.getTarget(c.req.param("id"));
    if (!target) return c.json({ error: "target not found" }, 404);
    if (target.kind !== "assistant") {
      return c.json({ error: "learning state is assistant-only" }, 400);
    }
    if (ctx.memoryDreamStore.hasRunning(target.id)) {
      return c.json({ error: "target is already running" }, 409);
    }
    const result = resetLearningCursors({ home: ctx.home });
    ctx.memoryDreamStore.patchTarget(target.id, {
      lastRunAt: 0,
      lastAttemptAt: 0,
      fullRerun: true,
    });
    ctx.hub.broadcastAll({ type: "memory-dream:changed" });
    return c.json({ ok: true, ...result });
  },
);

memoryDreamRoutes.get("/memory-dream/targets/:id/runs", (c) => {
  const ctx = c.get("ctx");
  const limit = Number(c.req.query("limit") ?? "20");
  return c.json({
    runs: ctx.memoryDreamStore.listRuns(
      c.req.param("id"),
      Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 100) : 20,
    ),
  });
});


memoryDreamRoutes.post("/memory-dream/runs/:id/adopt", async (c) => {
  const ctx = c.get("ctx");
  const run = ctx.memoryDreamStore.getRun(c.req.param("id"));
  if (!run) return c.json({ error: "run not found" }, 404);
  if (run.discardedAt) {
    return c.json({ error: "草稿已丢弃，不能再替换记忆" }, 409);
  }
  const target = ctx.memoryDreamStore.getTarget(run.targetId);
  const learning = countLearningDrafts(run.draftDir, target?.workdir);
  if (learning.rules + learning.skills > 0) {
    return c.json(
      { error: "还有规则/技能待处理，先在草稿里处理完再替换记忆" },
      409,
    );
  }
  const body = (await c.req.json().catch(() => ({}))) as {
    allowWarnings?: unknown;
  };
  const outcome = adoptDreamRun({
    store: ctx.memoryDreamStore,
    runId: c.req.param("id"),
    backupRoot: defaultDreamBackupRoot(ctx.home),
    allowWarnings: body.allowWarnings === true,
  });
  if (!outcome.ok) {
    return c.json(
      {
        error: outcome.error,
        lint: outcome.lint,
        backupPath: outcome.backupPath,
      },
      422,
    );
  }
  ctx.hub.broadcastAll({ type: "memory-dream:changed" });
  return c.json(outcome);
});

memoryDreamRoutes.delete("/memory-dream/runs/:id", (c) => {
  const ctx = c.get("ctx");
  const run = ctx.memoryDreamStore.getRun(c.req.param("id"));
  if (!run) return c.json({ error: "run not found" }, 404);
  if (run.status === "running") {
    return c.json({ error: "这次整理还在跑，等它结束再丢弃" }, 409);
  }
  const newer = ctx.memoryDreamStore
    .listRuns(run.targetId, 200)
    .some(
      (item) =>
        item.id !== run.id &&
        item.startedAt > run.startedAt &&
        !item.discardedAt,
    );
  if (newer) {
    return c.json(
      { error: "只能丢弃最近一次整理；更新的草稿还在，先处理它" },
      409,
    );
  }
  const discarded = discardDreamRun({
    store: ctx.memoryDreamStore,
    runId: c.req.param("id"),
    home: ctx.home,
  });
  if (!discarded) return c.json({ error: "run not found or adopted" }, 404);
  ctx.hub.broadcastAll({ type: "memory-dream:changed" });
  return c.json({ ok: true });
});

memoryDreamRoutes.get("/memory-dream/backups", (c) => {
  const ctx = c.get("ctx");
  const targetId = c.req.query("targetId") ?? "assistant";
  return c.json({
    backups: listDreamBackups({
      store: ctx.memoryDreamStore,
      backupRoot: defaultDreamBackupRoot(ctx.home),
      targetId,
    }),
  });
});

memoryDreamRoutes.post("/memory-dream/rollback", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    targetId?: unknown;
    backupPath?: unknown;
  };
  if (typeof body.targetId !== "string" || typeof body.backupPath !== "string") {
    return c.json({ error: "targetId and backupPath are required" }, 400);
  }
  const ctx = c.get("ctx");
  const outcome = rollbackDream({
    store: ctx.memoryDreamStore,
    targetId: body.targetId,
    backupPath: body.backupPath,
    backupRoot: defaultDreamBackupRoot(ctx.home),
  });
  if (!outcome.ok) {
    return c.json({ error: outcome.error, lint: outcome.lint }, 422);
  }
  ctx.hub.broadcastAll({ type: "memory-dream:changed" });
  return c.json(outcome);
});


interface DreamProgressView {
  phase:
    | "copy"
    | "export"
    | "analyze"
    | "organize"
    | "repair"
    | "skills"
    | "lint"
    | "done";
  index?: number;
  total?: number;
  detail?: string;
  startedAt: number;
  updatedAt: number;
}

/**
 * Count only drafts that have not been adopted yet. Adopted drafts stay in the
 * draft dir as a review record (the report marks them by comparing live
 * content), so counting files would keep the run "pending" forever.
 */
export function countLearningDrafts(
  draftDir: string | undefined,
  workdir: string | undefined,
): {
  rules: number;
  skills: number;
} {
  if (!draftDir) return { rules: 0, skills: 0 };
  if (!workdir) {
    let rules = 0;
    let skills = 0;
    try {
      rules = fs
        .readdirSync(path.join(draftDir, "rules"))
        .filter((entry) => entry.endsWith(".json")).length;
    } catch {
      // no rule drafts
    }
    try {
      skills = fs
        .readdirSync(path.join(draftDir, "skills"), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
        .length;
    } catch {
      // no skill drafts
    }
    return { rules, skills };
  }

  const pendingSkills = readSkillDrafts(draftDir).filter((skill) => {
    try {
      const live = fs.readFileSync(
        path.join(skillRootForWorkdir(workdir), skill.name, "SKILL.md"),
        "utf-8",
      );
      return live !== skill.content;
    } catch {
      return true;
    }
  }).length;

  const agentsMd = (() => {
    try {
      return fs.readFileSync(path.join(workdir, "AGENTS.md"), "utf-8");
    } catch {
      return "";
    }
  })();
  const pendingRules = readRuleDrafts(
    draftDir,
    agentsMd,
    readAssistantRules(workdir).map((rule) => rule.text),
  ).filter((rule) => {
    try {
      const live = fs.readFileSync(
        path.join(ruleRootForWorkdir(workdir), `auto-${rule.name}.md`),
        "utf-8",
      );
      return live !== rule.rendered;
    } catch {
      return true;
    }
  }).length;

  return { rules: pendingRules, skills: pendingSkills };
}

function readProgress(draftDir: string | undefined): DreamProgressView | undefined {
  if (!draftDir) return undefined;
  try {
    return JSON.parse(
      fs.readFileSync(path.join(draftDir, "progress.json"), "utf-8"),
    ) as DreamProgressView;
  } catch {
    return undefined;
  }
}

interface MemoryFileMeta {
  file: string;
  bytes: number;
  type: string;
  name: string;
  description: string;
}

function readMemoryMeta(dir: string, file: string): MemoryFileMeta {
  const full = path.join(dir, file);
  let raw = "";
  try {
    raw = fs.readFileSync(full, "utf-8");
  } catch {
    return { file, bytes: 0, type: "", name: "", description: "" };
  }
  const frontmatter = /^---\n([\s\S]*?)\n---/.exec(raw)?.[1] ?? "";
  const field = (key: string) =>
    new RegExp(`^${key}:\\s*(.*)$`, "m").exec(frontmatter)?.[1]?.trim() ?? "";
  return {
    file,
    bytes: Buffer.byteLength(raw, "utf-8"),
    type: field("type"),
    name: field("name"),
    description: field("description"),
  };
}

function countConflicts(dir: string): number {
  let total = 0;
  try {
    for (const entry of fs.readdirSync(dir)) {
      if (!entry.endsWith(".md")) continue;
      const raw = fs.readFileSync(path.join(dir, entry), "utf-8");
      total += (raw.match(/\bCONFLICT\b/g) ?? []).length;
    }
  } catch {
    return 0;
  }
  return total;
}

function memoryFileHashes(dir: string): Map<string, string> {
  const hashes = new Map<string, string>();
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return hashes;
  }
  for (const entry of entries) {
    if (!entry.endsWith(".md")) continue;
    try {
      const raw = fs.readFileSync(path.join(dir, entry));
      hashes.set(entry, crypto.createHash("sha1").update(raw).digest("hex"));
    } catch {
      // Unreadable file: treat it as absent so the diff is conservative.
    }
  }
  return hashes;
}

memoryDreamRoutes.post(
  "/memory-dream/runs/:id/skills/:name/adopt",
  async (c) => {
    const ctx = c.get("ctx");
    const run = ctx.memoryDreamStore.getRun(c.req.param("id"));
    if (!run) return c.json({ error: "run not found" }, 404);
    if (run.discardedAt) {
      return c.json({ error: "草稿已丢弃，不能再采纳技能" }, 409);
    }
    if (!run.draftDir) return c.json({ error: "run has no draft" }, 404);
    const target = ctx.memoryDreamStore.getTarget(run.targetId);
    if (!target || target.kind !== "assistant") {
      return c.json({ error: "skills are assistant-only" }, 400);
    }
    const name = c.req.param("name");
    const outcome = adoptSkillDraft({
      draftDir: run.draftDir,
      name,
      workdir: target.workdir,
      backupRoot: defaultDreamBackupRoot(ctx.home),
    });
    if (!outcome.ok) {
      return c.json({ error: outcome.error, backupPath: outcome.backupPath }, 422);
    }
    const { requestSkillCatalogRefresh } = await import("@muse-work/agent");
    await requestSkillCatalogRefresh(target.workdir).catch(() => {
      /* the catalog refreshes on the assistant's next load anyway */
    });
    ctx.hub.broadcastAll({ type: "memory-dream:changed" });
    return c.json(outcome);
  },
);

memoryDreamRoutes.post(
  "/memory-dream/runs/:id/rules/:name/adopt",
  async (c) => {
    const ctx = c.get("ctx");
    const run = ctx.memoryDreamStore.getRun(c.req.param("id"));
    if (!run) return c.json({ error: "run not found" }, 404);
    if (run.discardedAt) {
      return c.json({ error: "草稿已丢弃，不能再采纳规则" }, 409);
    }
    if (!run.draftDir) return c.json({ error: "run has no draft" }, 404);
    const target = ctx.memoryDreamStore.getTarget(run.targetId);
    if (!target || target.kind !== "assistant") {
      return c.json({ error: "rules are assistant-only" }, 400);
    }
    const agentsMd = (() => {
      try {
        return fs.readFileSync(
          path.join(target.workdir, "AGENTS.md"),
          "utf-8",
        );
      } catch {
        return "";
      }
    })();
    const outcome = adoptRuleDraft({
      draftDir: run.draftDir,
      name: c.req.param("name"),
      workdir: target.workdir,
      backupRoot: defaultDreamBackupRoot(ctx.home),
      agentsMd,
      existingRules: readAssistantRules(target.workdir).map((rule) => rule.text),
    });
    if (!outcome.ok) {
      return c.json({ error: outcome.error, backupPath: outcome.backupPath }, 422);
    }
    // Rules are read by MemoryRuleManager at agent init. Drop an idle assistant
    // agent so the next turn rebuilds with the new rule; never interrupt a turn.
    const assistant = ctx.store
      .list()
      .find((session) => session.origin === "assistant");
    let effective: "next-turn" | "next-session" = "next-session";
    if (assistant) {
      // A live agent can rescan rules in place: the next request already sees
      // them. No live agent (or a failed reload) falls back to dispose/rebuild.
      const reloaded = await ctx.runner
        .reloadMemoryRules(assistant.id)
        .catch(() => false);
      if (reloaded) {
        effective = "next-turn";
      } else if (assistant.status !== "running") {
        await ctx.runner.disposeAgent(assistant.id).catch(() => {
          /* keep the next-session fallback */
        });
        effective = "next-turn";
      }
    }
    ctx.hub.broadcastAll({ type: "memory-dream:changed" });
    return c.json({ ...outcome, effective });
  },
);

memoryDreamRoutes.post("/memory-dream/runs/:id/reject", async (c) => {
  const ctx = c.get("ctx");
  const body = (await c.req.json().catch(() => ({}))) as {
    kind?: unknown;
    name?: unknown;
  };
  if (
    (body.kind !== "rule" && body.kind !== "skill") ||
    typeof body.name !== "string" ||
    !body.name
  ) {
    return c.json({ error: "kind (rule|skill) and name are required" }, 400);
  }
  const run = ctx.memoryDreamStore.getRun(c.req.param("id"));
  if (!run) return c.json({ error: "run not found" }, 404);
  if (run.discardedAt) {
    return c.json({ error: "草稿已丢弃" }, 409);
  }
  if (!run.draftDir) return c.json({ error: "run has no draft" }, 404);
  const target = ctx.memoryDreamStore.getTarget(run.targetId);
  if (!target || target.kind !== "assistant") {
    return c.json({ error: "learning drafts are assistant-only" }, 400);
  }

  let content = "";
  if (body.kind === "skill") {
    const file = path.join(run.draftDir, "skills", body.name, "SKILL.md");
    try {
      content = fs.readFileSync(file, "utf-8");
    } catch {
      return c.json({ error: "draft skill not found" }, 404);
    }
  } else {
    try {
      const meta = JSON.parse(
        fs.readFileSync(
          path.join(run.draftDir, "rules", `${body.name}.json`),
          "utf-8",
        ),
      ) as { text?: unknown };
      content = typeof meta.text === "string" ? meta.text : "";
      if (!content) throw new Error("empty rule");
    } catch {
      return c.json({ error: "draft rule not found" }, 404);
    }
  }

  suppressLearningContent({
    file: suppressedPath(ctx.home),
    kind: body.kind,
    name: body.name,
    content,
  });
  if (body.kind === "skill") {
    fs.rmSync(path.join(run.draftDir, "skills", body.name), {
      recursive: true,
      force: true,
    });
  } else {
    fs.rmSync(path.join(run.draftDir, "rules", `${body.name}.md`), {
      force: true,
    });
    fs.rmSync(path.join(run.draftDir, "rules", `${body.name}.json`), {
      force: true,
    });
  }
  ctx.hub.broadcastAll({ type: "memory-dream:changed" });
  return c.json({ ok: true });
});

memoryDreamRoutes.get("/memory-dream/learning", (c) => {
  const ctx = c.get("ctx");
  const assistant = ctx.store
    .list()
    .find((session) => session.origin === "assistant");
  if (!assistant) return c.json({ error: "assistant session not found" }, 404);
  const memoryDir = resolveAutoMemoryDirectory(assistant.workdir);
  const memory: Array<{ name: string; content: string }> = [];
  try {
    for (const entry of fs.readdirSync(memoryDir)) {
      if (!entry.endsWith(".md")) continue;
      try {
        memory.push({
          name: entry,
          content: fs
            .readFileSync(path.join(memoryDir, entry), "utf-8")
            .slice(0, 24_000),
        });
      } catch {
        // unreadable memory file
      }
    }
  } catch {
    // no memory dir
  }
  memory.sort((a, b) => {
    if (a.name === "MEMORY.md") return -1;
    if (b.name === "MEMORY.md") return 1;
    return a.name.localeCompare(b.name);
  });
  return c.json({
    workdir: assistant.workdir,
    memory,
    rules: readAssistantRules(assistant.workdir).map((rule) => ({
      name: rule.name,
      description: rule.description,
      content: rule.text,
    })),
    skills: readAssistantSkills(assistant.workdir).map((skill) => ({
      name: skill.name,
      description: skill.description,
      content: skill.content,
    })),
  });
});

memoryDreamRoutes.get("/memory-dream/runs/:id/report", (c) => {
  const ctx = c.get("ctx");
  const run = ctx.memoryDreamStore.getRun(c.req.param("id"));
  if (!run) return c.json({ error: "run not found" }, 404);
  const target = ctx.memoryDreamStore.getTarget(run.targetId);
  if (!target) return c.json({ error: "target not found" }, 404);
  if (!run.draftDir) return c.json({ error: "run has no draft" }, 404);

  const draftMemory = path.join(run.draftDir, "memory");
  const liveMemory = resolveAutoMemoryDirectory(target.workdir);
  const draft = memoryFileHashes(draftMemory);
  const live = memoryFileHashes(liveMemory);
  const draftLint = lintMemoryDir(draftMemory);
  const liveLint = lintMemoryDir(liveMemory);

  const added: string[] = [];
  const changed: string[] = [];
  const removed: string[] = [];
  for (const [file, hash] of draft) {
    if (!live.has(file)) added.push(file);
    else if (live.get(file) !== hash) changed.push(file);
  }
  for (const file of live.keys()) {
    if (!draft.has(file)) removed.push(file);
  }

  let report = "";
  try {
    report = fs.readFileSync(path.join(run.draftDir, "DREAM.md"), "utf-8");
  } catch {
    report = "";
  }

  const skills = readSkillDrafts(run.draftDir).map((skill) => {
    const liveFile = path.join(
      skillRootForWorkdir(target.workdir),
      skill.name,
      "SKILL.md",
    );
    let exists = false;
    let adopted = false;
    try {
      const live = fs.readFileSync(liveFile, "utf-8");
      exists = true;
      adopted = live === skill.content;
    } catch {
      // not adopted (or not present)
    }
    return {
      name: skill.name,
      description: skill.description,
      action: skill.action,
      intent: skill.intent,
      improves: skill.improves,
      evidence: skill.evidence,
      confidence: skill.confidence,
      explicit: skill.explicit === true,
      occurrenceDays: skill.occurrenceDays ?? 1,
      content: skill.content,
      lint: skill.lint,
      exists,
      adopted,
    };
  });

  const agentsMd = (() => {
    try {
      return fs.readFileSync(path.join(target.workdir, "AGENTS.md"), "utf-8");
    } catch {
      return "";
    }
  })();
  const rules = readRuleDrafts(
    run.draftDir,
    agentsMd,
    readAssistantRules(target.workdir).map((rule) => rule.text),
  ).map((rule) => {
    const liveFile = path.join(
      ruleRootForWorkdir(target.workdir),
      `auto-${rule.name}.md`,
    );
    let exists = false;
    let adopted = false;
    try {
      const live = fs.readFileSync(liveFile, "utf-8");
      exists = true;
      adopted = live === rule.rendered;
    } catch {
      // not adopted (or not present)
    }
    return {
      name: rule.name,
      action: rule.action,
      description: rule.description,
      text: rule.text,
      intent: rule.intent,
      evidence: rule.evidence,
      confidence: rule.confidence,
      explicit: rule.explicit === true,
      occurrenceDays: rule.occurrenceDays ?? 1,
      lint: rule.lint,
      exists,
      adopted,
    };
  });

  return c.json({
    report,
    transcripts: run.transcripts ?? 0,
    skills,
    rules,
    draftLint: {
      ok: draftLint.ok,
      orphans: draftLint.orphans,
      overCap: draftLint.overCap.length,
      dangling: draftLint.dangling.length,
      badFrontmatter: draftLint.badFrontmatter.length,
      badType: draftLint.badType.length,
      indexChars: draftLint.indexChars,
      indexLines: draftLint.indexLines,
    },
    liveLint: {
      ok: liveLint.ok,
      orphans: liveLint.orphans,
      overCap: liveLint.overCap.length,
      dangling: liveLint.dangling.length,
      indexChars: liveLint.indexChars,
      indexLines: liveLint.indexLines,
    },
    durationMs:
      run.endedAt && run.startedAt ? run.endedAt - run.startedAt : undefined,
    counts: {
      added: added.length,
      changed: changed.length,
      removed: removed.length,
      conflicts: countConflicts(draftMemory),
      skills: skills.length,
      rules: rules.length,
    },
    added: added.sort().map((file) => readMemoryMeta(draftMemory, file)),
    changed: changed.sort().map((file) => ({
      ...readMemoryMeta(draftMemory, file),
      beforeBytes: readMemoryMeta(liveMemory, file).bytes,
    })),
    removed: removed.sort().map((file) => readMemoryMeta(liveMemory, file)),
  });
});


