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
  state TEXT NOT NULL DEFAULT 'idle',
  attempt INTEGER NOT NULL DEFAULT 0,
  rollback_count INTEGER NOT NULL DEFAULT 0,
  fix_count INTEGER NOT NULL DEFAULT 0,
  input_message_id TEXT,
  plan TEXT,
  gate TEXT,
  gate_at TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_runs_project ON runs(project_id, created_at);
CREATE TABLE IF NOT EXISTS checkpoints (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  state TEXT NOT NULL,
  seq INTEGER NOT NULL,
  artifact_versions TEXT NOT NULL,
  files_snapshot TEXT NOT NULL,
  message_cursor TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_checkpoints_run ON checkpoints(run_id, seq);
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
  const artifactCols = cols("artifacts");
  if (!artifactCols.includes("version")) db.exec(`ALTER TABLE artifacts ADD COLUMN version INTEGER NOT NULL DEFAULT 1`);
  if (!artifactCols.includes("superseded")) db.exec(`ALTER TABLE artifacts ADD COLUMN superseded INTEGER NOT NULL DEFAULT 0`);
  if (!artifactCols.includes("run_id")) db.exec(`ALTER TABLE artifacts ADD COLUMN run_id TEXT`);
  if (!cols("messages").includes("run_id")) db.exec(`ALTER TABLE messages ADD COLUMN run_id TEXT`);
  if (!cols("projects").includes("group_id")) db.exec(`ALTER TABLE projects ADD COLUMN group_id TEXT`);
}

function createDb(): DatabaseSync {
  const dbPath = process.env.ATOMS_DB_PATH || path.join(process.cwd(), "data", "atoms.db");
  mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  migrateColumns(db);
  return db;
}

const globalForDb = globalThis as unknown as { __atomsDb?: DatabaseSync; __atomsSchemaV?: number };

// 修改 SCHEMA 后递增版本号:dev 热重载或进程升级时自动补齐新表(IF NOT EXISTS 幂等)
const SCHEMA_VERSION = 6;

export function getDb(): DatabaseSync {
  if (!globalForDb.__atomsDb) {
    globalForDb.__atomsDb = createDb();
  }
  if (globalForDb.__atomsSchemaV !== SCHEMA_VERSION) {
    globalForDb.__atomsDb.exec(SCHEMA);
    migrateColumns(globalForDb.__atomsDb);
    globalForDb.__atomsSchemaV = SCHEMA_VERSION;
  }
  return globalForDb.__atomsDb;
}

export const now = () => new Date().toISOString();
export const uid = () => crypto.randomUUID();