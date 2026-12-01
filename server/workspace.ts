import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * 项目空间(Workspace)磁盘镜像:
 * - 每个项目拥有独立目录 `<db 目录>/workspaces/<slug>/`,项目之间互不可见
 * - app_files(SQLite)仍是权威存储;这里保存一份可直接打开/调试的真实工程镜像
 * - 镜像写入失败不影响主流程(本地文件系统仅作工作区载体)
 */

/** 跟随数据库目录:测试使用临时 ATOMS_DB_PATH 时,工作区同样落在临时目录,避免污染仓库 */
function workspaceRoot(): string {
  const dbPath = process.env.ATOMS_DB_PATH || path.join(process.cwd(), "data", "atoms.db");
  return path.join(path.dirname(dbPath), "workspaces");
}

export function workspaceDir(slug: string): string {
  return path.join(workspaceRoot(), slug);
}

/** 路径安全:拒绝绝对路径与 .. 逃逸,只允许落在该项目空间内 */
function safeJoin(root: string, rel: string): string | null {
  if (!rel || path.isAbsolute(rel)) return null;
  const normalized = path.normalize(rel).replace(/^([/\\])+/, "");
  if (!normalized || normalized === "." || normalized.startsWith("..")) return null;
  const full = path.join(root, normalized);
  return full === root || full.startsWith(root + path.sep) ? full : null;
}

/** 全量镜像:清空本项目空间后写入最新工程(仅影响本项目目录) */
export function syncWorkspace(slug: string, files: { path: string; content: string }[]): void {
  try {
    const root = workspaceDir(slug);
    rmSync(root, { recursive: true, force: true });
    mkdirSync(root, { recursive: true });
    for (const file of files) writeWorkspaceFile(slug, file.path, file.content);
  } catch {
    /* 镜像失败不阻断 DB 主存储 */
  }
}

export function writeWorkspaceFile(slug: string, rel: string, content: string): void {
  try {
    const full = safeJoin(workspaceDir(slug), rel);
    if (!full) return;
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
  } catch {
    /* 镜像失败不阻断 DB 主存储 */
  }
}

export function removeWorkspaceFile(slug: string, rel: string): void {
  try {
    const full = safeJoin(workspaceDir(slug), rel);
    if (full) rmSync(full, { force: true });
  } catch {
    /* 忽略镜像清理失败 */
  }
}

export function removeWorkspace(slug: string): void {
  try {
    rmSync(workspaceDir(slug), { recursive: true, force: true });
  } catch {
    /* 忽略镜像清理失败 */
  }
}
