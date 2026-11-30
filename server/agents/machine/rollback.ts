import type { MachineState, Run } from "@/lib/types";
import { addMessage, previousCheckpoint, updateRun } from "../../repo";
import { publish } from "../../events";
import { captureCheckpoint, restoreCheckpoint } from "./checkpoint";

export const MAX_ROLLBACK = 2;

/**
 * 回滚:重试耗尽后,回到上一个检查点让上游角色重做。
 * 返回回滚后的目标状态;无法回滚(已达上限/无上游检查点)返回 null,交由调用方升级人工。
 */
export function rollbackToPrevious(run: Run, reason: string): MachineState | null {
  if (run.rollback_count >= MAX_ROLLBACK) return null;

  const cp = previousCheckpoint(run.id);
  if (!cp) return null;

  const files = restoreCheckpoint(run, cp);
  const target = cp.state as MachineState;
  updateRun(run.id, {
    state: target,
    attempt: 0,
    rollback_count: run.rollback_count + 1,
    gate: null,
    gate_at: null,
  });

  const msg = addMessage(run.project_id, "system", `🔁 「${run.state}」环节执行失败,检查点回退至「${target}」重新执行(${run.rollback_count + 1}/${MAX_ROLLBACK})。原因:${reason}`, null, run.id);
  publish(run.project_id, { kind: "rollback", fromState: run.state as MachineState, toState: target, reason });
  publish(run.project_id, { kind: "files", files });
  publish(run.project_id, { kind: "message", message: msg });
  publish(run.project_id, { kind: "state", state: target, from: run.state as MachineState });

  // 新进入的执行态同样先落检查点,保证再次失败时仍有回溯路径(与正常迁移一致)
  captureCheckpoint(run, target);
  return target;
}