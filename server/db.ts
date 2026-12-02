import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";

/**
 * SQLite 连接单例(Node 22+ 内置 node:sqlite,零原生依赖)。
 * dev 热重载时挂在 globalThis 上,避免重复打开。
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'building',
  engine TEXT NOT NULL DEFAULT 'builtin',
  group_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  role TEXT NOT NULL,
  agent_role TEXT,
  content TEXT NOT NULL,
  run_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_project ON messages(project_id, created_at);
CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  agent_role TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  seq INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  superseded INTEGER NOT NULL DEFAULT 0,
  run_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_artifacts_project ON artifacts(project_id, seq);
CREATE TABLE IF NOT EXISTS app_files (
  project_id TEXT NOT NULL,
  path TEXT NOT NULL,
  content TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, path)
);
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  run_no INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'idle',
  attempt INTEGER NOT NULL DEFAULT 0,
  rollback_count INTEGER NOT NULL DEFAULT 0,
  fix_count INTEGER NOT NULL DEFAULT 0,
  input_message_id TEXT,
  plan TEXT,
  gate TEXT,
  gate_at TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  policy_json TEXT NOT NULL DEFAULT '{}',
  context_json TEXT,
  feedback TEXT,
  auto_confirm INTEGER NOT NULL DEFAULT 0,
  step_count INTEGER,
  llm_call_count INTEGER,
  tool_call_count INTEGER,
  input_tokens INTEGER,
  output_tokens INTEGER,
  reasoning_tokens INTEGER,
  total_tokens INTEGER,
  usage_source TEXT NOT NULL DEFAULT 'unavailable',
  remaining_runtime_ms INTEGER NOT NULL DEFAULT 900000,
  deadline_at TEXT,
  termination_code TEXT,
  termination_detail TEXT,
  resume_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_runs_project ON runs(project_id, created_at);
CREATE INDEX IF NOT EXISTS idx_runs_active ON runs(status, deadline_at);
CREATE TABLE IF NOT EXISTS checkpoints (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  state TEXT NOT NULL,
  seq INTEGER NOT NULL,
  artifact_versions TEXT NOT NULL,
  files_snapshot TEXT NOT NULL,
  message_cursor TEXT NOT NULL,
  context_snapshot TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_checkpoints_run ON checkpoints(run_id, seq);
CREATE TABLE IF NOT EXISTS app_versions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  run_id TEXT,
  title TEXT NOT NULL,
  summary TEXT,
  files_snapshot TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_app_versions_project ON app_versions(project_id, created_at);
CREATE TABLE IF NOT EXISTS run_steps (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  step_key TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL,
  role TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  model TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  usage_source TEXT NOT NULL DEFAULT 'unavailable',
  llm_call_count INTEGER NOT NULL DEFAULT 0,
  tool_call_count INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  thinking TEXT,
  thinking_truncated INTEGER NOT NULL DEFAULT 0,
  context_json TEXT,
  error TEXT,
  artifact_id TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_run_steps_run ON run_steps(run_id, started_at);
CREATE TABLE IF NOT EXISTS engineer_task_batches (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  state TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  base_files TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_engineer_batches_run ON engineer_task_batches(run_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_engineer_active_batch ON engineer_task_batches(run_id) WHERE status = 'active';
CREATE TABLE IF NOT EXISTS engineer_tasks (
  id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'implementation',
  title TEXT NOT NULL,
  goal TEXT NOT NULL,
  target_files TEXT NOT NULL,
  depends_on TEXT NOT NULL,
  acceptance TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  output_files TEXT,
  error TEXT,
  started_at TEXT,
  ended_at TEXT,
  PRIMARY KEY (batch_id, id)
);
CREATE INDEX IF NOT EXISTS idx_engineer_tasks_run ON engineer_tasks(run_id, batch_id, position);
CREATE TABLE IF NOT EXISTS llm_calls (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  step_key TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  usage_source TEXT NOT NULL DEFAULT 'unavailable',
  reserved_tokens INTEGER NOT NULL DEFAULT 0,
  ttft_ms INTEGER,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_llm_calls_run ON llm_calls(run_id, started_at);
CREATE INDEX IF NOT EXISTS idx_llm_calls_step ON llm_calls(step_key, started_at);
CREATE TABLE IF NOT EXISTS task_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS auto_tasks (
  id TEXT PRIMARY KEY,
  prompt TEXT NOT NULL,
  frequency_min INTEGER NOT NULL DEFAULT 60,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS auto_task_logs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  project_id TEXT,
  result TEXT,
  error TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_auto_logs_task ON auto_task_logs(task_id, started_at);
`;

/** 旧库补列:CREATE TABLE IF NOT EXISTS 不会修改已存在的表,需逐列 ALTER(幂等) */
function migrateColumns(db: DatabaseSync) {
  const cols = (table: string) =>
    (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  const add = (table: string, column: string, definition: string) => {
    const existing = cols(table);
    // 新库先跳过补列,随后由 SCHEMA 建表;旧库先补列再创建引用新列的索引
    if (existing.length && !existing.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  };

  db.exec("BEGIN IMMEDIATE");
  try {
    add("artifacts", "version", "INTEGER NOT NULL DEFAULT 1");
    add("artifacts", "superseded", "INTEGER NOT NULL DEFAULT 0");
    add("artifacts", "run_id", "TEXT");
    add("messages", "run_id", "TEXT");
    add("projects", "group_id", "TEXT");
    add("checkpoints", "context_snapshot", "TEXT");

    add("runs", "run_no", "INTEGER NOT NULL DEFAULT 0");
    add("runs", "policy_json", "TEXT NOT NULL DEFAULT '{}'");
    add("runs", "context_json", "TEXT");
    add("runs", "feedback", "TEXT");
    add("runs", "auto_confirm", "INTEGER NOT NULL DEFAULT 0");
    // 历史计数保留 NULL:迁移前无法重建的消耗必须显示“未知”,不能伪装为 0
    add("runs", "step_count", "INTEGER");
    add("runs", "llm_call_count", "INTEGER");
    add("runs", "tool_call_count", "INTEGER");
    add("runs", "input_tokens", "INTEGER");
    add("runs", "output_tokens", "INTEGER");
    add("runs", "reasoning_tokens", "INTEGER");
    add("runs", "total_tokens", "INTEGER");
    add("runs", "usage_source", "TEXT NOT NULL DEFAULT 'unavailable'");
    add("runs", "remaining_runtime_ms", "INTEGER NOT NULL DEFAULT 900000");
    add("runs", "deadline_at", "TEXT");
    add("runs", "termination_code", "TEXT");
    add("runs", "termination_detail", "TEXT");
    add("runs", "resume_count", "INTEGER NOT NULL DEFAULT 0");
    add("runs", "finished_at", "TEXT");

    if (cols("runs").includes("run_no")) {
      db.exec(`UPDATE runs SET run_no = (
        SELECT COUNT(*) FROM runs AS earlier
        WHERE earlier.project_id = runs.project_id
          AND (earlier.created_at < runs.created_at
            OR (earlier.created_at = runs.created_at AND earlier.rowid <= runs.rowid))
      ) WHERE run_no = 0`);
    }
    // 默认模型升级为 DeepSeek 推理模型:仅迁移仍停留在旧默认值的库,用户主动选择的其它模型不受影响
    if (cols("app_settings").includes("key")) {
      db.prepare(
        `UPDATE app_settings SET value = 'deepseek-reasoner', updated_at = ? WHERE key = 'selected_model' AND value = 'deepseek-chat'`
      ).run(new Date().toISOString());
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function createDb(): DatabaseSync {
  const dbPath = process.env.ATOMS_DB_PATH || path.join(process.cwd(), "data", "atoms.db");
  mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  migrateColumns(db);
  db.exec(SCHEMA);
  return db;
}

const globalForDb = globalThis as unknown as { __atomsDb?: DatabaseSync; __atomsSchemaV?: number };

// 修改 SCHEMA 后递增版本号:dev 热重载或进程升级时自动补齐新表(IF NOT EXISTS 幂等)
const SCHEMA_VERSION = 10;

export function getDb(): DatabaseSync {
  if (!globalForDb.__atomsDb) {
    globalForDb.__atomsDb = createDb();
  }
  if (globalForDb.__atomsSchemaV !== SCHEMA_VERSION) {
    migrateColumns(globalForDb.__atomsDb);
    globalForDb.__atomsDb.exec(SCHEMA);
    globalForDb.__atomsSchemaV = SCHEMA_VERSION;
  }
  return globalForDb.__atomsDb;
}

export const now = () => new Date().toISOString();
export const uid = () => crypto.randomUUID();