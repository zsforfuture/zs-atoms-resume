import type { AppFile, Checkpoint, MachineState, Run } from "@/lib/types";
import { getDb, now } from "../../db";
import {
  latestMessageRowid,
  listAppFiles,
  listArtifacts,
  saveCheckpoint,
  updateRun,
} from "../../repo";

/** 进入执行态前保存精确生效集合;消息保持 append-only,游标只用于上下文重建 */
export function captureCheckpoint(run: Run, tagState: MachineState): Checkpoint {
  const artifacts = listArtifacts(run.project_id).filter((artifact) => !artifact.superseded);
  const versions = Object.fromEntries(artifacts.map((artifact) => [artifact.id, artifact.version]));
  const files = listAppFiles(run.project_id);
  const cursor = String(latestMessageRowid(run.project_id));
  return saveCheckpoint(
    run.id,
    tagState,
    JSON.stringify(versions),
    JSON.stringify(files),
    cursor,
    run.context_json
  );
}

/**
 * 恢复 Artifact 生效 ID/版本、完整文件集和 handoff。
 * 不触碰预算、Token、调用次数与消息历史;可选截断回滚点之后的 checkpoint。
 */
export function restoreCheckpoint(
  run: Run,
  cp: Checkpoint,
  options: {
    runPatch?: Parameters<typeof updateRun>[1];
    truncateAfter?: boolean;
  } = {}
): AppFile[] {
  const db = getDb();
  const versions = JSON.parse(cp.artifact_versions) as Record<string, number>;
  const snapshot = JSON.parse(cp.files_snapshot) as { path: string; content: string }[];
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(`UPDATE artifacts SET superseded = 1 WHERE project_id = ? AND superseded = 0`).run(run.project_id);
    const activate = db.prepare(
      `UPDATE artifacts SET superseded = 0 WHERE project_id = ? AND id = ? AND version = ?`
    );
    for (const [id, version] of Object.entries(versions)) activate.run(run.project_id, id, version);

    db.prepare(`DELETE FROM app_files WHERE project_id = ?`).run(run.project_id);
    const insert = db.prepare(
      `INSERT INTO app_files (project_id, path, content, updated_at) VALUES (?, ?, ?, ?)`
    );
    const ts = now();
    for (const file of snapshot) insert.run(run.project_id, file.path, file.content, ts);

    if (options.truncateAfter) {
      db.prepare(`DELETE FROM checkpoints WHERE run_id = ? AND seq > ?`).run(run.id, cp.seq);
    }
    updateRun(run.id, { ...options.runPatch, context_json: cp.context_snapshot });
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return listAppFiles(run.project_id);
}
