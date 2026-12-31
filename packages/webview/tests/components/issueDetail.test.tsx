/** @vitest-environment jsdom */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { IssueDetail } from "../../src/components/issue/IssueDetail";
import type {
  MuseApiClient,
  MuseDeliverable,
  MuseIssue,
  MuseIssueDetail,
  MuseIssueProgressNode,
  MuseIssueTask,
  MuseIssueWorker,
  MuseDispatch,
} from "../../src/muse/apiClient";

function issue(patch: Partial<MuseIssue> = {}): MuseIssue {
  return {
    id: "i1",
    title: "登录页 500：修复并出排查报告",
    description: "登录页提交时偶发 500。**定位并修复**。",
    type: "bug",
    status: "working",
    followMode: "assistant",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_010_000,
    ...patch,
  };
}

function task(patch: Partial<MuseIssueTask> & Pick<MuseIssueTask, "id" | "title">): MuseIssueTask {
  return {
    issueId: "i1",
    spec: "",
    deps: [],
    status: "ready",
    createdAt: 1,
    updatedAt: 2,
    ...patch,
  };
}

function worker(patch: Partial<MuseIssueWorker> & Pick<MuseIssueWorker, "id">): MuseIssueWorker {
  return {
    issueId: "i1",
    workdir: "/repo/login",
    createdAt: 1,
    updatedAt: 2,
    ...patch,
  };
}

function dispatch(
  patch: Partial<MuseDispatch> & Pick<MuseDispatch, "id" | "taskId" | "workerId">,
): MuseDispatch {
  return {
    status: "dispatched",
    specSnapshot: "",
    createdAt: 10,
    lastActivityAt: 1_700_000_020_000,
    ...patch,
  };
}

function progress(
  patch: Partial<MuseIssueProgressNode> & Pick<MuseIssueProgressNode, "id" | "summary" | "createdAt">,
): MuseIssueProgressNode {
  return {
    issueId: "i1",
    kind: "worker-progress",
    ...patch,
  };
}

function detail(patch: Partial<MuseIssueDetail> = {}): MuseIssueDetail {
  return {
    issue: issue(),
    tasks: [],
    workers: [],
    dispatches: [],
    progress: [],
    progressHasMore: false,
    deliverables: [],
    questions: [],
    permissions: [],
    ...patch,
  };
}

function makeApi(initial: MuseIssueDetail) {
  const state = { detail: initial };
  const api = {
    getIssue: vi.fn(async () => state.detail),
    listIssueProgress: vi.fn(async () => ({ nodes: [], hasMore: false })),
    answerIssue: vi.fn(async (_id: string, text: string) => {
      state.detail = { ...state.detail, issue: { ...state.detail.issue, answer: text } };
      return { issue: state.detail.issue };
    }),
    generateIssueSummary: vi.fn(async () => "AI 生成的完成结论"),
    completeIssue: vi.fn(async (_id: string, conclusion: string) => {
      state.detail = {
        ...state.detail,
        issue: { ...state.detail.issue, status: "done", conclusion },
      };
      return { issue: state.detail.issue };
    }),
    cancelIssue: vi.fn(async (_id: string, cancelReason: string) => {
      state.detail = {
        ...state.detail,
        issue: { ...state.detail.issue, status: "canceled", cancelReason },
      };
      return { issue: state.detail.issue };
    }),
    reopenIssue: vi.fn(async () => {
      state.detail = {
        ...state.detail,
        issue: { ...state.detail.issue, status: "pending" },
      };
      return { issue: state.detail.issue };
    }),
    setIssueFollowMode: vi.fn(async (_id: string, input: {
      mode: "assistant" | "manual";
      sessionId?: string;
      workdir?: string;
    }) => {
      state.detail = {
        ...state.detail,
        issue: {
          ...state.detail.issue,
          followMode: input.mode,
          followSessionId: input.sessionId ?? state.detail.issue.followSessionId,
        },
      };
      return {
        issue: state.detail.issue,
        ...(input.sessionId
          ? { session: { id: input.sessionId, title: "跟进会话", workdir: "/repo/login" } }
          : {}),
      };
    }),
    openWorkspaceFile: vi.fn(async () => ({
      kind: "file" as const,
      fileView: { path: "/repo/login/report.html", host: "local" },
    })),
  };
  return { api: api as unknown as MuseApiClient, state, spies: api };
}

async function renderDetail(initial: MuseIssueDetail, props: Record<string, unknown> = {}) {
  const made = makeApi(initial);
  const onOpenConversation = vi.fn();
  const onChanged = vi.fn();
  const onOpenArtifact = vi.fn();
  render(
    <IssueDetail
      issueId="i1"
      api={made.api}
      onOpenConversation={onOpenConversation}
      onChanged={onChanged}
      onOpenArtifact={onOpenArtifact}
      workdirFallback="/repo/login"
      {...props}
    />,
  );
  await screen.findByTestId("issue-detail-title");
  return { ...made, onOpenConversation, onChanged, onOpenArtifact };
}

describe("IssueDetail", () => {
  it("shows header, description, latest progress, timeline and task summary", async () => {
    const history: MuseIssueProgressNode[] = [
      progress({ id: "p2", kind: "worker-progress", summary: "11/12 用例通过", createdAt: 30, taskId: "t1" }),
      progress({ id: "p1", kind: "task-created", summary: "创建 Task", createdAt: 20 }),
      progress({ id: "p0", kind: "issue-created", summary: "创建 Issue", createdAt: 10 }),
    ];
    await renderDetail(
      detail({
        tasks: [task({ id: "t1", title: "补回归测试", status: "dispatched", spec: "补登录页用例" })],
        progress: history,
      }),
    );

    expect(screen.getByTestId("issue-detail-title")).toHaveTextContent("登录页 500：修复并出排查报告");
    expect(screen.getByTestId("issue-status-pill")).toHaveTextContent("进行中");
    expect(screen.getByTestId("issue-detail-description")).toHaveTextContent("定位并修复");
    expect(screen.getByTestId("issue-latest-progress")).toHaveTextContent("11/12 用例通过");
    const timeline = screen.getByTestId("issue-progress-timeline");
    expect(within(timeline).getAllByText("创建 Issue").length).toBeGreaterThan(0);
    expect(screen.getByTestId("issue-task-list")).toHaveTextContent("0 / 1 完成");
    expect(screen.getByTestId("issue-task-t1")).toHaveTextContent("补回归测试");
    expect(screen.getByTestId("issue-task-t1")).toHaveTextContent("补登录页用例");
  });

  it("renders Task spec and result as markdown", async () => {
    await renderDetail(
      detail({
        tasks: [
          task({
            id: "t1",
            title: "补回归测试",
            status: "complete",
            spec: "**范围**\n\n- 登录页回归",
            result: "已通过 \`12\` 条用例",
          }),
        ],
      }),
    );
    const card = screen.getByTestId("issue-task-t1");
    expect(card.querySelector("strong")).toHaveTextContent("范围");
    expect(card.querySelector("li")).toHaveTextContent("登录页回归");
    expect(card.querySelector("code")).toHaveTextContent("12");
  });

  it("shows needs_you options and submits a custom answer", async () => {
    const user = userEvent.setup();
    const initial = detail({
      issue: issue({
        status: "needs_you",
        question: {
          text: "登录页 500 要不要展示具体原因？",
          options: ["只显示通用文案", "显示具体原因"],
        },
      }),
    });
    const { spies } = await renderDetail(initial);
    const form = screen.getByTestId("issue-question-form");
    expect(form).toHaveTextContent("登录页 500 要不要展示具体原因？");
    expect(within(form).getByText("只显示通用文案")).toBeInTheDocument();
    expect(within(form).getByText("显示具体原因")).toBeInTheDocument();

    await user.click(within(form).getByRole("radio", { name: "其他（自己输入）" }));
    await user.type(screen.getByTestId("issue-question-custom"), "用统一文案");
    await user.click(screen.getByTestId("issue-answer-submit"));
    await waitFor(() => {
      expect(spies.answerIssue).toHaveBeenCalledWith("i1", "用统一文案");
    });
    expect(await screen.findByTestId("issue-question-answered")).toHaveTextContent("用统一文案");
  });

  it("shows waiting reason, done conclusion and canceled reason", async () => {
    const { api: _api } = makeApi(
      detail({ issue: issue({ status: "waiting", waitReason: "等后端接口" }) }),
    );
    render(
      <IssueDetail
        issueId="i1"
        api={_api}
        workdirFallback="/repo/login"
      />,
    );
    expect(await screen.findByTestId("issue-wait-reason")).toHaveTextContent("等后端接口");

    const doneApi = makeApi(
      detail({ issue: issue({ status: "done", conclusion: "已修复并交付" }) }),
    ).api;
    const { unmount } = render(<IssueDetail issueId="i1" api={doneApi} />);
    expect(await screen.findByTestId("issue-conclusion")).toHaveTextContent("已修复并交付");
    expect(screen.getByTestId("issue-reopen")).toBeInTheDocument();
    unmount();

    const canceledApi = makeApi(
      detail({ issue: issue({ status: "canceled", cancelReason: "不需要了" }) }),
    ).api;
    render(<IssueDetail issueId="i1" api={canceledApi} />);
    expect(await screen.findByTestId("issue-cancel-reason")).toHaveTextContent("不需要了");
  });

  it("completes with a required conclusion and cancels with a required reason", async () => {
    const user = userEvent.setup();
    const { spies } = await renderDetail(detail());

    await user.click(screen.getByTestId("issue-complete"));
    expect(screen.getByText("完成「登录页 500：修复并出排查报告」？")).toBeInTheDocument();
    expect(spies.generateIssueSummary).toHaveBeenCalledWith("i1");
    await waitFor(() => {
      expect(screen.getByTestId("issue-close-preview")).toHaveTextContent(
        "AI 生成的完成结论",
      );
    });
    await user.click(screen.getByRole("button", { name: "编辑" }));
    const note = screen.getByTestId("issue-action-note");
    await user.clear(note);
    await user.type(note, "修复完成，报告已出");
    await user.click(screen.getByTestId("confirm-dialog-confirm"));
    await waitFor(() => {
      expect(spies.completeIssue).toHaveBeenCalledWith("i1", "修复完成，报告已出");
    });
  });

  it("cancels and reopens", async () => {
    const user = userEvent.setup();
    const { spies } = await renderDetail(detail());
    await user.click(screen.getByTestId("issue-cancel"));
    await user.type(screen.getByTestId("issue-action-note"), "重复问题");
    await user.click(screen.getByTestId("confirm-dialog-confirm"));
    await waitFor(() => {
      expect(spies.cancelIssue).toHaveBeenCalledWith("i1", "重复问题");
    });
    await user.click(await screen.findByTestId("issue-reopen"));
    await waitFor(() => {
      expect(spies.reopenIssue).toHaveBeenCalledWith("i1");
    });
  });

  it("shows task deps/result/progress and opens the worker conversation tab", async () => {
    const user = userEvent.setup();
    const onOpenConversation = vi.fn();
    const workerInfo = worker({ id: "w1" });
    const initial = detail({
      tasks: [
        task({
          id: "t1",
          title: "定位并修复",
          status: "complete",
          result: "已修复空响应兜底",
          files: ["/repo/login/report.html"],
        }),
        task({
          id: "t2",
          title: "补回归测试",
          status: "dispatched",
          spec: "补 12 条用例",
          deps: ["t1"],
        }),
        task({ id: "t3", title: "输出报告", status: "blocked", reason: "等确认文案" }),
      ],
      workers: [
        {
          ...workerInfo,
          session: {
            id: "w1",
            title: "worker 补回归测试",
            status: "running",
            workdir: "/repo/login",
            lastActiveAt: 1,
          },
        },
      ],
      dispatches: [dispatch({ id: "d1", taskId: "t2", workerId: "w1" })],
      progress: [
        progress({ id: "p1", kind: "worker-progress", summary: "11/12 用例通过", createdAt: 30, taskId: "t2" }),
      ],
    });
    await renderDetail(initial, { onOpenConversation });
    const t1 = screen.getByTestId("issue-task-t1");
    expect(t1).toHaveTextContent("已修复空响应兜底");
    expect(within(t1).queryByText("report.html")).toBeNull();
    expect(screen.getByTestId("issue-deliverables")).toHaveTextContent("report.html");
    const t2 = screen.getByTestId("issue-task-t2");
    expect(t2).toHaveTextContent("依赖");
    expect(t2).toHaveTextContent("#1");
    expect(t2).toHaveTextContent("11/12 用例通过");
    expect(screen.getByTestId("issue-task-t3")).toHaveTextContent("等确认文案");

    await user.click(screen.getByTestId("issue-task-worker-t2"));
    expect(onOpenConversation).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "w1",
        kind: "worker",
        issueId: "i1",
      }),
    );
  });

  it("orders tasks by status while keeping creation-order labels stable", async () => {
    const user = userEvent.setup();
    await renderDetail(
      detail({
        tasks: [
          task({ id: "t1", title: "已完成", status: "complete" }),
          task({ id: "t2", title: "待执行", status: "pending" }),
          task({ id: "t3", title: "执行中", status: "dispatched" }),
          task({ id: "t4", title: "阻塞", status: "blocked" }),
          task({ id: "t5", title: "失败", status: "failed" }),
          task({ id: "t6", title: "可派发", status: "ready" }),
        ],
      }),
    );
    const list = screen.getByTestId("issue-task-list");
    const cardIds = () =>
      Array.from(list.querySelectorAll(".issue-task-card")).map((card) =>
        card.getAttribute("data-testid"),
      );

    expect(cardIds()).toEqual([
      "issue-task-t3",
      "issue-task-t4",
      "issue-task-t5",
    ]);
    await user.click(screen.getByTestId("issue-task-toggle"));
    expect(cardIds()).toEqual([
      "issue-task-t3",
      "issue-task-t4",
      "issue-task-t5",
      "issue-task-t2",
      "issue-task-t6",
      "issue-task-t1",
    ]);
    expect(screen.getByTestId("issue-task-t3")).toHaveTextContent("#3");
    expect(screen.getByTestId("issue-task-t6")).toHaveTextContent("#6");
    expect(screen.getByTestId("issue-task-t1")).toHaveTextContent("#1");
  });

  it("lists uniquely labelled workers and opens files, diff, or terminal", async () => {
    const user = userEvent.setup();
    const onOpenConversation = vi.fn();
    const onOpenWorkerWorkspace = vi.fn();
    await renderDetail(
      detail({
        tasks: [
          task({
            id: "t1",
            title: "实现登录修复",
            status: "dispatched",
          }),
        ],
        workers: [
          {
            ...worker({
              id: "w1",
              worktree: {
                name: "login-fix",
                branch: "worktree-login-fix",
                baseBranch: "main",
                repoRoot: "/repo/login",
              },
            }),
            session: {
              id: "w1",
              title: "工作会话 · 登录修复",
              status: "running",
              workdir: "/repo/login",
              lastActiveAt: 1,
            },
          },
          {
            ...worker({ id: "w2" }),
            workdirExists: false,
            session: {
              id: "w2",
              title: "工作会话 · 登录修复",
              status: "idle",
              workdir: "/repo/login",
              lastActiveAt: 2,
            },
          },
        ],
        dispatches: [dispatch({ id: "d1", taskId: "t1", workerId: "w1" })],
      }),
      { onOpenConversation, onOpenWorkerWorkspace },
    );

    const section = await screen.findByTestId("issue-workers");
    expect(section).toHaveTextContent("登录修复");
    expect(section).toHaveTextContent("工作会话 w1");
    expect(section).toHaveTextContent("工作会话 w2");
    expect(screen.getByTestId("issue-worker-files-w1")).toBeInTheDocument();
    expect(screen.queryByTestId("issue-worker-files-w2")).toBeNull();
    expect(screen.queryByTestId("issue-worker-diff-w2")).toBeNull();
    expect(screen.queryByTestId("issue-worker-terminal-w2")).toBeNull();
    expect(section).toHaveTextContent("执行中");
    expect(section).toHaveTextContent("/repo/login");
    expect(screen.getByTestId("issue-worker-base-w1")).toHaveTextContent(
      "基于 main",
    );
    expect(screen.queryByTestId("issue-worker-base-w2")).toBeNull();

    await user.click(screen.getByTestId("issue-worker-w1"));
    expect(onOpenConversation).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "w1",
        kind: "worker",
        issueId: "i1",
        workdir: "/repo/login",
      }),
    );

    await user.click(screen.getByTestId("issue-worker-files-w1"));
    expect(onOpenWorkerWorkspace).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId: "w1", workdir: "/repo/login" }),
      "file",
    );
    await user.click(screen.getByTestId("issue-worker-diff-w1"));
    expect(onOpenWorkerWorkspace).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId: "w1", workdir: "/repo/login" }),
      "diff",
    );
    await user.click(screen.getByTestId("issue-worker-terminal-w1"));
    expect(onOpenWorkerWorkspace).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId: "w1", workdir: "/repo/login" }),
      "terminal",
    );
  });

  it("deduplicates deliverables and reports a missing file on click", async () => {
    const user = userEvent.setup();
    const shared: MuseDeliverable = {
      path: "/repo/login/report.html",
      taskId: "t1",
      taskTitle: "Task 1",
      completedAt: 1_700_000_000_000,
    };
    const initial = detail({
      deliverables: [shared, { ...shared, taskId: "t2", taskTitle: "Task 2" }],
    });
    const made = makeApi(initial);
    (made.spies.openWorkspaceFile as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      kind: "not-found",
      message: "missing",
      fileView: { path: shared.path, host: "local" },
    });
    const onOpenArtifact = vi.fn();
    render(
      <IssueDetail
        issueId="i1"
        api={made.api}
        onOpenArtifact={onOpenArtifact}
        workdirFallback="/repo/login"
      />,
    );
    await screen.findByTestId("issue-deliverables");
    expect(screen.getAllByTestId(/issue-deliverable-\/repo\/login\/report\.html/)).toHaveLength(1);
    await user.click(screen.getByTestId("issue-deliverable-/repo/login/report.html"));
    expect(await screen.findByText("文件已失效")).toBeInTheDocument();
    expect(onOpenArtifact).not.toHaveBeenCalled();
  });

  it("collapses deliverables to a preview and expands them on demand", async () => {
    const user = userEvent.setup();
    await renderDetail(
      detail({
        deliverables: Array.from({ length: 5 }, (_, index) => ({
          path: `/repo/login/file-${index + 1}.md`,
          taskId: "t1",
          taskTitle: "Task 1",
          completedAt: 1_700_000_000_000,
        })),
      }),
    );
    const section = await screen.findByTestId("issue-deliverables");
    const count = () => section.querySelectorAll(".issue-deliverable").length;

    expect(count()).toBe(3);
    await user.click(screen.getByTestId("issue-deliverables-toggle"));
    expect(count()).toBe(5);
    await user.click(screen.getByTestId("issue-deliverables-toggle"));
    expect(count()).toBe(3);
  });

  it("pages older progress with the before cursor", async () => {
    const user = userEvent.setup();
    const nodes = Array.from({ length: 30 }, (_, index) =>
      progress({
        id: `p${30 - index}`,
        kind: "issue-status",
        summary: `进展 ${30 - index}`,
        createdAt: 1_700_000_000_000 - (30 - index) * 1000,
      }),
    );
    const made = makeApi(detail({ progress: nodes, progressHasMore: true }));
    (made.spies.listIssueProgress as ReturnType<typeof vi.fn>).mockResolvedValue({
      nodes: [
        progress({
          id: "old-1",
          kind: "issue-created",
          summary: "更早的进展",
          createdAt: 1_600_000_000_000,
        }),
      ],
      hasMore: false,
    });
    render(<IssueDetail issueId="i1" api={made.api} />);
    await screen.findByTestId("issue-progress-timeline");
    const toggle = await screen.findByTestId("issue-progress-toggle");
    await user.click(toggle);
    const more = await screen.findByTestId("issue-progress-more");
    await user.click(more);
    await waitFor(() => {
      expect(made.spies.listIssueProgress).toHaveBeenCalledWith("i1", {
        limit: 30,
        before: "p30",
      });
    });
    expect(await screen.findByText("更早的进展")).toBeInTheDocument();
  });

  it("hides older-progress loading when the detail page reports no more", async () => {
    const user = userEvent.setup();
    const nodes = Array.from({ length: 30 }, (_, index) =>
      progress({
        id: `p${30 - index}`,
        kind: "issue-status",
        summary: `进展 ${30 - index}`,
        createdAt: 1_700_000_000_000 - (30 - index) * 1000,
      }),
    );
    await renderDetail(detail({ progress: nodes, progressHasMore: false }));
    await user.click(await screen.findByTestId("issue-progress-toggle"));
    expect(screen.queryByTestId("issue-progress-more")).toBeNull();
  });
});
