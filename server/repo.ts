import { getDb, now, uid } from "./db";
import type {
  AppFile,
  Artifact,
  ArtifactType,
  AutoTask,
  AutoTaskLog,
  Checkpoint,
  Message,
  Project,
  ProjectStatus,
  Run,
  RunStatus,
  TaskGroup,
} from "@/lib/types";

/** Repository 层:隔离 SQL,未来可平迁 Postgres 而不影响业务代码 */

export function createProject(prompt: string, engine: "builtin" | "llm", groupId: string | null = null): Project {
  const db = getDb();
  const id = uid();
  const slug = id.replace(/-/g, "").slice(0, 12);
  const name = prompt.trim().replace(/\s+/g, " ").slice(0, 24) || "未命名项目";
  const ts = now();
  db.prepare(
    `INSERT INTO projects (id, name, prompt, slug, status, engine, group_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'building', ?, ?, ?, ?)`
  ).run(id, name, prompt, slug, engine, groupId, ts, ts);
  return getProject(id)!;
}

export function getProject(id: string): Project | undefined {
  return getDb().prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as Project | undefined;
}

export function getProjectBySlug(slug: string): Project | undefined {
  return getDb().prepare(`SELECT * FROM projects WHERE slug = ?`).get(slug) as Project | undefined;
}

export function listProjects(): Project[] {
  return getDb()
    .prepare(`SELECT * FROM projects ORDER BY created_at DESC LIMIT 100`)
    .all() as unknown as Project[];
}

export function setProjectStatus(id: string, status: ProjectStatus) {
  getDb().prepare(`UPDATE projects SET status = ?, updated_at = ? WHERE id = ?`).run(status, now(), id);
}

export function addMessage(
  projectId: string,
  role: Message["role"],
  content: string,
  agentRole: string | null = null,
  runId: string | null = null
): Message {
  const msg: Message = {
    id: uid(),
    project_id: projectId,
    role,
    agent_role: agentRole,
    content,
    created_at: now(),
  };
  getDb()
    .prepare(
      `INSERT INTO messages (id, project_id, role, agent_role, content, run_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(msg.id, projectId, role, agentRole, content, runId, msg.created_at);
  return msg;
}

export function listMessages(projectId: string): Message[] {
  return getDb()
    .prepare(`SELECT * FROM messages WHERE project_id = ? ORDER BY created_at ASC, rowid ASC`)
    .all(projectId) as unknown as Message[];
}

export function latestMessage(projectId: string): Message | undefined {
  return getDb()
    .prepare(`SELECT * FROM messages WHERE project_id = ? ORDER BY rowid DESC LIMIT 1`)
    .get(projectId) as Message | undefined;
}

/** 最新一条用户指令(状态机构建 spec 的输入;系统/agent 消息不计入) */
export function latestUserMessage(projectId: string): Message | undefined {
  return getDb()
    .prepare(`SELECT * FROM messages WHERE project_id = ? AND role = 'user' ORDER BY rowid DESC LIMIT 1`)
    .get(projectId) as Message | undefined;
}

/** messages 表 rowid 游标:检查点恢复时用于回放上下文 */
export function latestMessageRowid(projectId: string): number {
  return (
    (getDb().prepare(`SELECT COALESCE(MAX(rowid), 0) AS c FROM messages WHERE project_id = ?`).get(projectId) as {
      c: number;
    })?.c ?? 0
  );
}

// ---------- 状态机:runs / checkpoints ----------

export function createRun(projectId: string, inputMessageId: string | null, plan: string | null = null): Run {
  const db = getDb();
  const id = uid();
  const ts = now();
  db.prepare(
    `INSERT INTO runs (id, project_id, state, attempt, rollback_count, fix_count, input_message_id, plan, status, created_at, updated_at)
     VALUES (?, ?, 'idle', 0, 0, 0, ?, ?, 'active', ?, ?)`
  ).run(id, projectId, inputMessageId, plan, ts, ts);
  return getRun(id)!;
}

export function getRun(id: string): Run | undefined {
  return getDb().prepare(`SELECT * FROM runs WHERE id = ?`).get(id) as Run | undefined;
}

export function getActiveRun(projectId: string): Run | undefined {
  return getDb()
    .prepare(`SELECT * FROM runs WHERE project_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1`)
    .get(projectId) as Run | undefined;
}

export function listRuns(projectId: string): Run[] {
  return getDb()
    .prepare(`SELECT * FROM runs WHERE project_id = ? ORDER BY created_at DESC LIMIT 50`)
    .all(projectId) as unknown as Run[];
}

export function updateRun(
  id: string,
  patch: Partial<
    Pick<
      Run,
      "state" | "attempt" | "rollback_count" | "fix_count" | "plan" | "gate" | "gate_at" | "status" | "input_message_id"
    >
  >
): Run | undefined {
  const fields = Object.keys(patch);
  if (!fields.length) return getRun(id);
  const sets = fields.map((f) => `${f} = ?`).join(", ");
  getDb()
    .prepare(`UPDATE runs SET ${sets}, updated_at = ? WHERE id = ?`)
    .run(...(fields.map((f) => (patch as Record<string, unknown>)[f]) as (string | number | null)[]), now(), id);
  return getRun(id);
}

export function saveCheckpoint(
  runId: string,
  state: string,
  artifactVersions: string,
  filesSnapshot: string,
  messageCursor: string
): Checkpoint {
  const db = getDb();
  const id = uid();
  const ts = now();
  const seq =
    ((db.prepare(`SELECT COALESCE(MAX(seq), 0) AS m FROM checkpoints WHERE run_id = ?`).get(runId) as { m: number })?.m ??
      0) + 1;
  db.prepare(
    `INSERT INTO checkpoints (id, run_id, state, seq, artifact_versions, files_snapshot, message_cursor, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, runId, state, seq, artifactVersions, filesSnapshot, messageCursor, ts);
  // 防膨胀:每个 run 仅保留最近 10 个检查点(文件快照为主要体积来源);
  // 不足 10 个时 MIN(seq) 即最小 seq,seq < MIN 删除 0 行
  db.prepare(
    `DELETE FROM checkpoints WHERE run_id = ? AND seq < (SELECT MIN(seq) FROM (SELECT seq FROM checkpoints WHERE run_id = ? ORDER BY seq DESC LIMIT 10)) `
  ).run(runId, runId);
  return getCheckpoint(id)!;
}

export function getCheckpoint(id: string): Checkpoint | undefined {
  return getDb().prepare(`SELECT * FROM checkpoints WHERE id = ?`).get(id) as Checkpoint | undefined;
}

export function latestCheckpoint(runId: string): Checkpoint | undefined {
  return getDb()
    .prepare(`SELECT * FROM checkpoints WHERE run_id = ? ORDER BY seq DESC LIMIT 1`)
    .get(runId) as Checkpoint | undefined;
}

/** 上溯一步的检查点(回溯目标):当前步骤出错时,回到其前一个检查点重做 */
export function previousCheckpoint(runId: string): Checkpoint | undefined {
  return getDb()
    .prepare(`SELECT * FROM checkpoints WHERE run_id = ? ORDER BY seq DESC LIMIT 1 OFFSET 1`)
    .get(runId) as Checkpoint | undefined;
}

// ---------- Artifact 版本化 ----------

/** 创建同一步骤的新版本:旧版本标记 superseded,seq 取项目内全局最大 +1(时间轴保序) */
export function createArtifactVersion(
  projectId: string,
  agentRole: string,
  type: ArtifactType,
  title: string,
  runId: string | null
): Artifact {
  const db = getDb();
  const ver =
    ((db
      .prepare(
        `SELECT COALESCE(MAX(version), 0) AS m FROM artifacts WHERE project_id = ? AND agent_role = ? AND type = ? AND run_id = ?`
      )
      .get(projectId, agentRole, type, runId) as { m: number })?.m ?? 0) + 1;
  db.prepare(
    `UPDATE artifacts SET superseded = 1
     WHERE project_id = ? AND agent_role = ? AND type = ? AND run_id = ? AND superseded = 0`
  ).run(projectId, agentRole, type, runId);
  const seq =
    ((db.prepare(`SELECT COALESCE(MAX(seq), 0) AS m FROM artifacts WHERE project_id = ?`).get(projectId) as { m: number })
      ?.m ?? 0) + 1;
  const artifact: Artifact = {
    id: uid(),
    project_id: projectId,
    agent_role: agentRole,
    type,
    title,
    content: "",
    seq,
    version: ver,
    superseded: 0,
    run_id: runId,
    created_at: now(),
  };
  db.prepare(
    `INSERT INTO artifacts (id, project_id, agent_role, type, title, content, seq, version, superseded, run_id, created_at)
     VALUES (?, ?, ?, ?, ?, '', ?, ?, 0, ?, ?)`
  ).run(artifact.id, projectId, agentRole, type, title, seq, ver, runId, artifact.created_at);
  return artifact;
}

/** 回溯清理:将检查点之后产生的产物全部标记为已回退(时间轴保留,带「已回退」徽标) */
export function supersedeArtifactsAfter(runId: string, checkpointCreatedAt: string) {
  getDb()
    .prepare(`UPDATE artifacts SET superseded = 1 WHERE run_id = ? AND superseded = 0 AND created_at > ?`)
    .run(runId, checkpointCreatedAt);
}

/** 老接口保留(兼容历史调用):seq 由调用方指定 */
export function createArtifact(
  projectId: string,
  agentRole: string,
  type: ArtifactType,
  title: string,
  seq: number
): Artifact {
  const artifact: Artifact = {
    id: uid(),
    project_id: projectId,
    agent_role: agentRole,
    type,
    title,
    content: "",
    seq,
    version: 1,
    superseded: 0,
    run_id: null,
    created_at: now(),
  };
  getDb()
    .prepare(
      `INSERT INTO artifacts (id, project_id, agent_role, type, title, content, seq, version, superseded, run_id, created_at)
       VALUES (?, ?, ?, ?, ?, '', ?, 1, 0, NULL, ?)`
    )
    .run(artifact.id, projectId, agentRole, type, title, seq, artifact.created_at);
  return artifact;
}

export function appendArtifactContent(id: string, delta: string) {
  getDb().prepare(`UPDATE artifacts SET content = content || ? WHERE id = ?`).run(delta, id);
}

export function listArtifacts(projectId: string): Artifact[] {
  return getDb()
    .prepare(`SELECT * FROM artifacts WHERE project_id = ? ORDER BY seq ASC, created_at ASC`)
    .all(projectId) as unknown as Artifact[];
}

export function saveAppFiles(projectId: string, files: { path: string; content: string }[]): AppFile[] {
  const db = getDb();
  const ts = now();
  const upsert = db.prepare(
    `INSERT INTO app_files (project_id, path, content, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(project_id, path) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`
  );
  for (const f of files) upsert.run(projectId, f.path, f.content, ts);
  return listAppFiles(projectId);
}

export function listAppFiles(projectId: string): AppFile[] {
  return getDb()
    .prepare(`SELECT * FROM app_files WHERE project_id = ? ORDER BY path ASC`)
    .all(projectId) as unknown as AppFile[];
}

/** 保存/更新单个文件(在线 IDE 编辑),复用 app_files 主键 upsert 模式 */
export function upsertAppFile(projectId: string, path: string, content: string): AppFile[] {
  const db = getDb();
  const ts = now();
  db.prepare(
    `INSERT INTO app_files (project_id, path, content, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(project_id, path) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`
  ).run(projectId, path, content, ts);
  return listAppFiles(projectId);
}

export function deleteAppFile(projectId: string, path: string): AppFile[] {
  getDb().prepare(`DELETE FROM app_files WHERE project_id = ? AND path = ?`).run(projectId, path);
  return listAppFiles(projectId);
}

export function getAppFileBySlug(slug: string, filePath = "index.html"): AppFile | undefined {
  return getDb()
    .prepare(
      `SELECT f.* FROM app_files f JOIN projects p ON p.id = f.project_id WHERE p.slug = ? AND f.path = ?`
    )
    .get(slug, filePath) as AppFile | undefined;
}

// ---------- 历史分组:task_groups ----------

export function createGroup(name: string): TaskGroup {
  const group: TaskGroup = { id: uid(), name, created_at: now() };
  getDb().prepare(`INSERT INTO task_groups (id, name, created_at) VALUES (?, ?, ?)`).run(group.id, name, group.created_at);
  return group;
}

export function renameGroup(id: string, name: string): TaskGroup | undefined {
  getDb().prepare(`UPDATE task_groups SET name = ? WHERE id = ?`).run(name, id);
  return getGroup(id);
}

/** 删除分组:组内项目移回未分组(group_id 置 NULL) */
export function deleteGroup(id: string) {
  const db = getDb();
  db.prepare(`UPDATE projects SET group_id = NULL, updated_at = ? WHERE group_id = ?`).run(now(), id);
  db.prepare(`DELETE FROM task_groups WHERE id = ?`).run(id);
}

export function getGroup(id: string): TaskGroup | undefined {
  return getDb().prepare(`SELECT * FROM task_groups WHERE id = ?`).get(id) as TaskGroup | undefined;
}

export function listGroups(): TaskGroup[] {
  return getDb()
    .prepare(`SELECT * FROM task_groups ORDER BY created_at ASC`)
    .all() as unknown as TaskGroup[];
}

/** 移动项目到分组(未分组传 null) */
export function setProjectGroup(projectId: string, groupId: string | null): Project | undefined {
  getDb()
    .prepare(`UPDATE projects SET group_id = ?, updated_at = ? WHERE id = ?`)
    .run(groupId, now(), projectId);
  return getProject(projectId);
}

/** 删除项目及其全部关联数据(messages/artifacts/app_files/runs/checkpoints 级联清理) */
export function deleteProject(projectId: string) {
  const db = getDb();
  db.prepare(`DELETE FROM checkpoints WHERE run_id IN (SELECT id FROM runs WHERE project_id = ?)`).run(projectId);
  db.prepare(`DELETE FROM runs WHERE project_id = ?`).run(projectId);
  db.prepare(`DELETE FROM messages WHERE project_id = ?`).run(projectId);
  db.prepare(`DELETE FROM artifacts WHERE project_id = ?`).run(projectId);
  db.prepare(`DELETE FROM app_files WHERE project_id = ?`).run(projectId);
  db.prepare(`DELETE FROM projects WHERE id = ?`).run(projectId);
}

// ---------- 平台设置:app_settings ----------

export function getSetting(key: string): string | undefined {
  const row = getDb().prepare(`SELECT value FROM app_settings WHERE key = ?`).get(key) as { value: string } | undefined;
  return row?.value;
}

export function setSetting(key: string, value: string) {
  getDb()
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .run(key, value, now());
}

// ---------- 自动任务:auto_tasks / auto_task_logs ----------

export function createAutoTask(prompt: string, frequencyMin: number, enabled = true): AutoTask {
  const task: AutoTask = {
    id: uid(),
    prompt,
    frequency_min: frequencyMin,
    enabled: enabled ? 1 : 0,
    last_run_at: null,
    created_at: now(),
  };
  getDb()
    .prepare(`INSERT INTO auto_tasks (id, prompt, frequency_min, enabled, last_run_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)`)
    .run(task.id, prompt, frequencyMin, task.enabled, task.created_at);
  return task;
}

export function getAutoTask(id: string): AutoTask | undefined {
  return getDb().prepare(`SELECT * FROM auto_tasks WHERE id = ?`).get(id) as AutoTask | undefined;
}

export function listAutoTasks(): AutoTask[] {
  return getDb().prepare(`SELECT * FROM auto_tasks ORDER BY created_at ASC`).all() as unknown as AutoTask[];
}

export function updateAutoTask(id: string, patch: Partial<Pick<AutoTask, "prompt" | "frequency_min" | "enabled" | "last_run_at">>): AutoTask | undefined {
  const fields = Object.keys(patch);
  if (!fields.length) return getAutoTask(id);
  const sets = fields.map((f) => `${f} = ?`).join(", ");
  getDb()
    .prepare(`UPDATE auto_tasks SET ${sets} WHERE id = ?`)
    .run(...(fields.map((f) => (patch as Record<string, unknown>)[f]) as (string | number)[]), id);
  return getAutoTask(id);
}

/** 删除自动任务并级联清理其执行日志 */
export function deleteAutoTask(id: string) {
  const db = getDb();
  db.prepare(`DELETE FROM auto_task_logs WHERE task_id = ?`).run(id);
  db.prepare(`DELETE FROM auto_tasks WHERE id = ?`).run(id);
}

export function createAutoTaskLog(taskId: string, prompt: string, projectId: string | null = null): AutoTaskLog {
  const log: AutoTaskLog = {
    id: uid(),
    task_id: taskId,
    prompt,
    status: "running",
    project_id: projectId,
    result: null,
    error: null,
    started_at: now(),
    finished_at: null,
  };
  getDb()
    .prepare(
      `INSERT INTO auto_task_logs (id, task_id, prompt, status, project_id, result, error, started_at, finished_at)
       VALUES (?, ?, ?, 'running', ?, NULL, NULL, ?, NULL)`
    )
    .run(log.id, taskId, prompt, projectId, log.started_at);
  return log;
}

export function listAutoTaskLogs(limit = 50): AutoTaskLog[] {
  return getDb()
    .prepare(`SELECT * FROM auto_task_logs ORDER BY started_at DESC LIMIT ?`)
    .all(limit) as unknown as AutoTaskLog[];
}

export function updateAutoTaskLog(id: string, patch: Partial<Pick<AutoTaskLog, "status" | "project_id" | "result" | "error" | "finished_at">>) {
  getDb()
    .prepare(`UPDATE auto_task_logs SET ${Object.keys(patch).map((f) => `${f} = ?`).join(", ")} WHERE id = ?`)
    .run(...(Object.values(patch) as (string | null)[]), id);
}