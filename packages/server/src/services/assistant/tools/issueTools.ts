import {
  compactText,
  fail,
  ok,
  text,
  tool,
  type AssistantToolDeps,
} from "./toolKit.js";

/**
 * The Issue / Task / Dispatch operations live in the `mw` CLI + skills. The
 * only issue-specific assistant tool left is permission approval: the worker
 * session's permission request needs a direct runner response.
 */
export function createIssueTools(deps: AssistantToolDeps) {
  return [
    tool(
      "ResolvePermission",
      "审批 worker 会话正在等待的权限。dispatchId 来自 permission 事件；permissionId 是这次的申请 id；behavior 为 allow 或 deny。拿不准不要调用，先 SendMessage 问用户要批什么。AskUserQuestion 允许时，message 是 JSON 对象字符串：键为 question 原文，单选值是 label 字符串，多选值是 label 数组，不要包 answers。",
      {
        type: "object",
        properties: {
          dispatchId: { type: "string" },
          permissionId: { type: "string" },
          behavior: { type: "string", enum: ["allow", "deny"] },
          message: {
            type: "string",
            description:
              "拒绝原因用普通文本。AskUserQuestion 允许时必须是 JSON 对象字符串，键是 question 原文，单选值为 label，多选值为 label 数组。",
          },
        },
        required: ["dispatchId", "permissionId", "behavior"],
      },
      async (args) => {
        const dispatchId = text(args.dispatchId);
        const permissionId = text(args.permissionId);
        const behavior =
          args.behavior === "allow" || args.behavior === "deny"
            ? args.behavior
            : undefined;
        if (!dispatchId || !permissionId || !behavior) {
          return fail("dispatchId, permissionId and behavior required");
        }
        const message = typeof args.message === "string" ? args.message : undefined;
        try {
          await deps.dispatcher.resolvePermission({
            actor: "assistant",
            dispatchId,
            permissionId,
            behavior,
            ...(message ? { message } : {}),
          });
        } catch (err: unknown) {
          return fail(err instanceof Error ? err.message : String(err));
        }
        return ok({ dispatchId, permissionId, behavior });
      },
      (params) => compactText(params.behavior),
    ),
  ];
}
