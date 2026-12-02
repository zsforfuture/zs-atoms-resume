import type { ArtifactType, MachineState, RunScope } from "@/lib/types";
import { parseRunBudgetPolicy } from "@/lib/types";
import type { Executor, ExecutorContext } from "./types";
import { getActiveLlm } from "../../llm/client";
import { callLlmStream, ExecError, extractJson, requirementContext, summarize } from "../executors/helpers";
import { RunTerminationError } from "./runControl";
import { contextMetaForText, formatRunHandoff, latestActiveArtifact, selectDocument } from "../context";

/**
 * 项目总管(Supervisor):单次 Reasoner 调用内先思考、再规划。
 * 推理内容进入思维通道,正文输出执行计划与 continue_state/scope 决策。
 * 小改动在已有合格产物上直达 coding,仅修改最小文件范围;复杂需求仍按缺口走完整 SOP。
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
 * - incremental 保留模型明确列出的现存或新增文件;为空则弃用,绝不自行扩大范围;
 * - 任何非法输入一律返回 null,行为退化等同现状,绝不抛错。
 */
export function sanitizeScope(raw: unknown, ctx: ExecutorContext): RunScope | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<RunScope>;
  if (candidate.mode !== "full" && candidate.mode !== "incremental") return null;
  if (!Array.isArray(candidate.files)) return null;
  const files = [
    ...new Set(candidate.files.filter((file): file is string => typeof file === "string")),
  ].filter((path) => SCOPE_PATH.test(path) && !path.endsWith(".d.ts") && !SCOPE_EXCLUDED.has(path)).slice(0, MAX_SCOPE_FILES);
  if (candidate.mode === "incremental") {
    if (!files.length) return null;
    return {
      mode: "incremental",
      files,
      reason: typeof candidate.reason === "string" ? candidate.reason.slice(0, 120) || undefined : undefined,
    };
  }
  return {
    mode: "full",
    files: [],
    reason: typeof candidate.reason === "string" ? candidate.reason.slice(0, 120) || undefined : undefined,
  };
}

const WHOLE_APP_CHANGE = /(重做|重构|重新设计|全部重写|全量重建|整个应用|整个项目|所有文件|全新构建)/i;
const LOCAL_PATCH_CHANGE = /(调色|颜色|主色|配色|背景|字体|字号|圆角|间距|阴影|文案|标题|按钮文字|样式|视觉|渐变|光效|发光|动效|动画|炫|美化|小功能|小调整|小改动)/i;

/** 总管正文已经定位文件但 JSON scope 缺失时,直接恢复该决策,不追加第二次规划调用。 */
export function inferScopeFromPlan(plan: string, ctx: ExecutorContext): RunScope | null {
  if (!ctx.files.length || WHOLE_APP_CHANGE.test(ctx.spec.instruction ?? "")) return null;
  const files = [...new Set(plan.match(/src\/[\w./-]+\.(?:tsx|ts)/g) ?? [])];
  if (!files.length) return null;
  return sanitizeScope({ mode: "incremental", files, reason: "总管计划中明确的目标文件" }, ctx);
}

/** 局部视觉/文案或显式文件修改走确定性快速路径,避免模型漏填 scope 时退化为全量。 */
export function inferLocalScope(ctx: ExecutorContext): RunScope | null {
  const instruction = ctx.spec.instruction?.trim() ?? "";
  if (!instruction || !ctx.files.length || WHOLE_APP_CHANGE.test(instruction)) return null;
  const mentioned = ctx.files.map((file) => file.path).filter((path) => instruction.includes(path));
  if (!mentioned.length && !LOCAL_PATCH_CHANGE.test(instruction)) return null;
  const fallback = ctx.files.find((file) => file.path === "src/App.tsx")?.path;
  const files = mentioned.length ? mentioned : fallback ? [fallback] : [];
  if (!files.length) return null;
  return { mode: "incremental", files, reason: "明确的局部样式、文案或文件修改" };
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
  lines.push(`- 工程文件:${files.length ? `${files.length} 个(${files.slice(0, 24).join("、")}${files.length > 24 ? "…" : ""})` : "未产出"}`);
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
- QA 返工:有实质进展则继续,相同代码/产物重复出现时停止
- 本轮 LLM 动态额度:${parseRunBudgetPolicy(ctx.run).maxLlmCalls} 次
- 本轮 Token 动态额度:${parseRunBudgetPolicy(ctx.run).maxTokens}
- 本轮执行步骤动态额度:${parseRunBudgetPolicy(ctx.run).maxSteps} 次
${feedbackLine}`;
}

const PLAN_SYSTEM =
  "你是项目总管(Orion)。先在内部盘点总需求、历史对话、本轮指令、产物与文件状态,并先判断本轮属于整体调整还是局部调整,再输出执行计划(Markdown),不要把内部推理写入正文。计划以「# 执行计划」为标题,围绕真实需求说明:①需求理解;②本轮动作与跳过环节的原因,落到功能点/文件/修改点;③主要风险与验收关注点。已有完整工程时,调色、文案、局部样式、bug 修复或小功能必须优先 continue_state=coding 且 scope.mode=incremental,只列最少现存或确需新增的 src 文件,不得重跑 PRD/设计/架构;『背景更炫』『增加渐变/光效』『美化一下』等模糊视觉指令同样属于局部调整,应根据现有文件职责确定最小目标,不得因用户没写文件路径就做全量。只有整体重构、全站改版或影响范围确实无法局部化时才使用 scope.mode=full 并视缺口回退上游。coding 时 scope 必填。若无需改代码只验收可输出 reviewing,需求已全部满足输出 delivering。不要罗列预算数字与确认门流程。最后一行单独输出 JSON:{\"continue_state\":\"analyzing|designing|architecting|coding|reviewing|delivering\",\"scope\":{\"mode\":\"full|incremental\",\"files\":[\"src/xx.tsx\"],\"reason\":\"一句话\"}}。incremental 的 files 仅允许 src/ 下 .tsx/.ts,排除 src/main.tsx、src/storage.ts;full 的 files 为空数组。全文 600 字内。";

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
    let fastPath = false;

    if (getActiveLlm()) {
      try {
        ctx.stream.start({ type: "plan", title: `执行计划 · ${ctx.spec.appName}` });
        // Reasoner 在同一次物理请求内先推理再输出计划,避免重复发送完整项目背景。
        ctx.stream.phase("thinking");
        let generating = false;
        const { content } = await callLlmStream(
          ctx.run.id,
          [
            { role: "system", content: PLAN_SYSTEM },
            { role: "user", content: dynamicContext },
          ],
          {
            maxTokens: 3200,
            timeoutMs: 60_000,
            onText: (d) => {
              if (!generating) {
                generating = true;
                ctx.stream.phase("generating");
              }
              ctx.stream.text(d);
            },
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
        // 显式 full 必须尊重;scope 缺失/非法时先利用同次计划中的文件定位,再做局部指令兜底。
        scope = sanitizeScope(parsed?.scope, ctx);
        if (!scope) scope = inferScopeFromPlan(content, ctx) ?? inferLocalScope(ctx);
        if (scope?.mode === "incremental" && firstGap === "reviewing") {
          fastPath = true;
          decision = "coding";
        }
        plan = content;
      } catch (err) {
        // 已配置 LLM 时不再静默降级模板计划:失败一律交状态机自纠重试 → 回滚 → 终止
        if (err instanceof ExecError || err instanceof RunTerminationError) throw err;
        throw new ExecError(`总管规划 LLM 调用失败:${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (!plan && firstGap === "reviewing") {
      scope = inferLocalScope(ctx);
      if (scope) {
        decision = "coding";
        fastPath = true;
      }
    }

    // 确定性计划:同样经现场流一次性输出(LLM 路径已由上方 start + 流式推送)
    let fallback = plan ?? makePlanText(ctx);
    if (plan && corrected) {
      fallback = `${plan}\n\n> ⚠️ 决策校正:模型给出的 continue_state=${corrected} 越过首个未完成环节,已按项目实际状态纠正为 ${firstGap}。`;
    }
    if (fastPath && scope) {
      fallback += `\n\n> 小改动快速路径:跳过需求、设计与架构,仅对 ${scope.files.join("、")} 生成最小 diff,随后执行针对性质检。`;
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