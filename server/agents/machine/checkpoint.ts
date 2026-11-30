import type { Checkpoint, MachineState, Run } from "@/lib/types";
import { latestMessageRowid, listAppFiles, listArtifacts, saveAppFiles, saveCheckpoint, supersedeArtifactsAfter } from "../../repo";

/**
 * 检查点:进入执行态前落库(可持久化执行)。
 * - 快照内容:当前生效的产物版本、完整文件集、消息游标
 * - 恢复时:将检查点之后产生的产物标记 superseded,文件集恢复为快照版本
 */

export function captureCheckpoint(run: Run, tagState: MachineState): Checkpoint {
  const artifacts = listArtifacts(run.project_id).filter((a) => !a.superseded);
  const versions = Object.fromEntries(artifacts.map((a) => [a.id, a.version]));
  const files = listAppFiles(run.project_id);
  const cursor = String(latestMessageRowid(run.project_id));
  return saveCheckpoint(run.id, tagState, JSON.stringify(versions), JSON.stringify(files), cursor);
}

/** 恢复检查点:产物版本回溯(标记废弃)+ 文件集还原;返回恢复后的文件列表 */
export function restoreCheckpoint(run: Run, cp: Checkpoint) {
  supersedeArtifactsAfter(run.id, cp.created_at);
  const snapshot = JSON.parse(cp.files_snapshot) as { path: string; content: string }[];
  const files = saveAppFiles(
    run.project_id,
    snapshot.map((f) => ({ path: f.path, content: f.content }))
  );
  return files;
}