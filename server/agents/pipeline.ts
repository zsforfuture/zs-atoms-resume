import type { RunBudgetPolicy } from "@/lib/types";
import { startRun, recoverStaleRuns } from "./machine/runner";

/** SOP 流水线入口;自动任务通过持久化 policy 与 auto-confirm 使用同一状态机 */
export async function runPipeline(
  projectId: string,
  _prompt: string,
  opts: { policy?: RunBudgetPolicy; autoConfirm?: boolean } = {}
): Promise<void> {
  await recoverStaleRuns(projectId);
  await startRun(projectId, opts);
}
