import { reviewCode, runChecks } from "../engine";
import { getActiveLlm } from "../../llm/client";
import { callLlmStream, ExecError, extractJson, requirementContext } from "./helpers";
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

const VERDICT_SYSTEM =
  '你是严格的 QA 工程师。先在内部对照需求、静态检查与上一轮失败项确定审查重点,再审查组件代码的 P0 功能覆盖与交互自洽性。正文只输出严格 JSON:{"passed":boolean,"issues":["src/App.tsx: 具体代码证据与阻断影响"]},无问题 issues 为空数组,不要复述推理。只有会导致崩溃、P0 核心操作不可用、数据丢失或明确违反 PRD P0 验收点的问题才允许驳回,最多 3 项;每项必须包含完整 src/ 文件路径与已注入正文中的确定代码证据。未注入正文的文件不得猜测缺陷,证据不足一律通过。标点、文案风格、视觉偏好、可选增强、PRD 未要求的撤销队列或定时器不得驳回。preview.html 由 src 组件同源生成,src/storage.ts 是平台统一存储助手;不审查 preview.html,也不得把这些平台产物描述为独立实现。只报告当前版本仍然存在的问题,不得为了扩大审查范围新增非 P0 要求。';

/** QA 工程师:先思考审查重点,再静态检查(硬门槛)+ LLM 语义审查(功能覆盖/交互合理性),合并结论 */
export const qaExecutor: Executor = {
  role: "qa",
  async run(ctx) {
    const { spec } = ctx;
    ctx.stream.start({ type: "review", title: `质量检查报告 · ${spec.appName}` });
    ctx.stream.phase("validating");
    const checks = await executeTool(ctx.run.id, "qa.static_check", () => runChecks(spec, ctx.files));
    const staticFailures = checks.filter((c) => !c.ok).map((c) => `${c.name}:${c.detail}`);
    const incremental = ctx.scope?.mode === "incremental" && ctx.scope.files.length > 0;
    const requirement = selectDocument(latestActiveArtifact(ctx.artifacts, "prd"), 4000);
    const fileSelection = selectFileContext({
      files: ctx.files,
      priorityPaths: incremental ? [...(ctx.scope?.files ?? []), "src/App.tsx"] : ["src/App.tsx"],
      feedback: ctx.feedback,
      maxTokens: incremental ? 6_000 : 10_000,
    });
    const reviewRequirement = incremental
      ? `项目总需求:${ctx.project.prompt}\n本轮修改指令:${ctx.spec.instruction ?? ctx.feedback ?? "局部修复"}`
      : `${requirementContext(ctx)}\n\n最新生效 PRD:\n${requirement.text}`;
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
    let ignoredSuggestions = 0;
    if (getActiveLlm()) {
      try {
        ctx.stream.phase("thinking");
        const raw = await callLlmStream(
          ctx.run.id,
          [
            { role: "system", content: VERDICT_SYSTEM },
            {
              role: "user",
              content: `${reviewRequirement}\n\n静态检查结果:\n${checkSummary}\n\n按完整文件选择的待审查代码:\n${fileSelection.text}${incremental ? "" : formatRunHandoff(ctx.run)}`,
            },
          ],
          {
            maxTokens: 4000,
            timeoutMs: 60_000,
            // JSON 结论不过正文通道,仅透传同一次调用的思考
            onThinking: (d) => ctx.stream.thinking(d),
          }
        );
        ctx.stream.phase("validating");
        const parsed = extractJson(raw.content) as Partial<LlmVerdict> | null;
        if (typeof parsed?.passed !== "boolean" || !Array.isArray(parsed.issues)) {
          throw new ExecError("LLM 质检输出未通过结构校验(JSON 结论缺失)");
        }
        const sourcePaths = ctx.files.filter((file) => /^src\/[\w./-]+\.(?:tsx|ts)$/.test(file.path)).map((file) => file.path);
        const rawIssues = parsed.issues.filter((i): i is string => typeof i === "string").map((issue) => issue.trim());
        const actionableIssues = rawIssues.filter(
          (issue) => !issue.includes("preview.html") && sourcePaths.some((filePath) => issue.includes(filePath))
        );
        ignoredSuggestions = rawIssues.length - actionableIssues.length;
        verdict = { passed: parsed.passed, issues: actionableIssues };
      } catch (err) {
        // 已配置 LLM 时不再静默降级为纯静态结论:失败交状态机自纠重试 → 回滚 → 终止
        if (err instanceof ExecError || err instanceof RunTerminationError) throw err;
        throw new ExecError(`质检 LLM 调用失败:${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const passed = verdict ? verdict.passed && verdict.issues.length === 0 : true;
    const failures = verdict?.issues ?? [];
    const appendix = verdict
      ? `\n\n## LLM 语义审查\n结论:${passed ? "通过 ✅" : "驳回 ⚠️"}${failures.length ? `\n${failures.map((i) => `- ${i}`).join("\n")}` : "\n功能覆盖与交互逻辑未发现可定位的 P0 阻断问题。"}${ignoredSuggestions ? `\n另有 ${ignoredSuggestions} 条无源码定位、证据不足或非源码审查建议,未纳入返工。` : ""}`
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