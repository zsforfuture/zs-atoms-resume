"use client";

import { useCallback, useEffect, useState } from "react";
import type { AgentRole, AppFile, Artifact, ProjectStatus } from "@/lib/types";
import { AGENTS } from "@/lib/types";
import { createFile, deleteFile, saveFile } from "@/lib/api/files";
import { downloadProjectZip } from "@/lib/download";
import FileTree from "./ide/FileTree";
import CodeEditor from "./ide/CodeEditor";
import { useSandbox } from "./ide/SandboxProvider";

type Tab = "preview" | "code" | "docs";

/** 历史版本浏览上下文:点击版本历史进入,只读浏览该版本的快照文件 */
export interface HistoryView {
  versionId: string;
  title: string;
  summary: string | null;
  createdAt: string;
  files: AppFile[];
}

/** 预览加载中转圈动画(纯 CSS,border 旋转) */
function Spinner() {
  return <div className="h-9 w-9 animate-spin rounded-full border-[3px] border-brand-100 border-t-brand-600" />;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 右栏面板:应用预览(静态 srcDoc + 加载动画/刷新)、
 * IDE 代码编辑(目录树 + Monaco)与协作文档,三 tab 切换。
 * 历史版本浏览:historyView 非空时预览/代码 tab 切换到该版本文件(只读),
 * 顶部横幅可退出浏览或二次确认回退到该版本。
 * 沙箱运行(WebContainers)入口已隐藏,仅保留写同步能力供未来恢复。
 */
export default function PreviewPane({
  files,
  artifacts,
  status,
  currentAgent,
  slug,
  projectId,
  historyView,
  onExitHistory,
  onRestored,
  onFilesChange,
  onRefresh,
}: {
  files: AppFile[];
  artifacts: Artifact[];
  status: ProjectStatus;
  currentAgent: AgentRole | null;
  slug: string;
  projectId: string;
  historyView: HistoryView | null;
  onExitHistory: () => void;
  /** 回退成功:父级刷新当前文件集并退出浏览 */
  onRestored: (files: AppFile[]) => void;
  onFilesChange: (files: AppFile[]) => void;
  /** 从服务端重新拉取项目/文件/产物数据(与 Workspace 的刷新逻辑复用) */
  onRefresh?: () => Promise<void> | void;
}) {
  const [tab, setTab] = useState<Tab>("preview");
  const [previewLoading, setPreviewLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [filePath, setFilePath] = useState("index.html");
  /** 历史模式下独立的选中路径,退出浏览后仍保留当前文件的选择 */
  const [browsePath, setBrowsePath] = useState("");
  const [docId, setDocId] = useState<string | null>(null);
  /** 回退二次确认:第一次点进入确认态,再点才真正执行 */
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [browseError, setBrowseError] = useState("");
  const { writeFile } = useSandbox();

  /** 进入历史浏览:默认选中第一个文件;退出时清空确认态与错误 */
  useEffect(() => {
    if (historyView) {
      setBrowsePath(historyView.files[0]?.path ?? "");
      setConfirmRestore(false);
      setBrowseError("");
    }
  }, [historyView?.versionId]); // eslint-disable-line react-hooks/exhaustive-deps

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

  // 即时预览优先 preview.html(双模式产物),回退旧版单文件 index.html;历史浏览时预览历史快照
  const viewFiles = historyView ? historyView.files : files;
  const indexHtml = (viewFiles.find((f) => f.path === "preview.html") ?? viewFiles.find((f) => f.path === "index.html"))?.content;
  const currentFile = historyView
    ? historyView.files.find((f) => f.path === browsePath) ?? historyView.files[0]
    : files.find((f) => f.path === filePath) ?? files[0];
  const docs = artifacts.filter((a) => a.type !== "code");
  const currentDoc = docs.find((d) => d.id === docId) ?? docs[docs.length - 1];
  const agent = currentAgent ? AGENTS[currentAgent] : null;

  /** 回退到正在浏览的版本:二次确认后 POST,成功后交由父级刷新并退出浏览 */
  const handleRestore = useCallback(async () => {
    if (!historyView || restoring) return;
    if (!confirmRestore) {
      setConfirmRestore(true);
      return;
    }
    setRestoring(true);
    setBrowseError("");
    try {
      const res = await fetch(`/api/projects/${projectId}/versions/${historyView.versionId}`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "版本回退失败");
      onRestored(data.files as AppFile[]);
    } catch (err) {
      setBrowseError(err instanceof Error ? err.message : "版本回退失败");
      setConfirmRestore(false);
    } finally {
      setRestoring(false);
    }
  }, [historyView, restoring, confirmRestore, projectId, onRestored]);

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
            onClick={() => downloadProjectZip(`atoms-${slug}${historyView ? "-" + historyView.versionId.slice(0, 8) : ""}`, viewFiles)}
            disabled={viewFiles.length === 0}
            className="rounded-lg border border-ink-300/50 px-2.5 py-1 text-xs text-ink-500 hover:border-brand-500 hover:text-brand-600 disabled:opacity-40"
            title={historyView ? "下载该历史版本的工程 ZIP" : "下载完整工程 ZIP(本地 npm install 后可运行)"}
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

      {/* 历史版本浏览横幅:只读提示 + 退出浏览 + 二次确认回退 */}
      {historyView && (
        <div className="flex flex-none items-center gap-2 border-b border-amber-200 bg-amber-50 px-3 py-1.5">
          <span className="text-xs">📂</span>
          <p className="min-w-0 flex-1 truncate text-xs text-amber-800">
            正在浏览历史版本:<b>{historyView.title}</b>
            <span className="text-amber-600"> · {formatTime(historyView.createdAt)} · {historyView.files.length} 个文件</span>
          </p>
          {browseError && <p className="truncate text-xs text-red-600" title={browseError}>⚠️ {browseError}</p>}
          <button
            onClick={() => {
              setConfirmRestore(false);
              onExitHistory();
            }}
            className="flex-none rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-xs text-amber-700 transition hover:bg-amber-100"
          >
            退出浏览
          </button>
          <button
            onClick={() => void handleRestore()}
            disabled={status === "building" || restoring}
            title={status === "building" ? "AI 团队工作中,完成后可回退" : "将当前产物整体恢复到该历史版本(覆盖当前产物)"}
            className={`flex-none rounded-lg px-2.5 py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
              confirmRestore ? "bg-red-600 text-white hover:bg-red-700" : "bg-amber-500 text-white hover:bg-amber-600"
            }`}
          >
            {restoring ? "回退中…" : confirmRestore ? "⚠️ 再次点击确认回退" : "回退到此版本"}
          </button>
        </div>
      )}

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
              {historyView ? (
                <>
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-50 text-2xl">📂</div>
                  <p className="text-sm">该历史版本没有可预览页面</p>
                  <p className="text-xs text-ink-300">切换到「代码」tab 可查看该版本的文件</p>
                </>
              ) : status === "building" ? (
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
            {/* 目录树(历史浏览时只读,隐藏新建/删除) */}
            <aside className="flex h-full w-44 flex-none flex-col border-r border-slate-800 bg-slate-900">
              <FileTree
                files={viewFiles}
                selectedPath={(historyView ? browsePath : filePath) || null}
                onSelect={(p) => (historyView ? setBrowsePath(p) : setFilePath(p))}
                onCreate={historyView ? undefined : handleCreateFile}
                onDelete={historyView ? undefined : handleDeleteFile}
                readOnly={Boolean(historyView)}
              />
            </aside>

            {/* 编辑器(沙箱运行入口已隐藏,目录树 + Monaco 编辑保存仍完整可用) */}
            <div className="flex h-full min-w-0 flex-1 flex-col">
              {currentFile ? (
                <div className="min-h-0 flex-1">
                  <CodeEditor
                    path={currentFile.path}
                    content={currentFile.content}
                    onSave={handleSaveFile}
                    readOnly={Boolean(historyView)}
                  />
                </div>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 text-slate-500">
                  <span className="text-2xl">🗂</span>
                  <p className="text-xs">
                    {historyView ? "该历史版本没有文件" : "暂无文件,点击左侧「＋」新建"}
                  </p>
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