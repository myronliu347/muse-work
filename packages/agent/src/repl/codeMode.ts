/**
 * Code Mode: the core file/shell tools are declared inside the Repl tool
 * instead of as flat tools. The model then sees `Repl` plus everything else,
 * and has to compose the core operations as a script.
 *
 * Only these names move: the task tools, skills, subagents, web fetch, MCP and
 * custom tools stay flat, because they are either not script-friendly or carry
 * their own UI/permission semantics.
 */
export const REPL_POOLED_TOOL_NAMES = [
  "Read",
  "Write",
  "Edit",
  "Bash",
  "Grep",
  "Glob",
] as const;

const REPL_POOLED = new Set<string>(REPL_POOLED_TOOL_NAMES);

export function isReplPooledTool(name: string): boolean {
  return REPL_POOLED.has(name);
}
