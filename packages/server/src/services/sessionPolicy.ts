/**
 * Runtime-only prompt/tool policy for sessions. Nothing here is persisted:
 * sessions.json keeps identity and history only, and the policy is resolved
 * when an SDK agent is created/recreated.
 */
import type { Session } from "./sessionStore.js";
import type { SessionRuntimePolicy } from "./sessionRunner/ctx.js";
import { buildSystemPrompt, resolveAgentForScenario } from "./agentConfig.js";
import { ASSISTANT_DISALLOWED_TOOLS } from "./assistant/session.js";
import type { IssueStore } from "./issue/index.js";
import {
  buildFollowSessionExtra,
  buildWorkerSystemExtra,
} from "./issue/prompts.js";

export function createHostSessionPolicyResolver(options: {
  home: string;
  issues: IssueStore;
  assistantSystemPrompt: string;
}): (session: Session) => SessionRuntimePolicy | undefined {
  const { home, issues, assistantSystemPrompt } = options;
  return (session) => {
    if (session.origin === "assistant") {
      return {
        systemPrompt: assistantSystemPrompt,
        disallowedTools: [...ASSISTANT_DISALLOWED_TOOLS],
      };
    }
    if (issues.getWorker(session.id)) {
      return {
        systemPrompt: buildSystemPrompt(
          resolveAgentForScenario("issue-exec", home),
          buildWorkerSystemExtra(),
        ),
      };
    }
    const issue = issues.getIssueByFollowSession(session.id);
    if (issue) {
      return {
        systemPrompt: buildSystemPrompt(
          resolveAgentForScenario("issue-plan", home),
          buildFollowSessionExtra(issue, session.id),
        ),
      };
    }
    return undefined;
  };
}
