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
import { transformReplSource } from "./transform.js";
import { processToolResult } from "../utils/toolResultStorage.js";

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
  /** Images returned by nested tools (Read on an image, for example). */
  images?: Array<{ data: string; mediaType?: string }>;
  /** The script outlived the wait window and keeps running in the background. */
  dispatched?: boolean;
  backgroundId?: string;
}

/** How long a tool call waits before handing back a dispatch receipt. */
const DEFAULT_REPL_WAIT_MS = 10_000;
function replWaitMs(): number {
  const configured = Number(process.env.MUSE_REPL_WAIT_MS);
  if (Number.isFinite(configured) && configured > 0) {
    return Math.max(50, Math.min(60_000, configured));
  }
  return DEFAULT_REPL_WAIT_MS;
}

interface BackgroundScript {
  promise: Promise<ReplRunResult>;
  result?: ReplRunResult;
  createdAt: number;
}
const backgroundScripts = new Map<string, BackgroundScript>();
let backgroundSequence = 0;

/** Poll a dispatched script; the entry is dropped once its result is read. */
export function pollReplScript(id: string): {
  status: "running" | "done" | "unknown";
  result?: ReplRunResult;
} {
  const entry = backgroundScripts.get(id);
  if (!entry) return { status: "unknown" };
  if (!entry.result) return { status: "running" };
  backgroundScripts.delete(id);
  return { status: "done", result: entry.result };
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
  // A nested call reaches the pool, not `tools[]`: drop the request's declared
  // set so the tool manager's Code Mode gate does not reject it.
  const nestedContext = { ...context };
  delete nestedContext.declaredToolNames;

  const timeout = Math.min(
    REPL_MAX_TIMEOUT_MS,
    Math.max(1_000, options.timeout ?? REPL_DEFAULT_TIMEOUT_MS),
  );

  const logs: string[] = [];
  const calls: string[] = [];
  const images: Array<{ data: string; mediaType?: string }> = [];

  const session = getSessionContext(context);
  const { replContext, sandbox, wrapHostFn, makeContainer, makeLogObject } =
    session;

  const log = (...args: unknown[]) => {
    logs.push(args.map(formatValue).join(" "));
  };
  const wrappedLog = wrapHostFn(log);
  sandbox.self = makeLogObject(wrappedLog);
  sandbox.console = makeLogObject(wrappedLog);

  // Standard timers, exposed as numeric ids so no host object crosses the
  // boundary. They are cleared when this script settles.
  let timerSeq = 0;
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  const intervals = new Map<number, ReturnType<typeof setInterval>>();
  sandbox.setTimeout = wrapHostFn(
    (fn: unknown, ms?: unknown, ...args: unknown[]) => {
      const id = ++timerSeq;
      const handle = setTimeout(() => {
        timers.delete(id);
        (fn as (...a: unknown[]) => void)(...args);
      }, Number(ms) || 0);
      timers.set(id, handle);
      return id;
    },
  );
  sandbox.clearTimeout = wrapHostFn((id: unknown) => {
    const handle = timers.get(Number(id));
    if (handle) {
      clearTimeout(handle);
      timers.delete(Number(id));
    }
  });
  sandbox.setInterval = wrapHostFn((fn: unknown, ms?: unknown) => {
    const id = ++timerSeq;
    intervals.set(
      id,
      setInterval(
        () => (fn as (...a: unknown[]) => void)(),
        Number(ms) || 0,
      ),
    );
    return id;
  });
  sandbox.clearInterval = wrapHostFn((id: unknown) => {
    const handle = intervals.get(Number(id));
    if (handle) {
      clearInterval(handle);
      intervals.delete(Number(id));
    }
  });

  // `$` — run a shell command from a tagged template, through the same Bash
  // tool (and therefore the same permission/hook path). Interpolated values are
  // shell-quoted as one argument unless wrapped in `{ raw: value }`.
  const makeShell = vm.runInContext(
    `(host) => {
       const make = (base) => (strings, ...values) => {
         let opts = { ...base };
         const run = () => host(strings, values, opts);
         const thenable = {
           nothrow: () => { opts = { ...opts, nothrow: true }; return thenable; },
           timeout: (ms) => { opts = { ...opts, timeoutMs: ms }; return thenable; },
           then: (resolve, reject) => run().then(resolve, reject),
           catch: (reject) => run().catch(reject),
         };
         return thenable;
       };
       return make({});
     }`,
    replContext,
  ) as (host: (...args: unknown[]) => unknown) => (
    strings: unknown,
    ...values: unknown[]
  ) => PromiseLike<unknown>;
  const makeShellResult = vm.runInContext(
    `(data) => ({
       ...data,
       text: () => data.output,
       lines: () => data.output.split("\\n"),
       json: () => JSON.parse(data.output),
     })`,
    replContext,
  ) as (data: Record<string, unknown>) => unknown;

  const shellHost = async (
    strings: unknown,
    values: unknown,
    opts: unknown,
  ) => {
    const parts = Array.isArray(strings) ? strings : [String(strings)];
    const args = Array.isArray(values) ? values : [];
    const options = (opts ?? {}) as { nothrow?: boolean; timeoutMs?: number };
    let command = "";
    parts.forEach((part, index) => {
      command += String(part);
      if (index >= args.length) return;
      const value = args[index];
      if (value && typeof value === "object" && "__raw" in value) {
        command += String((value as { __raw: unknown }).__raw);
        return;
      }
      const text = typeof value === "string" ? value : String(value);
      command += `'${text.replace(/'/g, `'\\''`)}'`;
    });

    const result = await toolManager.execute(
      "Bash",
      {
        command,
        description: "Repl $ command",
        ...(options.timeoutMs ? { timeout: options.timeoutMs } : {}),
      },
      nestedContext,
    );
    const output = result.content ?? "";
    const exitCode =
      typeof result.metadata?.exitCode === "number"
        ? (result.metadata.exitCode as number)
        : result.success
          ? 0
          : 1;
    if (!result.success && !options.nothrow) {
      throw new Error(
        `${result.error || "command failed"}${output ? `\n${output}` : ""}`,
      );
    }
    return makeShellResult({
      stdout: output,
      stderr: "",
      exitCode,
      output,
      truncated: false,
    });
  };

  sandbox.$ = makeShell(shellHost as (...args: unknown[]) => unknown);
  sandbox.log = wrappedLog;
  sandbox.preview = wrapHostFn((value: unknown, limit?: unknown) => {
    const text = formatValue(value);
    const size =
      typeof limit === "number" && limit > 0 ? Math.floor(limit) : 2_000;
    return text.length <= size ? text : `${text.slice(0, size)}…`;
  });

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
      const result = await toolManager.execute(name, args ?? {}, nestedContext);
      if (!result.success) {
        throw new Error(result.error || result.content || `Tool ${name} failed`);
      }
      if (result.images?.length) images.push(...result.images);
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
  const toolsApi = toolsObject as Record<string, unknown>;
  // Context-created helpers so a returned array/object cannot leak the host
  // realm's prototypes into the sandbox.
  toolsApi.list = vm.runInContext(
    "(json) => () => JSON.parse(json)",
    replContext,
  )(JSON.stringify(tools.map((tool) => tool.name)));
  sandbox.describeTool = vm.runInContext(
    "(map) => (name) => map[name] ?? 'No such tool: ' + name",
    replContext,
  )(
    JSON.stringify(
      Object.fromEntries(
        tools.map((tool) => [
          tool.name,
          `${tool.name}: ${tool.config?.function?.description ?? ""}`,
        ]),
      ),
    ),
  );

  const execute = async (): Promise<ReplRunResult> => {
    try {
      // Lift top-level declarations to `globalThis` first, then wrap: the
      // wrapper makes top-level `await` legal, and the lift lets the next
      // script see what this one declared.
      const transformed = transformReplSource(code);
      delete sandbox.__repl_return__;
      const wrapped = `(async () => {
        try {
          ${transformed.code}
        } catch (error) {
          if (error && error.__replReturn === true) {
            globalThis.__repl_return__ = error.value;
            return;
          }
          throw error;
        }
      })()`;
      const script = new vm.Script(wrapped, { filename: "repl-script.js" });
      const completion = script.runInContext(replContext, {
        timeout: Math.min(timeout, REPL_SYNC_TIMEOUT_MS),
      });
      // Wait for the wrapper itself first: a `return await …` only assigns
      // `__repl_return__` once the awaited call settles.
      const completionValue = await withTimeout(
        Promise.resolve(completion),
        timeout,
        context.abortSignal,
      );
      const returned = Object.prototype.hasOwnProperty.call(
        sandbox,
        "__repl_return__",
      )
        ? sandbox.__repl_return__
        : completionValue;
      const resolved =
        returned && typeof (returned as Promise<unknown>).then === "function"
          ? await withTimeout(
              returned as Promise<unknown>,
              timeout,
              context.abortSignal,
            )
          : returned;

      const parts = [...logs];
      const rendered = formatValue(resolved);
      if (rendered) parts.push(rendered);
      return {
        ok: true,
        output: processToolResult(
          parts.join("\n"),
          REPL_MAX_OUTPUT_CHARS,
          "repl",
        ),
        calls,
        ...(images.length > 0 ? { images } : {}),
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
        ...(images.length > 0 ? { images } : {}),
      };
    } finally {
      for (const handle of timers.values()) clearTimeout(handle);
      for (const handle of intervals.values()) clearInterval(handle);
      timers.clear();
      intervals.clear();
    }
  };

  // A script that outlives the fixed wait window keeps running: the call
  // returns a receipt instead of blocking the turn, and `Poll` reads the result
  // later. This is upstream's dispatch semantics, reduced to one wait window.
  const waitMs = replWaitMs();
  const execution = execute();
  let waitTimer: ReturnType<typeof setTimeout> | undefined;
  const waitPromise = new Promise<{ kind: "wait" }>((resolve) => {
    waitTimer = setTimeout(() => resolve({ kind: "wait" }), waitMs);
    waitTimer.unref?.();
  });
  const outcome = await Promise.race([
    execution.then((result) => ({ kind: "done" as const, result })),
    waitPromise,
  ]);
  if (waitTimer) clearTimeout(waitTimer);

  if (outcome.kind === "done") return outcome.result;

  const id = `repl-${++backgroundSequence}`;
  const entry: BackgroundScript = { promise: execution, createdAt: Date.now() };
  entry.promise.then(
    (result) => {
      entry.result = result;
    },
    () => {
      entry.result = {
        ok: false,
        output: "",
        error: "background script failed",
        calls,
      };
    },
  );
  backgroundScripts.set(id, entry);
  return {
    ok: true,
    output: `(dispatched #${id}) The script is still running; read its result with the Poll tool.`,
    calls,
    dispatched: true,
    backgroundId: id,
  };
}
