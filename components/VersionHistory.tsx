"use client";

import { useMemo, useState } from "react";
import type { AppVersion } from "@/lib/types";

/** 文件数优先取列表元数据(file_count);兼容旧数据(仍带全文快照)时解析计数 */
function fileCount(version: AppVersion): number {
  if (typeof version.file_count === "number") return version.file_count;
  try {
    const snapshot = JSON.parse(version.files_snapshot ?? "[]") as unknown;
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
 * 项目版本历史:展示自动入册(每轮基线/交付)与手动保存的版本快照。
 * 点击版本进入右栏浏览(只读文件树/代码/预览);回退在浏览视图内二次确认执行。
 * 构建中禁止保存与浏览(文件所有权在 run);预览守卫见各 API。
 */
export default function VersionHistory({
  projectId,
  versions: initialVersions,
  building,
  onBrowse,
}: {
  projectId: string;
  versions: AppVersion[];
  building: boolean;
  onBrowse: (version: AppVersion) => void;
}) {
  const [versions, setVersions] = useState<AppVersion[]>(initialVersions);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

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
          {sorted.map((version) => (
            <button
              key={version.id}
              onClick={() => onBrowse(version)}
              disabled={building}
              title={building ? "AI 团队工作中,完成后可查看" : `点击在右侧浏览该版本的文件与预览`}
              className="flex w-full items-center gap-2 border-b border-ink-50 py-2 text-left text-xs transition last:border-b-0 hover:bg-brand-50/60 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className="flex-none">📂</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-ink-700" title={version.title}>
                  {version.title}
                </span>
                <span className="mt-0.5 block truncate text-ink-400" title={version.summary ?? undefined}>
                  {formatTime(version.created_at)} · {fileCount(version)} 个文件
                  {version.summary ? ` · ${version.summary}` : ""}
                </span>
              </span>
              <span className="flex-none rounded-lg border border-ink-200 px-2 py-1 font-medium text-ink-500 group-hover:border-brand-300 transition group-hover:text-brand-600">
                查看
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}