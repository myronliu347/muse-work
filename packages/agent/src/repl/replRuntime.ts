/**
 * Phase-1 REPL runtime.
 *
 * A deliberately small subset of upstream's REPL: run one JavaScript script per
 * tool call, expose the session's tools as async globals, and return what the
 * script logged plus its return value. It does not hide core tools (no Code
 * Mode) and does not implement `$`. The vm context is cached per session, so
 * explicit globals (`globalThis.x = …`) survive to the next call; top-level
 * `var` / `let` / `const` / function declarations do not, because each script
 * runs inside its own async wrapper (which is how top-level `return` works).
 * Persisting declarations needs the source rewrite upstream does with acorn.
 *
 * Security note: Node's `vm` is not a security boundary. The context blocks
 * `require` / `process` / dynamic code generation, and every nested tool call
 * goes through the normal permission check, but host functions are still
 * reachable from the sandbox in principle. The feature is therefore off by
 * default (`enableRepl`) and documented as experimental.
 */
import * as vm from "node:vm";
import type { ToolContext, ToolPlugin } from "../tools/types.js";
import { logger } from "../utils/globalLogger.js";

/** Default wall clock for one script; the tool passes its own value through. */
export const REPL_DEFAULT_TIMEOUT_MS = 30_000;
export const REPL_MAX_TIMEOUT_MS = 120_000;
/** Sync-only ceiling for the vm itself (CPU loops); async waits are not counted. */
const REPL_SYNC_TIMEOUT_MS = 5_000;
/** Head + tail keep the useful parts of a long result. */
const REPL_MAX_OUTPUT_CHARS = 30_000;

/** Tools a script may not call (recursion, UI, or agent orchestration). */
const NON_SCRIPTABLE_TOOLS = new Set(["Repl", "Agent", "AskUserQuestion"]);

export interface ReplRunOptions {
  code: string;
  timeout?: number;
  context: ToolContext;
}

export interface ReplRunResult {
  ok: boolean;
  output: string;
  error?: string;
  /** Names of the tools the script actually called, in order. */
  calls: string[];
}

/**
 * One vm context per session. Keyed by a session-owned object (the message
 * manager, else the tool manager) so it dies with the agent instead of leaking
 * one context per process.
 */
interface ReplSessionContext {
  replContext: vm.Context;
  sandbox: Record<string, unknown>;
  wrapHostFn: (
    fn: (...args: unknown[]) => unknown,
  ) => (...args: unknown[]) => unknown;
  makeContainer: () => Record<string, unknown>;
  makeLogObject: (
    log: (...args: unknown[]) => void,
  ) => Record<string, unknown>;
  toolNames: Set<string>;
}

const sessionContexts = new WeakMap<object, ReplSessionContext>();

function createSessionContext(): ReplSessionContext {
  const sandbox: Record<string, unknown> = {};
  const replContext = vm.createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false },
  });

  // Hardening: a host function exposed directly leaks the host realm's
  // `Function` through `.constructor`, and `codeGeneration: false` does not
  // cover that. Every host function is wrapped by a *context-created* arrow, and
  // containers the script can touch are created inside the context too, so the
  // only constructors reachable from the script are the context's own (where
  // string code generation is disabled). `globalThis.constructor` is shadowed
  // for the same reason. This is still not a security boundary, just the
  // cheapest way to close the obvious escapes.
  const wrapHostFn = vm.runInContext(
    "(fn) => (...args) => fn(...args)",
    replContext,
  ) as ReplSessionContext["wrapHostFn"];
  const makeContainer = vm.runInContext(
    "() => Object.create(null)",
    replContext,
  ) as ReplSessionContext["makeContainer"];
  const makeLogObject = vm.runInContext(
    "(log) => { const f = (...a) => log(...a); return { log: f, info: f, warn: f, error: f }; }",
    replContext,
  ) as ReplSessionContext["makeLogObject"];

  Object.defineProperty(sandbox, "constructor", {
    value: undefined,
    configurable: true,
    writable: true,
  });

  return {
    replContext,
    sandbox,
    wrapHostFn,
    makeContainer,
    makeLogObject,
    toolNames: new Set(),
  };
}

function getSessionContext(context: ToolContext): ReplSessionContext {
  const key = (context.messageManager ?? context.toolManager) as
    | object
    | undefined;
  if (!key) return createSessionContext();

  const existing = sessionContexts.get(key);
  if (existing) return existing;

  const created = createSessionContext();
  sessionContexts.set(key, created);
  return created;
}

function formatValue(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (value === null) return "null";
  try {
    const seen = new WeakSet<object>();
    return JSON.stringify(
      value,
      (_key, candidate: unknown) => {
        if (typeof candidate === "bigint") return candidate.toString();
        if (typeof candidate === "object" && candidate !== null) {
          if (seen.has(candidate)) return "[Circular]";
          seen.add(candidate);
        }
        return candidate;
      },
      2,
    );
  } catch {
    try {
      return String(value);
    } catch {
      return "[unserializable]";
    }
  }
}

function capOutput(text: string): string {
  if (text.length <= REPL_MAX_OUTPUT_CHARS) return text;
  const head = Math.floor(REPL_MAX_OUTPUT_CHARS * 0.7);
  const tail = REPL_MAX_OUTPUT_CHARS - head;
  const elided = text.length - head - tail;
  return `${text.slice(0, head)}\n... [${elided} chars elided] ...\n${text.slice(-tail)}`;
}

function isIdentifier(name: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name);
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      fn();
    };
    const timer = setTimeout(
      () => finish(() => reject(new Error(`Repl script timed out after ${timeoutMs}ms`))),
      timeoutMs,
    );
    const onAbort = () => finish(() => reject(new Error("Repl script aborted")));
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    );
  });
}

/**
 * Run one script. The session's callable tools become `tools.<name>` and, when
 * the name is a valid identifier, bare globals of the same name.
 */
export async function runReplScript(
  options: ReplRunOptions,
): Promise<ReplRunResult> {
  const { code, context } = options;
  const toolManager = context.toolManager;
  if (!toolManager) {
    return { ok: false, output: "", error: "tool manager unavailable", calls: [] };
  }

  const timeout = Math.min(
    REPL_MAX_TIMEOUT_MS,
    Math.max(1_000, options.timeout ?? REPL_DEFAULT_TIMEOUT_MS),
  );

  const logs: string[] = [];
  const calls: string[] = [];

  const session = getSessionContext(context);
  const { replContext, sandbox, wrapHostFn, makeContainer, makeLogObject } =
    session;

  const log = (...args: unknown[]) => {
    logs.push(args.map(formatValue).join(" "));
  };
  const wrappedLog = wrapHostFn(log);
  sandbox.self = makeLogObject(wrappedLog);
  sandbox.console = makeLogObject(wrappedLog);

  // The tools this call may reach: everything the agent can call flat, minus
  // the ones that would recurse into the tool loop or need a human.
  const tools = toolManager
    .list()
    .filter((tool: ToolPlugin) => !NON_SCRIPTABLE_TOOLS.has(tool.name));

  // Drop the previous call's bare globals first: a tool removed since then
  // must not stay callable in the persistent context.
  for (const name of session.toolNames) {
    if (isIdentifier(name)) delete sandbox[name];
  }
  session.toolNames.clear();

  const toolsObject = makeContainer();
  for (const tool of tools) {
    const name = tool.name;
    const call = async (args?: Record<string, unknown>) => {
      if (context.abortSignal?.aborted) {
        throw new Error("Repl script aborted");
      }
      calls.push(name);
      const result = await toolManager.execute(name, args ?? {}, context);
      if (!result.success) {
        throw new Error(result.error || result.content || `Tool ${name} failed`);
      }
      return result.content;
    };
    const wrapped = wrapHostFn(
      call as (...args: unknown[]) => unknown,
    );
    toolsObject[name] = wrapped;
    session.toolNames.add(name);
    if (isIdentifier(name)) {
      sandbox[name] = wrapped;
    }
  }
  sandbox.tools = toolsObject;

  try {
    const wrapped = `(async () => {\n${code}\n})()`;
    const script = new vm.Script(wrapped, { filename: "repl-script.js" });
    const value = script.runInContext(replContext, {
      timeout: Math.min(timeout, REPL_SYNC_TIMEOUT_MS),
    });
    const resolved = await withTimeout(
      Promise.resolve(value),
      timeout,
      context.abortSignal,
    );

    const parts = [...logs];
    const rendered = formatValue(resolved);
    if (rendered) parts.push(rendered);
    return {
      ok: true,
      output: capOutput(parts.join("\n")),
      calls,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger?.debug("Repl script failed", { error: message });
    const parts = [...logs];
    if (parts.length > 0) parts.push(`Error: ${message}`);
    return {
      ok: false,
      output: parts.join("\n"),
      error: message,
      calls,
    };
  }
}
