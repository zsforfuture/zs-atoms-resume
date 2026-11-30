import { startRun, recoverStaleRuns } from "./machine/runner";

/**
 * SOP 流水线入口(兼容旧调用签名):
 * 实际编排由 server/agents/machine/runner.ts 的状态机驱动:
 * 项目总管(supervisor)→ 分析师 → 产品 → 架构师 → 工程师 → QA,
 * 中间穿插 3 个确认门(G1 PRD / G2 方案 / G3 交付),
 * 出错按「自纠重试 → 检查点回滚 → 升级人工」递进处理。
 */
export async function runPipeline(projectId: string, _prompt: string): Promise<void> {
  await recoverStaleRuns(projectId);
  await startRun(projectId);
}