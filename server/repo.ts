import { getDb, now, uid } from "./db";
import type {
  AppFile,
  AppVersion,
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
  RunStepRecord,
  RunStepStatus,
  LlmCallRecord,
  LlmCallStatus,
  RunBudgetPolicy,
  AgentRole,
  MachineState,
  RunScope,
  TokenUsage,
  UsageSource,
  TaskGroup,
  EngineerTask,
  EngineerTaskBatch,
  EngineerTaskKind,
} from "@/lib/types";
import { defaultRunBudgetPolicy } from "@/lib/types";
import { buildHandoffPacket } from "./agents/context";
import { removeWorkspace, removeWorkspaceFile, syncWorkspace, writeWorkspaceFile } from "./workspace";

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
  // 每个项目创建即拥有独立项目空间(工作区目录),后续产物镜像到该目录
  syncWorkspace(slug, []);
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

export function createRun(
  projectId: string,
  inputMessageId: string | null,
  plan: string | null = null,
  opts: { policy?: RunBudgetPolicy; autoConfirm?: boolean } = {}
): Run {
  const db = getDb();
  const id = uid();
  const ts = now();
  const policy = opts.policy ?? defaultRunBudgetPolicy();
  const runNo =
    ((db.prepare(`SELECT COALESCE(MAX(run_no), 0) AS n FROM runs WHERE project_id = ?`).get(projectId) as { n: number })
      ?.n ?? 0) + 1;
  db.prepare(
    `INSERT INTO runs (
      id, project_id, run_no, state, attempt, rollback_count, fix_count, input_message_id, plan, status,
      policy_json, auto_confirm, step_count, llm_call_count, tool_call_count,
      input_tokens, output_tokens, reasoning_tokens, total_tokens, usage_source,
      remaining_runtime_ms, deadline_at, resume_count, created_at, updated_at
    ) VALUES (?, ?, ?, 'idle', 0, 0, 0, ?, ?, 'active', ?, ?, 0, 0, 0, 0, 0, 0, 0, 'unavailable', ?, ?, 0, ?, ?)`
  ).run(
    id,
    projectId,
    runNo,
    inputMessageId,
    plan,
    JSON.stringify(policy),
    opts.autoConfirm ? 1 : 0,
    policy.maxRuntimeMs,
    new Date(Date.now() + policy.maxRuntimeMs).toISOString(),
    ts,
    ts
  );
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
  patch: Partial<Omit<Run, "id" | "project_id" | "created_at" | "updated_at">>
): Run | undefined {
  const fields = Object.keys(patch);
  if (!fields.length) return getRun(id);
  const sets = fields.map((f) => `${f} = ?`).join(", ");
  getDb()
    .prepare(`UPDATE runs SET ${sets}, updated_at = ? WHERE id = ?`)
    .run(...(fields.map((f) => (patch as Record<string, unknown>)[f]) as (string | number | null)[]), now(), id);
  return getRun(id);
}

export function listActiveRuns(): Run[] {
  return getDb().prepare(`SELECT * FROM runs WHERE status = 'active' ORDER BY created_at ASC`).all() as unknown as Run[];
}

export function getRunStep(stepKey: string): RunStepRecord | undefined {
  return getDb().prepare(`SELECT * FROM run_steps WHERE step_key = ?`).get(stepKey) as RunStepRecord | undefined;
}

/** 同一状态可因 QA 返工再次进入;已提交的历史轮次必须跳过,而不是当成执行错误。 */
export function nextExecutableRunAttempt(run: Run): number {
  let attempt = run.attempt + 1;
  while (getRunStep(`${run.id}:${run.state}:${attempt}`)?.status === "done") attempt += 1;
  return attempt;
}

export function listRunSteps(runId: string): RunStepRecord[] {
  return getDb()
    .prepare(`SELECT * FROM run_steps WHERE run_id = ? ORDER BY started_at ASC, rowid ASC`)
    .all(runId) as unknown as RunStepRecord[];
}

export function startRunStep(run: Run, role: AgentRole): RunStepRecord {
  const db = getDb();
  const stepKey = `${run.id}:${run.state}:${run.attempt}`;
  const existing = getRunStep(stepKey);
  if (existing) {
    if (existing.status === "done") throw new Error("步骤已提交,拒绝重复执行");
    db.prepare(`UPDATE run_steps SET status = 'running', error = NULL, ended_at = NULL WHERE step_key = ?`).run(stepKey);
    return getRunStep(stepKey)!;
  }
  const id = uid();
  const ts = now();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `INSERT INTO run_steps (id, run_id, step_key, state, role, attempt, status, started_at)
       VALUES (?, ?, ?, ?, ?, ?, 'running', ?)`
    ).run(id, run.id, stepKey, run.state, role, run.attempt, ts);
    db.prepare(`UPDATE runs SET step_count = COALESCE(step_count, 0) + 1, updated_at = ? WHERE id = ?`).run(ts, run.id);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return getRunStep(stepKey)!;
}

export function updateRunStep(
  stepKey: string,
  patch: Partial<Omit<RunStepRecord, "id" | "run_id" | "step_key" | "started_at">>
): RunStepRecord | undefined {
  const fields = Object.keys(patch);
  if (!fields.length) return getRunStep(stepKey);
  const sets = fields.map((f) => `${f} = ?`).join(", ");
  getDb()
    .prepare(`UPDATE run_steps SET ${sets} WHERE step_key = ?`)
    .run(...(fields.map((f) => (patch as Record<string, unknown>)[f]) as (string | number | null)[]), stepKey);
  return getRunStep(stepKey);
}

// ---------- Eva 需求级任务:公开状态与私有代码快照分离 ----------

export interface EngineerTaskDraft {
  id: string;
  kind: EngineerTaskKind;
  title: string;
  goal: string;
  targetFiles: string[];
  dependsOn: string[];
  acceptance: string[];
}

type EngineerTaskRow = Omit<EngineerTask, "target_files" | "depends_on" | "acceptance"> & {
  target_files: string;
  depends_on: string;
  acceptance: string;
};

type EngineerTaskBatchRow = Omit<EngineerTaskBatch, "tasks"> & { base_files: string };

function toEngineerTask(row: EngineerTaskRow): EngineerTask {
  return {
    id: row.id,
    batch_id: row.batch_id,
    run_id: row.run_id,
    position: row.position,
    kind: row.kind,
    title: row.title,
    goal: row.goal,
    target_files: JSON.parse(row.target_files) as string[],
    depends_on: JSON.parse(row.depends_on) as string[],
    acceptance: JSON.parse(row.acceptance) as string[],
    status: row.status,
    error: row.error,
    started_at: row.started_at,
    ended_at: row.ended_at,
  };
}

function toEngineerTaskBatch(row: EngineerTaskBatchRow): EngineerTaskBatch {
  const tasks = getDb()
    .prepare(`SELECT * FROM engineer_tasks WHERE batch_id = ? ORDER BY position ASC`)
    .all(row.id) as unknown as EngineerTaskRow[];
  return {
    id: row.id,
    run_id: row.run_id,
    state: row.state,
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
    finished_at: row.finished_at,
    tasks: tasks.map(toEngineerTask),
  };
}

export function getEngineerTaskBatch(id: string): EngineerTaskBatch | undefined {
  const row = getDb().prepare(`SELECT * FROM engineer_task_batches WHERE id = ?`).get(id) as unknown as
    | EngineerTaskBatchRow
    | undefined;
  return row ? toEngineerTaskBatch(row) : undefined;
}

export function getActiveEngineerTaskBatch(runId: string): EngineerTaskBatch | undefined {
  const row = getDb()
    .prepare(`SELECT * FROM engineer_task_batches WHERE run_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1`)
    .get(runId) as unknown as EngineerTaskBatchRow | undefined;
  return row ? toEngineerTaskBatch(row) : undefined;
}

export function listEngineerTaskBatches(runId: string): EngineerTaskBatch[] {
  const rows = getDb()
    .prepare(`SELECT * FROM engineer_task_batches WHERE run_id = ? ORDER BY created_at ASC, rowid ASC`)
    .all(runId) as unknown as EngineerTaskBatchRow[];
  return rows.map(toEngineerTaskBatch);
}

export function createEngineerTaskBatch(input: {
  runId: string;
  state: "coding" | "fixing";
  baseFiles: { path: string; content: string }[];
  tasks: EngineerTaskDraft[];
}): EngineerTaskBatch {
  const db = getDb();
  const id = uid();
  const ts = now();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `INSERT INTO engineer_task_batches (id, run_id, state, status, base_files, created_at, updated_at)
       VALUES (?, ?, ?, 'active', ?, ?, ?)`
    ).run(id, input.runId, input.state, JSON.stringify(input.baseFiles), ts, ts);
    const insert = db.prepare(
      `INSERT INTO engineer_tasks
       (id, batch_id, run_id, position, kind, title, goal, target_files, depends_on, acceptance, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
    );
    input.tasks.forEach((task, index) => {
      insert.run(
        task.id,
        id,
        input.runId,
        index,
        task.kind,
        task.title,
        task.goal,
        JSON.stringify(task.targetFiles),
        JSON.stringify(task.dependsOn),
        JSON.stringify(task.acceptance)
      );
    });
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return getEngineerTaskBatch(id)!;
}

function touchEngineerTaskBatch(batchId: string): void {
  getDb().prepare(`UPDATE engineer_task_batches SET updated_at = ? WHERE id = ?`).run(now(), batchId);
}

export function startEngineerTask(batchId: string, taskId: string): EngineerTaskBatch {
  const db = getDb();
  const ts = now();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `UPDATE engineer_tasks SET status = 'running', output_files = NULL, error = NULL, started_at = ?, ended_at = NULL
       WHERE batch_id = ? AND id = ?`
    ).run(ts, batchId, taskId);
    touchEngineerTaskBatch(batchId);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return getEngineerTaskBatch(batchId)!;
}

export function completeEngineerTask(
  batchId: string,
  taskId: string,
  outputFiles: { path: string; content: string }[]
): EngineerTaskBatch {
  const db = getDb();
  const ts = now();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `UPDATE engineer_tasks SET status = 'done', output_files = ?, error = NULL, ended_at = ?
       WHERE batch_id = ? AND id = ?`
    ).run(JSON.stringify(outputFiles), ts, batchId, taskId);
    touchEngineerTaskBatch(batchId);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return getEngineerTaskBatch(batchId)!;
}

export function failEngineerTask(batchId: string, taskId: string, error: string): EngineerTaskBatch {
  const db = getDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `UPDATE engineer_tasks SET status = 'error', error = ?, ended_at = ? WHERE batch_id = ? AND id = ?`
    ).run(error, now(), batchId, taskId);
    touchEngineerTaskBatch(batchId);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return getEngineerTaskBatch(batchId)!;
}

export function abortActiveEngineerTaskBatch(runId: string): EngineerTaskBatch | undefined {
  const active = getActiveEngineerTaskBatch(runId);
  if (!active) return undefined;
  const ts = now();
  getDb()
    .prepare(`UPDATE engineer_task_batches SET status = 'aborted', updated_at = ?, finished_at = ? WHERE id = ? AND status = 'active'`)
    .run(ts, ts, active.id);
  return getEngineerTaskBatch(active.id);
}

/** 仅供执行器恢复使用;API 始终通过上面的公开 DTO 查询,避免泄露 output_files/base_files。 */
export function getEngineerTaskWorkspace(batchId: string): {
  baseFiles: { path: string; content: string }[];
  completed: { taskId: string; files: { path: string; content: string }[] }[];
} {
  const batch = getDb().prepare(`SELECT base_files FROM engineer_task_batches WHERE id = ?`).get(batchId) as
    | { base_files: string }
    | undefined;
  if (!batch) throw new Error("工程师任务批次不存在");
  const rows = getDb()
    .prepare(`SELECT id, output_files FROM engineer_tasks WHERE batch_id = ? AND status = 'done' ORDER BY position ASC`)
    .all(batchId) as { id: string; output_files: string | null }[];
  return {
    baseFiles: JSON.parse(batch.base_files) as { path: string; content: string }[],
    completed: rows.map((row) => ({
      taskId: row.id,
      files: JSON.parse(row.output_files ?? "[]") as { path: string; content: string }[],
    })),
  };
}

export function incrementToolCall(runId: string, stepKey: string): void {
  const db = getDb();
  const ts = now();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(`UPDATE runs SET tool_call_count = COALESCE(tool_call_count, 0) + 1, updated_at = ? WHERE id = ?`).run(ts, runId);
    db.prepare(`UPDATE run_steps SET tool_call_count = tool_call_count + 1 WHERE step_key = ?`).run(stepKey);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function startLlmCall(input: {
  runId: string;
  stepKey: string;
  provider: string;
  model: string;
  reservedTokens: number;
}): LlmCallRecord {
  const db = getDb();
  const id = uid();
  const ts = now();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `INSERT INTO llm_calls (id, run_id, step_key, provider, model, status, reserved_tokens, started_at)
       VALUES (?, ?, ?, ?, ?, 'running', ?, ?)`
    ).run(id, input.runId, input.stepKey, input.provider, input.model, input.reservedTokens, ts);
    db.prepare(`UPDATE runs SET llm_call_count = COALESCE(llm_call_count, 0) + 1, updated_at = ? WHERE id = ?`).run(ts, input.runId);
    db.prepare(
      `UPDATE run_steps SET llm_call_count = llm_call_count + 1, model = ? WHERE step_key = ?`
    ).run(input.model, input.stepKey);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return db.prepare(`SELECT * FROM llm_calls WHERE id = ?`).get(id) as unknown as LlmCallRecord;
}

export function getReservedTokens(runId: string): number {
  return (
    (getDb()
      .prepare(`SELECT COALESCE(SUM(reserved_tokens), 0) AS n FROM llm_calls WHERE run_id = ? AND status = 'running'`)
      .get(runId) as { n: number })?.n ?? 0
  );
}

function usageSourceSql(column: string, source: UsageSource): { sql: string; values: string[] } {
  return {
    sql: `CASE
      WHEN ? = 'unavailable' THEN ${column}
      WHEN ${column} = 'unavailable' OR ${column} = ? THEN ?
      ELSE 'mixed' END`,
    values: [source, source, source],
  };
}

export function finishLlmCall(
  id: string,
  result: {
    status: Exclude<LlmCallStatus, "running">;
    usage: TokenUsage;
    ttftMs: number | null;
    latencyMs: number;
    errorCode?: string | null;
  }
): LlmCallRecord | undefined {
  const db = getDb();
  const current = db.prepare(`SELECT * FROM llm_calls WHERE id = ?`).get(id) as LlmCallRecord | undefined;
  if (!current || current.status !== "running") return current;
  const ts = now();
  const runSource = usageSourceSql("usage_source", result.usage.source);
  const stepSource = usageSourceSql("usage_source", result.usage.source);
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `UPDATE llm_calls SET status = ?, input_tokens = ?, output_tokens = ?, reasoning_tokens = ?,
        total_tokens = ?, usage_source = ?, reserved_tokens = 0, ttft_ms = ?, latency_ms = ?, error_code = ?, ended_at = ?
       WHERE id = ?`
    ).run(
      result.status,
      result.usage.input,
      result.usage.output,
      result.usage.reasoning,
      result.usage.total,
      result.usage.source,
      result.ttftMs,
      result.latencyMs,
      result.errorCode ?? null,
      ts,
      id
    );
    db.prepare(
      `UPDATE runs SET input_tokens = COALESCE(input_tokens, 0) + ?, output_tokens = COALESCE(output_tokens, 0) + ?,
        reasoning_tokens = COALESCE(reasoning_tokens, 0) + ?, total_tokens = COALESCE(total_tokens, 0) + ?,
        usage_source = ${runSource.sql}, updated_at = ? WHERE id = ?`
    ).run(
      result.usage.input,
      result.usage.output,
      result.usage.reasoning,
      result.usage.total,
      ...runSource.values,
      ts,
      current.run_id
    );
    db.prepare(
      `UPDATE run_steps SET input_tokens = input_tokens + ?, output_tokens = output_tokens + ?,
        reasoning_tokens = reasoning_tokens + ?, total_tokens = total_tokens + ?,
        usage_source = ${stepSource.sql}, model = ? WHERE step_key = ?`
    ).run(
      result.usage.input,
      result.usage.output,
      result.usage.reasoning,
      result.usage.total,
      ...stepSource.values,
      current.model,
      current.step_key
    );
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return db.prepare(`SELECT * FROM llm_calls WHERE id = ?`).get(id) as LlmCallRecord | undefined;
}

export function listLlmCalls(runId: string): LlmCallRecord[] {
  return getDb()
    .prepare(`SELECT * FROM llm_calls WHERE run_id = ? ORDER BY started_at ASC, rowid ASC`)
    .all(runId) as unknown as LlmCallRecord[];
}

/** 进程恢复时保守结算未完成请求:预留额度全部计入估算消耗,避免重启绕过 Token 预算 */
export function markInterruptedLlmCalls(): number {
  const db = getDb();
  const rows = db.prepare(`SELECT * FROM llm_calls WHERE status = 'running'`).all() as unknown as LlmCallRecord[];
  if (!rows.length) return 0;
  const ts = now();
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const row of rows) {
      const latency = Math.max(0, Date.now() - Date.parse(row.started_at));
      db.prepare(
        `UPDATE llm_calls SET status = 'interrupted', output_tokens = ?, total_tokens = ?, usage_source = 'estimated',
          reserved_tokens = 0, latency_ms = ?, error_code = 'outcome_unknown', ended_at = ? WHERE id = ?`
      ).run(row.reserved_tokens, row.reserved_tokens, latency, ts, row.id);
      db.prepare(
        `UPDATE runs SET output_tokens = COALESCE(output_tokens, 0) + ?, total_tokens = COALESCE(total_tokens, 0) + ?,
          usage_source = CASE WHEN usage_source = 'provider' THEN 'mixed' ELSE 'estimated' END, updated_at = ? WHERE id = ?`
      ).run(row.reserved_tokens, row.reserved_tokens, ts, row.run_id);
      db.prepare(
        `UPDATE run_steps SET status = 'interrupted', output_tokens = output_tokens + ?, total_tokens = total_tokens + ?,
          usage_source = CASE WHEN usage_source = 'provider' THEN 'mixed' ELSE 'estimated' END,
          error = 'outcome_unknown', ended_at = ?, latency_ms = ? WHERE step_key = ?`
      ).run(row.reserved_tokens, row.reserved_tokens, ts, latency, row.step_key);
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return rows.length;
}

export interface CommitStepSuccessInput {
  runId: string;
  stepKey: string;
  role: AgentRole;
  artifact?: { type: ArtifactType; title: string; content: string };
  /** 工程师返回完整文件集;提交时替换,确保删除操作也可恢复 */
  files?: { path: string; content: string }[];
  /** 工程师任务批次与最终文件在同一事务完成;其它角色为空。 */
  engineerBatchId?: string;
  /** 总管(planning)判定的影响范围,随 handoff 落 run.context_json */
  scope?: RunScope | null;
  messages: { role: Message["role"]; content: string; agentRole?: string | null }[];
  thinking: string;
  thinkingTruncated: boolean;
  contextJson: string | null;
  pendingIssues?: string[];
  checkpointState?: MachineState;
  next: {
    state: MachineState;
    status?: RunStatus;
    gate?: Run["gate"];
    feedback?: string | null;
    fixCount?: number;
    projectStatus?: ProjectStatus;
    pauseClock?: boolean;
    terminationCode?: Run["termination_code"];
    terminationDetail?: string | null;
  };
}

export interface CommittedStep {
  run: Run;
  step: RunStepRecord;
  artifact?: Artifact;
  files: AppFile[];
  messages: Message[];
  checkpoint?: Checkpoint;
}

/** 单事务提交成功步骤;任何失败都不会留下空 Artifact、部分文件或提前迁移的状态 */
export function commitStepSuccess(input: CommitStepSuccessInput): CommittedStep {
  const db = getDb();
  db.exec("BEGIN IMMEDIATE");
  let artifact: Artifact | undefined;
  let messages: Message[] = [];
  let checkpoint: Checkpoint | undefined;
  try {
    const current = getRun(input.runId);
    const currentStep = getRunStep(input.stepKey);
    if (!current || current.status !== "active") throw new Error("运行已终止,拒绝提交迟到结果");
    if (!currentStep || currentStep.status !== "running") throw new Error("步骤不在可提交状态,拒绝重复提交");
    const project = getProject(current.project_id);
    if (!project) throw new Error("项目不存在");

    if (input.artifact) {
      const row = createArtifactVersion(
        current.project_id,
        input.role,
        input.artifact.type,
        input.artifact.title,
        current.id
      );
      appendArtifactContent(row.id, input.artifact.content);
      artifact = { ...row, content: input.artifact.content };
    }

    if (input.files) {
      const paths = input.files.map((file) => file.path);
      if (paths.length) {
        db.prepare(
          `DELETE FROM app_files WHERE project_id = ? AND path NOT IN (${paths.map(() => "?").join(",")})`
        ).run(current.project_id, ...paths);
      } else {
        db.prepare(`DELETE FROM app_files WHERE project_id = ?`).run(current.project_id);
      }
      saveAppFiles(current.project_id, input.files);
      // 同步本项目独立工作区(磁盘镜像),仅覆盖当前项目目录,项目之间互不影响
      syncWorkspace(project.slug, input.files);
    }

    if (input.engineerBatchId) {
      const batch = db.prepare(`SELECT id, status FROM engineer_task_batches WHERE id = ? AND run_id = ?`).get(
        input.engineerBatchId,
        current.id
      ) as { id: string; status: string } | undefined;
      if (!batch || batch.status !== "active") throw new Error("工程师任务批次不在可提交状态");
      const ts = now();
      db.prepare(
        `UPDATE engineer_task_batches SET status = 'done', updated_at = ?, finished_at = ? WHERE id = ?`
      ).run(ts, ts, batch.id);
    }

    messages = input.messages.map((message) =>
      addMessage(current.project_id, message.role, message.content, message.agentRole ?? null, current.id)
    );
    const endedAt = now();
    updateRunStep(input.stepKey, {
      status: "done",
      thinking: input.thinking || null,
      thinking_truncated: input.thinkingTruncated ? 1 : 0,
      context_json: input.contextJson,
      artifact_id: artifact?.id ?? null,
      ended_at: endedAt,
      latency_ms: Math.max(0, Date.now() - Date.parse(currentStep.started_at)),
      error: null,
    });

    const status = input.next.status ?? "active";
    const settleClock = input.next.pauseClock || status !== "active";
    const remaining = current.deadline_at
      ? Math.max(0, Date.parse(current.deadline_at) - Date.now())
      : current.remaining_runtime_ms;
    const gate = input.next.gate ?? null;
    updateRun(current.id, {
      state: input.next.state,
      status,
      attempt: 0,
      gate,
      gate_at: gate ? endedAt : null,
      feedback: input.next.feedback ?? null,
      fix_count: input.next.fixCount ?? current.fix_count,
      deadline_at: settleClock ? null : current.deadline_at,
      remaining_runtime_ms: settleClock ? remaining : current.remaining_runtime_ms,
      termination_code: input.next.terminationCode ?? null,
      termination_detail: input.next.terminationDetail ?? null,
      finished_at: status === "active" ? null : endedAt,
    });

    const artifacts = listArtifacts(current.project_id);
    const files = listAppFiles(current.project_id);
    const messageCursor = latestMessageRowid(current.project_id);
    const updated = getRun(current.id)!;
    const handoff = buildHandoffPacket({
      project,
      run: updated,
      artifacts,
      files,
      nextState: input.next.state,
      pendingIssues: input.pendingIssues,
      messageCursor,
      scope: input.scope ?? null,
    });
    const contextJson = JSON.stringify(handoff);
    updateRun(current.id, { context_json: contextJson });

    if (input.checkpointState) {
      const activeVersions = Object.fromEntries(
        artifacts.filter((item) => !item.superseded).map((item) => [item.id, item.version])
      );
      checkpoint = saveCheckpoint(
        current.id,
        input.checkpointState,
        JSON.stringify(activeVersions),
        JSON.stringify(files),
        String(messageCursor),
        contextJson
      );
    }
    setProjectStatus(current.project_id, input.next.projectStatus ?? "building");
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  const run = getRun(input.runId)!;
  const step = getRunStep(input.stepKey)!;
  return { run, step, artifact, files: listAppFiles(run.project_id), messages, checkpoint };
}

/** 完成交付:最终消息、项目状态与 run 终态同事务提交 */
export function completeRun(runId: string, content: string): { run: Run; message: Message } {
  const db = getDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const current = getRun(runId);
    if (!current || current.status !== "active") throw new Error("运行已结束");
    const ts = now();
    const remaining = current.deadline_at
      ? Math.max(0, Date.parse(current.deadline_at) - Date.now())
      : current.remaining_runtime_ms;
    updateRun(runId, {
      status: "done",
      state: "done",
      gate: null,
      gate_at: null,
      deadline_at: null,
      remaining_runtime_ms: remaining,
      termination_code: null,
      termination_detail: null,
      finished_at: ts,
    });
    const message = addMessage(current.project_id, "system", content, null, runId);
    setProjectStatus(current.project_id, "ready");
    db.exec("COMMIT");
    return { run: getRun(runId)!, message };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function saveCheckpoint(
  runId: string,
  state: string,
  artifactVersions: string,
  filesSnapshot: string,
  messageCursor: string,
  contextSnapshot: string | null = null
): Checkpoint {
  const db = getDb();
  const id = uid();
  const ts = now();
  const seq =
    ((db.prepare(`SELECT COALESCE(MAX(seq), 0) AS m FROM checkpoints WHERE run_id = ?`).get(runId) as { m: number })?.m ??
      0) + 1;
  db.prepare(
    `INSERT INTO checkpoints (id, run_id, state, seq, artifact_versions, files_snapshot, message_cursor, context_snapshot, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, runId, state, seq, artifactVersions, filesSnapshot, messageCursor, contextSnapshot, ts);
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

/** 事务内整表写入 app_files(供检查点恢复与版本回退共用;调用方需自行持有事务) */
export function insertAppFiles(projectId: string, files: { path: string; content: string }[]): void {
  const db = getDb();
  const ts = now();
  const insert = db.prepare(`INSERT INTO app_files (project_id, path, content, updated_at) VALUES (?, ?, ?, ?)`);
  for (const file of files) insert.run(projectId, file.path, file.content, ts);
}

/** 保存/更新单个文件(在线 IDE 编辑),复用 app_files 主键 upsert 模式 */
export function upsertAppFile(projectId: string, path: string, content: string): AppFile[] {
  const db = getDb();
  const ts = now();
  db.prepare(
    `INSERT INTO app_files (project_id, path, content, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(project_id, path) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`
  ).run(projectId, path, content, ts);
  const slug = getProject(projectId)?.slug;
  if (slug) writeWorkspaceFile(slug, path, content);
  return listAppFiles(projectId);
}

export function deleteAppFile(projectId: string, path: string): AppFile[] {
  getDb().prepare(`DELETE FROM app_files WHERE project_id = ? AND path = ?`).run(projectId, path);
  const slug = getProject(projectId)?.slug;
  if (slug) removeWorkspaceFile(slug, path);
  return listAppFiles(projectId);
}

export function getAppFileBySlug(slug: string, filePath = "index.html"): AppFile | undefined {
  return getDb()
    .prepare(
      `SELECT f.* FROM app_files f JOIN projects p ON p.id = f.project_id WHERE p.slug = ? AND f.path = ?`
    )
    .get(slug, filePath) as AppFile | undefined;
}

// ---------- 项目版本:app_versions ----------

/** 每个项目保留的最近版本数;快照仅在 run 起止与手动保存时写入,裁剪防膨胀 */
const MAX_APP_VERSIONS = 20;

/**
 * 保存项目产物版本快照(app_files 全集 JSON,与 checkpoints 的 files_snapshot 同构)。
 * 插入后按项目裁剪只保留最近 MAX_APP_VERSIONS 条;不足保留数时子查询取最小 rowid,删除 0 行。
 */
export function saveAppVersion(
  projectId: string,
  opts: { title: string; summary?: string | null; runId?: string | null }
): AppVersion {
  const db = getDb();
  const id = uid();
  const ts = now();
  const snapshot = JSON.stringify(listAppFiles(projectId));
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `INSERT INTO app_versions (id, project_id, run_id, title, summary, files_snapshot, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, projectId, opts.runId ?? null, opts.title, opts.summary ?? null, snapshot, ts);
    db.prepare(
      `DELETE FROM app_versions WHERE project_id = ? AND rowid < (
        SELECT MIN(rowid) FROM (
          SELECT rowid FROM app_versions WHERE project_id = ? ORDER BY rowid DESC LIMIT ?
        )
      )`
    ).run(projectId, projectId, MAX_APP_VERSIONS);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return getAppVersion(id)!;
}

export function listAppVersions(projectId: string): AppVersion[] {
  return getDb()
    .prepare(`SELECT * FROM app_versions WHERE project_id = ? ORDER BY rowid DESC`)
    .all(projectId) as unknown as AppVersion[];
}

export function getAppVersion(id: string): AppVersion | undefined {
  return getDb().prepare(`SELECT * FROM app_versions WHERE id = ?`).get(id) as AppVersion | undefined;
}

/** 列表展示用轻量元数据:剥离 files_snapshot 全文(避免 SSR 携带全部历史文件),补充文件数 */
export function toVersionMeta(version: AppVersion): AppVersion {
  const snapshot = JSON.parse(version.files_snapshot || "[]") as unknown;
  return {
    ...version,
    files_snapshot: "",
    file_count: Array.isArray(snapshot) ? snapshot.length : 0,
  };
}

/** 按版本读取文件全集(浏览历史版本用):解析快照 JSON,结构不符返回空数组 */
export function readAppVersionFiles(versionId: string): AppFile[] {
  const version = getAppVersion(versionId);
  if (!version) return [];
  try {
    const snapshot = JSON.parse(version.files_snapshot || "[]") as unknown;
    return Array.isArray(snapshot) ? (snapshot as AppFile[]) : [];
  } catch {
    return [];
  }
}

/**
 * 回退项目产物到指定版本快照:
 * - 存在 active run 或项目正在构建时拒绝(run 持有 app_files 所有权,防竞态);
 * - 单事务内整表替换 app_files,随后同步磁盘镜像(镜像失败不阻断 DB 主存储)。
 */
export function restoreAppVersion(projectId: string, versionId: string): AppFile[] {
  const version = getAppVersion(versionId);
  if (!version || version.project_id !== projectId) throw new Error("版本不存在或不属于该项目");
  if (getActiveRun(projectId)) throw new Error("AI 团队正在运行中,请等待本轮完成后再回退版本");
  const project = getProject(projectId);
  if (!project) throw new Error("项目不存在");
  if (project.status === "building") throw new Error("项目正在构建中,无法执行版本回退");

  const snapshot = JSON.parse(version.files_snapshot) as { path: string; content: string }[];
  const db = getDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(`DELETE FROM app_files WHERE project_id = ?`).run(projectId);
    insertAppFiles(projectId, snapshot);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  syncWorkspace(project.slug, snapshot);
  return listAppFiles(projectId);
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

/** 删除项目及其全部关联数据(messages/artifacts/app_files/runs/checkpoints 级联清理 + 独立工作区目录) */
export function deleteProject(projectId: string) {
  const db = getDb();
  const slug = getProject(projectId)?.slug;
  db.prepare(`DELETE FROM llm_calls WHERE run_id IN (SELECT id FROM runs WHERE project_id = ?)`).run(projectId);
  db.prepare(`DELETE FROM run_steps WHERE run_id IN (SELECT id FROM runs WHERE project_id = ?)`).run(projectId);
  db.prepare(`DELETE FROM checkpoints WHERE run_id IN (SELECT id FROM runs WHERE project_id = ?)`).run(projectId);
  db.prepare(`DELETE FROM app_versions WHERE project_id = ?`).run(projectId);
  db.prepare(`DELETE FROM runs WHERE project_id = ?`).run(projectId);
  db.prepare(`DELETE FROM messages WHERE project_id = ?`).run(projectId);
  db.prepare(`DELETE FROM artifacts WHERE project_id = ?`).run(projectId);
  db.prepare(`DELETE FROM app_files WHERE project_id = ?`).run(projectId);
  db.prepare(`DELETE FROM projects WHERE id = ?`).run(projectId);
  if (slug) removeWorkspace(slug);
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