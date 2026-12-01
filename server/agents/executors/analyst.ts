import { makePrd } from "../engine";
import { getActiveLlm } from "../../llm/client";
import { callLlmStream, ExecError, requirementContext, summarize } from "./helpers";
import { RunTerminationError } from "../machine/runControl";
import { contextMetaForText, formatRunHandoff, latestActiveArtifact, selectDocument } from "../context";
import type { Executor } from "../machine/types";

/**
 * 需求分析师:
 * - LLM 可用 → 先内部思考(需求边界/历史对话/上一版 PRD 需如何修订),再生成 PRD
 * - 结构校验失败抛 ExecError(状态机重试,feedback 模型自纠)
 * - 仅 LLM 未配置时使用内建规则引擎;已配置 LLM 的失败交状态机自纠/回滚,不静默换成模板
 * 迭代场景注入原始需求 + 全部历史对话 + 上一版 PRD,保证上下文连续。
 */

const PRD_SYSTEM =
  "你是资深需求分析师。先在内部理解总需求、历史对话、本轮指令与上一版 PRD 的缺口,再输出精炼的中文产品需求文档(Markdown),不要在正文复述推理。必须包含「# 产品需求文档」标题与章节:需求背景、目标用户、核心功能(P0,不超过5条)、非功能需求、验收标准。若提供了上一版 PRD,请做增量修订而不是推倒重来;若应用名是通用占位名(如「灵感画布」),按需求确定一个贴切的名字。全文 700 字内。";

export const analystExecutor: Executor = {
  role: "analyst",
  async run(ctx) {
    const { spec, feedback } = ctx;
    const previous = selectDocument(latestActiveArtifact(ctx.artifacts, "prd"), 4000);
    const userContent = `${requirementContext(ctx)}${
      feedback ? `\n\n用户反馈(最高优先级,必须融合进需求):${feedback}` : ""
    }${previous.text ? `\n\n上一版需求文档(增量修订基底):\n${previous.text}` : ""}${formatRunHandoff(ctx.run)}`;
    ctx.stream.context(contextMetaForText(userContent));

    if (getActiveLlm()) {
      try {
        ctx.stream.start({ type: "prd", title: `产品需求文档 · ${spec.appName}` });
        // 单次 Reasoner 调用:推理进思考通道,正文只保留 PRD。
        ctx.stream.phase("thinking");
        let generating = false;
        const { content } = await callLlmStream(
          ctx.run.id,
          [
            { role: "system", content: PRD_SYSTEM },
            { role: "user", content: userContent },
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
        if (!content.includes("产品需求文档")) {
          throw new ExecError("LLM 输出未通过结构校验(缺少「产品需求文档」标题)");
        }
        return {
          artifact: { type: "prd", title: `产品需求文档 · ${spec.appName}`, content },
          summary: `需求分析完成:${summarize(content) || `「${spec.appName}」PRD 已生成`}${
            previous.text ? "(在上一版 PRD 上增量修订)" : ""
          },等待确认。`,
        };
      } catch (err) {
        // 已配置 LLM 时不再静默降级模板:结构/网络问题一律交状态机自纠重试 → 回滚 → 终止
        if (err instanceof RunTerminationError || err instanceof ExecError) throw err;
        throw new ExecError(`需求分析 LLM 调用失败:${err instanceof Error ? err.message : String(err)}`);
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