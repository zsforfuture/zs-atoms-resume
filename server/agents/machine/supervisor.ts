import type { ArtifactType, MachineState, RunScope } from "@/lib/types";
import { parseRunBudgetPolicy } from "@/lib/types";
import type { Executor, ExecutorContext } from "./types";
import { getActiveLlm } from "../../llm/client";
import { callLlmStream, ExecError, extractJson, requirementContext, summarize, thinkPhase, withThinking } from "../executors/helpers";
import { RunTerminationError } from "./runControl";
import { contextMetaForText, formatRunHandoff, latestActiveArtifact, selectDocument } from "../context";

/**
 * 项目总管(Supervisor):先思考、再规划。
 * LLM 路径两段式——①内部思考(盘点需求完成度/历史对话/产物与文件状态,进入思维通道);
 * ②执行计划(具体到功能点,并输出 continue_state 决策,允许跳过已完成环节)。
 * 「继续完成」等迭代指令下,决策来自真实项目状态而非公式化 SOP。
 */

export const SOP_STATE_ORDER: MachineState[] = [
  "analyzing",
  "designing",
  "architecting",
  "coding",
  "reviewing",
  "delivering",
];

/** LLM 决策 continue_state 的合法取值域(planning 自身的下一环节) */
export const CONTINUE_STATES: MachineState[] = [...SOP_STATE_ORDER];

const STATE_LABEL: Record<MachineState, string> = {
  analyzing: "需求分析",
  designing: "产品设计",
  architecting: "技术方案",
  coding: "编码",
  reviewing: "质检",
  delivering: "交付",
  planning: "制定计划",
  fixing: "修复",
  rolling_back: "回退",
  awaiting_confirm: "等待确认",
  idle: "待启动",
  done: "已完成",
  error: "已终止",
  cancelled: "已停止",
};

/** 规则兜底:按「生效产物存在着 + 工程文件是否已产出」推断首个未完成环节 */
export function inferContinueState(ctx: ExecutorContext): MachineState {
  const active = (type: ArtifactType) => latestActiveArtifact(ctx.artifacts, type) != null;
  if (!active("prd")) return "analyzing";
  if (!active("design")) return "designing";
  if (!active("architecture")) return "architecting";
  if (ctx.files.length === 0) return "coding";
  return "reviewing";
}

/** 允许作为影响范围目标的工程组件路径(与工程师 sanitizeComponents 的边界一致) */
const SCOPE_PATH = /^src\/[\w./-]+\.(tsx|ts)$/;
const SCOPE_EXCLUDED = new Set(["src/main.tsx", "src/storage.ts"]);
const MAX_SCOPE_FILES = 12;

/**
 * 清洗总管 LLM 输出的影响范围:
 * - mode 必须为 full/incremental;files 必须全部是合法工程组件路径(去重、上限 12);
 * - incremental 只保留现存文件交集,交集为空则整体弃用(退化为全量,保证编码仍有目标);
 * - 任何非法输入一律返回 null,行为退化等同现状,绝不抛错。
 */
export function sanitizeScope(raw: unknown, ctx: ExecutorContext): RunScope | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<RunScope>;
  if (candidate.mode !== "full" && candidate.mode !== "incremental") return null;
  if (!Array.isArray(candidate.files)) return null;
  const files = [
    ...new Set(candidate.files.filter((file): file is string => typeof file === "string")),
  ].filter((path) => SCOPE_PATH.test(path) && !SCOPE_EXCLUDED.has(path)).slice(0, MAX_SCOPE_FILES);
  if (candidate.mode === "incremental") {
    const existing = new Set(ctx.files.map((file) => file.path));
    const narrowed = files.filter((path) => existing.has(path));
    if (!narrowed.length) return null;
    return {
      mode: "incremental",
      files: narrowed,
      reason: typeof candidate.reason === "string" ? candidate.reason.slice(0, 120) || undefined : undefined,
    };
  }
  return {
    mode: "full",
    files: [],
    reason: typeof candidate.reason === "string" ? candidate.reason.slice(0, 120) || undefined : undefined,
  };
}

/** 项目状态盘点:给总管 LLM 决定「继续做什么」的事实基础 */
function statusReport(ctx: ExecutorContext): string {
  const lines: string[] = [];
  for (const type of ["plan", "prd", "design", "architecture", "review"] as ArtifactType[]) {
    const latest = latestActiveArtifact(ctx.artifacts, type);
    if (!latest) {
      lines.push(`- ${type}:未产出`);
      continue;
    }
    const summary = selectDocument(latest, 400).text.replace(/\n+/g, " ");
    lines.push(`- ${type} v${latest.version}:${latest.title}(${latest.content.length} 字)· ${summary}`);
  }
  const files = ctx.files.map((f) => f.path);
  lines.push(`- 工程文件:${files.length ? `${files.length} 个(${files.slice(0, 8).join("、")}${files.length > 8 ? "…" : ""})` : "未产出"}`);
  lines.push(`- 本轮运行:${ctx.run.run_no ? `第 ${ctx.run.run_no} 轮` : "首轮"}(状态 ${ctx.run.state})`);
  return lines.join("\n");
}

function planUserContext(ctx: ExecutorContext, status: string): string {
  return [
    requirementContext(ctx),
    `应用参数:形态 ${ctx.spec.kind} · 名称 ${ctx.spec.appName}(${ctx.spec.tagline}) · 主色 ${ctx.spec.accentName} ${ctx.spec.accent}`,
    ctx.feedback ? `修订意见(来自驳回/失败反馈):${ctx.feedback}` : "",
    `项目状态盘点:\n${status}`,
    formatRunHandoff(ctx.run),
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function makePlanText(ctx: ExecutorContext): string {
  const decision = inferContinueState(ctx);
  const startIdx = Math.max(0, SOP_STATE_ORDER.indexOf(decision));
  const remaining = SOP_STATE_ORDER.slice(startIdx);
  const skipped = SOP_STATE_ORDER.slice(0, startIdx);
  const steps = remaining.map((s, i) => `${i + 1}. ${s}${STATE_LABEL[s] ? `(${STATE_LABEL[s]})` : ""}`).join("\n");
  const instructionLine = ctx.spec.instruction ? `\n\n## 本轮指令\n${ctx.spec.instruction}\n` : "";
  const feedbackLine = ctx.feedback ? `\n\n## 本轮修订意见\n${ctx.feedback}\n` : "";
  const incremental = skipped.length > 0;
  return `# 执行计划${incremental ? "(增量续作)" : ""} · ${ctx.spec.appName}

## 任务目标
${ctx.spec.prompt}${instructionLine}

## 项目续作判定
${incremental ? `已有生效产物的环节(${skipped.map((s) => STATE_LABEL[s]).join("、")})保持不变,本阶段直接进入「${STATE_LABEL[decision]}」;如后续环节发现历史产物缺陷,再回退重做。` : `全新构建,按 SOP 顺序从「${STATE_LABEL[decision]}」开始。`}

## SOP 执行顺序(本阶段)
${steps}

## 人工确认门
- G1 需求确认门:PRD 产出后暂停,等待用户确认
- G2 方案确认门:技术方案产出后暂停,等待用户确认
- G3 交付确认门:质检通过后暂停,等待用户确认
(本阶段被跳过的环节,其确认门不再重复询问)

## 预算与容错
- 临时网络/限流故障:单次调用自动退避补试 1 次
- 单步骤自纠上限:1 次(首次失败后共执行 2 轮,失败原因注入模型)
- 检查点回滚上限:1 次(回退上游重做)
- QA 返工上限:3 次
- 本轮 LLM 调用预算:${parseRunBudgetPolicy(ctx.run).maxLlmCalls} 次
- 本轮总 Token 预算:${parseRunBudgetPolicy(ctx.run).maxTokens}
- 本轮执行步骤预算:${parseRunBudgetPolicy(ctx.run).maxSteps} 次
${feedbackLine}`;
}

const THINK_SYSTEM =
  "你是项目总管(Orion)。这是内部思考阶段:基于项目总需求、历史对话与本轮指令,盘点项目状态,判断需求是否已满足、哪些 SOP 环节已有合格产物可以跳过、本轮应当从哪个环节继续、具体要做什么(落到功能点与文件,不要泛泛而谈)。只输出思考本身,500 字以内,不要输出执行计划。";

const PLAN_SYSTEM =
  "你是项目总管(Orion)。基于你的内部思考与项目状态,输出本轮执行计划(Markdown),以「# 执行计划」为标题。计划必须围绕用户的真实需求展开,禁止照搬流程模板:①需求理解——用一两句话复述你要解决什么问题、核心功能点是什么;②本轮动作——逐个环节说明具体做什么(落到功能点/文件/修改点),对已有合格产物而跳过的环节说明跳过原因;③主要风险与验收关注点。不要罗列预算数字与确认门流程(系统另行展示)。最后一行单独输出 JSON,格式:{\"continue_state\":\"<第一个未完成环节>\",\"scope\":{\"mode\":\"full|incremental\",\"files\":[\"src/xx.tsx\"],\"reason\":\"一句话\"}}。continue_state 取值必须来自 analyzing/designing/architecting/coding/reviewing/delivering;若项目已满足需求无需再构建,输出 delivering。scope 用于判定影响范围:若是增量诉求(bug 修复/小功能),mode 必须为 incremental 且 files 必须列出「项目状态盘点」中现存、需要修改的工程文件路径(仅 src/ 下现有 .tsx/.ts,不要列清单外文件);若为全新构建或需整体重构,输出 mode=full(files 可为空数组)。files 不允许包含 src/main.tsx、src/storage.ts。全文 600 字内。";

export const supervisorExecutor: Executor = {
  role: "supervisor",
  async run(ctx) {
    const incremental = ctx.artifacts.some((a) => !a.superseded);
    const status = statusReport(ctx);
    const dynamicContext = planUserContext(ctx, status);
    ctx.stream.context(contextMetaForText(dynamicContext));

    let plan: string | null = null;
    // 首个未完成环节(缺 PRD/设计/架构/代码中的哪一环)。LLM 决策只允许「从缺口开始」或「重做上游」,
    // 严禁越过缺口:全新项目必须先做需求分析,避免空项目被直接跳到编码/质检。
    const firstGap = inferContinueState(ctx);
    let decision = firstGap;
    let corrected: string | null = null;
    let scope: RunScope | null = null;

    if (getActiveLlm()) {
      try {
        ctx.stream.start({ type: "plan", title: `执行计划 · ${ctx.spec.appName}` });
        // ①思考:先明确「继续完成什么」,思考文本进入思维通道(不回灌正文)
        const thinking = await thinkPhase(ctx, THINK_SYSTEM, dynamicContext, 2400);
        // ②规划:结合思考输出执行计划 + continue_state 决策
        ctx.stream.phase("generating");
        const { content } = await callLlmStream(
          ctx.run.id,
          [
            { role: "system", content: PLAN_SYSTEM },
            {
              role: "user",
              content: `${dynamicContext}${withThinking("\n\n===== 你的内部思考(供规划参考,请勿直接复制) =====\n", thinking)}`,
            },
          ],
          {
            maxTokens: 3200,
            timeoutMs: 60_000,
            onText: (d) => ctx.stream.text(d),
            onThinking: (d) => ctx.stream.thinking(d),
          }
        );
        if (!content.includes("执行计划")) {
          throw new ExecError("LLM 计划未通过结构校验(缺少「执行计划」标题)");
        }
        const parsed = extractJson(content) as { continue_state?: string; scope?: unknown } | null;
        const decided = parsed?.continue_state;
        if (decided != null) {
          if (!CONTINUE_STATES.includes(decided as MachineState)) {
            throw new ExecError(`LLM 计划 continue_state 「${decided}」非法,必须从 ${CONTINUE_STATES.join("/")} 中取值`);
          }
          if (SOP_STATE_ORDER.indexOf(decided as MachineState) > SOP_STATE_ORDER.indexOf(firstGap)) {
            // 越过首个未完成环节(如空项目直接 reviewing)→ 强制纠正回首个缺口,保证各环节真实执行
            corrected = decided;
            decision = firstGap;
          } else {
            decision = decided as MachineState;
          }
        }
        // 影响范围判定:解析失败/非法一律退化为 null(等同现状全量)由执行层兜底,绝不因 scope 抛错
        scope = sanitizeScope(parsed?.scope, ctx);
        plan = content;
      } catch (err) {
        // 已配置 LLM 时不再静默降级模板计划:失败一律交状态机自纠重试 → 回滚 → 终止
        if (err instanceof ExecError || err instanceof RunTerminationError) throw err;
        throw new ExecError(`总管规划 LLM 调用失败:${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 确定性计划:同样经现场流一次性输出(LLM 路径已由上方 start + 流式推送)
    let fallback = plan ?? makePlanText(ctx);
    if (plan && corrected) {
      fallback = `${plan}\n\n> ⚠️ 决策校正:模型给出的 continue_state=${corrected} 越过首个未完成环节,已按项目实际状态纠正为 ${firstGap}。`;
    }
    if (!plan) {
      ctx.stream.start({ type: "plan", title: `执行计划 · ${ctx.spec.appName}` });
      ctx.stream.text(fallback);
    }

    const mode = plan ? "LLM" : "规则引擎";
    return {
      artifact: {
        type: "plan" as ArtifactType,
        title: `执行计划 · ${ctx.spec.appName}`,
        content: fallback,
      },
      summary:
        decision === "delivering"
          ? `总管(${mode})盘点确认:项目需求已满足,直接进入交付。`
          : `总管(${mode})${incremental ? "结合历史产物" : ""}判定从「${STATE_LABEL[decision]}」继续${
              plan ? `;${summarize(plan) || "计划已生成"}` : ",已跳过已完成环节"
            }`,
      nextState: decision,
      scope,
    };
  },
};