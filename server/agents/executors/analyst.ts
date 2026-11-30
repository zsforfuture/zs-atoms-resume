import { makePrd } from "../engine";
import { getActiveLlm } from "../../llm/client";
import { callLlmStream, ExecError } from "./helpers";
import type { Executor } from "../machine/types";

/**
 * 需求分析师:
 * - LLM 可用 → 生成 PRD,结构校验失败抛 ExecError(状态机重试,feedback 模型自纠)
 * - LLM 不可用/调用失败 → 降级到内建规则引擎(递进式故障处理:自纠 → 降级 → 回滚 → 升级)
 * 人工门驳回后重做时,将用户反馈注入 PRD。
 */
export const analystExecutor: Executor = {
  role: "analyst",
  async run(ctx) {
    const { spec, feedback } = ctx;
    const userContent = feedback ? `${spec.prompt}\n\n(用户反馈,请融合进需求):${feedback}` : spec.prompt;

    if (getActiveLlm()) {
      try {
        ctx.stream.start({ type: "prd", title: `产品需求文档 · ${spec.appName}` });
        const { content } = await callLlmStream(
          ctx.run.id,
          [
            {
              role: "system",
              content:
                "你是资深需求分析师。根据用户的指令,输出精炼的中文产品需求文档(Markdown),必须包含「# 产品需求文档」标题与以下章节:需求背景、目标用户、核心功能(P0,不超过5条)、非功能需求、验收标准。控制在600字内。",
            },
            { role: "user", content: userContent },
          ],
          {
            maxTokens: 1200,
            timeoutMs: 25_000,
            onText: (d) => ctx.stream.text(d),
            onThinking: (d) => ctx.stream.thinking(d),
          }
        );
        if (!content.includes("产品需求文档")) {
          throw new ExecError("LLM 输出未通过结构校验(缺少「产品需求文档」标题)");
        }
        return {
          artifact: { type: "prd", title: `产品需求文档 · ${spec.appName}`, content },
          summary: `需求分析完成:明确「${spec.appName}」的产品形态与 P0 功能,等待确认。`,
        };
      } catch (err) {
        // 结构校验失败且本轮尚未自纠 → 状态机重试(带改进反馈);
        // 已自纠或基础设施错误(网络/超时)→ 降级内置规则引擎,保证自动任务可交付
        if (err instanceof ExecError && ctx.run.attempt < 1) throw err;
      }
    }

    // 降级:LLM 未配置或调用失败,回退确定性规则引擎
    const fallbackContent = feedback ? `> 📝 用户反馈:${feedback}\n\n${makePrd(spec)}` : makePrd(spec);
    ctx.stream.start({ type: "prd", title: `产品需求文档 · ${spec.appName}` });
    ctx.stream.text(fallbackContent);
    return {
      artifact: {
        type: "prd",
        title: `产品需求文档 · ${spec.appName}`,
        content: fallbackContent,
      },
      summary: `需求分析完成(LLM 未配置,已回退内置规则引擎):「${spec.appName}」,等待确认。`,
    };
  },
};