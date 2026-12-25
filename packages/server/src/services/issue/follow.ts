import fs from "node:fs";
import { DEFAULT_ACTIVE_MODEL_ID } from "@muse-work/provider";
import type { Session, SessionStore } from "../sessionStore.js";
import {
  buildSystemPrompt,
  resolveAgentForScenario,
  resolvePermission,
} from "../agentConfig.js";
import { conflict, invalid } from "./errors.js";
import { buildFollowSessionExtra } from "./prompts.js";
import type { Issue, IssueWorker } from "./types.js";
import type { IssueStore } from "./store.js";

export interface FollowWorktree {
  name: string;
  branch: string;
  baseBranch?: string;
  repoRoot: string;
}

export interface FollowSessionInput {
  sessionId?: string;
  workdir?: string;
  worktree?: FollowWorktree;
}

export interface IssueFollowManager {
  /** Throws unless this session may be bound as the issue's manual follower. */
  validateFollowSession(issue: Issue, sessionId: string): Session;
  /** Validate + bind an existing session as this issue's manual follower. */
  bindFollowSession(issue: Issue, sessionId: string): Session;
  /** Create a new conversation session in workdir and bind it. */
  createFollowSession(
    issue: Issue,
    input: { workdir: string; worktree?: FollowWorktree },
  ): Session;
  /** sessionId → existing; workdir → create; otherwise the current binding. */
  ensureFollowSession(issue: Issue, input: FollowSessionInput): Session;
  getFollowSession(issue: Issue): Session | undefined;
}

export interface CreateIssueFollowOptions {
  home: string;
  store: IssueStore;
  sessions: SessionStore;
}

function normalizeWorktree(value: unknown): FollowWorktree | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object") throw invalid("worktree must be an object");
  const raw = value as Record<string, unknown>;
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  const branch = typeof raw.branch === "string" ? raw.branch.trim() : "";
  const repoRoot = typeof raw.repoRoot === "string" ? raw.repoRoot.trim() : "";
  if (!name || !branch || !repoRoot) {
    throw invalid("worktree requires name, branch and repoRoot");
  }
  const baseBranch = typeof raw.baseBranch === "string" ? raw.baseBranch.trim() : "";
  return { name, branch, repoRoot, ...(baseBranch ? { baseBranch } : {}) };
}

function sessionAgent(home: string) {
  const agent = resolveAgentForScenario("issue-plan", home);
  const permission = resolvePermission(agent.permission);
  const model = agent.model ?? DEFAULT_ACTIVE_MODEL_ID;
  if (!model) throw invalid("no active model selected", "no_model");
  return { agent, permission, model };
}

export function createIssueFollow(options: CreateIssueFollowOptions): IssueFollowManager {
  const { home, store, sessions } = options;

  function validateFollowSession(issue: Issue, sessionId: string): Session {
    const id = sessionId.trim();
    if (!id) throw invalid("sessionId required", "session_required");
    const session = sessions.get(id);
    if (!session) throw invalid(`session not found: ${id}`, "session_not_found");
    if (session.origin === "assistant") {
      throw invalid("the assistant session cannot follow an issue", "session_not_allowed");
    }
    if (session.origin === "automation") {
      throw invalid("an automation session cannot follow an issue", "session_not_allowed");
    }
    if (store.getWorker(id)) {
      throw invalid("a worker session cannot follow an issue", "session_is_worker");
    }
    const owner = store.getIssueByFollowSession(id);
    if (owner && owner.id !== issue.id) {
      throw conflict(
        `session ${id} is already bound to issue ${owner.id}`,
        "follow_session_taken",
      );
    }
    return session;
  }

  function bindFollowSession(issue: Issue, sessionId: string): Session {
    const session = validateFollowSession(issue, sessionId);
    store.updateIssue(issue.id, { followSessionId: session.id });
    return session;
  }

  function createFollowSession(
    issue: Issue,
    input: { workdir: string; worktree?: FollowWorktree },
  ): Session {
    const workdir = (input.workdir ?? "").trim();
    if (!workdir) throw invalid("workdir required", "workdir_required");
    if (!fs.existsSync(workdir) || !fs.statSync(workdir).isDirectory()) {
      throw invalid(`workdir not found: ${workdir}`, "workdir_not_found");
    }
    const worktree = normalizeWorktree(input.worktree);
    const { agent, permission, model } = sessionAgent(home);
    const created = sessions.create({
      workdir,
      model,
      permissionMode: "bypassPermissions",
      title: issue.title,
      agentName: agent.key,
      systemPrompt: buildSystemPrompt(agent, buildFollowSessionExtra(issue)),
      fastModel: agent.fastModel,
      tools: agent.tools,
      disallowedTools:
        permission.disallowedTools.length > 0 ? permission.disallowedTools : undefined,
      allowedTools: permission.allowedTools.length > 0 ? permission.allowedTools : undefined,
      ...(worktree
        ? {
            worktreeName: worktree.name,
            worktreeBranch: worktree.branch,
            baseBranch: worktree.baseBranch,
            worktreeRepoRoot: worktree.repoRoot,
          }
        : {}),
    });
    // The follow prompt tells the session which --actor value to use.
    const updated =
      sessions.update(created.id, {
        systemPrompt: buildSystemPrompt(agent, buildFollowSessionExtra(issue, created.id)),
      }) ?? created;
    store.updateIssue(issue.id, { followSessionId: updated.id });
    return updated;
  }

  function ensureFollowSession(issue: Issue, input: FollowSessionInput): Session {
    if (input.sessionId !== undefined) {
      return bindFollowSession(issue, input.sessionId);
    }
    if (input.workdir !== undefined) {
      return createFollowSession(issue, { workdir: input.workdir, worktree: input.worktree });
    }
    if (issue.followSessionId) {
      const existing = sessions.get(issue.followSessionId);
      if (!existing) {
        throw invalid(
          "bound follow session no longer exists; pass --session or --workdir",
          "follow_session_missing",
        );
      }
      // Older bindings were created with the "跟进 · " title prefix.
      if (existing.title.startsWith("跟进 · ")) {
        return sessions.update(existing.id, { title: issue.title }) ?? existing;
      }
      return existing;
    }
    throw invalid(
      "manual follow requires an existing session (--session) or a workdir (--workdir)",
      "follow_session_required",
    );
  }

  function getFollowSession(issue: Issue): Session | undefined {
    return issue.followSessionId ? sessions.get(issue.followSessionId) : undefined;
  }

  return {
    validateFollowSession,
    bindFollowSession,
    createFollowSession,
    ensureFollowSession,
    getFollowSession,
  };
}

export type { IssueWorker };
