import type { ToolPlugin, ToolResult, ToolContext } from "./types.js";
import { REPL_TOOL_NAME } from "../constants/tools.js";
import {
  REPL_DEFAULT_TIMEOUT_MS,
  REPL_MAX_TIMEOUT_MS,
  runReplScript,
} from "../repl/replRuntime.js";

const REPL_DESCRIPTION = `Run JavaScript in this session's REPL, where the tools the agent can call are globals. Compose a whole sequence of tool calls in one script instead of one model round-trip per call.

- \`await tools.<name>(args)\` — call a tool with its own arguments object (e.g. \`await tools.Read({ file_path: "/repo/a.ts" })\`). The bare global \`await Read(args)\` is the same call.
- The value is the tool's result text. A failed call throws, so wrap it in try/catch if the script should continue.
- \`self.log(...)\` (and \`console.log\`) writes a line into the result; \`return <value>\` hands a value back.
- Top-level \`await\` and \`return\` work. There is no \`import\`, \`require\` or \`process\`.
- Top-level declarations (\`const\`, \`let\`, \`var\`, functions, classes) persist across calls in this session — not across a restart or compaction. Keep what you will reuse.
- \`await $\`command \${value}\`\` runs a shell command (Bash tool, same permissions). Interpolated values are quoted as one argument; \`{ raw: value }\` splices raw. It throws on failure unless you use \`.nothrow()\`; \`.timeout(ms)\` sets the command timeout.
- \`preview(value, n?)\` cuts a long string to the first n characters (default 2000); \`tools.list()\` and \`describeTool(name)\` help find tools.
- A script that outlives the wait window answers with a \`(dispatched #N)\` receipt; read it later with the \`Poll\` tool (id included in the receipt), do not run the script again.
- Code Mode: when enabled, Read / Write / Edit / Bash / Grep / Glob and connected MCP tools are not declared as flat tools; this script entrance is the only way to call them (\`tools.Read\`, …). The current pool is announced in the conversation, and \`tools.list()\` always returns it. Other tools stay flat.
- Every nested call still goes through the normal permission check and can be denied.`;

export const replTool: ToolPlugin = {
  name: REPL_TOOL_NAME,
  isConcurrencySafe: false,
  config: {
    type: "function",
    function: {
      name: REPL_TOOL_NAME,
      description: REPL_DESCRIPTION,
      parameters: {
        type: "object",
        properties: {
          code: {
            type: "string",
            description:
              "JavaScript to run. It may `await` tool calls and `return` a value.",
          },
          description: {
            type: "string",
            description:
              "Clear, concise description of what this script does in 5-10 words.",
          },
          timeout: {
            type: "number",
            description: `Wall-clock ceiling for the script, in ms. Default ${REPL_DEFAULT_TIMEOUT_MS}, max ${REPL_MAX_TIMEOUT_MS}.`,
          },
        },
        required: ["code"],
      },
    },
  },

  prompt: () => REPL_DESCRIPTION,

  execute: async (
    args: Record<string, unknown>,
    context: ToolContext,
  ): Promise<ToolResult> => {
    const code = typeof args.code === "string" ? args.code : "";
    if (code.trim().length === 0) {
      return {
        success: false,
        content: "",
        error: `${REPL_TOOL_NAME}: missing required parameter "code"`,
      };
    }

    const result = await runReplScript({
      code,
      timeout: typeof args.timeout === "number" ? args.timeout : undefined,
      context,
    });

    const summary =
      result.calls.length > 0
        ? `Repl · ${result.calls.join(", ")}`
        : "Repl";

    if (!result.ok) {
      return {
        success: false,
        content: result.output,
        error: result.error || `${REPL_TOOL_NAME} script failed`,
        shortResult: "failed",
      };
    }

    return {
      success: true,
      content: result.output,
      ...(result.images?.length ? { images: result.images } : {}),
      shortResult: result.dispatched ? "dispatched" : summary,
    };
  },

  formatCompactParams: (params: Record<string, unknown>) => {
    const description = params.description;
    return typeof description === "string" ? description : "";
  },
};
