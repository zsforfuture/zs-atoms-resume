import { generateCode, makeArchitecture } from "../engine";
import { getActiveLlm } from "../../llm/client";
import { callLlmStream, ExecError, requirementContext, summarize, thinkPhase, withThinking } from "./helpers";
import { RunTerminationError } from "../machine/runControl";
import { formatRunHandoff, latestActiveArtifact, mergeContextMeta, selectDocument } from "../context";
import type { Executor } from "../machine/types";

/**
 * 从技术方案中提取组件文件清单(File Tree Plan),供工程师按架构生成代码。
 * 只关心 src/ 下组件源码,工程壳文件由 scaffold 统一保底。
 */
export function extractComponentPlan(content: string): string[] {
  const paths = content.match(/src\/[\w./-]+\.(?:tsx|ts)/g) ?? [];
  return [...new Set(paths)].filter((p) => p !== "src/main.tsx" && p !== "src/storage.ts");
}

/** 架构师:先思考再输出技术方案与 File Tree Plan(引用 PRD/设计摘要与历史对话);仅未配置 LLM 时使用规则引擎 */

const THINK_SYSTEM =
  "你是资深前端架构师。这是内部思考阶段:基于 PRD/设计方案与本轮指令,思考组件怎么拆分、数据模型与 localStorage 怎么设计、上一版技术方案(如有)需要改哪些文件。只输出思考本身,300 字以内,不要输出技术方案。";

const ARCH_SYSTEM =
  "你是资深前端架构师。基于需求上下文(含你的内部思考)输出技术方案(Markdown),必须包含「# 技术方案」标题、架构决策(React+TS+Vite+Tailwind)、数据模型(TS 类型与 localStorage 存储键)、以及 File Tree Plan 代码块——逐行列出组件源码路径,必须含 src/App.tsx,组件拆分至 src/components/*.tsx(至少 3 个),共享类型 src/types.ts。若存在上一版技术方案且要求修订,请增量修改。全文 800 字内。";

export const architectExecutor: Executor = {
  role: "architect",
  async run(ctx) {
    const { spec, feedback } = ctx;
    const prd = selectDocument(latestActiveArtifact(ctx.artifacts, "prd"), 4000);
    const design = selectDocument(latestActiveArtifact(ctx.artifacts, "design"), 4000);
    const previous = selectDocument(latestActiveArtifact(ctx.artifacts, "architecture"), 3000);
    ctx.stream.context(mergeContextMeta(prd.meta, design.meta));

    if (getActiveLlm()) {
      try {
        ctx.stream.start({ type: "architecture", title: `技术方案 · ${spec.appName}` });
        const thinking = await thinkPhase(
          ctx,
          THINK_SYSTEM,
          `${requirementContext(ctx)}\n\n最新生效 PRD:\n${prd.text}\n\n最新生效设计:\n${design.text}`,
          2000
        );
        ctx.stream.phase("generating");
        const { content } = await callLlmStream(
          ctx.run.id,
          [
            { role: "system", content: ARCH_SYSTEM },
            {
              role: "user",
              content: `${requirementContext(ctx)}\n应用:${spec.appName}\n主色:${spec.accent}\n\n最新生效 PRD:\n${prd.text}\n\n最新生效设计:\n${design.text}${
                previous.text ? `\n\n上一版技术方案(增量修订基底):\n${previous.text}` : ""
              }${feedback ? `\n\n修订意见:${feedback}` : ""}${formatRunHandoff(ctx.run)}${withThinking("\n\n===== 你的内部思考(参考,请勿原文照搬) =====\n", thinking)}`,
            },
          ],
          {
            maxTokens: 3600,
            timeoutMs: 60_000,
            onText: (d) => ctx.stream.text(d),
            onThinking: (d) => ctx.stream.thinking(d),
          }
        );
        const plan = extractComponentPlan(content);
        if (!content.includes("技术方案") || !plan.includes("src/App.tsx")) {
          throw new ExecError("LLM 架构输出未通过结构校验(缺少「技术方案」标题或 File Tree Plan 未含 src/App.tsx,请逐行列出组件源码路径)");
        }
        return {
          artifact: { type: "architecture", title: `技术方案 · ${spec.appName}`, content },
          summary: `技术方案确定:${summarize(content) || "架构决策与组件拆分已输出"};组件树共 ${plan.length} 个源码文件${
            previous.text ? "(基于上一版增量修订)" : ""
          },等待确认。`,
        };
      } catch (err) {
        // 已配置 LLM 时不再静默降级模板:结构/网络问题一律交状态机自纠重试 → 回滚 → 终止
        if (err instanceof RunTerminationError || err instanceof ExecError) throw err;
        throw new ExecError(`技术方案 LLM 调用失败:${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 降级:确定性规则引擎(预生成工程文件集以引用其结构)
    const fallbackFiles = generateCode(spec);
    const fallbackContent = feedback
      ? `> 📝 修订意见:${feedback}\n\n${makeArchitecture(spec, fallbackFiles)}`
      : makeArchitecture(spec, fallbackFiles);
    ctx.stream.start({ type: "architecture", title: `技术方案 · ${spec.appName}` });
    ctx.stream.text(fallbackContent);
    return {
      artifact: {
        type: "architecture",
        title: `技术方案 · ${spec.appName}`,
        content: fallbackContent,
      },
      summary: `技术方案确定(LLM 输出不稳定,已降级规则引擎):React + TSX 工程共规划 ${fallbackFiles.length} 个文件,双模式预览,等待确认。`,
    };
  },
};