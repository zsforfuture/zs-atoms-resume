"use client";

import { useCallback, useState } from "react";
import type { AgentRole, AppFile, Artifact, ProjectStatus } from "@/lib/types";
import { AGENTS } from "@/lib/types";
import { createFile, deleteFile, saveFile } from "@/lib/api/files";
import { downloadProjectZip } from "@/lib/download";
import FileTree from "./ide/FileTree";
import CodeEditor from "./ide/CodeEditor";
import RunLog from "./ide/RunLog";
import { useSandbox } from "./ide/SandboxProvider";

type Tab = "preview" | "code" | "docs";
type ViewMode = "static" | "sandbox";

/**
 * 右栏面板:应用预览(静态 srcDoc / 浏览器沙箱运行)、
 * IDE 代码编辑(目录树 + Monaco + 运行日志)与协作文档,三 tab 切换。
 */
export default function PreviewPane({
  files,
  artifacts,
  status,
  currentAgent,
  slug,
  projectId,
  onFilesChange,
}: {
  files: AppFile[];
  artifacts: Artifact[];
  status: ProjectStatus;
  currentAgent: AgentRole | null;
  slug: string;
  projectId: string;
  onFilesChange: (files: AppFile[]) => void;
}) {
  const [tab, setTab] = useState<Tab>("preview");
  const [viewMode, setViewMode] = useState<ViewMode>("static");
  const [refreshKey, setRefreshKey] = useState(0);
  const [filePath, setFilePath] = useState("index.html");
  const [docId, setDocId] = useState<string | null>(null);
  const [showLog, setShowLog] = useState(false);
  const { url, writeFile, error: sandboxError, supported } = useSandbox();

  // 即时预览优先 preview.html(双模式产物),回退旧版单文件 index.html
  const indexHtml = (files.find((f) => f.path === "preview.html") ?? files.find((f) => f.path === "index.html"))?.content;
  const currentFile = files.find((f) => f.path === filePath) ?? files[0];
  const docs = artifacts.filter((a) => a.type !== "code");
  const currentDoc = docs.find((d) => d.id === docId) ?? docs[docs.length - 1];
  const agent = currentAgent ? AGENTS[currentAgent] : null;

  /** 保存编辑:落库 + 同步浏览器沙箱文件系统(运行中热更) */
  const handleSaveFile = useCallback(
    async (path: string, content: string) => {
      const result = await saveFile(projectId, path, content);
      onFilesChange(result.files);
      await writeFile(path, content);
    },
    [projectId, onFilesChange, writeFile]
  );

  const handleCreateFile = useCallback(
    async (path: string) => {
      if (files.some((f) => f.path === path)) {
        window.alert(`文件 ${path} 已存在`);
        return;
      }
      const result = await createFile(projectId, path);
      onFilesChange(result.files);
      setFilePath(path);
      setTab("code");
      await writeFile(path, "");
    },
    [files, projectId, onFilesChange, writeFile]
  );

  const handleDeleteFile = useCallback(
    async (path: string) => {
      const result = await deleteFile(projectId, path);
      onFilesChange(result.files);
      if (filePath === path) setFilePath(result.files[0]?.path ?? "");
    },
    [filePath, projectId, onFilesChange]
  );

  return (
    <div className="flex h-full flex-col rounded-2xl border border-ink-300/40 bg-white shadow-sm">
      <div className="flex items-center gap-1 border-b border-ink-100 px-3 py-2">
        {(["preview", "code", "docs"] as Tab[]).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              tab === t ? "bg-brand-50 text-brand-700" : "text-ink-500 hover:bg-ink-100"
            }`}
          >
            {t === "preview" ? "应用预览" : t === "code" ? `代码 (${files.length})` : `文档 (${docs.length})`}
          </button>
        ))}

        {tab === "preview" && (
          <div className="ml-2 flex items-center gap-0.5 rounded-lg bg-ink-100 p-0.5">
            {(["static", "sandbox"] as ViewMode[]).map((m) => (
              <button
                key={m}
                onClick={() => setViewMode(m)}
                className={`rounded-md px-2.5 py-1 text-xs transition ${
                  viewMode === m ? "bg-white font-medium text-ink-700 shadow-sm" : "text-ink-500 hover:text-ink-700"
                }`}
              >
                {m === "static" ? "静态预览" : "沙箱运行"}
              </button>
            ))}
          </div>
        )}

        <div className="ml-auto flex items-center gap-2">
          {tab === "preview" && viewMode === "sandbox" && (
            <button
              onClick={() => setRefreshKey((k) => k + 1)}
              className="rounded-lg border border-ink-300/50 px-2.5 py-1 text-xs text-ink-500 hover:border-brand-500 hover:text-brand-600"
              title="刷新沙箱预览"
            >
              ⟳
            </button>
          )}
          {tab === "preview" && viewMode === "static" && (
            <button
              onClick={() => setRefreshKey((k) => k + 1)}
              className="rounded-lg border border-ink-300/50 px-2.5 py-1 text-xs text-ink-500 hover:border-brand-500 hover:text-brand-600"
              title="刷新预览"
            >
              ⟳
            </button>
          )}
          <button
            onClick={() => downloadProjectZip(`atoms-${slug}`, files)}
            disabled={files.length === 0}
            className="rounded-lg border border-ink-300/50 px-2.5 py-1 text-xs text-ink-500 hover:border-brand-500 hover:text-brand-600 disabled:opacity-40"
            title="下载完整工程 ZIP(本地 npm install 后可运行)"
          >
            ⬇ 下载 ZIP
          </button>
          <a
            href={`/apps/${slug}`}
            target="_blank"
            rel="noreferrer"
            className="rounded-lg border border-ink-300/50 px-2.5 py-1 text-xs text-ink-500 hover:border-brand-500 hover:text-brand-600"
          >
            新窗口打开 ↗
          </a>
        </div>
      </div>

      <div className="relative flex-1 overflow-hidden">
        {tab === "preview" &&
          (viewMode === "sandbox" ? (
            url ? (
              <iframe
                key={`${refreshKey}-${url}`}
                src={url}
                title="沙箱运行预览"
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
                className="h-full w-full border-0 bg-white"
              />
            ) : (
              <div className="h-full">
                <RunLog files={files} />
                {sandboxError && supported === false && (
                  <p className="absolute inset-x-0 bottom-3 mx-auto w-fit rounded-full bg-amber-50 px-4 py-1.5 text-xs text-amber-600 shadow">
                    当前环境不支持浏览器沙箱,请使用「静态预览」查看应用
                  </p>
                )}
              </div>
            )
          ) : indexHtml ? (
            <iframe
              key={refreshKey}
              srcDoc={indexHtml}
              title="应用预览"
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
              className="h-full w-full border-0"
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-ink-500">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-2xl">
                {status === "building" ? <span className="pulse-dot">⚙️</span> : "🧩"}
              </div>
              <p className="text-sm">
                {status === "building" ? `${agent ? `${agent.emoji} ${agent.name}(${agent.title})正在工作…` : "AI 团队准备中…"}` : "暂无应用产物"}
              </p>
              <p className="text-xs text-ink-300">应用生成后将在此实时预览</p>
            </div>
          ))}

        {tab === "code" && (
          <div className="flex h-full bg-slate-900">
            {/* 目录树 */}
            <aside className="flex h-full w-44 flex-none flex-col border-r border-slate-800 bg-slate-900">
              <FileTree
                files={files}
                selectedPath={currentFile?.path ?? null}
                onSelect={(p) => setFilePath(p)}
                onCreate={handleCreateFile}
                onDelete={handleDeleteFile}
              />
            </aside>

            {/* 编辑器 + 运行日志(可折叠) */}
            <div className="flex h-full min-w-0 flex-1 flex-col">
              {currentFile ? (
                <div className="min-h-0 flex-1">
                  <CodeEditor path={currentFile.path} content={currentFile.content} onSave={handleSaveFile} />
                </div>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 text-slate-500">
                  <span className="text-2xl">🗂</span>
                  <p className="text-xs">暂无文件,点击左侧「＋」新建</p>
                </div>
              )}
              <div className="flex flex-none items-center border-t border-slate-800 px-3 py-1">
                <button
                  onClick={() => setShowLog((v) => !v)}
                  className="text-xs text-slate-400 hover:text-white"
                  title={showLog ? "收起日志" : "展开日志"}
                >
                  {showLog ? "▾ 收起日志" : "▸ 运行日志"}
                </button>
                {url && (
                  <span className="ml-3 truncate font-mono text-[10px] text-emerald-500/80" title={url}>
                    ● 沙箱运行中
                  </span>
                )}
              </div>
              {showLog && (
                <div className="h-48 flex-none">
                  <RunLog files={files} />
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "docs" && (
          <div className="flex h-full">
            <div className="w-44 flex-none overflow-y-auto border-r border-ink-100 p-2">
              {docs.map((d) => (
                <button
                  key={d.id}
                  onClick={() => setDocId(d.id)}
                  className={`mb-1 w-full rounded-lg px-2.5 py-2 text-left text-xs ${
                    currentDoc?.id === d.id ? "bg-brand-50 text-brand-700" : "text-ink-500 hover:bg-ink-100"
                  }`}
                >
                  {d.title}
                </button>
              ))}
              {docs.length === 0 && <p className="p-2 text-xs text-ink-300">文档生成中…</p>}
            </div>
            <pre className="thin-scroll flex-1 overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-xs leading-relaxed text-ink-700">
              {currentDoc?.content ?? ""}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}