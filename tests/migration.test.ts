import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const directory = mkdtempSync(path.join(tmpdir(), "atoms-migration-"));
const dbPath = path.join(directory, "old.db");
process.env.ATOMS_DB_PATH = dbPath;

test("旧库先补列再建索引,重复迁移保留历史与未知指标", async () => {
  const old = new DatabaseSync(dbPath);
  old.exec(`
    CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      prompt TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'building',
      engine TEXT NOT NULL DEFAULT 'builtin',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE runs (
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
    INSERT INTO projects (id, name, prompt, slug, status, engine, created_at, updated_at)
      VALUES ('p1', '历史项目', '原始需求', 'history', 'ready', 'builtin', '2024-01-01', '2024-01-01');
    INSERT INTO runs (id, project_id, state, status, created_at, updated_at)
      VALUES ('r2', 'p1', 'done', 'done', '2024-01-02', '2024-01-02');
    INSERT INTO runs (id, project_id, state, status, created_at, updated_at)
      VALUES ('r1', 'p1', 'done', 'done', '2024-01-02', '2024-01-02');
  `);
  old.close();

  const { getDb } = await import("../server/db");
  try {
    let db = getDb();
    const columns = (db.prepare("PRAGMA table_info(runs)").all() as { name: string }[]).map((column) => column.name);
    assert.ok(columns.includes("deadline_at"));
    assert.ok(columns.includes("policy_json"));
    assert.ok((db.prepare("PRAGMA table_info(projects)").all() as { name: string }[]).some((column) => column.name === "group_id"));
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
    assert.ok(tables.some((table) => table.name === "engineer_task_batches"));
    assert.ok(tables.some((table) => table.name === "engineer_tasks"));
    const taskColumns = (db.prepare("PRAGMA table_info(engineer_tasks)").all() as { name: string }[]).map((column) => column.name);
    assert.ok(taskColumns.includes("output_files"));
    assert.ok(taskColumns.includes("depends_on"));
    const rows = db.prepare("SELECT * FROM runs ORDER BY run_no").all() as Record<string, unknown>[];
    assert.deepEqual(rows.map((row) => [row.id, row.run_no]), [["r2", 1], ["r1", 2]]);
    for (const row of rows) {
      assert.equal(row.step_count, null);
      assert.equal(row.llm_call_count, null);
      assert.equal(row.total_tokens, null);
      assert.equal(row.usage_source, "unavailable");
      assert.equal(row.state, "done");
    }
    assert.equal(db.prepare("SELECT prompt FROM projects WHERE id = 'p1'").get()!.prompt, "原始需求");
    db.close();

    const globalForDb = globalThis as Record<string, unknown>;
    delete globalForDb.__atomsDb;
    delete globalForDb.__atomsSchemaV;
    db = getDb();
    const repeated = db.prepare("SELECT id, run_no, total_tokens FROM runs ORDER BY run_no").all() as Record<string, unknown>[];
    assert.deepEqual(repeated.map((row) => [row.id, row.run_no, row.total_tokens]), [
      ["r2", 1, null],
      ["r1", 2, null],
    ]);
    db.prepare(
      `INSERT INTO engineer_task_batches (id, run_id, state, status, base_files, created_at, updated_at)
       VALUES ('batch-1', 'r1', 'coding', 'active', '[]', '2024-01-03', '2024-01-03')`
    ).run();
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM engineer_task_batches").get()!.n, 1);
    db.close();
  } finally {
    const globalForDb = globalThis as Record<string, unknown>;
    delete globalForDb.__atomsDb;
    delete globalForDb.__atomsSchemaV;
    rmSync(directory, { recursive: true, force: true });
  }
});

test("全新库包含 projects.group_id 且创建后可重复打开", async () => {
  const freshDirectory = mkdtempSync(path.join(tmpdir(), "atoms-fresh-"));
  process.env.ATOMS_DB_PATH = path.join(freshDirectory, "fresh.db");
  const { getDb } = await import("../server/db");
  try {
    const db = getDb();
    assert.ok((db.prepare("PRAGMA table_info(projects)").all() as { name: string }[]).some((column) => column.name === "group_id"));
    assert.ok((db.prepare("PRAGMA table_info(engineer_task_batches)").all() as { name: string }[]).some((column) => column.name === "base_files"));
    assert.ok((db.prepare("PRAGMA table_info(engineer_tasks)").all() as { name: string }[]).some((column) => column.name === "acceptance"));
    db.prepare("INSERT INTO projects (id, name, prompt, slug, group_id, created_at, updated_at) VALUES ('p', 'n', 'prompt', 's', NULL, 't', 't')").run();
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM projects").get()!.n, 1);
    db.close();
  } finally {
    const globalForDb = globalThis as Record<string, unknown>;
    delete globalForDb.__atomsDb;
    delete globalForDb.__atomsSchemaV;
    rmSync(freshDirectory, { recursive: true, force: true });
  }
});
