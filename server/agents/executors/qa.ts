import { reviewCode, runChecks } from "../engine";
import { getActiveLlm } from "../../llm/client";
import { callLlmStream, ExecError, extractJson } from "./helpers";
import type { Executor } from "../machine/types";

interface LlmVerdict {
  passed: boolean;
  issues: string[];
}

/** QA 工程师:静态检查(硬门槛)+ LLM 语义审查(功能覆盖/交互合理性),合并结论 */
export const qaExecutor: Executor = {
  role: "qa",
  async run(ctx) {
    const { spec } = ctx;
    const checks = runChecks(spec, ctx.files);
    const staticFailures = checks.filter((c) => !c.ok).map((c) => `${c.name}:${c.detail}`);

    // 静态检查未过:直接驳回(失败清单注入工程师),不消耗 LLM 调用
    if (staticFailures.length) {
      const staticReport = reviewCode(spec, ctx.files);
      ctx.stream.start({ type: "review", title: `质量检查报告 · ${spec.appName}` });
      ctx.stream.text(staticReport);
      return {
        artifact: { type: "review", title: `质量检查报告 · ${spec.appName}`, content: staticReport },
        summary: `质检发现 ${staticFailures.length} 项风险(${checks.filter((c) => !c.ok).map((f) => f.name).join("、")}),驳回工程师修复。`,
        qa: { passed: false, failures: staticFailures },
      };
    }

    // 提前开卡:LLM 语义审查期间仅思考通道有进度,结论并入报告后一次性推送
    ctx.stream.start({ type: "review", title: `质量检查报告 · ${spec.appName}` });

    // 静态全过 → LLM 语义审查(功能是否覆盖需求/交互是否可用)
    let verdict: LlmVerdict | null = null;
    if (getActiveLlm()) {
      const appTsx = ctx.files.find((f) => f.path === "src/App.tsx")?.content ?? "";
      const fileList = ctx.files.map((f) => f.path).join("\n");
      try {
        const raw = await callLlmStream(
          ctx.run.id,
          [
            {
              role: "system",
              content:
                '你是严格的 QA 工程师。审查组件代码是否覆盖需求功能、交互逻辑是否自洽(状态更新/持久化/空态处理)。输出严格 JSON:{"passed":boolean,"issues":["问题描述"]},无问题 issues 为空数组。只报告确定性问题,不报风格建议。',
            },
            {
              role: "user",
              content: `需求:${spec.prompt}\n核心功能:\n${spec.features.map((f) => `- ${f}`).join("\n")}\n\n文件清单:\n${fileList}\n\nsrc/App.tsx:\n${appTsx.slice(0, 4000)}`,
            },
          ],
          {
            maxTokens: 600,
            timeoutMs: 25_000,
            // JSON 结论不过正文通道,仅透传思考
            onThinking: (d) => ctx.stream.thinking(d),
          }
        );
        const parsed = extractJson(raw.content) as Partial<LlmVerdict> | null;
        if (typeof parsed?.passed !== "boolean" || !Array.isArray(parsed.issues)) {
          throw new ExecError("LLM 质检输出未通过结构校验(JSON 结论缺失)");
        }
        verdict = { passed: parsed.passed, issues: parsed.issues.filter((i): i is string => typeof i === "string") };
      } catch (err) {
        if (err instanceof ExecError) throw err;
        // 调用失败 → 降级:纯静态结论
      }
    }

    const passed = verdict ? verdict.passed && verdict.issues.length === 0 : true;
    const failures = verdict?.issues ?? [];
    const appendix = verdict
      ? `\n\n## LLM 语义审查\n结论:${passed ? "通过 ✅" : "驳回 ⚠️"}${failures.length ? `\n${failures.map((i) => `- ${i}`).join("\n")}` : "\n功能覆盖与交互逻辑未发现确定性问题。"}`
      : "";
    const report = reviewCode(spec, ctx.files) + appendix;
    ctx.stream.text(report);
    return {
      artifact: {
        type: "review",
        title: `质量检查报告 · ${spec.appName}`,
        content: report,
      },
      summary: passed
        ? `质检通过 ${checks.length}/${checks.length} 项静态检查${verdict ? " + LLM 语义审查" : ""},应用已具备交付条件。`
        : `LLM 语义审查发现 ${failures.length} 项问题,驳回工程师修复。`,
      qa: { passed, failures: failures.length ? failures : ["未知质检问题"] },
    };
  },
};
