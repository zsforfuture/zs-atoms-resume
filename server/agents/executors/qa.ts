import { reviewCode, runChecks } from "../engine";
import type { Executor } from "../machine/types";

/** QA 工程师:对当前文件集执行静态检查,输出报告与结构化结论 */
export const qaExecutor: Executor = {
  role: "qa",
  async run(ctx) {
    const checks = runChecks(ctx.spec, ctx.files);
    const failures = checks.filter((c) => !c.ok);
    const passed = failures.length === 0;
    return {
      artifact: {
        type: "review",
        title: `质量检查报告 · ${ctx.spec.appName}`,
        content: reviewCode(ctx.spec, ctx.files),
      },
      summary: passed
        ? `质检通过 ${checks.length}/${checks.length},应用已具备交付条件。`
        : `质检发现 ${failures.length} 项风险(${failures.map((f) => f.name).join("、")}),驳回工程师修复。`,
      qa: {
        passed,
        failures: failures.map((f) => `${f.name}:${f.detail}`),
      },
    };
  },
};