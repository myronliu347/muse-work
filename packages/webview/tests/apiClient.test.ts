import { describe, it, expect } from "vitest";
import { MuseApiClient } from "../src/muse/apiClient.js";

describe("MuseApiClient", () => {
  it("setActive posts provider and model", async () => {
    const fetches: string[] = [];
    const client = new MuseApiClient({
      baseUrl: "http://127.0.0.1:9",
      fetch: async (url, init) => {
        fetches.push(`${init?.method} ${url}`);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });
    await client.setActive("hosted", "deepseek-v4-pro");
    expect(fetches[0]).toContain("/providers/active");
    expect(fetches[0]).toMatch(/^POST /);
  });

  it("listProviders GETs /providers", async () => {
    const fetches: string[] = [];
    const client = new MuseApiClient({
      baseUrl: "http://127.0.0.1:9",
      fetch: async (url, init) => {
        fetches.push(`${init?.method ?? "GET"} ${url}`);
        return new Response(
          JSON.stringify({
            providers: [],
            active: { providerId: "hosted", modelId: "m1" },
          }),
          { status: 200 },
        );
      },
    });
    const body = await client.listProviders();
    expect(fetches[0]).toBe("GET http://127.0.0.1:9/providers");
    expect(body.active.providerId).toBe("hosted");
  });

  it("login posts /auth/login", async () => {
    const fetches: string[] = [];
    const client = new MuseApiClient({
      baseUrl: "http://127.0.0.1:9",
      fetch: async (url, init) => {
        fetches.push(`${init?.method} ${url}`);
        return new Response(JSON.stringify({ authUrl: "https://example/auth" }), {
          status: 200,
        });
      },
    });
    const start = await client.login();
    expect(fetches[0]).toContain("/auth/login");
    expect(start).toEqual({ authUrl: "https://example/auth" });
  });

  it("sendMessage posts content to session messages", async () => {
    const bodies: string[] = [];
    const client = new MuseApiClient({
      baseUrl: "http://127.0.0.1:9",
      fetch: async (url, init) => {
        bodies.push(`${init?.method} ${url} ${String(init?.body)}`);
        return new Response(JSON.stringify({ accepted: true }), { status: 200 });
      },
    });
    await client.sendMessage("sess-1", "hello");
    expect(bodies[0]).toContain("/sessions/sess-1/messages");
    expect(bodies[0]).toContain('"content":"hello"');
  });

  it("respondPermission posts decision", async () => {
    const bodies: string[] = [];
    const client = new MuseApiClient({
      baseUrl: "http://127.0.0.1:9",
      fetch: async (url, init) => {
        bodies.push(`${init?.method} ${url} ${String(init?.body)}`);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });
    await client.respondPermission("sess-1", "perm-9", "allow");
    expect(bodies[0]).toContain("/sessions/sess-1/permissions/perm-9");
    expect(bodies[0]).toContain('"decision":"allow"');
  });

});

describe("MuseApiClient issues", () => {
  const issue = {
    id: "i1",
    title: "修登录",
    description: "",
    type: "bug",
    status: "working",
    followMode: "assistant",
    createdAt: 1,
    updatedAt: 2,
  };

  it("listIssues GETs /issues and keeps the new Issue fields", async () => {
    const fetches: string[] = [];
    const client = new MuseApiClient({
      baseUrl: "http://127.0.0.1:9",
      fetch: async (url, init) => {
        fetches.push(`${init?.method ?? "GET"} ${url}`);
        return new Response(JSON.stringify({ issues: [issue] }), { status: 200 });
      },
    });
    const body = await client.listIssues();
    expect(fetches[0]).toBe("GET http://127.0.0.1:9/issues");
    expect(body.issues[0]?.followMode).toBe("assistant");
    expect(body.issues[0]?.status).toBe("working");
  });

  it("getIssue normalizes the detail payload", async () => {
    const client = new MuseApiClient({
      baseUrl: "http://127.0.0.1:9",
      fetch: async () =>
        new Response(
          JSON.stringify({
            issue,
            tasks: [
              {
                id: "t1",
                issueId: "i1",
                title: "修",
                spec: "s",
                deps: [],
                status: "complete",
                result: "ok",
                files: ["/tmp/a.md"],
                createdAt: 1,
                updatedAt: 2,
              },
            ],
            workers: [],
            dispatches: [],
            progress: [{ id: "p1", issueId: "i1", kind: "task-status", summary: "done", createdAt: 3 }],
            deliverables: [
              { path: "/tmp/a.md", taskId: "t1", taskTitle: "修", completedAt: 2 },
            ],
            questions: [],
            permissions: [],
          }),
          { status: 200 },
        ),
    });
    const detail = await client.getIssue("i1");
    expect(detail.issue.title).toBe("修登录");
    expect(detail.tasks[0]?.status).toBe("complete");
    expect(detail.progress[0]?.createdAt).toBe(3);
    expect(detail.deliverables[0]?.path).toBe("/tmp/a.md");
  });

  it("listIssueProgress pages with before and reads {nodes,hasMore}", async () => {
    const urls: string[] = [];
    const client = new MuseApiClient({
      baseUrl: "http://127.0.0.1:9",
      fetch: async (url) => {
        urls.push(String(url));
        return new Response(
          JSON.stringify({
            nodes: [{ id: "p2", issueId: "i1", kind: "issue-status", summary: "s", createdAt: 4 }],
            hasMore: true,
          }),
          { status: 200 },
        );
      },
    });
    const page = await client.listIssueProgress("i1", { limit: 10, before: "p3" });
    expect(urls[0]).toBe("http://127.0.0.1:9/issues/i1/progress?limit=10&before=p3");
    expect(page.nodes[0]?.id).toBe("p2");
    expect(page.hasMore).toBe(true);
  });

  it("human writes use /user/issues endpoints with the new field names", async () => {
    const fetches: Array<{ url: string; body?: string }> = [];
    const client = new MuseApiClient({
      baseUrl: "http://127.0.0.1:9",
      fetch: async (url, init) => {
        fetches.push({
          url: String(url),
          ...(init?.body ? { body: init.body as string } : {}),
        });
        return new Response(JSON.stringify({ issue }), { status: 200 });
      },
    });
    await client.answerIssue("i1", "A");
    await client.completeIssue("i1", "done");
    await client.cancelIssue("i1", "stop");
    await client.reopenIssue("i1");
    await client.setIssueFollowMode("i1", { mode: "manual", sessionId: "s1" });
    expect(fetches[0]).toEqual({
      url: "http://127.0.0.1:9/user/issues/i1/answer",
      body: JSON.stringify({ text: "A" }),
    });
    expect(fetches[1]?.url).toBe("http://127.0.0.1:9/user/issues/i1/complete");
    expect(JSON.parse(fetches[1]?.body ?? "{}")).toEqual({ conclusion: "done" });
    expect(JSON.parse(fetches[2]?.body ?? "{}")).toEqual({ cancelReason: "stop" });
    expect(fetches[3]?.url).toBe("http://127.0.0.1:9/user/issues/i1/reopen");
    expect(fetches[3]?.body).toBeUndefined();
    expect(JSON.parse(fetches[4]?.body ?? "{}")).toEqual({
      mode: "manual",
      sessionId: "s1",
    });
  });
});
