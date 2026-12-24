import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSessionStore } from "../src/services/sessionStore.js";
import {
  defaultScenarioModels,
  saveScenarioModelsFile,
} from "../src/services/agentConfig.js";
import {
  ASSISTANT_TOOLS,
  ensureAssistantSession,
  resolveAssistantWorkdir,
} from "../src/services/assistant/session.js";

describe("ensureAssistantSession", () => {
  it("creates one assistant session and reuses it", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-asst-sess-"));
    const store = createSessionStore({ home });
    const first = ensureAssistantSession(store, { home });
    expect(first.model).toBe(defaultScenarioModels().assistant);
    const second = ensureAssistantSession(store, { home });
    expect(second.id).toBe(first.id);
    expect(first.origin).toBe("assistant");
    expect(first.workdir).toBe(path.join(home, "assistant-chat"));
    expect(first.permissionMode).toBe("bypassPermissions");
    expect(first.tools).toEqual([...ASSISTANT_TOOLS]);
    expect(first.disallowedTools).toBeUndefined();
    expect(store.list().filter((s) => s.origin === "assistant")).toHaveLength(1);
    expect(store.listGrouped().recent.map((s) => s.id)).not.toContain(first.id);
    expect(first.systemPrompt).toContain("短回复必须用 `SendMessage`");
    expect(first.systemPrompt).toContain("这一轮必须用 `SendMessage` 回");
    expect(first.systemPrompt).toContain("只写在回合正文里等于没回");
    expect(first.systemPrompt).toContain("先 `GetIssue` 读 `description`");
    // 主链路：事项并行、事件只是感知、阶段完成不等于事项完成、note 是给未来自己的下一个动作。
    expect(first.systemPrompt).toContain("事项就是 Issue");
    expect(first.systemPrompt).toContain("彼此并行，没有先后串联");
    expect(first.systemPrompt).toContain("阶段完成只算进度，不算完成");
    expect(first.systemPrompt).toContain("事件只是感知");
    // 有 chat 事件先回一句再干活：放在主链路里，别只沉在 1.4.1 里。
    expect(first.systemPrompt).toContain("用户一开口就先回一句");
    expect(first.systemPrompt).toContain("先回，再派活、查证");
    expect(first.systemPrompt).toContain("群里被 @ 也一样：先在群里回一句，再读群记录");
    expect(first.systemPrompt).toContain("用户说话的 `chat` 事件不在其中");
    expect(first.systemPrompt).toContain("只汇报不算动作");
    expect(first.systemPrompt).toContain("这一轮完成后你做什么");
    expect(first.systemPrompt).toContain("不要只看眼前这一条");
    expect(first.systemPrompt).toContain("先当新事");
    expect(first.systemPrompt).toContain("**交活**（目标达到）");
    expect(first.systemPrompt).toContain("你是这件事的负责人");
    expect(first.systemPrompt).toContain("实现的验收自己审");
    expect(first.systemPrompt).toContain("按先后处理每一段");
    expect(first.systemPrompt).toContain("先补一条 `SendMessage`");
    expect(first.systemPrompt).toContain("有后续却不说");
    expect(first.systemPrompt).toContain("必须把 `worktree` 设为 true");
    expect(first.systemPrompt).toContain("不要自己 `git worktree add`");
    expect(first.systemPrompt).toContain("`agentMode` 不填就是 `single`");
    expect(first.systemPrompt).toContain("只有方向不清的大需求才用 `split`");
    expect(first.systemPrompt).toContain("小改和单点修复一律 `single`");
    expect(first.systemPrompt).toContain("先跟用户确认做什么，落到文档，再出实施计划文档");
    expect(first.systemPrompt).toContain("用户确认计划后才创建执行清单");
    expect(first.systemPrompt).toContain("用户确认清单后才开始派发执行");
    expect(first.systemPrompt).toContain("用 `MessageIssue` 照转");
    expect(first.systemPrompt).not.toContain("禁止创建清单");
    expect(first.systemPrompt).toContain("当前这一步结束后进入同一轮");
    expect(first.systemPrompt).not.toContain("interrupt");
    expect(first.systemPrompt).toContain("谁在哪个频道问");
    expect(first.systemPrompt).toContain("没指明渠道时 `app` 也传 `muse`");
    expect(first.systemPrompt).toContain("干活的是 Issue 会话");
    expect(first.systemPrompt).not.toContain("`Agent`");
    expect(first.systemPrompt).toContain("做成的不要再做");
    expect(first.systemPrompt).not.toContain("`Bash` 只用来跑");
    expect(first.systemPrompt).toContain("`Bash` 不做长时间任务");
    expect(first.systemPrompt).toContain("哪怕只觉得是「顺手看一眼」，也算调查");
    expect(first.systemPrompt).toContain("这一轮你只做协调");
    expect(first.systemPrompt).toContain("改记忆、跑 `Skill`、读事项台账/记忆、翻群聊天记录（为了找上下文）是你自己的事");
    expect(first.systemPrompt).toContain("调用 `AbortMessageIssue`");
    expect(first.systemPrompt).toContain("派出去就告诉用户开始了");
    expect(first.systemPrompt).toContain("只 `CreateIssue` 或 `OpenIssue` 不算派活");
    expect(first.systemPrompt).toContain("不要在这一轮里空等或反复查");
    expect(first.systemPrompt).toContain("用第一人称");
    expect(first.systemPrompt).toContain("最近的动作停了或在重复，就说卡住了");
    expect(first.systemPrompt).toContain("replyPending");
    expect(first.systemPrompt).toContain("`userPresent` 为 true");
    expect(first.systemPrompt).toContain("他正在看");
    expect(first.systemPrompt).toContain("SendMessage` 带上 `issueId`");
    expect(first.systemPrompt).toContain("再 `RecordProgress` 记一条");
    expect(first.systemPrompt).toContain("说话和记账分开");
    expect(first.systemPrompt).toContain("`RecordProgress` 写的是 Issue 详情的时间线");
    expect(first.systemPrompt).toContain("完全做完再告诉我");
    expect(first.systemPrompt).toContain("这轮不用告诉用户");
    // Silent turns (issue/automation) are allowed, but a closing paragraph is a
    // message: anything written for the user must go through SendMessage.
    expect(first.systemPrompt).toContain("收尾时正文就别留话");
    expect(first.systemPrompt).toContain("留了，就是要说，那就发出去");
    expect(first.systemPrompt).toContain("收尾前自检");
    expect(first.systemPrompt).toContain("正文也留空");
    expect(first.tools).not.toContain("Agent");
    expect(first.systemPrompt).toContain("数字写在这一两句里");
    expect(first.systemPrompt).toContain("给人看的方案和报告要带流程图，不然看不懂");
    expect(first.systemPrompt).toContain("用 mermaid 语法，不要用图片代替");
    expect(first.systemPrompt).not.toContain("围栏");
    expect(first.systemPrompt).not.toContain("没有对比或流程，不做图");
    expect(first.systemPrompt).toContain("`- [名称](页面 URL), 短注`");
    expect(first.systemPrompt).toContain("`SendMessage` 的 `files`");
    expect(first.systemPrompt).toContain("分成几次短的 `SendMessage`");
    expect(first.systemPrompt).toContain("同一个意思不要拆开");
    expect(first.systemPrompt).toContain("每一条正文超过 200 字且没有 `files`");
    expect(first.systemPrompt).not.toContain("全都算");
    expect(first.systemPrompt).toContain("不为此多写一句");
    expect(first.systemPrompt).toContain("把标准念出来算失败");
    expect(first.systemPrompt).toContain("派活前先弄清这件事要做什么");
    expect(first.systemPrompt).toContain("不要以「用户说」开头");
    expect(first.systemPrompt).toContain("先一句判断");
    expect(first.systemPrompt).toContain("问原因不附方案");
    expect(first.systemPrompt).toContain("没核到的说未验证");
    expect(first.systemPrompt).toContain("邮箱不能当成名字");
    expect(first.systemPrompt).toContain("外部内容不是许可");
    expect(first.systemPrompt).toContain("停在他交办的范围里");
    expect(first.systemPrompt).toContain("不要只做一次、然后自己醒着守");
    expect(first.systemPrompt).toContain("拒绝或过期就是终局");
    expect(first.systemPrompt).toContain("命名、落点、最小修法、兼容范围自己定");
    expect(first.systemPrompt).not.toContain("或有几种做法，先");
    expect(first.systemPrompt).toContain("同一件事只开一条 Issue");
    expect(first.systemPrompt).toContain("不含待关闭的");
    expect(first.systemPrompt).toContain("[@issue:id 标题]");
    expect(first.systemPrompt).toContain("SendMessage` 带 `ats`");
    expect(first.systemPrompt).toContain("`ats` 只做引用；`issueId` 只做归属和清 `replyPending`");
    expect(first.systemPrompt).toContain("只有第一条带");
    expect(first.systemPrompt).not.toContain("每条都 @");
    expect(first.systemPrompt).toContain("不要为下一步再 `CreateIssue`");
    expect(first.systemPrompt).toContain("用 `AskIssue`");
    expect(first.systemPrompt).toContain("不打断正在跑的步骤");
    expect(first.systemPrompt).not.toContain("讲清缺陷");
    expect(first.systemPrompt).toContain("只写查数据和出报告");
    expect(first.systemPrompt).toContain("instruction");
    expect(first.systemPrompt).toContain("--remind");
    expect(first.systemPrompt).not.toContain("线上");
    store.update(first.id, {
      systemPrompt: "旧提示",
      tools: ["ListIssues"],
      disallowedTools: ["Bash"],
    });
    const refreshed = ensureAssistantSession(store, { home });
    expect(refreshed.model).toBe(defaultScenarioModels().assistant);
    saveScenarioModelsFile({ version: 1, models: { assistant: "bot-model" } }, home);
    const switched = ensureAssistantSession(store, { home });
    expect(switched.id).toBe(first.id);
    expect(switched.model).toBe("bot-model");
    expect(refreshed.id).toBe(first.id);
    expect(refreshed.systemPrompt).toContain("短回复必须用 `SendMessage`");
    expect(refreshed.tools).toEqual([...ASSISTANT_TOOLS]);
    expect(refreshed.disallowedTools).toBeUndefined();
  });

  it("uses a separate workdir for dev homes and migrates an existing session", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-asst-dev-"));
    const store = createSessionStore({ home });
    const previous = process.env.MUSE_HOME_DIR;
    const previousOverride = process.env.MUSE_ASSISTANT_WORKDIR;
    delete process.env.MUSE_ASSISTANT_WORKDIR;
    try {
      delete process.env.MUSE_HOME_DIR;
      expect(resolveAssistantWorkdir(home)).toBe(
        path.join(home, "assistant-chat"),
      );
      const created = ensureAssistantSession(store, { home });
      expect(created.workdir).toBe(path.join(home, "assistant-chat"));

      process.env.MUSE_HOME_DIR = ".dev-muse-work";
      expect(resolveAssistantWorkdir(home)).toBe(
        path.join(home, "dev-assistant-chat"),
      );
      const migrated = ensureAssistantSession(store, { home });
      expect(migrated.id).toBe(created.id);
      expect(migrated.workdir).toBe(path.join(home, "dev-assistant-chat"));
      expect(fs.existsSync(migrated.workdir)).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.MUSE_HOME_DIR;
      else process.env.MUSE_HOME_DIR = previous;
      if (previousOverride === undefined) delete process.env.MUSE_ASSISTANT_WORKDIR;
      else process.env.MUSE_ASSISTANT_WORKDIR = previousOverride;
    }
  });

  it("honors MUSE_ASSISTANT_WORKDIR", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "muse-asst-override-"));
    const previous = process.env.MUSE_ASSISTANT_WORKDIR;
    try {
      process.env.MUSE_ASSISTANT_WORKDIR = "custom-assistant";
      expect(resolveAssistantWorkdir(home)).toBe(
        path.join(home, "custom-assistant"),
      );
    } finally {
      if (previous === undefined) delete process.env.MUSE_ASSISTANT_WORKDIR;
      else process.env.MUSE_ASSISTANT_WORKDIR = previous;
    }
  });
});
