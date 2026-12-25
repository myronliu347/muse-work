import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCoreEnv, type CoreEnv } from "./helpers.js";
import {
  createIssueEventRouter,
  formatIssueEvent,
  formatIssueSnapshotText,
  type IssueAssistantEvent,
  type IssueNotifier,
} from "../../src/services/issue/events.js";
import type { Issue, IssueTask } from "../../src/services/issue/types.js";
import {
  formatAssistantEvent,
  viewAssistantEvent,
} from "../../src/services/assistant/events.js";
import { ASSISTANT_TOOLS } from "../../src/services/assistant/session.js";

const envs: CoreEnv[] = [];

function env(): CoreEnv {
  const created = createCoreEnv();
  envs.push(created);
  return created;
}

afterEach(() => {
  for (const current of envs.splice(0)) current.close();
});

function setup(current: CoreEnv) {
  const enqueued: IssueAssistantEvent[] = [];
  const sent: Array<{ sessionId: string; text: string }> = [];
  const notifier = createIssueEventRouter({
    getIssue: (id) => current.store.getIssue(id),
    enqueue: (event) => enqueued.push(event),
    sendToSession: (sessionId, text) => sent.push({ sessionId, text }),
  });
  return { enqueued, sent, notifier };
}

function issueWithTask(current: CoreEnv): { issue: Issue; task: IssueTask } {
  const issue = current.service.createIssue({ title: "修登录", description: "描述" });
  const task = current.service.createTask({
    actor: "assistant",
    issueId: issue.id,
    title: "改代码",
    spec: "做",
  });
  return { issue, task };
}

function manual(current: CoreEnv, issue: Issue, followSessionId = "follow-sess"): Issue {
  return current.store.updateIssue(issue.id, {
    followMode: "manual",
    followSessionId,
  })!;
}

function assistantMode(current: CoreEnv, issue: Issue): Issue {
  return current.store.updateIssue(issue.id, { followMode: "assistant" })!;
}

describe("issue event routing", () => {
  it("writes issue-created / issue-closed cards and worker-turn cards to the assistant transcript", () => {
    const cards: AssistantChatEvent[] = [];
    const current = createCoreEnv({ onChatEvent: (event) => cards.push(event) });
    envs.push(current);
    const issue = current.service.createIssue({ title: "修登录" });
    expect(cards.at(-1)).toMatchObject({
      kind: "issue-created",
      issueId: issue.id,
      title: "修登录",
    });
    const task = current.service.createTask({
      actor: "assistant",
      issueId: issue.id,
      title: "改代码",
      spec: "做",
    });
    const enqueued: IssueAssistantEvent[] = [];
    const notifier = createIssueEventRouter({
      getIssue: (id) => current.store.getIssue(id),
      enqueue: (event) => enqueued.push(event),
      sendToSession: () => undefined,
      onChatEvent: (event) => cards.push(event),
      getTaskCounts: () => ({ done: 1, total: 1 }),
    });
    notifier.workerTurn({
      issueId: issue.id,
      taskId: task.id,
      dispatchId: "d1",
      outcome: "succeeded",
      result: "ok",
    });
    expect(cards.at(-1)).toMatchObject({
      kind: "issue-turn",
      issueId: issue.id,
      done: 1,
      total: 1,
    });
    current.service.setStatus({
      actor: "assistant",
      issueId: issue.id,
      status: "done",
      conclusion: "好了",
    });
    expect(cards.at(-1)).toMatchObject({
      kind: "issue-closed",
      issueId: issue.id,
      status: "completed",
    });
  });

  it("routes worker-turn to the assistant in assistant mode", () => {
    const current = env();
    const { issue, task } = issueWithTask(current);
    const { enqueued, sent, notifier } = setup(current);
    notifier.workerTurn({
      issueId: issue.id,
      taskId: task.id,
      dispatchId: "d1",
      outcome: "succeeded",
      result: "ok",
      files: ["/tmp/a"],
      summary: "done",
    });
    expect(sent).toHaveLength(0);
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]).toMatchObject({
      type: "worker-turn",
      issueId: issue.id,
      taskId: task.id,
      dispatchId: "d1",
      outcome: "succeeded",
      result: "ok",
      files: ["/tmp/a"],
      summary: "done",
    });
  });

  it("routes worker events to the manual follow session as system messages", () => {
    const current = env();
    const { issue, task } = issueWithTask(current);
    manual(current, issue, "follow-1");
    const { enqueued, sent, notifier } = setup(current);
    notifier.workerTurn({
      issueId: issue.id,
      taskId: task.id,
      dispatchId: "d1",
      outcome: "idle",
      summary: "halfway",
    });
    notifier.workerStalled({
      issueId: issue.id,
      taskId: task.id,
      dispatchId: "d1",
      lastActivityAt: 123,
    });
    notifier.workerQuestion({
      issueId: issue.id,
      taskId: task.id,
      question: {
        id: "q1",
        dispatchId: "d1",
        text: "用哪个库？",
        options: ["A", "B"],
        createdAt: 1,
      },
    });
    notifier.permission({
      issue,
      info: {
        permissionId: "p1",
        dispatchId: "d1",
        issueId: issue.id,
        taskId: task.id,
        sessionId: "worker-1",
        toolName: "Bash",
        description: "rm -rf",
        createdAt: 1,
      },
    });
    expect(enqueued).toHaveLength(0);
    expect(sent).toHaveLength(4);
    expect(sent.every((entry) => entry.sessionId === "follow-1")).toBe(true);
    expect(sent[0]!.text).toContain("type: worker-turn");
    expect(sent[0]!.text).toContain("outcome: idle");
    expect(sent[1]!.text).toContain("type: worker-stalled");
    expect(sent[2]!.text).toContain("question: 用哪个库？");
    expect(sent[3]!.text).toContain("permissionId: p1");
    expect(sent[3]!.text).toContain("dispatchId: d1");
  });

  it("always sends issue-closed to the assistant, even in manual mode", () => {
    const current = env();
    const { issue } = issueWithTask(current);
    manual(current, issue, "follow-1");
    const { enqueued, sent, notifier } = setup(current);
    const closed = current.service.setStatus({
      actor: { sessionId: "follow-1" },
      issueId: issue.id,
      status: "done",
      conclusion: "完成了",
    });
    // The service's own notifier is not this router; drive the router directly
    // the way the service would.
    enqueued.length = 0;
    sent.length = 0;
    notifier.issueClosed({ issue: closed, actor: { sessionId: "follow-1" } });
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]).toMatchObject({
      type: "issue-closed",
      issueId: issue.id,
      title: "修登录",
      status: "done",
      conclusion: "完成了",
    });
    // The closer (the manual follower) is not messaged about its own action.
    expect(sent).toHaveLength(0);

    notifier.issueClosed({ issue: closed, actor: "user" });
    expect(enqueued).toHaveLength(2);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.sessionId).toBe("follow-1");
  });

  it("does not echo issue-closed back to the assistant that closed it", () => {
    const current = env();
    const { issue } = issueWithTask(current);
    const { enqueued, notifier } = setup(current);
    current.service.setStatus({
      actor: "assistant",
      issueId: issue.id,
      status: "canceled",
      cancelReason: "不做了",
    });
    notifier.issueClosed({
      issue: current.store.getIssue(issue.id)!,
      actor: "assistant",
    });
    expect(enqueued).toHaveLength(0);
  });

  it("routes issue-answer and ignores the answering follower's own answer", () => {
    const current = env();
    const { issue } = issueWithTask(current);
    const question = { text: "选哪个", options: ["A", "B"] };
    current.service.setStatus({
      actor: "assistant",
      issueId: issue.id,
      status: "needs_you",
      question,
    });
    const assistant = setup(current);
    assistant.notifier.issueAnswer({
      issue: current.store.getIssue(issue.id)!,
      question,
      answer: "A",
      actor: "user",
    });
    expect(assistant.enqueued[0]).toMatchObject({
      type: "issue-answer",
      answer: "A",
      question,
    });
    assistant.enqueued.length = 0;
    assistant.notifier.issueAnswer({
      issue: current.store.getIssue(issue.id)!,
      question,
      answer: "A",
      actor: "assistant",
    });
    expect(assistant.enqueued).toHaveLength(0);

    manual(current, issue, "follow-1");
    const manualRouter = setup(current);
    manualRouter.notifier.issueAnswer({
      issue: current.store.getIssue(issue.id)!,
      question,
      answer: "B",
      actor: "user",
    });
    expect(manualRouter.enqueued).toHaveLength(0);
    expect(manualRouter.sent).toHaveLength(1);
    expect(manualRouter.sent[0]!.text).toContain("answer: B");
  });

  it("routes issue-changed / issue-snapshot to the current follower", () => {
    const current = env();
    const { issue } = issueWithTask(current);
    const snapshot = current.service.getSnapshot(issue.id);
    const first = setup(current);
    first.notifier.issueChanged({
      issue: current.store.getIssue(issue.id)!,
      actor: "user",
    });
    first.notifier.issueSnapshot({
      issue: current.store.getIssue(issue.id)!,
      snapshot,
    });
    expect(first.enqueued.map((event) => event.type)).toEqual([
      "issue-changed",
      "issue-snapshot",
    ]);
    const snapshotEvent = first.enqueued[1]!;
    expect(snapshotEvent.type === "issue-snapshot" && snapshotEvent.snapshotText).toContain(
      "修登录",
    );
    expect(snapshotEvent.type === "issue-snapshot" && snapshotEvent.snapshotText).toContain(
      "改代码",
    );

    manual(current, issue, "follow-1");
    const second = setup(current);
    second.notifier.issueChanged({ issue: current.store.getIssue(issue.id)!, actor: "user" });
    second.notifier.issueSnapshot({
      issue: current.store.getIssue(issue.id)!,
      snapshot,
    });
    expect(second.enqueued).toHaveLength(0);
    expect(second.sent).toHaveLength(2);
    expect(second.sent[1]!.text).toContain("Tasks（1）");
  });

  it("formats snapshot text with issue, tasks, progress and deliverables", () => {
    const current = env();
    const { issue, task } = issueWithTask(current);
    const deliverable = path.join(current.workdir, "deliverable.md");
    fs.writeFileSync(deliverable, "x", "utf8");
    current.store.setTaskStatus(task.id, {
      status: "complete",
      result: "ok",
      files: [deliverable],
    });
    const snapshot = current.service.getSnapshot(issue.id);
    const text = formatIssueSnapshotText(snapshot);
    expect(text).toContain("Issue ");
    expect(text).toContain("修登录");
    expect(text).toContain("Tasks（1）");
    expect(text).toContain("改代码");
    expect(text).toContain("交付产物");
    expect(text).toContain(deliverable);
    expect(text).toContain("最近进展");
  });

  it("formats and queues the new assistant events", () => {
    const event: IssueAssistantEvent = {
      type: "worker-turn",
      issueId: "i1",
      taskId: "t1",
      dispatchId: "d1",
      outcome: "blocked",
      reason: "等外部",
      summary: "blocked",
      timestamp: 1_700_000_000_000,
    };
    const text = formatAssistantEvent(event);
    expect(text).toContain("type: worker-turn");
    expect(text).toContain("outcome: blocked");
    expect(text).toContain("dispatchId: d1");
    expect(text).toContain("timestamp: ");
    expect(viewAssistantEvent(event)).toMatchObject({ type: "issue" });
    expect(viewAssistantEvent(event).title).toContain("worker-turn");

    const closed = formatAssistantEvent({
      type: "issue-closed",
      issueId: "i1",
      title: "标题",
      status: "canceled",
      cancelReason: "不做了",
    });
    expect(closed).toContain("type: issue-closed");
    expect(closed).toContain("cancelReason: 不做了");
    expect(
      viewAssistantEvent({
        type: "issue-closed",
        issueId: "i1",
        title: "标题",
        status: "done",
      }).title,
    ).toContain("已完成");

    const permission = formatAssistantEvent({
      type: "permission",
      permissionId: "p1",
      dispatchId: "d1",
      issueId: "i1",
      taskId: "t1",
      sessionId: "s1",
      toolName: "Bash",
      description: "ls",
    });
    expect(permission).toContain("type: permission");
    expect(permission).toContain("dispatchId: d1");
    expect(viewAssistantEvent({
      type: "permission",
      permissionId: "p1",
      dispatchId: "d1",
      issueId: "i1",
      taskId: "t1",
      sessionId: "s1",
      toolName: "Bash",
      description: "ls",
    }).type).toBe("permission");
  });

  it("formats plain text for manual followers and keeps the new assistant tool list", () => {
    const current = env();
    const { issue } = issueWithTask(current);
    const text = formatIssueEvent({
      type: "issue-snapshot",
      issueId: issue.id,
      snapshot: current.service.getSnapshot(issue.id),
      snapshotText: "snapshot body",
    });
    expect(text).toContain("type: issue-snapshot");
    expect(text).toContain("snapshot body");

    expect(ASSISTANT_TOOLS).toContain("SendMessage");
    for (const removed of [
      "ResolvePermission",
      "ReadSessionMessages",
      "ListMuseMessages",
      "ListIssues",
      "GetIssue",
      "CreateIssue",
      "UpdateIssue",
      "OpenIssue",
      "MessageIssue",
      "AskIssue",
      "AbortMessageIssue",
      "CloseIssue",
      "RecordProgress",
    ]) {
      expect(ASSISTANT_TOOLS).not.toContain(removed);
    }
  });
});
