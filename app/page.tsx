"use client";

import { useCallback, useEffect, useState } from "react";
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

export default function Home() {
  const router = useRouter();
  const [prompt, setPrompt] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [groups, setGroups] = useState<TaskGroup[]>([]);
  const [selectedGroup, setSelectedGroup] = useState<string | null>(null);
  const [groupMenuOpen, setGroupMenuOpen] = useState(false);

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

  async function create(text: string) {
    if (!text.trim() || creating) return;
    setCreating(true);
    setError("");
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: text, group_id: selectedGroup }),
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

  return (
    <main className="flex h-screen overflow-hidden bg-white">
      <Sidebar projects={projects} groups={groups} onChanged={refresh} />

      {/* ── 右侧主区 ── */}
      <div className="thin-scroll flex min-w-0 flex-1 flex-col overflow-y-auto">
        <nav className="flex items-center justify-end px-8 py-5">
          <ModelPicker />
        </nav>

        <section className="mx-auto w-full max-w-3xl px-6 pb-16 pt-8 text-center sm:pt-14">
          <h1 className="text-3xl font-extrabold tracking-tight sm:text-4xl">今天想构建点什么?</h1>
          <p className="mx-auto mt-4 max-w-xl text-sm leading-relaxed text-ink-500">
            需求分析师、产品经理、架构师、工程师与 QA 按 SOP 协同工作,把你的想法变成可运行、可访问的应用。
          </p>

          {/* 任务输入框 */}
          <div className="mt-8 rounded-2xl border border-ink-300/50 bg-white p-2 shadow-xl shadow-brand-500/5">
            <textarea
              id="prompt-input"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) create(prompt);
              }}
              rows={3}
              placeholder="描述任务,输入 / 用技能,或 ⌘ Enter 开始"
              className="w-full resize-none rounded-xl px-4 py-3 text-[15px] outline-none placeholder:text-ink-300"
            />
            <div className="flex items-center px-2 pb-1">
              {/* 左侧:分组选择 */}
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
                    <div className="absolute left-0 top-full z-20 mt-1 w-44 overflow-hidden rounded-xl border border-ink-300/40 bg-white py-1 shadow-lg">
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
              <button
                title="多智能体团队默认编排,无需手动选择"
                className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-ink-500 transition hover:bg-ink-100"
              >
                <span>☁️</span> 云端
              </button>

              {/* 右侧:发送 */}
              <span className="ml-auto mr-2 hidden text-xs text-ink-300 sm:block">⌘/Ctrl + Enter 发送</span>
              <button
                onClick={() => create(prompt)}
                disabled={creating || !prompt.trim()}
                aria-label="发送任务"
                className="flex h-9 w-9 flex-none items-center justify-center rounded-full bg-brand-600 text-white transition hover:bg-brand-700 disabled:opacity-40"
              >
                ↑
              </button>
            </div>
          </div>
          {error && <p className="mt-3 text-sm text-red-500">{error}</p>}

          {/* 快捷场景 */}
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            {SCENES.map((s) => (
              <button
                key={s.label}
                onClick={() => setPrompt(s.prompt)}
                className="flex items-center gap-1.5 rounded-full border border-ink-300/40 bg-white px-3.5 py-1.5 text-xs text-ink-500 transition hover:border-brand-500 hover:text-brand-600"
              >
                <span>{s.emoji}</span> {s.label}
              </button>
            ))}
          </div>

          <p className="mt-8 text-xs text-ink-300">
            默认使用内置生成引擎,零配置可体验;在 .env.local 配置模型 Key 后,需求分析将由真实大模型驱动
          </p>
        </section>
      </div>
    </main>
  );
}