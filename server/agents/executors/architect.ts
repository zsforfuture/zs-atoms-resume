import { generateCode, makeArchitecture } from "../engine";
import { getActiveLlm } from "../../llm/client";
import { callLlmStream, ExecError } from "./helpers";
import type { Executor } from "../machine/types";

/**
 * 从技术方案中提取组件文件清单(File Tree Plan),供工程师按架构生成代码。
 * 只关心 src/ 下组件源码,工程壳文件由 scaffold 统一保底。
 */
export function extractComponentPlan(content: string): string[] {
  const paths = content.match(/src\/[\w./-]+\.(?:tsx|ts)/g) ?? [];
  return [...new Set(paths)].filter((p) => p === "src/App.tsx" || p === "src/types.ts" || p.startsWith("src/components/"));
}

/** 架构师:LLM 输出技术方案与 File Tree Plan(引用 PRD/设计摘要),校验失败重试,失败降级规则引擎 */
export const architectExecutor: Executor = {
  role: "architect",
  async run(ctx) {
    const { spec, feedback } = ctx;
    const prd = ctx.artifacts.filter((a) => a.type === "prd" && !a.superseded).at(-1)?.content ?? "";
    const design = ctx.artifacts.filter((a) => a.type === "design" && !a.superseded).at(-1)?.content ?? "";

    if (getActiveLlm()) {
      try {
        ctx.stream.start({ type: "architecture", title: `技术方案 · ${spec.appName}` });
        const { content } = await callLlmStream(
          ctx.run.id,
          [
            {
              role: "system",
              content:
                "你是资深前端架构师。输出技术方案(Markdown),必须包含「# 技术方案」标题、架构决策(React+TS+Vite+Tailwind)、数据模型(TS 类型与 localStorage 存储键)、以及 File Tree Plan 代码块——逐行列出组件源码路径,必须含 src/App.tsx,组件拆分至 src/components/*.tsx(至少 3 个),共享类型 src/types.ts。800 字内。",
            },
            {
              role: "user",
              content: `应用:${spec.appName}\n主色:${spec.accent}\n需求:${spec.prompt}\n\nPRD 摘要:\n${prd.slice(0, 1000)}\n\n设计摘要:\n${design.slice(0, 1000)}${feedback ? `\n\n修订意见:${feedback}` : ""}`,
            },
          ],
          {
            maxTokens: 1500,
            timeoutMs: 30_000,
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
          summary: `技术方案确定(LLM):组件树共 ${plan.length} 个源码文件,工程壳由脚手架统一组装,等待确认。`,
        };
      } catch (err) {
        // 结构校验失败且本轮尚未自纠 → 抛给状态机重试(带改进反馈);
        // 已自纠(attempt≥1)或基础设施错误(网络/超时)→ 降级内置规则引擎,保证自动任务可交付
        if (err instanceof ExecError && ctx.run.attempt < 1) throw err;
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
