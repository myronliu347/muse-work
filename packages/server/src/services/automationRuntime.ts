import fs from "node:fs";
import { DEFAULT_ACTIVE_MODEL_ID } from "@muse-work/provider";
import type { SessionRunner } from "./sessionRunner/index.js";
import type { SessionStore } from "./sessionStore.js";
import type { WsHub } from "./wsHub.js";
import {
  type Automation,
  type AutomationRun,
  type AutomationStore,
  type AutomationTrigger,
} from "./automationStore.js";
import type { Issue, IssueStore, IssueStoreEvent } from "./issue/index.js";
import {
  cronMatchesLocal,
  latestCronOccurrence,
} from "./scheduleCompile.js";

function isInterruptedResult(result: { ok: boolean; error?: string }): boolean {
  if (result.ok) return false;
  const error = (result.error ?? "").trim();
  if (!error) return true;
  return /interrupt|aborted|中断/i.test(error);
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatTickMinute(at: Date): string {
  return `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}T${pad2(at.getHours())}:${pad2(at.getMinutes())}`;
}

const ISSUE_DESCRIPTION_MAX = 2000;

function buildRunPrompt(
  automation: Automation,
  run: AutomationRun,
  issue?: Issue,
): string {
  let prefix: string;
  if (run.trigger.type === "issue") {
    const info = run.trigger.issue;
    const description = (issue?.description ?? "").slice(
      0,
      ISSUE_DESCRIPTION_MAX,
    );
    prefix = [
      "触发：Issue",
      `ID：${info?.id ?? ""}`,
      `标题：${info?.title ?? ""}`,
      `状态：${info?.status ?? ""}`,
      `类型：${info?.type ?? ""}`,
      "描述：",
      description,
    ].join("\n");
  } else if (run.trigger.type === "cron") {
    prefix = `触发：定时 ${new Date(run.trigger.firedAt).toISOString()}`;
  } else if (run.trigger.type === "once") {
    prefix = "触发：单次";
  } else {
    prefix = "触发：手动";
  }
  return `${prefix}\n\n---\n${automation.prompt}`;
}

function issueTriggerMatches(
  trigger: AutomationTrigger,
  event: string,
): boolean {
  if (trigger.type !== "issue") return false;
  return (trigger.events as string[]).includes(event);
}

export function createAutomationRuntime(options: {
  store: AutomationStore;
  hub: WsHub;
  sessions: SessionStore;
  runner: SessionRunner;
  home: string;
  now?: () => Date;
  issueStore?: IssueStore;
  startSession?: (args: {
    automation: Automation;
    run: AutomationRun;
  }) => Promise<string | undefined>;
  onRunSettled?: (run: AutomationRun, automation: Automation) => void;
}): {
  enqueue(
    automationId: string,
    trigger: AutomationRun["trigger"],
  ): AutomationRun | undefined;
  stopRun(runId: string): Promise<AutomationRun | undefined>;
  handleTurnSettled(
    sessionId: string,
    result: { ok: boolean; error?: string },
  ): void;
  tick(): void;
  start(): void;
  stop(): void;
} {
  const { store, hub, sessions, runner } = options;
  const now = () => options.now?.() ?? new Date();

  async function defaultStartSession(args: {
    automation: Automation;
    run: AutomationRun;
  }): Promise<string | undefined> {
    if (store.getRun(args.run.id)?.status !== "running") {
      return undefined;
    }
    const workdir = args.automation.workdir;
    if (!workdir || !fs.existsSync(workdir)) {
      if (store.getRun(args.run.id)?.status !== "running") {
        return undefined;
      }
      const failed = store.patchRun(args.run.id, {
        status: "failed",
        error: "workdir",
        endedAt: now().getTime(),
      });
      broadcast();
      notifySettled(args.automation, failed);
      return undefined;
    }
    const session = sessions.create({
      origin: "automation",
      workdir,
      permissionMode: "bypassPermissions",
      title: `自动化 · ${args.automation.name}`,
      agentName: args.automation.agentName,
      model: args.automation.model ?? DEFAULT_ACTIVE_MODEL_ID,
    });
    runner.setSessionPolicy?.(session.id, {
      // AskUserQuestion 在 bypassPermissions 下仍会等人回答，无人值守会一直停在执行中。
      disallowedTools: ["Workflow", "AskUserQuestion"],
    });
    store.patchRun(args.run.id, { sessionId: session.id });
    broadcast();
    if (store.getRun(args.run.id)?.status !== "running") {
      try {
        await runner.abortMessage(session.id);
      } catch {
        /* already stopped */
      }
      return session.id;
    }
    const issue =
      args.run.trigger.type === "issue" && args.run.trigger.issue
        ? options.issueStore?.getIssue(args.run.trigger.issue.id)
        : undefined;
    await runner.sendMessage(
      session.id,
      buildRunPrompt(args.automation, args.run, issue),
    );
    return session.id;
  }

  const startSession = options.startSession ?? defaultStartSession;

  store.failStaleRunning("进程退出");

  let lastTickMinute: string | undefined;
  let catchUpPending = true;
  let timer: ReturnType<typeof setInterval> | undefined;
  let unsubscribeIssues: (() => void) | undefined;

  function broadcast(): void {
    hub.broadcastAll({ type: "automation:changed" });
  }

  function notifySettled(
    automation: Automation,
    run: AutomationRun | undefined,
  ): void {
    if (!run || run.status === "running") return;
    options.onRunSettled?.(run, automation);
  }

  function enqueue(
    automationId: string,
    trigger: AutomationRun["trigger"],
  ): AutomationRun | undefined {
    const automation = store.get(automationId);
    if (!automation || !automation.enabled) {
      return undefined;
    }

    const startedAt = now().getTime();
    const id = crypto.randomUUID();

    if (automation.mode === "remind") {
      const run = store.addRun({
        id,
        automationId,
        status: "succeeded",
        trigger: { ...trigger },
        startedAt,
        endedAt: startedAt,
      });
      broadcast();
      notifySettled(automation, run);
      return run;
    }

    if (store.hasRunning(automationId)) {
      const run = store.addRun({
        id,
        automationId,
        status: "skipped",
        skipReason: "rule_running",
        trigger: { ...trigger },
        startedAt,
        endedAt: startedAt,
      });
      broadcast();
      notifySettled(automation, run);
      return run;
    }

    if (store.countRunning() >= 2) {
      const run = store.addRun({
        id,
        automationId,
        status: "skipped",
        skipReason: "global_concurrency",
        trigger: { ...trigger },
        startedAt,
        endedAt: startedAt,
      });
      broadcast();
      notifySettled(automation, run);
      return run;
    }

    const run = store.addRun({
      id,
      automationId,
      status: "running",
      trigger: { ...trigger },
      startedAt,
    });
    broadcast();
    void Promise.resolve(startSession({ automation, run }))
      .then(async (sessionId) => {
        const current = store.getRun(run.id);
        if (!current || current.status !== "running") {
          if (sessionId) {
            try {
              await runner.abortMessage(sessionId);
            } catch {
              /* already stopped */
            }
          }
          return;
        }
        if (sessionId) {
          store.patchRun(run.id, { sessionId });
          broadcast();
        }
      })
      .catch((err: unknown) => {
        const current = store.getRun(run.id);
        if (!current || current.status !== "running") return;
        const message = err instanceof Error ? err.message : String(err);
        const failed = store.patchRun(run.id, {
          status: "failed",
          error: message,
          endedAt: now().getTime(),
        });
        broadcast();
        notifySettled(automation, failed);
      });
    return run;
  }

  async function stopRun(runId: string): Promise<AutomationRun | undefined> {
    const run = store.getRun(runId);
    if (!run) return undefined;
    if (run.status !== "running") return run;
    if (run.sessionId) {
      try {
        await runner.abortMessage(run.sessionId);
      } catch {
        /* mark stopped even if abort already finished */
      }
    }
    const patched = store.patchRun(runId, {
      status: "stopped",
      endedAt: now().getTime(),
    });
    broadcast();
    const automation = store.get(run.automationId);
    if (automation) notifySettled(automation, patched);
    return patched;
  }

  function handleTurnSettled(
    sessionId: string,
    result: { ok: boolean; error?: string },
  ): void {
    for (const automation of store.list()) {
      const run = store
        .listRuns(automation.id)
        .find((entry) => entry.status === "running" && entry.sessionId === sessionId);
      if (!run) continue;
      const status = result.ok
        ? "succeeded"
        : isInterruptedResult(result)
          ? "stopped"
          : "failed";
      const patched = store.patchRun(run.id, {
        status,
        ...(status === "failed" && result.error ? { error: result.error } : {}),
        endedAt: now().getTime(),
      });
      broadcast();
      notifySettled(automation, patched);
      return;
    }
  }

  function onIssueEvent(payload: IssueStoreEvent): void {
    const firedAt = now().getTime();
    const events: string[] = [];
    if (payload.type === "created") {
      events.push("created", payload.issue.status);
    } else if (payload.type === "reopened") {
      events.push("reopened");
    } else if (payload.type === "status") {
      events.push(payload.issue.status);
    } else {
      return;
    }
    for (const automation of store.list()) {
      if (!automation.enabled) continue;
      const matched = automation.triggers.some((trigger) =>
        events.some((event) => issueTriggerMatches(trigger, event)),
      );
      if (!matched) continue;
      enqueue(automation.id, {
        type: "issue",
        firedAt,
        issue: {
          id: payload.issue.id,
          title: payload.issue.title,
          status: payload.issue.status,
          type: payload.issue.type,
        },
      });
    }
  }

  unsubscribeIssues = options.issueStore?.subscribe(onIssueEvent);

  function tick(): void {
    const at = now();
    const minute = formatTickMinute(at);
    if (lastTickMinute !== undefined && minute <= lastTickMinute) {
      return;
    }
    lastTickMinute = minute;
    const ts = at.getTime();
    const catchUp = catchUpPending;
    catchUpPending = false;

    for (const automation of store.list()) {
      if (!automation.enabled) continue;
      const runs = store.listRuns(automation.id);
      const armedMinute = formatTickMinute(new Date(automation.updatedAt));
      const missed: {
        current?: {
          occurrenceAt: number;
          trigger: AutomationRun["trigger"];
          onceIndex?: number;
        };
      } = {};

      let triggersChanged = false;
      const nextTriggers = automation.triggers.map((trigger, index) => {
        if (trigger.type === "cron") {
          if (cronMatchesLocal(trigger.expr, at)) {
            const alreadyFiredThisMinute = runs.some(
              (run) =>
                run.trigger.type === "cron" &&
                run.trigger.expr === trigger.expr &&
                formatTickMinute(new Date(run.trigger.firedAt)) === minute,
            );
            if (!alreadyFiredThisMinute) {
              enqueue(automation.id, {
                type: "cron",
                firedAt: ts,
                expr: trigger.expr,
              });
            }
            return trigger;
          }
          if (catchUp) {
            const occurrence = latestCronOccurrence(trigger.expr, at);
            if (occurrence) {
              const occurrenceMinute = formatTickMinute(occurrence);
              const alreadyFired = runs.some(
                (run) =>
                  run.trigger.type === "cron" &&
                  run.trigger.expr === trigger.expr &&
                  formatTickMinute(new Date(run.trigger.firedAt)) ===
                    occurrenceMinute,
              );
              if (
                occurrenceMinute < minute &&
                occurrenceMinute >= armedMinute &&
                !alreadyFired &&
                (missed.current === undefined ||
                  occurrence.getTime() > missed.current.occurrenceAt)
              ) {
                missed.current = {
                  occurrenceAt: occurrence.getTime(),
                  trigger: {
                    type: "cron",
                    firedAt: occurrence.getTime(),
                    expr: trigger.expr,
                  },
                };
              }
            }
          }
          return trigger;
        }
        if (trigger.type === "once") {
          if (trigger.firedAt !== undefined) return trigger;
          const atMinute = formatTickMinute(new Date(trigger.at));
          if (atMinute === minute) {
            enqueue(automation.id, { type: "once", firedAt: ts });
            triggersChanged = true;
            return { ...trigger, firedAt: ts };
          }
          if (
            catchUp &&
            atMinute < minute &&
            atMinute >= armedMinute &&
            (missed.current === undefined ||
              trigger.at > missed.current.occurrenceAt)
          ) {
            missed.current = {
              occurrenceAt: trigger.at,
              trigger: { type: "once", firedAt: ts },
              onceIndex: index,
            };
          }
        }
        return trigger;
      });

      if (missed.current) {
        enqueue(automation.id, missed.current.trigger);
        if (missed.current.onceIndex !== undefined) {
          const fired = nextTriggers[missed.current.onceIndex];
          if (fired?.type === "once") {
            nextTriggers[missed.current.onceIndex] = { ...fired, firedAt: ts };
            triggersChanged = true;
          }
        }
      }

      if (triggersChanged) {
        store.update(automation.id, { triggers: nextTriggers });
      }
    }
  }

  function start(): void {
    if (timer) return;
    tick();
    timer = setInterval(() => {
      tick();
    }, 15_000);
    timer.unref?.();
  }

  function stop(): void {
    unsubscribeIssues?.();
    unsubscribeIssues = undefined;
    if (!timer) return;
    clearInterval(timer);
    timer = undefined;
  }

  return { enqueue, stopRun, handleTurnSettled, tick, start, stop };
}
