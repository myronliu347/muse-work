import fs from "node:fs";
import path from "node:path";
import {
  AGENT_TOOL_NAME,
  ASK_USER_QUESTION_TOOL_NAME,
  LSP_TOOL_NAME,
  TASK_CREATE_TOOL_NAME,
  TASK_GET_TOOL_NAME,
  TASK_LIST_TOOL_NAME,
  TASK_STOP_TOOL_NAME,
  TASK_UPDATE_TOOL_NAME,
  WORKFLOW_TOOL_NAME,
} from "@muse-work/agent/constants";
import { resolveScenarioModel } from "../agentConfig.js";
import type { Session, SessionStore } from "../sessionStore.js";

/**
 * Tools the assistant must not have. Everything else the runtime registers is
 * available — including Repl/Poll, so Code Mode applies to the assistant too.
 * This is a runtime-only policy: it is never written to sessions.json.
 */
export const ASSISTANT_DISALLOWED_TOOLS = [
  AGENT_TOOL_NAME,
  WORKFLOW_TOOL_NAME,
  ASK_USER_QUESTION_TOOL_NAME,
  LSP_TOOL_NAME,
  TASK_CREATE_TOOL_NAME,
  TASK_GET_TOOL_NAME,
  TASK_UPDATE_TOOL_NAME,
  TASK_LIST_TOOL_NAME,
  TASK_STOP_TOOL_NAME,
] as const;

export const ASSISTANT_TITLE = "小盏";

/**
 * The assistant's working directory. Dev uses a separate folder so its
 * learned rules/skills and transcript never mix with a production install;
 * MUSE_ASSISTANT_WORKDIR overrides both for tests or custom setups.
 */
export function resolveAssistantWorkdir(home: string): string {
  const override = process.env.MUSE_ASSISTANT_WORKDIR?.trim();
  if (override) {
    return path.isAbsolute(override) ? override : path.join(home, override);
  }
  const devHome =
    Boolean(process.env.MUSE_HOME_DIR) &&
    process.env.MUSE_HOME_DIR !== ".muse-work";
  return path.join(home, devHome ? "dev-assistant-chat" : "assistant-chat");
}

export function ensureAssistantSession(
  store: SessionStore,
  args: { home: string },
): Session {
  const model = resolveScenarioModel("assistant", args.home);
  const workdir = resolveAssistantWorkdir(args.home);
  fs.mkdirSync(workdir, { recursive: true });
  const existing = store.list().find((session) => session.origin === "assistant");
  if (existing) {
    const workdirOk = existing.workdir === workdir;
    const titleOk = existing.title === ASSISTANT_TITLE;
    const modelOk = existing.model === model;
    if (titleOk && modelOk && workdirOk) {
      return existing;
    }
    return (
      store.update(existing.id, {
        ...(workdirOk ? {} : { workdir }),
        ...(titleOk ? {} : { title: ASSISTANT_TITLE }),
        ...(modelOk ? {} : { model }),
      }) ?? existing
    );
  }
  return store.create({
    origin: "assistant",
    workdir,
    permissionMode: "bypassPermissions",
    title: ASSISTANT_TITLE,
    model,
  });
}
