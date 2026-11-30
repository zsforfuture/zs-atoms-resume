import { makeDesign } from "../engine";
import { getActiveLlm } from "../../llm/client";
import { callLlm, ExecError } from "./helpers";
import type { Executor } from "../machine/types";

/** 产品经理:LLM 规划功能与页面(引用上游 PRD 摘要),校验失败重试,调用失败降级规则引擎 */
export const pmExecutor: Executor = {
  role: "pm",
  async run(ctx) {
    const { spec, feedback } = ctx;
    const prd = ctx.artifacts.filter((a) => a.type === "prd" && !a.superseded).at(-1)?.content ?? "";

    if (getActiveLlm()) {
      try {
        const content = await callLlm(
          ctx.run.id,
          [
            {
              role: "system",
              content:
                "你是资深产品经理。根据 PRD 输出设计方案(Markdown),必须包含「# 设计方案」标题与:功能清单(P0 逐条)、页面结构(信息架构与布局)、视觉规范(主色/字体/圆角/阴影)、交互设计(核心操作与空状态)。600 字内。",
            },
            {
              role: "user",
              content: `应用:${spec.appName}(${spec.tagline})\n主色:${spec.accentName} ${spec.accent}\n需求:${spec.prompt}\n\nPRD 摘要:\n${prd.slice(0, 1500)}${feedback ? `\n\n修订意见:${feedback}` : ""}`,
            },
          ],
          { maxTokens: 1200, timeoutMs: 25_000 }
        );
        if (!content.includes("设计方案")) {
          throw new ExecError("LLM 设计输出未通过结构校验(缺少「设计方案」标题)");
        }
        return {
          artifact: { type: "design", title: `设计方案 · ${spec.appName}`, content },
          summary: `设计方案就绪(LLM):${spec.features.length} 项 P0 功能已排定,等待架构师拆解。`,
        };
      } catch (err) {
        if (err instanceof ExecError) throw err;
      }
    }

    // 降级:LLM 未配置或调用失败,回退确定性规则引擎
    const design = makeDesign(spec);
    return {
      artifact: {
        type: "design",
        title: `设计方案 · ${spec.appName}`,
        content: feedback ? `> 📝 修订意见:${feedback}\n\n${design}` : design,
      },
      summary: `设计方案就绪:主色 ${spec.accentName},${spec.features.length} 项 P0 功能已排定。`,
    };
  },
};
