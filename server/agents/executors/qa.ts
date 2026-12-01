import { reviewCode, runChecks } from "../engine";
import { getActiveLlm } from "../../llm/client";
import { callLlmStream, ExecError, extractJson, requirementContext, thinkPhase, withThinking } from "./helpers";
import { RunTerminationError, executeTool } from "../machine/runControl";
import {
  formatRunHandoff,
  latestActiveArtifact,
  mergeContextMeta,
  selectDocument,
  selectFileContext,
} from "../context";
import type { Executor } from "../machine/types";

interface LlmVerdict {
  passed: boolean;
  issues: string[];
}

const THINK_SYSTEM =
  "你是严格的 QA 工程师。这是内部思考阶段:对照项目总需求、PRD 与本轮指令,规划要重点审查的功能点(数据流/持久化/边界/空态),并核对上一轮 QA 失败项(如有)。只输出思考本身,300 字以内,不要输出结论 JSON。";

const VERDICT_SYSTEM =
  '你是严格的 QA 工程师。基于需求上下文(含你的内部思考)审查组件代码是否覆盖需求功能、交互逻辑是否自洽(状态更新/持久化/空态处理)。输出严格 JSON:{"passed":boolean,"issues":["问题描述"]},无问题 issues 为空数组。只报告确定性问题,不报风格建议。';

/** QA 工程师:先思考审查重点,再静态检查(硬门槛)+ LLM 语义审查(功能覆盖/交互合理性),合并结论 */
export const qaExecutor: Executor = {
  role: "qa",
  async run(ctx) {
    const { spec } = ctx;
    ctx.stream.start({ type: "review", title: `质量检查报告 · ${spec.appName}` });
    ctx.stream.phase("validating");
    const checks = await executeTool(ctx.run.id, "qa.static_check", () => runChecks(spec, ctx.files));
    const staticFailures = checks.filter((c) => !c.ok).map((c) => `${c.name}:${c.detail}`);
    const requirement = selectDocument(latestActiveArtifact(ctx.artifacts, "prd"), 4000);
    const fileSelection = selectFileContext({
      files: ctx.files,
      priorityPaths: ["src/App.tsx"],
      feedback: ctx.feedback,
      maxTokens: 10_000,
    });
    ctx.stream.context(mergeContextMeta(requirement.meta, fileSelection.meta));
    const checkSummary = checks.map((check) => `${check.ok ? "通过" : "失败"} · ${check.name}: ${check.detail}`).join("\n");

    // 静态检查未过:直接驳回(失败清单注入工程师),不消耗 LLM 调用
    if (staticFailures.length) {
      const staticReport = reviewCode(spec, ctx.files, checks);
      ctx.stream.text(staticReport);
      return {
        artifact: { type: "review", title: `质量检查报告 · ${spec.appName}`, content: staticReport },
        summary: `质检发现 ${staticFailures.length} 项风险(${checks.filter((c) => !c.ok).map((f) => f.name).join("、")}),驳回工程师修复。`,
        qa: { passed: false, failures: staticFailures },
      };
    }

    // LLM 语义审查期间仅思考通道有进度,结论并入报告后一次性推送。

    // 静态全过 → 先思考审查重点,再做 LLM 语义审查(功能是否覆盖需求/交互是否可用)
    let verdict: LlmVerdict | null = null;
    if (getActiveLlm()) {
      try {
        const thinking = await thinkPhase(
          ctx,
          THINK_SYSTEM,
          `${requirementContext(ctx)}\n\n最新生效 PRD:\n${requirement.text}\n\n静态检查结果:\n${checkSummary}\n\n待审查代码清单:\n${fileSelection.meta.selectedFiles.join("、")}`,
          4000
        );
        ctx.stream.phase("generating");
        const raw = await callLlmStream(
          ctx.run.id,
          [
            { role: "system", content: VERDICT_SYSTEM },
            {
              role: "user",
              content: `${requirementContext(ctx)}\n\n最新生效 PRD:\n${requirement.text}\n\n静态检查结果:\n${checkSummary}\n\n按完整文件选择的待审查代码:\n${fileSelection.text}${formatRunHandoff(ctx.run)}${withThinking("\n\n===== 你的内部思考(参考,请勿原文照搬) =====\n", thinking)}`,
            },
          ],
          {
            maxTokens: 8000,
            timeoutMs: 60_000,
            // JSON 结论不过正文通道,仅透传思考
            onThinking: (d) => ctx.stream.thinking(d),
          }
        );
        ctx.stream.phase("validating");
        const parsed = extractJson(raw.content) as Partial<LlmVerdict> | null;
        if (typeof parsed?.passed !== "boolean" || !Array.isArray(parsed.issues)) {
          throw new ExecError("LLM 质检输出未通过结构校验(JSON 结论缺失)");
        }
        verdict = { passed: parsed.passed, issues: parsed.issues.filter((i): i is string => typeof i === "string") };
      } catch (err) {
        // 已配置 LLM 时不再静默降级为纯静态结论:失败交状态机自纠重试 → 回滚 → 终止
        if (err instanceof ExecError || err instanceof RunTerminationError) throw err;
        throw new ExecError(`质检 LLM 调用失败:${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const passed = verdict ? verdict.passed && verdict.issues.length === 0 : true;
    const failures = verdict?.issues ?? [];
    const appendix = verdict
      ? `\n\n## LLM 语义审查\n结论:${passed ? "通过 ✅" : "驳回 ⚠️"}${failures.length ? `\n${failures.map((i) => `- ${i}`).join("\n")}` : "\n功能覆盖与交互逻辑未发现确定性问题。"}`
      : "";
    const report = reviewCode(spec, ctx.files, checks) + appendix;
    ctx.stream.text(report);
    return {
      artifact: {
        type: "review",
        title: `质量检查报告 · ${spec.appName}`,
        content: report,
      },
      summary: passed
        ? `质检通过 ${checks.length}/${checks.length} 项静态检查${verdict ? " + LLM 语义审查(基于需求历史)" : ""},应用已具备交付条件。`
        : `LLM 语义审查发现 ${failures.length} 项问题,驳回工程师修复。`,
      qa: { passed, failures: failures.length ? failures : ["未知质检问题"] },
    };
  },
};