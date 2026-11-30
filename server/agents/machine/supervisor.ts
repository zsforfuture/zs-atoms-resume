import type { ArtifactType, MachineState } from "@/lib/types";
import type { Executor, ExecutorContext } from "./types";
import { getActiveLlm } from "../../llm/client";
import { callLlmStream, ExecError } from "../executors/helpers";

/**
 * 项目总管(Supervisor):编排计划、门控仲裁、失败决策。
 * 产出「执行计划」artifact:说明本轮 SOP 顺序、确认门位置与预算约束;
 * 迭代场景(历史已有生效产物)输出增量修订计划。
 */

export const SOP_STATE_ORDER: MachineState[] = [
  "analyzing",
  "designing",
  "architecting",
  "coding",
  "reviewing",
  "delivering",
];

const GATE_PLAN_LINES: Record<string, string> = {
  prd: "G1 需求确认门:PRD 产出后暂停,等待用户确认",
  architecture: "G2 方案确认门:技术方案产出后暂停,等待用户确认",
  delivery: "G3 交付确认门:质检通过后暂停,等待用户确认",
};

export function makePlanText(ctx: ExecutorContext): string {
  const incremental = ctx.artifacts.some((a) => !a.superseded);
  const header = incremental
    ? `# 执行计划(增量修订)· ${ctx.spec.appName}`
    : `# 执行计划 · ${ctx.spec.appName}`;
  const steps = SOP_STATE_ORDER.map((s, i) => `${i + 1}. ${s}`).join("\n");
  const feedbackLine = ctx.feedback ? `\n\n## 本轮修订意见\n${ctx.feedback}\n` : "";
  return `${header}

## 任务目标
${ctx.spec.prompt}

## SOP 执行顺序
${steps}

## 人工确认门
- ${GATE_PLAN_LINES.prd}
- ${GATE_PLAN_LINES.architecture}
- ${GATE_PLAN_LINES.delivery}

## 预算与容错
- 单步骤重试上限:2 次(自纠,失败原因注入模型)
- 检查点回滚上限:2 次(回退上游重做)
- QA 返工上限:3 次
- 本轮 LLM 调用预算:12 次
${feedbackLine}`;
}

export const supervisorExecutor: Executor = {
  role: "supervisor",
  async run(ctx) {
    const incremental = ctx.artifacts.some((a) => !a.superseded);
    let plan: string | null = null;

    if (getActiveLlm()) {
      try {
        ctx.stream.start({ type: "plan", title: `执行计划 · ${ctx.spec.appName}` });
        const { content } = await callLlmStream(
          ctx.run.id,
          [
            {
              role: "system",
              content:
                "你是项目总管(技术总监)。根据用户需求与团队情况制定执行计划(Markdown),必须包含「# 执行计划」标题与:SOP 执行顺序(analyzing/designing/architecting/coding/reviewing/delivering 六个环节逐条说明目标)、人工确认门(G1 需求/G2 方案/G3 交付)、预算与容错说明。语言精炼,500 字内。",
            },
            {
              role: "user",
              content: `需求:${ctx.spec.prompt}\n应用名:${ctx.spec.appName}\n模式:${incremental ? "增量修订(历史已有生效产物)" : "全新构建"}${ctx.feedback ? `\n修订意见:${ctx.feedback}` : ""}`,
            },
          ],
          {
            maxTokens: 1000,
            timeoutMs: 25_000,
            onText: (d) => ctx.stream.text(d),
            onThinking: (d) => ctx.stream.thinking(d),
          }
        );
        if (!content.includes("执行计划") || !content.includes("analyzing") || !content.includes("reviewing")) {
          throw new ExecError("LLM 计划未通过结构校验(缺少标题或 SOP 环节)");
        }
        plan = content;
      } catch (err) {
        // 结构校验失败 → 状态机重试;调用失败 → 降级确定性计划
        if (err instanceof ExecError) throw err;
      }
    }

    // 确定性计划:同样经现场流一次性输出(LLM 路径已由上方 start + 流式推送)
    const fallback = plan ?? makePlanText(ctx);
    if (!plan) {
      ctx.stream.start({ type: "plan", title: `执行计划 · ${ctx.spec.appName}` });
      ctx.stream.text(fallback);
    }

    return {
      artifact: {
        type: "plan" as ArtifactType,
        title: `执行计划 · ${ctx.spec.appName}`,
        content: fallback,
      },
      summary: plan
        ? `总管(LLM)已制定执行计划:${SOP_STATE_ORDER.length} 个环节、3 个确认门,现在开工。`
        : ctx.feedback
          ? `总管已按反馈修订执行计划,开始下一轮协作。`
          : `总管制定执行计划:${SOP_STATE_ORDER.length} 个环节、3 个确认门,现在开工。`,
    };
  },
};