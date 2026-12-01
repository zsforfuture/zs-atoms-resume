"use client";

import { useCallback, useState } from "react";
import type { AgentRole, AppFile, Artifact, ProjectStatus } from "@/lib/types";
import { AGENTS } from "@/lib/types";
import { createFile, deleteFile, saveFile } from "@/lib/api/files";
import { downloadProjectZip } from "@/lib/download";
import FileTree from "./ide/FileTree";
import CodeEditor from "./ide/CodeEditor";
import { useSandbox } from "./ide/SandboxProvider";

type Tab = "preview" | "code" | "docs";

/** 预览加载中转圈动画(纯 CSS,border 旋转) */
function Spinner() {
  return <div className="h-9 w-9 animate-spin rounded-full border-[3px] border-brand-100 border-t-brand-600" />;
}

/**
 * 右栏面板:应用预览(静态 srcDoc + 加载动画/刷新)、
 * IDE 代码编辑(目录树 + Monaco)与协作文档,三 tab 切换。
 * 沙箱运行(WebContainers)入口已隐藏,仅保留写同步能力供未来恢复。
 */
export default function PreviewPane({
  files,
  artifacts,
  status,
  currentAgent,
  slug,
  projectId,
  onFilesChange,
  onRefresh,
}: {
  files: AppFile[];
  artifacts: Artifact[];
  status: ProjectStatus;
  currentAgent: AgentRole | null;
  slug: string;
  projectId: string;
  onFilesChange: (files: AppFile[]) => void;
  /** 从服务端重新拉取项目/文件/产物数据(与 Workspace 的刷新逻辑复用) */
  onRefresh?: () => Promise<void> | void;
}) {
  const [tab, setTab] = useState<Tab>("preview");
  const [previewLoading, setPreviewLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [filePath, setFilePath] = useState("index.html");
  const [docId, setDocId] = useState<string | null>(null);
  const { writeFile } = useSandbox();

  /** 刷新预览:先重拉数据(可选),再强制重挂 iframe 触发加载动画 */
  const handleRefresh = useCallback(async () => {
    setPreviewLoading(true);
    try {
      await onRefresh?.();
    } catch {
      /* 拉取失败时仍重挂 iframe,用当前已加载内容兜底 */
    } finally {
      setRefreshKey((k) => k + 1);
    }
  }, [onRefresh]);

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

        <div className="ml-auto flex items-center gap-2">
          {tab === "preview" && (
            <button
              onClick={() => void handleRefresh()}
              className="rounded-lg border border-ink-300/50 px-2.5 py-1 text-xs text-ink-500 hover:border-brand-500 hover:text-brand-600"
              title="刷新预览(重新拉取最新产物)"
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
          (indexHtml ? (
            <div className="relative h-full w-full">
              <iframe
                key={refreshKey}
                srcDoc={indexHtml}
                title="应用预览"
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                onLoad={() => setPreviewLoading(false)}
                className="h-full w-full border-0"
              />
              {previewLoading && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-white">
                  <Spinner />
                  <p className="text-xs text-ink-500">正在加载预览…</p>
                </div>
              )}
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-ink-500">
              {status === "building" ? (
                <>
                  <Spinner />
                  <p className="text-sm">
                    {agent ? `${agent.emoji} ${agent.name}(${agent.title})正在工作…` : "AI 团队准备中…"}
                  </p>
                  <p className="text-xs text-ink-300">应用生成后将在此实时预览</p>
                </>
              ) : status === "error" ? (
                <>
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-red-50 text-2xl">⚠️</div>
                  <p className="text-sm">应用生成失败</p>
                  <button
                    onClick={() => void handleRefresh()}
                    className="rounded-lg border border-ink-300/50 px-3 py-1.5 text-xs text-ink-500 hover:border-brand-500 hover:text-brand-600"
                  >
                    ⟳ 刷新重试
                  </button>
                </>
              ) : (
                <>
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-2xl">🧩</div>
                  <p className="text-sm">暂无应用产物</p>
                  <button
                    onClick={() => void handleRefresh()}
                    className="rounded-lg border border-ink-300/50 px-3 py-1.5 text-xs text-ink-500 hover:border-brand-500 hover:text-brand-600"
                  >
                    ⟳ 刷新
                  </button>
                </>
              )}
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

            {/* 编辑器(沙箱运行入口已隐藏,目录树 + Monaco 编辑保存仍完整可用) */}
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