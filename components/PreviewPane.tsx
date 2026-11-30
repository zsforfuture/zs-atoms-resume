"use client";

import { useState } from "react";
import type { AgentRole, AppFile, Artifact, ProjectStatus } from "@/lib/types";
import { AGENTS } from "@/lib/types";

type Tab = "preview" | "code" | "docs";

export default function PreviewPane({
  files,
  artifacts,
  status,
  currentAgent,
  slug,
}: {
  files: AppFile[];
  artifacts: Artifact[];
  status: ProjectStatus;
  currentAgent: AgentRole | null;
  slug: string;
}) {
  const [tab, setTab] = useState<Tab>("preview");
  const [refreshKey, setRefreshKey] = useState(0);
  const [filePath, setFilePath] = useState("index.html");
  const [docId, setDocId] = useState<string | null>(null);

  const indexHtml = files.find((f) => f.path === "index.html")?.content;
  const currentFile = files.find((f) => f.path === filePath) ?? files[0];
  const docs = artifacts.filter((a) => a.type !== "code");
  const currentDoc = docs.find((d) => d.id === docId) ?? docs[docs.length - 1];
  const agent = currentAgent ? AGENTS[currentAgent] : null;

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
          <button
            onClick={() => setRefreshKey((k) => k + 1)}
            className="rounded-lg border border-ink-300/50 px-2.5 py-1 text-xs text-ink-500 hover:border-brand-500 hover:text-brand-600"
            title="刷新预览"
          >
            ⟳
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
          <div className="flex h-full flex-col">
            <div className="flex gap-1 border-b border-ink-100 px-3 py-2">
              {files.map((f) => (
                <button
                  key={f.path}
                  onClick={() => setFilePath(f.path)}
                  className={`rounded-md px-2.5 py-1 font-mono text-xs ${
                    currentFile?.path === f.path ? "bg-slate-900 text-white" : "text-ink-500 hover:bg-ink-100"
                  }`}
                >
                  {f.path}
                </button>
              ))}
            </div>
            <pre className="thin-scroll flex-1 overflow-auto bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-200">
              {currentFile?.content ?? "// 代码生成中…"}
            </pre>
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
