import { makeDesign } from "../engine";
import { getActiveLlm } from "../../llm/client";
import { callLlmStream, ExecError } from "./helpers";
import type { Executor } from "../machine/types";

/** 产品经理:LLM 规划功能与页面(引用上游 PRD 摘要),校验失败重试,调用失败降级规则引擎 */
export const pmExecutor: Executor = {
  role: "pm",
  async run(ctx) {
    const { spec, feedback } = ctx;
    const prd = ctx.artifacts.filter((a) => a.type === "prd" && !a.superseded).at(-1)?.content ?? "";

    if (getActiveLlm()) {
      try {
        ctx.stream.start({ type: "design", title: `设计方案 · ${spec.appName}` });
        const { content } = await callLlmStream(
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
          {
            maxTokens: 1200,
            timeoutMs: 25_000,
            onText: (d) => ctx.stream.text(d),
            onThinking: (d) => ctx.stream.thinking(d),
          }
        );
        if (!content.includes("设计方案")) {
          throw new ExecError("LLM 设计输出未通过结构校验(缺少「设计方案」标题)");
        }
        return {
          artifact: { type: "design", title: `设计方案 · ${spec.appName}`, content },
          summary: `设计方案就绪(LLM):${spec.features.length} 项 P0 功能已排定,等待架构师拆解。`,
        };
      } catch (err) {
        // 结构校验失败且本轮尚未自纠 → 状态机重试(带改进反馈);
        // 已自纠或基础设施错误(网络/超时)→ 降级内置规则引擎,保证自动任务可交付
        if (err instanceof ExecError && ctx.run.attempt < 1) throw err;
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
