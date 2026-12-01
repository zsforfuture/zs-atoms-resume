"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Project, TaskGroup } from "@/lib/types";
import ModelPicker from "@/components/ModelPicker";
import Sidebar from "@/components/Sidebar";

const SCENES = [
  { emoji: "📌", label: "待办清单", prompt: "帮我做一个待办清单应用,紫色主题,叫「今日事」" },
  { emoji: "📝", label: "笔记应用", prompt: "做一个简洁的笔记应用,绿色主题,支持搜索和自动保存" },
  { emoji: "🚀", label: "品牌落地页", prompt: "为我的 AI 创业产品 Nova 做一个品牌落地页,蓝色主题" },
  { emoji: "📊", label: "数据分析", prompt: "做一个数据看板,展示销售趋势与区域分布,支持切换指标" },
  { emoji: "🌡️", label: "天气小工具", prompt: "做一个天气预报应用,黄色主题,展示城市未来 7 天天气" },
  { emoji: "🎵", label: "音乐播放器", prompt: "做一个极简音乐播放器,深色主题,支持播放列表与歌词展示" },
];

const TEAM = [
  { icon: "🧭", name: "项目总管", color: "bg-indigo-50", duty: "拆解需求,编排执行计划" },
  { icon: "🔍", name: "需求分析师", color: "bg-sky-50", duty: "输出产品需求文档(PRD)" },
  { icon: "📐", name: "产品经理", color: "bg-violet-50", duty: "设计方案与交互细节" },
  { icon: "🏗️", name: "架构师", color: "bg-amber-50", duty: "技术方案与文件规划" },
  { icon: "💻", name: "工程师", color: "bg-emerald-50", duty: "生成可运行的应用代码" },
  { icon: "✅", name: "QA", color: "bg-rose-50", duty: "质量检查与安全扫描" },
];

const PLACEHOLDERS = [
  "试着输入:帮我做一个待办清单应用,紫色主题…",
  "试着输入:为我的 AI 产品做一个品牌落地页…",
  "也可以点 📎 上传设计稿、需求文档或代码文件…",
];

interface UploadedFile {
  id: string;
  name: string;
  size: number;
  text: string;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function fileIcon(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (["jpg", "jpeg", "png", "gif", "webp"].includes(ext)) return "🖼️";
  if (ext === "pdf") return "📕";
  if (ext === "docx") return "📘";
  if (["js", "jsx", "ts", "tsx", "py", "java", "go"].includes(ext)) return "🧾";
  return "📄";
}

export default function Home() {
  const router = useRouter();
  const [prompt, setPrompt] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [groups, setGroups] = useState<TaskGroup[]>([]);
  const [selectedGroup, setSelectedGroup] = useState<string | null>(null);
  const [groupMenuOpen, setGroupMenuOpen] = useState(false);
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [uploading, setUploading] = useState(false);
  const [phIdx, setPhIdx] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(() => {
    fetch("/api/groups")
      .then((r) => r.json())
      .then((d) => {
        setGroups(d.groups ?? []);
        setProjects(d.projects ?? []);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    const timer = setInterval(() => setPhIdx((i) => (i + 1) % PLACEHOLDERS.length), 4000);
    return () => clearInterval(timer);
  }, []);

  async function uploadFiles(list: FileList | null) {
    if (!list?.length) return;
    setUploading(true);
    setError("");
    try {
      const form = new FormData();
      for (const f of Array.from(list).slice(0, 5)) form.append("files", f);
      const res = await fetch("/api/files", { method: "POST", body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "上传失败");
      const ok: UploadedFile[] = [];
      const errs: string[] = [];
      for (const f of (data.files ?? []) as { name: string; size: number; text?: string; error?: string }[]) {
        if (f.error || !f.text) errs.push(`${f.name}:${f.error ?? "内容为空"}`);
        else ok.push({ id: crypto.randomUUID(), name: f.name, size: f.size, text: f.text });
      }
      setFiles((prev) => [...prev, ...ok].slice(0, 5));
      if (errs.length) setError(errs.join(";"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "上传失败");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function create(text: string) {
    if (creating || uploading) return;
    if (!text.trim() && files.length === 0) return;
    setCreating(true);
    setError("");
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: text,
          group_id: selectedGroup,
          attachments: files.map((f) => ({ name: f.name, text: f.text })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "创建失败");
      router.push(`/p/${data.project.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "创建失败");
      setCreating(false);
    }
  }

  const currentGroupName = groups.find((g) => g.id === selectedGroup)?.name ?? "未分组";
  const canSubmit = !creating && !uploading && (prompt.trim().length > 0 || files.length > 0);
  const readyCount = projects.filter((p) => p.status === "ready").length;

  return (
    <main className="flex h-screen overflow-hidden bg-white">
      <Sidebar projects={projects} groups={groups} onChanged={refresh} />

      {/* ── 右侧主区 ── */}
      <div className="thin-scroll relative flex min-w-0 flex-1 flex-col overflow-y-auto">
        {/* 氛围层:漂浮光斑 + 网点背景 */}
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
          <div className="hero-aurora drift-a -top-24 left-1/4 h-80 w-80 bg-brand-500/15" />
          <div className="hero-aurora drift-b right-[8%] top-40 h-72 w-72 bg-fuchsia-400/15" />
          <div className="hero-aurora drift-a bottom-10 left-[12%] h-64 w-64 bg-sky-400/10" />
          <div className="hero-dot-bg absolute inset-0" />
        </div>

        <nav className="relative flex items-center justify-end px-8 py-5">
          <ModelPicker />
        </nav>

        <section className="relative mx-auto w-full max-w-3xl px-6 pb-14 pt-6 text-center sm:pt-10">
          {/* 徽章 */}
          <div className="fade-up inline-flex items-center gap-2 rounded-full border border-brand-500/20 bg-white/70 px-3.5 py-1.5 text-xs font-medium text-brand-600 shadow-sm backdrop-blur">
            <span>✨</span> 多智能体应用生成引擎
            <span className="h-1 w-1 rounded-full bg-brand-500/40" />
            <span className="text-ink-500">6 个 Agent 实时协作</span>
          </div>

          <h1 className="fade-up mt-6 text-4xl font-extrabold leading-tight tracking-tight sm:text-5xl" style={{ animationDelay: "60ms" }}>
            今天想<span className="gradient-text">构建</span>点什么?
          </h1>
          <p className="fade-up mx-auto mt-4 max-w-xl text-sm leading-relaxed text-ink-500 sm:text-[15px]" style={{ animationDelay: "120ms" }}>
            描述你的想法,AI 研发团队按 SOP 流水线协同交付——从需求分析到代码与质检,全程可见。
          </p>

          {/* 任务输入框 */}
          <div
            className="fade-up mt-8 rounded-3xl border border-ink-200/80 bg-white/90 text-left shadow-[0_16px_50px_-12px_rgba(99,102,241,0.18)] backdrop-blur transition focus-within:border-brand-400 focus-within:ring-4 focus-within:ring-brand-500/10"
            style={{ animationDelay: "180ms" }}
          >
            <textarea
              id="prompt-input"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) create(prompt);
              }}
              rows={3}
              placeholder={PLACEHOLDERS[phIdx]}
              className="w-full resize-none rounded-t-3xl bg-transparent px-5 pb-2 pt-4 text-[15px] leading-relaxed outline-none placeholder:text-ink-300"
            />

            {/* 附件 chips */}
            {files.length > 0 && (
              <div className="flex flex-wrap gap-1.5 px-4 pb-2">
                {files.map((f) => (
                  <span
                    key={f.id}
                    className="flex items-center gap-1.5 rounded-lg border border-ink-200/70 bg-ink-50 py-1 pl-2 pr-1 text-xs text-ink-700"
                  >
                    <span>{fileIcon(f.name)}</span>
                    <span className="max-w-44 truncate">{f.name}</span>
                    <span className="text-ink-300">{formatSize(f.size)}</span>
                    <button
                      onClick={() => setFiles((prev) => prev.filter((x) => x.id !== f.id))}
                      title="移除附件"
                      className="rounded-md px-1 text-ink-300 transition hover:bg-ink-200/60 hover:text-ink-700"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className="flex items-center gap-1 px-3 pb-3">
              {/* 附件上传 */}
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                accept=".txt,.md,.markdown,.json,.jsonl,.js,.jsx,.ts,.tsx,.mjs,.cjs,.css,.scss,.html,.htm,.xml,.yaml,.yml,.csv,.tsv,.log,.sql,.py,.java,.go,.rs,.c,.h,.cpp,.hpp,.cs,.rb,.php,.sh,.toml,.ini,.svg,.vue,.pdf,.docx,.jpg,.jpeg,.png,.gif,.webp"
                onChange={(e) => uploadFiles(e.target.files)}
              />
              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading || creating}
                title="上传附件:文本/代码、PDF、Word、图片(≤10MB,最多 5 个)"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-base text-ink-500 transition hover:bg-ink-100 hover:text-ink-900 disabled:opacity-40"
              >
                {uploading ? <span className="text-xs">…</span> : "📎"}
              </button>

              {/* 分组选择 */}
              <div className="relative">
                <button
                  onClick={() => setGroupMenuOpen((v) => !v)}
                  className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-ink-500 transition hover:bg-ink-100"
                >
                  <span>📁</span> {currentGroupName}
                  <span className="text-[10px]">▼</span>
                </button>
                {groupMenuOpen && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setGroupMenuOpen(false)} />
                    <div className="absolute bottom-full left-0 z-20 mb-1 w-44 overflow-hidden rounded-xl border border-ink-300/40 bg-white py-1 shadow-lg">
                      <button
                        onClick={() => {
                          setSelectedGroup(null);
                          setGroupMenuOpen(false);
                        }}
                        className={`block w-full px-3 py-2 text-left text-sm transition hover:bg-ink-100 ${
                          selectedGroup === null ? "font-semibold text-brand-600" : "text-ink-700"
                        }`}
                      >
                        未分组
                      </button>
                      {groups.map((g) => (
                        <button
                          key={g.id}
                          onClick={() => {
                            setSelectedGroup(g.id);
                            setGroupMenuOpen(false);
                          }}
                          className={`block w-full truncate px-3 py-2 text-left text-sm transition hover:bg-ink-100 ${
                            selectedGroup === g.id ? "font-semibold text-brand-600" : "text-ink-700"
                          }`}
                        >
                          {g.name}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>

              {/* 右侧:发送 */}
              <span className="ml-auto mr-2 hidden text-xs text-ink-300 sm:block">⌘/Ctrl + Enter 发送</span>
              <button
                onClick={() => create(prompt)}
                disabled={!canSubmit}
                aria-label="发送任务"
                className="flex h-9 w-9 flex-none items-center justify-center rounded-full bg-gradient-to-br from-brand-500 to-brand-700 text-white shadow-md shadow-brand-500/25 transition hover:scale-105 hover:shadow-lg hover:shadow-brand-500/30 disabled:opacity-40 disabled:shadow-none disabled:hover:scale-100"
              >
                {creating ? <span className="text-xs">…</span> : "↑"}
              </button>
            </div>
          </div>
          {error && <p className="mt-3 text-sm text-red-500">{error}</p>}
          {uploading && <p className="mt-3 text-xs text-ink-400">正在解析附件,图片内容将由视觉模型转述…</p>}

          {/* 快捷场景 */}
          <div className="fade-up mt-6 flex flex-wrap justify-center gap-2" style={{ animationDelay: "240ms" }}>
            {SCENES.map((s) => (
              <button
                key={s.label}
                onClick={() => setPrompt(s.prompt)}
                className="flex items-center gap-1.5 rounded-full border border-ink-300/40 bg-white/80 px-3.5 py-1.5 text-xs text-ink-500 shadow-sm backdrop-blur transition hover:-translate-y-0.5 hover:border-brand-500 hover:text-brand-600 hover:shadow-md"
              >
                <span>{s.emoji}</span> {s.label}
              </button>
            ))}
          </div>

          {/* AI 团队流水线 */}
          <div className="fade-up mt-10" style={{ animationDelay: "300ms" }}>
            <p className="text-[11px] font-medium tracking-widest text-ink-300">你的 AI 研发团队 · SOP 流水线</p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-x-1 gap-y-3">
              {TEAM.map((m, i) => (
                <div key={m.name} className="flex items-center">
                  <div title={m.duty} className="group flex cursor-default flex-col items-center gap-1.5 px-2">
                    <span className={`flex h-10 w-10 items-center justify-center rounded-xl ${m.color} text-lg shadow-sm transition group-hover:-translate-y-0.5 group-hover:shadow-md`}>
                      {m.icon}
                    </span>
                    <span className="text-[11px] text-ink-500 transition group-hover:text-ink-900">{m.name}</span>
                  </div>
                  {i < TEAM.length - 1 && <span className="mb-5 text-xs text-ink-300">→</span>}
                </div>
              ))}
            </div>
          </div>

          <p className="fade-up mt-9 text-xs text-ink-300" style={{ animationDelay: "360ms" }}>
            {readyCount > 0 && <span className="mr-2 text-ink-500">🎉 已交付 {readyCount} 个应用</span>}
            默认由 DeepSeek 推理模型驱动;支持上传设计稿与文档,图片由视觉模型理解
          </p>
        </section>
      </div>
    </main>
  );
}