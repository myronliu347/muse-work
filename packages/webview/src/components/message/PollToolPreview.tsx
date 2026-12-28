import React from "react";
import type { ToolBlock } from "../../types";

/**
 * Poll card: the result of a Repl script that outlived the wait window.
 * Unlike the generic tool row it renders the full tool result (`result`), not
 * the one-line `shortResult` receipt ("repl-3 done").
 */
export function PollToolPreview({ toolBlock }: { toolBlock: ToolBlock }) {
  const output = String(toolBlock.result ?? "").trim();
  const error = toolBlock.error ? String(toolBlock.error) : "";

  return (
    <div className="repl-block poll-block" data-testid="poll-block">
      {output && (
        <pre className="repl-output" data-testid="poll-output">
          <code>{output}</code>
        </pre>
      )}
      {error && (
        <div className="repl-error" data-testid="poll-error">
          {error}
        </div>
      )}
    </div>
  );
}
