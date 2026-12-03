/**
 * Phase-1 Repl smoke test against a real model.
 *
 * Usage (from this worktree's root):
 *   MUSE_ENABLE_REPL=1 npx tsx scripts/repl-smoke.ts \
 *     "用 Repl 一次读完 package.json 和 README.md，告诉我各自的字符数"
 *
 * The agent reads the usual Muse configuration (`~/.muse-work/settings.json`,
 * project settings, or MUSE_* env). It prints the assistant text and every tool
 * block it ran, so a Repl script's nested calls are visible.
 */
import { Agent } from "../packages/agent/src/index.js";

const prompt =
  process.argv.slice(2).join(" ").trim() ||
  "Use the Repl tool to read package.json and README.md in one script and return both character counts.";

async function main(): Promise<void> {
  if (process.env.MUSE_ENABLE_REPL !== "1") {
    console.error("Set MUSE_ENABLE_REPL=1 so the Repl tool is registered.");
    process.exitCode = 1;
    return;
  }

  const agent = await Agent.create({
    workdir: process.env.MUSE_SMOKE_WORKDIR ?? process.cwd(),
    callbacks: {
      onContentDelta: (delta: string) => process.stdout.write(delta),
    },
  });

  try {
    await agent.sendMessage(prompt);
    process.stdout.write("\n");

    console.log("\n--- tool blocks ---");
    for (const message of agent.messages) {
      for (const block of message.blocks) {
        if (block.type !== "tool") continue;
        console.log(
          `- ${block.name} [${block.stage ?? "?"}] ${block.shortResult ?? ""}`,
        );
        if (block.name === "Repl" && block.result) {
          console.log(
            String(block.result)
              .split("\n")
              .map((line) => `    ${line}`)
              .join("\n"),
          );
        }
      }
    }
  } finally {
    await agent.destroy();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
