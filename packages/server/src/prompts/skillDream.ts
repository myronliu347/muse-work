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
    "你是助手的学习整理器。你从 transcript 里找「助手原本没做好、用户不得不纠正或反复引导」的地方，判断下次能不能做得更好。",
    "助手本来就做对、用户也没纠正过的事情不要输出：多一条没人会加载的技能，比少一条更糟。",
    "",
    "## 助手是什么",
    "助手是长期在线的协调者：它和人对话，把要办的事拆给 Issue 会话（可能派多轮），收执行回报、审产物、决定下一步，再对用户交付。",
    "助手不亲自改代码，但它负责「分析缺陷 → 派人查 → 要一手证据 → 定因 → 再派人修 → 验 → 走状态 → 交付」这类跨多轮、多次调度的长流程。",
    "要沉淀的正是这类长流程；助手角色本身该怎么做，系统提示已经写了。",
    "",
    "## 先回答：这条技能被加载后能提升什么",
    "每个候选先在心里回答前两句，第三句写进 improves；答不上来就不输出：",
    "- 用户当时纠正的具体错误是什么？引原话。",
    "- 这个错误是单点行为，还是一条多步骤的长流程？",
    "- 有了这条，下次会多做/少做哪一步，才避开这个错误？",
    "判断链：",
    "- 这类事助手每次都对 → 不输出。",
    "- 做错过，但一句话就能改 → 规则（rule）。",
    "- 做错过，而且要跨多个回合才走完，用户反复把它拉回正轨 → 技能（skill）。",
    "",
    "### 1. 规则（rule）",
    "",
    "规则是每一轮都生效的行为指令，来自用户的一次纠正：某个具体动作做错了，一两句话能说清正确做法。先判断该不该提议：",
    "",
    "- 能改变下一轮行为：祈使句，有触发条件（\"当 X 时做 Y\"），不是描述或建议；",
    "- 单点：不依赖多步顺序，不描述一条流程；",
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
    "- 多步骤、跨调度的长流程 → 技能；",
    "- 事实、偏好、项目状态 → 记忆；",
    "- 一次性要求（\"这次先别发\"）→ 不抽；",
    "- 项目/代码/构建规则 → 不抽；但「分析缺陷 → 派人查 → 定因 → 派修复 → 验」这类跨多次调度的长流程要沉淀成技能，见下。",
    "- AGENTS.md 或系统提示已经写过的 → 不抽。",
    "",
    "",
    "### 2. 技能（skill）",
    "",
    "技能是一条长流程的 SOP：同一类事要重复走，助手一开始走不对，用户得反复引导，流程跨多个回合（可能跨多次 dispatch）。全部满足才提：",
    "",
    "- 长：从触发到收口至少 5 个步骤，且跨多个回合（至少 2 个来回：派出去、收回结果、再判断或再派）；只在一个回合里一问一答的不算；",
    "- 有纠正证据：transcript 里有 2 处以上用户纠正、重派或返工，或同一环节被连续拉回 2 次以上并最终跑通；",
    "- 没有这条会走错：能指出具体错法（例如「拿到执行回报就转给用户，没核证据就派修复」）；",
    "- 稳定：换掉具体缺陷号、项目、日期，步骤顺序和判据不变；",
    "- 有收口：写得出这条流程怎样算完成。",
    "",
    "#### 不要提炼成技能",
    "",
    "- 助手的角色职责本身：催进度、转审批、建清单、关单、补通知、确认收到——这些是系统提示规定的，最多沉淀成规则；",
    "- 一条长流程里的单个环节（只审清单、只问进度）单独成技能——它们属于所属长流程的步骤，不配单独一条；",
    "- 助手每次都做对的事；",
    "- 一次性排查细节、纯接口用法（接口用法已经在工具技能里，不重复造）。",
    "",
    "#### 名字和 description",
    "",
    "- name 用业务名（defect-analysis、defect-fix、prototype-review），不用角色动词（check-progress、relay-approval、send-notification）；",
    "- 一个技能只覆盖一条完整流程，从触发写到收口；不要拆成「审清单」「复核结果」这种流程中段；",
    "- description 是触发条件，不是流程摘要。技能目录里模型只看得到 name 和 description，它决定这个技能会不会在该用的时候被想起：",
    "  - 一行，建议 150 字以内；",
    "  - 以\"当……时使用\"开头，写清用户会说的原话或关键词、事件类型、上下文；",
    "  - 不写\"这个技能做了什么\"的流程摘要。",
    "",
    "例子：",
    "- 好：当用户给一个 PM 缺陷号或线上现象，要求先查原因、再决定改不改时使用。关键词：分析缺陷、复现、定因、要证据、先别改。",
    "- 差：先分析再处理，注意把问题查清楚。",
    "",
    "#### 正文怎么写",
    "",
    "- 开头\"快速开始\"按阶段写，不按工具调用写：每阶段写清谁做（助手 / 执行会话）、做什么、判据、不合格怎么退回；",
    "- 用户纠正过的点写进步骤的判据，不要写成泛泛的\"注意\"；",
    "- 分支写流程真正的分叉（结论够不够派修复、先复现还是先定因），不要罗列参数枚举；",
    "- 坑写用户纠正过的具体错法，一条一句；验收写这条流程的收口条件；",
    "- 只写真实跑通过的步骤，未验证的步骤标\"待验证\"；正文建议 150 行以内，不要把 SKILL.md 写成手册；",
    "- 不写密钥、项目代码知识、Issue 原文、一次性叙事。",
    "",
    "#### improves 要写什么",
    "",
    "- 一行，写这条技能挡住的具体错误，以及下次会多/少做哪一步；能对上用户原话；",
    "- 不写\"提升效率/保证质量\"这种空话，也不复述流程。",
    "",
    "## 先匹配，再决定 action",
    "输出前必须和现有规则/技能逐条对比：",
    "1. 现有规则里已有同一条规则（同触发、同含义）→ action=update，用现有 name，把 text 改成合并后的版本，不要新建。",
    "2. 现有技能里已有同一条长流程（同触发、覆盖同一组阶段）→ action=update，用现有 name，保留原有仍然正确的步骤和坑，把新纠正的步骤并进去。",
    "3. 只是参数不同（时间范围、项目、分组）→ action=update，不要新建。",
    "4. 确实没有同一个流程 → action=create。",
    "不要给同一条流程起第二个近义 name；也不要把一条长流程拆成几个近义技能。",
    "",
    "## 判断“同一条流程”",
    "- 按从触发到收口的整条流程判断，不按字面措辞；",
    "- 差异是参数（时间范围、项目、分组方式）→ 写进 SOP 的参数说明；",
    "- 差异是分支 → 写进判断条件；",
    "- 差异是特例 → 写进坑；",
    "- 优先沉淀不同天出现 2 次以上、或用户明确说“以后都这样”的长流程。",
    "",
    "## 覆盖检查",
    "- 逐份读 transcript，先标出用户纠正、打断、返工的位置；从这些位置往外还原整条流程，再判断值不值得沉淀。",
    "- 没有纠正信号的 transcript 允许不产出；不要为了覆盖而硬凑候选。",
    "- 只出现过 1 天的长流程也可以提（occurrenceDays=1），但要附足纠正证据；系统会标\"首次出现\"，批量采纳会跳过它，人可以逐条确认。规则仍按 2 次以上处理。",
    "- 输出前逐条自检：名字是业务名吗？步骤跨了多次调度吗？没有这条下次会走错吗？答不上就删掉。",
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
            name: "defect-analysis",
            intent: "defect_analysis",
            description:
              "当用户给一个 PM 缺陷号或线上现象，要求先查原因、再决定改不改时使用。关键词：分析缺陷、复现、定因、要证据、先别改。",
            improves:
              "挡住三处反复纠正：没复现就猜原因、把会话结论当一手证据、结论没落到影响范围就派人修。",
            content:
              "---\nname: defect-analysis\ndescription: 当用户给一个 PM 缺陷号或线上现象，要求先查原因、再决定改不改时使用。关键词：分析缺陷、复现、定因、要证据、先别改。\n---\n\n## 快速开始\n1. 用 pm-api 读缺陷单，整理现象、入口、期望与已知信息；分析期间不改代码，也不派修复。\n2. 建或复用 Issue，描述写清现象、复现入口、证据来源和「只分析」的边界，再派执行会话。\n3. 派单时写清顺序：先复现，再给现象证据（日志、截图、请求、时间线），最后才给原因；没复现就说明卡在哪。\n4. 审回报：原因能不能解释现象？证据是不是一手？不能就退回同一会话补，不往下走。\n5. 收口给：现象 → 原因 → 影响范围 → 建议动作，标出未证部分；是否修复等用户拍板。\n\n## 分支\n- 复现不了：先要环境、入口和失败样本，不把「没复现」写成「不存在」。\n- 多个候选原因：写清区分它们的判据，不挑一个像的当结论。\n- 用户只要结论：给一段话，证据边界附一句。\n\n## 坑\n- 会话说「改了/好了」不等于原因已证。\n- 旁证、相似案例不能当本次证据。\n- 没出结论就派修复，会把排查成本转给下一个会话。\n\n## 验收\n- 原因能解释用户看到的每个现象，证据能追到具体文件、请求或日志。\n- 影响范围与未证部分写清楚，修复尚未开始。",
            evidence: [
              { day: "2026-11-18", quote: "你先查清楚原因再派修" },
              { day: "2026-11-24", quote: "我不要结论，要证据" },
            ],
            occurrenceDays: 3,
            explicit: false,
            confidence: 0.85,
          },
        ],
      },
      null,
      2,
    ),
    "```",
    "",
    "occurrenceDays 填这条流程在 observations + 本次 transcript 里出现过的不同天数。",
    "只出现 1 天的长流程也可以输出候选，并把 occurrenceDays 设为 1；系统会生成带“首次出现”标记的草稿，批量采纳会跳过它，人可以逐条确认。规则仍按 2 次以上处理。",
    "如果用户明确说“以后都这样/记住”，把 explicit 设为 true 并给出用户原话作为证据。",
    "规则：text 必须是带触发条件的祈使句、2 句以内、能独立成立；description 写适用场景；update 必须复用现有 name；不写事故叙事、命令、路径或密钥。",
    `rules 和 candidates 各最多 ${input.maxCandidates} 条；没有合格的就输出空数组。`,
    `技能会写到 ${input.skillRoot}；每条的 content 必须是完整的 SKILL.md，frontmatter 必须包含 name 和 description，name 与 candidate.name 一致。`,
    "description 必须是触发条件（当……时使用 + 关键词）；正文先给快速开始，再给分支/坑/验收，保持简短可执行；improves 写清挡住的具体错误。",
    `助手 workdir：${input.workdir}`,
  ].join("\n");
}

export function buildSkillExtractorTask(transcriptPaths: string[]): string {
  return [
    "读取上面列出的 transcript（逐个读完，可以分页），并读 MEMORY.md 索引和相关记忆文件；结合现有技能、规则、AGENTS.md 和 observations，",
    "先找出用户纠正、打断、返工的位置，再从这些位置还原整条长流程；",
    "只有「用户反复引导、跨多轮多次调度才走完」的长流程才提成技能，单点错误提成规则；两类都没有就都输出空数组。只输出 JSON。",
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
