import { afterEach, describe, expect, it } from "vitest";
import { createCoreEnv, makeSession, tempDir, type CoreEnv } from "./helpers.js";
import { createIssueFollow } from "../../src/services/issue/follow.js";
import { isIssueError } from "../../src/services/issue/errors.js";
import { saveScenarioModelsFile } from "../../src/services/agentConfig.js";
import { createHostSessionPolicyResolver } from "../../src/services/sessionPolicy.js";
import { buildWorkerSystemExtra } from "../../src/services/issue/prompts.js";

const envs: CoreEnv[] = [];

function env(): CoreEnv {
  const created = createCoreEnv();
  envs.push(created);
  return created;
}

afterEach(() => {
  for (const current of envs.splice(0)) current.close();
});

function expectIssueError(fn: () => unknown, code: string) {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(isIssueError(caught)).toBe(true);
  expect((caught as { code: string }).code).toBe(code);
}

describe("manual follow sessions", () => {
  it("binds an existing ordinary session and persists the binding", () => {
    const current = env();
    const follow = createIssueFollow({
      home: current.home,
      store: current.store,
      sessions: current.sessions,
    });
    const issue = current.service.createIssue({ title: "t" });
    const session = makeSession(current, { title: "人工跟进" });
    const bound = follow.bindFollowSession(issue, session.id);
    expect(bound.id).toBe(session.id);
    expect(current.store.getIssue(issue.id)?.followSessionId).toBe(session.id);
    expect(current.store.listFollowSessionIds()).toEqual([session.id]);
    // Rebinding the same session to the same issue is idempotent.
    expect(() => follow.bindFollowSession(current.store.getIssue(issue.id)!, session.id)).not.toThrow();
  });

  it("rejects missing, assistant, automation, worker and already-bound sessions", () => {
    const current = env();
    const follow = createIssueFollow({
      home: current.home,
      store: current.store,
      sessions: current.sessions,
    });
    const issue = current.service.createIssue({ title: "t" });
    const other = current.service.createIssue({ title: "other" });

    expectIssueError(() => follow.bindFollowSession(issue, "missing"), "session_not_found");

    const assistant = makeSession(current, { title: "assistant", origin: "assistant" });
    expectIssueError(() => follow.bindFollowSession(issue, assistant.id), "session_not_allowed");
    const automation = makeSession(current, { title: "automation", origin: "automation" });
    expectIssueError(() => follow.bindFollowSession(issue, automation.id), "session_not_allowed");

    const worker = makeSession(current, { title: "worker" });
    current.store.createWorker({
      sessionId: worker.id,
      issueId: issue.id,
      workdir: current.workdir,
    });
    expectIssueError(() => follow.bindFollowSession(issue, worker.id), "session_is_worker");

    const taken = makeSession(current, { title: "taken" });
    follow.bindFollowSession(other, taken.id);
    expectIssueError(() => follow.bindFollowSession(issue, taken.id), "follow_session_taken");
  });

  it("creates a follow session with the prompt, workdir and optional worktree", () => {
    const current = env();
    const follow = createIssueFollow({
      home: current.home,
      store: current.store,
      sessions: current.sessions,
    });
    const issue = current.service.createIssue({ title: "做一件事", description: "背景" });
    const workdir = tempDir("muse-follow-workdir-");
    const session = follow.createFollowSession(issue, { workdir });
    expect(session.workdir).toBe(workdir);
    expect(session.title).toContain("做一件事");
    expect((session as unknown as Record<string, unknown>).systemPrompt).toBeUndefined();
    const policy = createHostSessionPolicyResolver({
      home: current.home,
      issues: current.store,
      assistantSystemPrompt: "assistant",
    })(session);
    expect(policy?.systemPrompt).toContain(issue.id);
    expect(policy?.systemPrompt).toContain(session.id);
    expect(policy?.systemPrompt).toContain("--actor");
    expect(policy?.systemPrompt).toContain("调用 Skill 工具加载 issue:issue-management");
    expect(policy?.systemPrompt).toContain("不要自己实现需求");
    expect(policy?.systemPrompt).toContain("严禁自动关闭 Issue");
    expect(policy?.systemPrompt).toContain("--user-confirmed");
    expect(policy?.systemPrompt).toContain("需要用户单独打开、下载或预览的最终文件");
    expect(policy?.systemPrompt).toContain("源码、配置等不要登记");
    expect(current.store.getIssue(issue.id)?.followSessionId).toBe(session.id);

    expectIssueError(() => follow.createFollowSession(issue, { workdir: "/no/such/dir" }), "workdir_not_found");

    const withTree = follow.createFollowSession(
      { ...issue, followSessionId: undefined },
      {
        workdir,
        worktree: { name: "wt", branch: "b", repoRoot: workdir },
      },
    );
    expect(withTree.worktreeName).toBe("wt");
    expect(withTree.worktreeBranch).toBe("b");
    expect(withTree.worktreeRepoRoot).toBe(workdir);
  });

  it("ensureFollowSession reuses the existing binding or requires a choice", () => {
    const current = env();
    const follow = createIssueFollow({
      home: current.home,
      store: current.store,
      sessions: current.sessions,
    });
    const issue = current.service.createIssue({ title: "t" });
    expectIssueError(() => follow.ensureFollowSession(issue, {}), "follow_session_required");
    const session = makeSession(current, { title: "follow" });
    const bound = follow.ensureFollowSession(issue, { sessionId: session.id });
    const updated = current.store.getIssue(issue.id)!;
    expect(bound.id).toBe(session.id);
    // Existing binding is reused when no explicit session/workdir is given.
    expect(follow.ensureFollowSession(updated, {}).id).toBe(session.id);
    // A binding whose session disappeared asks for an explicit replacement.
    current.sessions.delete(session.id);
    expectIssueError(() => follow.ensureFollowSession(updated, {}), "follow_session_missing");
  });

  it("uses the issue-plan scenario for a new manual follow session", () => {
    const current = env();
    const follow = createIssueFollow({
      home: current.home,
      store: current.store,
      sessions: current.sessions,
    });
    saveScenarioModelsFile(
      { version: 1, models: { "issue-plan": "follow-scenario-model" } },
      current.home,
    );
    const issue = current.service.createIssue({ title: "做一件事" });
    const workdir = tempDir("muse-follow-scenario-");
    const session = follow.createFollowSession(issue, { workdir });
    expect(session.model).toBe("follow-scenario-model");
  });

  it("limits worker deliverables to final files that need separate viewing", () => {
    const prompt = buildWorkerSystemExtra();
    expect(prompt).toContain("需要用户单独打开、下载或预览的最终文件");
    expect(prompt).toContain("源码、配置等不要登记");
    expect(prompt).toContain("中间产物、草稿、临时文件不要登记");
    expect(prompt).not.toContain("系统会自动登记");
  });
});
