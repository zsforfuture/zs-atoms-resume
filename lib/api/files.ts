import type { AppFile } from "@/lib/types";

/** 在线 IDE 文件操作 API 封装:唯一的后端文件读写入口 */

export interface FileSaveResult {
  files: AppFile[];
  saved: { path: string; updated_at?: string };
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || `请求失败(${res.status})`);
  return data;
}

export function saveFile(projectId: string, path: string, content: string): Promise<FileSaveResult> {
  return request<FileSaveResult>(`/api/projects/${projectId}/files`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path, content }),
  });
}

export function createFile(projectId: string, path: string, content = ""): Promise<FileSaveResult> {
  return request<FileSaveResult>(`/api/projects/${projectId}/files`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path, content }),
  });
}

export function deleteFile(projectId: string, path: string): Promise<{ files: AppFile[] }> {
  return request<{ files: AppFile[] }>(`/api/projects/${projectId}/files?path=${encodeURIComponent(path)}`, {
    method: "DELETE",
  });
}