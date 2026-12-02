import type { MachineState, Run } from "@/lib/types";
import { abortActiveEngineerTaskBatch, addMessage, previousCheckpoint } from "../../repo";
import { publish } from "../../events";
import { restoreCheckpoint } from "./checkpoint";

export const MAX_ROLLBACK = 1;

/** 重试耗尽后回到上游检查点;预算终止错误不会进入此路径 */
export function rollbackToPrevious(run: Run, reason: string): MachineState | null {
  if (run.rollback_count >= MAX_ROLLBACK) return null;
  const cp = previousCheckpoint(run.id);
  if (!cp) return null;

  const target = cp.state;
  const abortedBatch = abortActiveEngineerTaskBatch(run.id);
  if (abortedBatch) publish(run.project_id, { kind: "engineer_tasks", batch: abortedBatch });
  const files = restoreCheckpoint(run, cp, {
    truncateAfter: true,
    runPatch: {
      state: target,
      attempt: 0,
      rollback_count: run.rollback_count + 1,
      gate: null,
      gate_at: null,
      feedback: reason,
    },
  });
  const msg = addMessage(
    run.project_id,
    "system",
    `🔁 「${run.state}」环节执行失败,检查点回退至「${target}」重新执行(${run.rollback_count + 1}/${MAX_ROLLBACK})。原因:${reason}`,
    null,
    run.id
  );
  publish(run.project_id, { kind: "rollback", fromState: run.state, toState: target, reason });
  publish(run.project_id, { kind: "files", files });
  publish(run.project_id, { kind: "message", message: msg });
  publish(run.project_id, { kind: "state", state: target, from: run.state });
  return target;
}
