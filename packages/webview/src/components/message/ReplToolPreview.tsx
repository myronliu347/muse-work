import React from "react";
import type { ToolBlock } from "../../types";

/** The one-line description the model wrote for the script, if any. */
function scriptParams(toolBlock: ToolBlock): {
  code: string;
  description: string;
} {
  if (!toolBlock.parameters) return { code: "", description: "" };
  try {
    const parsed = JSON.parse(toolBlock.parameters) as Record<string, unknown>;
    return {
      code: typeof parsed.code === "string" ? parsed.code : "",
      description:
        typeof parsed.description === "string" ? parsed.description : "",
    };
  } catch {
    // Streaming parameters are incomplete JSON; fall back to the compact row.
    return { code: toolBlock.compactParams || "", description: "" };
  }
}

/**
 * Repl card: the script that ran (the model's own source) and what it returned.
 * Nested tool calls are already summarised in the row (`Repl · Read, Grep`);
 * their individual cards stay out of the transcript by design.
 */
export function ReplToolPreview({ toolBlock }: { toolBlock: ToolBlock }) {
  const { code, description } = scriptParams(toolBlock);
  const output = String(toolBlock.result ?? "").trim();
  const error = toolBlock.error ? String(toolBlock.error) : "";

  return (
    <div className="repl-block" data-testid="repl-block">
      {description && (
        <div className="repl-description" data-testid="repl-description">
          {description}
        </div>
      )}
      {code && (
        <pre className="repl-code" data-testid="repl-code">
          <code>{code}</code>
        </pre>
      )}
      {output && (
        <pre className="repl-output" data-testid="repl-output">
          <code>{output}</code>
        </pre>
      )}
      {error && (
        <div className="repl-error" data-testid="repl-error">
          {error}
        </div>
      )}
    </div>
  );
}
