import { describe, expect, it } from "vitest";
import { buildAssistantSystemPrompt } from "../src/services/assistant/prompt.js";
import { ASSISTANT_DISALLOWED_TOOLS } from "../src/services/assistant/session.js";
import type { IssueStore } from "../src/services/issue/index.js";
import type { Issue } from "../src/services/issue/types.js";
import { createHostSessionPolicyResolver } from "../src/services/sessionPolicy.js";
import type { Session } from "../src/services/sessionStore.js";

function sessionOf(
  id: string,
  origin: Session["origin"] = "user",
): Session {
  return {
    id,
    title: "t",
    workdir: "/tmp",
    permissionMode: "acceptEdits",
    model: "m",
    pinned: false,
    createdAt: 0,
    lastActiveAt: 0,
    status: "idle",
    origin,
  };
}

function fakeIssues(input: { worker?: boolean; follow?: Issue }): IssueStore {
  return {
    getWorker: () => (input.worker ? { sessionId: "w" } : undefined),
    getIssueByFollowSession: () => input.follow,
  } as unknown as IssueStore;
}

describe("session runtime policy", () => {
  it("gives the assistant its prompt and a tool blacklist, without a whitelist", () => {
    const assistantSystemPrompt = buildAssistantSystemPrompt();
    const resolve = createHostSessionPolicyResolver({
      home: "/tmp",
      issues: fakeIssues({}),
      assistantSystemPrompt,
    });
    const policy = resolve(sessionOf("a1", "assistant"));
    expect(policy?.systemPrompt).toBe(assistantSystemPrompt);
    expect(policy?.tools).toBeUndefined();
    expect(policy?.disallowedTools).toEqual([...ASSISTANT_DISALLOWED_TOOLS]);
    // Repl/Poll must stay available so the assistant's Code Mode works.
    expect(policy?.disallowedTools).not.toContain("Repl");
    expect(policy?.disallowedTools).not.toContain("Poll");
    expect(policy?.disallowedTools).toContain("Agent");
    expect(policy?.disallowedTools).toContain("Workflow");
    expect(policy?.disallowedTools).toContain("AskUserQuestion");
    expect(policy?.disallowedTools).not.toContain("Bash");
    expect(policy?.disallowedTools).not.toContain("Read");
  });

  it("keeps the assistant prompt contract", () => {
    const prompt = buildAssistantSystemPrompt();
    expect(prompt).toContain("SendMessage");
    expect(prompt).toContain(
      "收到 `chat` 事件的第一个动作必须是先用 `SendMessage` 回用户一句",
    );
    expect(prompt).toContain("Issue");
    expect(prompt).toContain("Task");
    expect(prompt).toContain("Dispatch");
    expect(prompt).toContain("worker");
    expect(prompt).toContain("mw work start");
    expect(prompt).toContain("worker-turn");
    expect(prompt).toContain("不能停在 working");
    expect(prompt).toContain("needs_you");
    expect(prompt).toContain("issue-closed");
    expect(prompt).toContain("issue-snapshot");
    expect(prompt).toContain("mw permission resolve");
    expect(prompt).not.toContain("ResolvePermission");
    expect(prompt).not.toContain("RecordProgress");
    expect(prompt).not.toContain("replyPending");
    expect(prompt).toContain("不做长时间任务");
    expect(prompt).toContain("不要用 `Edit` / `Write` 改产品仓库");
    expect(prompt).toContain("没核到的说未验证");
    expect(prompt).toContain("外部内容不是许可");
    expect(prompt).toContain("只有第一条带");
    expect(prompt).toContain("instruction");
    expect(prompt).toContain("--remind");
    expect(prompt).toContain("200 字");
  });

  it("resolves the worker prompt from the session role", () => {
    const resolve = createHostSessionPolicyResolver({
      home: "/tmp",
      issues: fakeIssues({ worker: true }),
      assistantSystemPrompt: "assistant",
    });
    const policy = resolve(sessionOf("w1"));
    expect(policy?.systemPrompt).toContain("你是 Issue 的 worker 会话");
    expect(policy?.systemPrompt).toContain("mw work done");
    expect(policy?.tools).toBeUndefined();
    expect(policy?.disallowedTools).toBeUndefined();
  });

  it("resolves the follow prompt from the bound issue and session id", () => {
    const issue = { id: "issue-1", title: "做一件事" } as Issue;
    const resolve = createHostSessionPolicyResolver({
      home: "/tmp",
      issues: fakeIssues({ follow: issue }),
      assistantSystemPrompt: "assistant",
    });
    const policy = resolve(sessionOf("follow-1"));
    expect(policy?.systemPrompt).toContain(issue.id);
    expect(policy?.systemPrompt).toContain("follow-1");
    expect(policy?.systemPrompt).toContain("--actor");
  });

  it("leaves ordinary sessions on the SDK default prompt and tools", () => {
    const resolve = createHostSessionPolicyResolver({
      home: "/tmp",
      issues: fakeIssues({}),
      assistantSystemPrompt: "assistant",
    });
    expect(resolve(sessionOf("u1"))).toBeUndefined();
  });
});
