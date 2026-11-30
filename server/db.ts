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
`;

function createDb(): DatabaseSync {
  const dbPath = process.env.ATOMS_DB_PATH || path.join(process.cwd(), "data", "atoms.db");
  mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  return db;
}

const globalForDb = globalThis as unknown as { __atomsDb?: DatabaseSync; __atomsSchemaV?: number };

// 修改 SCHEMA 后递增版本号:dev 热重载或进程升级时自动补齐新表(IF NOT EXISTS 幂等)
const SCHEMA_VERSION = 3;

export function getDb(): DatabaseSync {
  if (!globalForDb.__atomsDb) {
    globalForDb.__atomsDb = createDb();
  }
  if (globalForDb.__atomsSchemaV !== SCHEMA_VERSION) {
    globalForDb.__atomsDb.exec(SCHEMA);
    globalForDb.__atomsSchemaV = SCHEMA_VERSION;
  }
  return globalForDb.__atomsDb;
}

export const now = () => new Date().toISOString();
export const uid = () => crypto.randomUUID();
