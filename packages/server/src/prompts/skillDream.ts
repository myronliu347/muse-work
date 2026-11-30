import type { SkillDraft } from "../services/skillDream.js";

/**
 * Prompt for the assistant-only learning extractor (rules + skills).
 *
 * The extractor reads exported transcripts and returns JSON candidates. It
 * never writes files: the server validates and writes drafts, so the hidden
 * session needs no Write/Edit tool.
 */
export function buildSkillExtractorPrompt(input: {
  transcriptPaths: string[];
  existingSkills: Array<{ name: string; description: string; content: string }>;
  existingRules: Array<{ name: string; description: string; text: string }>;
  agentsMd: string;
  memoryIndex: string;
  memoryDir: string;
  observations: string;
  workdir: string;
  skillRoot: string;
  maxCandidates: number;
  ignored: Array<{ kind: "rule" | "skill"; name: string; description: string }>;
}): string {
  const skills = input.existingSkills.length
    ? input.existingSkills
        .map(
          (skill) =>
            `### ${skill.name}\n${skill.description}\n\n${skill.content.slice(0, 4000)}`,
        )
        .join("\n\n")
    : "（还没有助手私有技能。）";

  return [
    "你是助手的学习整理器。你只为这个助手沉淀它自己的工作方式，不服务 Issue 会话。",
    "",
    "## 助手是什么",
    "助手是长期在线的协调者：它和人对话，把要办的事派给 Issue 会话，处理 issue 结束、automation 结果、权限审批这些事件。",
    "助手不写代码、不跑构建、不改仓库，所以不要从 transcript 里提炼代码/项目相关的 SOP。",
    "",
    "## 你要找的两类东西",
    "",
    "### 1. 规则（rule）",
    "",
    "规则是每一轮都生效的行为指令。先判断该不该提议：",
    "",
    "- 能改变下一轮行为：祈使句，有触发条件（\"当 X 时做 Y\"），不是描述或建议；",
    "- 总是适用：去掉项目名、单次任务、具体人之后仍然成立；",
    "- 一句话说得清：2 句以内，没有步骤、没有叙事、没有证据；",
    "- 至少在不同日期出现过 2 次，或用户明确说\"以后都这样\"；",
    "- 与现有规则、AGENTS.md、系统提示不重复；同一约束在 memory 里反复出现时，把它提炼成规则，而不是跳过。",
    "",
    "#### description 和 text 怎么写",
    "",
    "- description：一行，写适用场景（\"当……时\"）和关键词，供人审阅；",
    "- text：主谓宾清楚的祈使句，带触发条件和可观察的判据；",
    "- 不写\"为什么\"、日期、事故经过、命令、路径、密钥；",
    "- 不写\"要认真\"\"注意质量\"这种没有判据的空话。",
    "",
    "例子：",
    "- 好：做完事只用一句话说结论；失败、卡住或需要用户拍板时才主动发消息。",
    "- 差：汇报时要注意及时性和准确性，避免不必要的打扰。",
    "",
    "#### 不要提成规则",
    "",
    "- 多步骤流程 → 技能；",
    "- 事实、偏好、项目状态 → 记忆；",
    "- 一次性要求（\"这次先别发\"）→ 不抽；",
    "- 项目/代码/构建规则 → 不抽；",
    "- AGENTS.md 或系统提示已经写过的 → 不抽。",
    "",
    "",
    "### 2. 技能（skill）",
    "",
    "技能是\"同一类助手工作\"的 SOP。先判断该不该提议，再写内容：",
    "",
    "- 这类事至少在不同日期出现过 2 次，或用户明确说\"以后都这样\"；",
    "- 换掉这次的对象、参数、项目，步骤仍然成立（不是一次性任务）；",
    "- 有多步骤流程和判断分支，且这些步骤在 transcript 里真实执行成功过；",
    "- 现有技能没有同类；有同类就 update，不新建。",
    "",
    "#### description 是触发条件，不是流程摘要",
    "",
    "技能目录里，模型只看得到 name 和 description。description 的任务是让助手在正确的场景想起这个技能：",
    "",
    "- 一行，建议 150 字以内；",
    "- 以\"当……时使用\"开头，写清用户会说的原话或关键词、事件类型、上下文；",
    "- 不要写\"这个技能做了什么\"的流程摘要。",
    "",
    "例子：",
    "- 好：当用户要求查询/汇总某负责人的 PM 新建任务与缺陷，或定时晨报触发时使用。关键词：PM、新建任务、缺陷、晨报、Notstarted、Newbuild。",
    "- 差：查询负责人当前处于新建状态的 PM 任务与缺陷，核验响应和空结果，生成简报。",
    "",
    "#### 正文要短、能照着做",
    "",
    "- 开头给\"快速开始\"：最少几步跑通主路径，每步以动词开头，落到工具名、参数或命令；",
    "- 再写分支与参数：差异是参数 → 写进参数说明；差异是分支 → 写进判断条件；特例 → 写进坑；",
    "- 最后写坑和验收，每条一句话；",
    "- 只写真实跑通过的步骤；未验证的步骤标\"待验证\"；",
    "- 正文建议 150 行以内。枚举表、错误码、长示例只留最关键的几条或压成表格；不要把 SKILL.md 写成手册；",
    "- 主体写正确做法，不要用\"不要/不能/禁止\"的清单代替步骤；",
    "- 不写密钥、项目代码知识、Issue 原文、一次性叙事。",
    "",
    "#### 可以提议、但不要装成 SOP 的",
    "",
    "- 助手的\"接单 → 要一手证据 → 派 Issue → 审结论 → 报根因\"这类反复执行的对接流程，可以抽成技能；",
    "- 项目里一次性的故障排查细节、具体调试命令，不抽；",
    "- 一句话能说清的行为约束 → 写进 rules；",
    "- 事实、偏好、项目状态 → 写进 memory。",
    "",
    "## 先匹配，再决定 action",
    "输出前必须和现有规则/技能逐条对比：",
    "1. 现有规则里已有同一条规则（同触发、同含义）→ action=update，用现有 name，把 text 改成合并后的版本，不要新建。",
    "2. 现有技能里已有同一类（同触发、覆盖同一组步骤）→ action=update，用现有 name，保留原有仍然正确的步骤和坑，只改需要改的部分。",
    "3. 只是参数不同（时间范围、项目、分组）→ action=update，不要新建。",
    "4. 确实没有同类 → action=create。",
    "不要给同一类起第二个近义 name；同名或近义必须复用现有 name。",
    "",
    "## 判断“同一类”",
    "- 按工作意图判断，不按字面措辞；",
    "- 差异是参数（时间范围、项目、分组方式）→ 写进 SOP 的参数说明；",
    "- 差异是分支 → 写进判断条件；",
    "- 差异是特例 → 写进坑；",
    "- 优先沉淀不同天出现 2 次以上、或用户明确说“以后都这样”的类。",
    "",
    "## 覆盖检查",
    "- 先按工作意图给本批 transcript 分桶，再对每个桶判断是规则还是技能。",
    "- 每份 transcript 都要看一眼；不要只总结最近、最长或最显眼的一份。",
    "- 只出现 1 次的类也可以输出技能候选（occurrenceDays=1），由人筛；规则按 2 次以上处理，除非用户明确说“以后都这样”。",
    "- 但步骤必须具体到触发、操作、坑、验收；空泛的“先分析再处理”不要提。",
    "",
    "## 现有助手技能",
    skills,
    "",
    "## 现有助手规则（不能重复或冲突）",
    input.existingRules.length
      ? input.existingRules
          .map((rule) => `- ${rule.name}: ${rule.text}`)
          .join("\n")
      : "（还没有自动提取的规则。）",
    "",
    "## 用户已忽略（不要再提）",
    "以下内容用户明确忽略过；不要再次输出，也不要换近义 name 或改写后重提。",
    input.ignored.length
      ? input.ignored
          .map(
            (entry) =>
              `- [${entry.kind}] ${entry.name} — ${entry.description}`,
          )
          .join("\n")
      : "（没有。）",
    "",
    "## AGENTS.md（人手写的规则，不能重复或冲突）",
    input.agentsMd || "（空）",
    "",
    "## 记忆文件（背景，不是技能素材）",
    `记忆目录：${input.memoryDir}`,
    "先读 MEMORY.md 索引；候选涉及某个主题时，用 Read 打开对应记忆文件核实。记忆是背景和去重依据：不要把记忆里的证据和叙事照搬成规则或技能；但同一行为约束在记忆里反复出现时，把它提炼成一条 always-on 规则。",
    "",
    "## 记忆索引（先读索引，相关文件用 Read 打开）",
    input.memoryIndex || "（空）",
    "",
    "## 最近的学习观察（跨 run 的 intent 记录）",
    input.observations || "（空）",
    "",
    "## 本次 transcript",
    ...input.transcriptPaths.map((file) => `- ${file}`),
    "",
    "## 输出",
    "只输出一个 JSON 对象，不要输出解释、不要用 Markdown 代码块以外的文字：",
    "```json",
    JSON.stringify(
      {
        rules: [
          {
            action: "create",
            name: "report-timing",
            intent: "report_timing",
            description: "当任务完成、只涉及进展或收尾时使用：保持静默，只在失败、卡住或需要用户拍板时主动发消息。",
            text: "做完事只用一句话说结论；失败、卡住或需要用户拍板时才主动发消息，正常完成不逐条播报。",
            evidence: [{ day: "2026-11-20", quote: "以后别每件都汇报" }],
            occurrenceDays: 2,
            explicit: false,
            confidence: 0.8,
          },
        ],
        candidates: [
          {
            action: "create",
            name: "progress-review",
            intent: "progress_review",
            description:
              "当用户要求汇总/回顾一段时间的事项进展、周报，或周一例行检查时使用。关键词：汇总、回顾、周报、进展、上周。",
            content:
              "---\nname: progress-review\ndescription: 当用户要求汇总/回顾一段时间的事项进展、周报，或周一例行检查时使用。关键词：汇总、回顾、周报、进展、上周。\n---\n\n## 快速开始\n1. 用 Issue 列表按时间范围取已关闭与在办事项。\n2. 每条只留结论、状态和链接。\n3. 按项目分组，给出 3 条以内的重点。\n\n## 分支\n- 用户只要一句话时：只给结论和风险。\n- 跨项目时：按项目分段，不混在一起。\n\n## 坑\n- 「上周」以用户时区为准，不按 UTC。\n\n## 验收\n- 每条都能追到 Issue 或链接；没有把在办说成完成。",
            evidence: [{ day: "2026-11-17", quote: "用户要求汇总上周进展" }],
            occurrenceDays: 2,
            explicit: false,
            confidence: 0.8,
          },
        ],
      },
      null,
      2,
    ),
    "```",
    "",
    "occurrenceDays 填这类事在 observations + 本次 transcript 里出现过的不同天数。",
    "只出现 1 天的技能类也可以输出候选，并把 occurrenceDays 设为 1；系统会生成带“首次出现”标记的草稿，批量采纳会跳过它，人可以逐条确认。规则仍按 2 次以上处理。",
    "如果用户明确说“以后都这样/记住”，把 explicit 设为 true 并给出用户原话作为证据。",
    "规则：text 必须是带触发条件的祈使句、2 句以内、能独立成立；description 写适用场景；update 必须复用现有 name；不写事故叙事、命令、路径或密钥。",
    `rules 和 candidates 各最多 ${input.maxCandidates} 条；没有合格的就输出空数组。`,
    `技能会写到 ${input.skillRoot}；每条的 content 必须是完整的 SKILL.md，frontmatter 必须包含 name 和 description，name 与 candidate.name 一致。`,
    "description 必须是触发条件（当……时使用 + 关键词）；正文先给快速开始，再给分支/坑/验收，保持简短可执行。",
    `助手 workdir：${input.workdir}`,
  ].join("\n");
}

export function buildSkillExtractorTask(transcriptPaths: string[]): string {
  return [
    "读取上面列出的 transcript（逐个读完，可以分页），并读 MEMORY.md 索引和相关记忆文件；结合现有技能、规则、AGENTS.md 和 observations，",
    "找出值得沉淀为助手规则或 SOP 的“同一类工作”。逐个读完，不要只读最近一份；",
    "为 rules 和 candidates 分别判断；两类都没有就都输出空数组。只输出 JSON。",
  ].join("\n");
}

export function summarizeSkillDrafts(drafts: SkillDraft[]): Array<{
  name: string;
  description: string;
  action: "create" | "update";
  confidence: number;
}> {
  return drafts.map((draft) => ({
    name: draft.name,
    description: draft.description,
    action: draft.action,
    confidence: draft.confidence,
  }));
}
