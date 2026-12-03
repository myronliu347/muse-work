import type { ToolPlugin, ToolResult } from "./types.js";
import { pollReplScript } from "../repl/replRuntime.js";

const POLL_DESCRIPTION =
  "Read the result of a Repl script that answered with a `(dispatched #N)` receipt. Call it with the id from that receipt; if the script is still running it says so, and the entry is consumed once the result is returned.";

export const pollTool: ToolPlugin = {
  name: "Poll",
  isConcurrencySafe: true,
  config: {
    type: "function",
    function: {
      name: "Poll",
      description: POLL_DESCRIPTION,
      parameters: {
        type: "object",
        properties: {
          id: {
            type: "string",
            description: "The id from the Repl dispatch receipt (`repl-N`).",
          },
        },
        required: ["id"],
      },
    },
  },
  prompt: () => POLL_DESCRIPTION,
  execute: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const id = typeof args.id === "string" ? args.id : "";
    if (!id) {
      return { success: false, content: "", error: "Poll: missing `id`" };
    }
    const polled = pollReplScript(id);
    if (polled.status === "unknown") {
      return {
        success: false,
        content: "",
        error: `Poll: no dispatched script with id "${id}" (already read or expired)`,
      };
    }
    if (polled.status === "running") {
      return {
        success: true,
        content: `Script ${id} is still running.`,
        shortResult: `${id} running`,
      };
    }
    const result = polled.result!;
    return {
      success: result.ok,
      content: result.output,
      ...(result.ok ? {} : { error: result.error || "script failed" }),
      ...(result.images?.length ? { images: result.images } : {}),
      shortResult: `${id} done`,
    };
  },
};
