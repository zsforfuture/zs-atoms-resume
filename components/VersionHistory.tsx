"use client";

import { useMemo, useState } from "react";
import type { AppFile, AppVersion } from "@/lib/types";

/** 从快照 JSON 安全读文件数(快照与 checkpoint files_snapshot 同构) */
function fileCount(version: AppVersion): number {
  try {
    const snapshot = JSON.parse(version.files_snapshot) as unknown;
    return Array.isArray(snapshot) ? snapshot.length : 0;
  } catch {
    return 0;
  }
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 项目版本历史:展示自动入册(每轮基线/交付)与手动保存的版本快照;
 * 支持二次确认回退(构建中禁用,守卫与 API 双层),恢复成功后经 onRestored 刷新目录树与预览。
 */
export default function VersionHistory({
  projectId,
  versions: initialVersions,
  building,
  onRestored,
}: {
  projectId: string;
  versions: AppVersion[];
  building: boolean;
  onRestored: (files: AppFile[]) => void;
}) {
  const [versions, setVersions] = useState<AppVersion[]>(initialVersions);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** 内联二次确认:点击「恢复」先进入确认态,再点一次才真正执行 */
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  const sorted = useMemo(
    () => [...versions].sort((a, b) => b.created_at.localeCompare(a.created_at)),
    [versions]
  );

  async function saveCurrent() {
    const title = window.prompt("给当前版本保存一个标题(如:完成待办核心功能):");
    if (title == null) return;
    if (!title.trim()) {
      setError("版本标题不能为空");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/projects/${projectId}/versions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: title.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "保存版本失败");
      setVersions(data.versions);
      setOpen(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存版本失败");
    } finally {
      setBusy(false);
    }
  }

  async function restore(version: AppVersion) {
    if (confirmingId !== version.id) {
      setConfirmingId(version.id);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/projects/${projectId}/versions/${version.id}`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "版本回退失败");
      onRestored(data.files as AppFile[]);
      setConfirmingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "版本回退失败");
      setConfirmingId(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="overflow-hidden rounded-2xl border border-ink-300/40 bg-white shadow-sm">
      <div className="flex items-stretch">
        <button
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1.5 px-4 py-2 text-xs font-medium text-ink-500 transition hover:bg-ink-50"
        >
          <span className="text-[9px]">{open ? "▼" : "▶"}</span>
          版本历史
          <span className="text-ink-300">({versions.length})</span>
        </button>
        <button
          onClick={saveCurrent}
          disabled={building || busy}
          title={building ? "AI 团队工作中,完成后可保存" : "保存当前产物为版本快照"}
          className="flex-none border-l border-ink-100 px-3 py-2 text-[11px] font-medium text-brand-600 transition hover:bg-brand-50 disabled:cursor-not-allowed disabled:opacity-40"
        >
          💾 保存当前版本
        </button>
      </div>
      {open && (
        <div className="thin-scroll max-h-56 overflow-y-auto border-t border-ink-100 px-3 py-2">
          {error && <p className="py-1 text-xs text-red-600">{error}</p>}
          {sorted.length === 0 && <p className="py-1 text-xs text-ink-300">暂无版本快照,交付或手动保存后生成。</p>}
          {sorted.map((version) => {
            const confirming = confirmingId === version.id;
            return (
              <div key={version.id} className="flex items-center gap-2 border-b border-ink-50 py-2 text-xs last:border-b-0">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-ink-700" title={version.title}>
                    {version.title}
                  </p>
                  <p className="mt-0.5 truncate text-ink-400" title={version.summary ?? undefined}>
                    {formatTime(version.created_at)} · {fileCount(version)} 个文件
                    {version.summary ? ` · ${version.summary}` : ""}
                  </p>
                </div>
                <button
                  onClick={() => restore(version)}
                  disabled={building || busy}
                  title={building ? "AI 团队工作中,完成后可回退" : "回退到该版本(恢复会覆盖当前产物)"}
                  className={`flex-none rounded-lg px-2 py-1 font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
                    confirming
                      ? "bg-red-600 text-white hover:bg-red-700"
                      : "border border-ink-200 text-ink-500 hover:border-red-300 hover:text-red-600"
                  }`}
                >
                  {confirming ? "⚠️ 再次点击确认回退" : "恢复此版本"}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}