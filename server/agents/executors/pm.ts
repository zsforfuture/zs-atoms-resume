import { makeDesign } from "../engine";
import { getActiveLlm } from "../../llm/client";
import { callLlmStream, ExecError, requirementContext, summarize } from "./helpers";
import { RunTerminationError } from "../machine/runControl";
import { formatRunHandoff, latestActiveArtifact, selectDocument } from "../context";
import type { Executor } from "../machine/types";

/** 产品经理:先思考再规划功能与页面(引用 PRD 摘要与历史对话);仅未配置 LLM 时使用规则引擎 */

const DESIGN_SYSTEM =
  "你是资深产品经理。先在内部核对 PRD、本轮指令、功能组织与上一版设计的修改点,再输出设计方案(Markdown),不要在正文复述推理。必须包含「# 设计方案」标题与:功能清单(P0 逐条)、页面结构(信息架构与布局)、视觉规范(主色/字体/圆角/阴影)、交互设计(核心操作与空状态)。若存在上一版设计且要求修订,请增量修改。全文 650 字内。";

export const pmExecutor: Executor = {
  role: "pm",
  async run(ctx) {
    const { spec, feedback } = ctx;
    const prd = selectDocument(latestActiveArtifact(ctx.artifacts, "prd"), 6000);
    const design = selectDocument(latestActiveArtifact(ctx.artifacts, "design"), 3000);
    ctx.stream.context(prd.meta);

    if (getActiveLlm()) {
      try {
        ctx.stream.start({ type: "design", title: `设计方案 · ${spec.appName}` });
        ctx.stream.phase("thinking");
        let generating = false;
        const { content } = await callLlmStream(
          ctx.run.id,
          [
            { role: "system", content: DESIGN_SYSTEM },
            {
              role: "user",
              content: `${requirementContext(ctx)}\n应用:${spec.appName}(${spec.tagline})\n主色:${spec.accentName} ${spec.accent}\n\n最新生效 PRD:\n${prd.text}${
                design.text ? `\n\n上一版设计方案(增量修订基底):\n${design.text}` : ""
              }${feedback ? `\n\n修订意见:${feedback}` : ""}${formatRunHandoff(ctx.run)}`,
            },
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
        if (!content.includes("设计方案")) {
          throw new ExecError("LLM 设计输出未通过结构校验(缺少「设计方案」标题)");
        }
        return {
          artifact: { type: "design", title: `设计方案 · ${spec.appName}`, content },
          summary: `设计方案就绪:${summarize(content) || "P0 功能与页面结构已排定"}${
            design.text ? "(基于上一版增量修订)" : ""
          },等待架构师拆解。`,
        };
      } catch (err) {
        // 已配置 LLM 时不再静默降级模板:结构/网络问题一律交状态机自纠重试 → 回滚 → 终止
        if (err instanceof RunTerminationError || err instanceof ExecError) throw err;
        throw new ExecError(`产品设计 LLM 调用失败:${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 降级:LLM 未配置或调用失败,回退确定性规则引擎
    const fallbackContent = feedback ? `> 📝 修订意见:${feedback}\n\n${makeDesign(spec)}` : makeDesign(spec);
    ctx.stream.start({ type: "design", title: `设计方案 · ${spec.appName}` });
    ctx.stream.text(fallbackContent);
    return {
      artifact: {
        type: "design",
        title: `设计方案 · ${spec.appName}`,
        content: fallbackContent,
      },
      summary: `设计方案就绪:主色 ${spec.accentName},${spec.features.length} 项 P0 功能已排定。`,
    };
  },
};