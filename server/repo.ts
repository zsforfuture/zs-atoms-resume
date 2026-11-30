import { getDb, now, uid } from "./db";
import type { AppFile, Artifact, ArtifactType, Message, Project, ProjectStatus } from "@/lib/types";

/** Repository 层:隔离 SQL,未来可平迁 Postgres 而不影响业务代码 */

export function createProject(prompt: string, engine: "builtin" | "llm"): Project {
  const db = getDb();
  const id = uid();
  const slug = id.replace(/-/g, "").slice(0, 12);
  const name = prompt.trim().replace(/\s+/g, " ").slice(0, 24) || "未命名项目";
  const ts = now();
  db.prepare(
    `INSERT INTO projects (id, name, prompt, slug, status, engine, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'building', ?, ?, ?)`
  ).run(id, name, prompt, slug, engine, ts, ts);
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
  agentRole: string | null = null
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
    .prepare(`INSERT INTO messages (id, project_id, role, agent_role, content, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(msg.id, projectId, role, agentRole, content, msg.created_at);
  return msg;
}

export function listMessages(projectId: string): Message[] {
  return getDb()
    .prepare(`SELECT * FROM messages WHERE project_id = ? ORDER BY created_at ASC, rowid ASC`)
    .all(projectId) as unknown as Message[];
}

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
    created_at: now(),
  };
  getDb()
    .prepare(`INSERT INTO artifacts (id, project_id, agent_role, type, title, content, seq, created_at) VALUES (?, ?, ?, ?, ?, '', ?, ?)`)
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
