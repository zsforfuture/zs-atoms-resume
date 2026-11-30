"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { Project } from "@/lib/types";

const EXAMPLES = [
  "帮我做一个待办清单应用,紫色主题,叫「今日事」",
  "做一个简洁的笔记应用,绿色主题,支持搜索和自动保存",
  "为我的 AI 创业产品 Nova 做一个品牌落地页,蓝色主题",
];

interface LlmStatus {
  configured: boolean;
  engine: string;
  name: string | null;
  model: string | null;
  hint: string;
}

export default function Home() {
  const router = useRouter();
  const [prompt, setPrompt] = useState("");
  const [creating, setCreating] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [llm, setLlm] = useState<LlmStatus | null>(null);
  const [testResult, setTestResult] = useState("");
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/projects")
      .then((r) => r.json())
      .then((d) => setProjects(d.projects ?? []))
      .catch(() => {});
    fetch("/api/llm/status")
      .then((r) => r.json())
      .then(setLlm)
      .catch(() => {});
  }, []);

  async function create(text: string) {
    if (!text.trim() || creating) return;
    setCreating(true);
    setError("");
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: text }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "创建失败");
      router.push(`/p/${data.project.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "创建失败");
      setCreating(false);
    }
  }

  async function testLlm() {
    setTesting(true);
    setTestResult("");
    try {
      const res = await fetch("/api/llm/test", { method: "POST" });
      const data = await res.json();
      setTestResult((data.ok ? "✅ " : "⚠️ ") + data.detail + (data.latencyMs ? `(${data.latencyMs}ms)` : ""));
    } catch {
      setTestResult("⚠️ 自检请求失败");
    } finally {
      setTesting(false);
    }
  }

  return (
    <main className="min-h-screen bg-gradient-to-b from-brand-50/60 via-white to-white">
      <nav className="mx-auto flex max-w-5xl items-center px-6 py-5">
        <div className="flex items-center gap-2 font-bold text-lg">
          <span className="inline-block h-7 w-7 rounded-lg bg-gradient-to-br from-brand-500 to-brand-700" />
          Atoms <span className="font-normal text-ink-500">Demo</span>
        </div>
        <span className="ml-3 rounded-full bg-brand-100 px-2.5 py-0.5 text-xs text-brand-700">多智能体应用生成</span>
        <div className="ml-auto flex items-center gap-3 text-xs text-ink-500">
          <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 ${llm?.configured ? "border-emerald-200 text-emerald-600" : "border-ink-300/60"}`}>
            <i className={`h-1.5 w-1.5 rounded-full ${llm?.configured ? "bg-emerald-500" : "bg-ink-300"}`} />
            {llm?.configured ? `${llm.name} · ${llm.model}` : "内置引擎"}
          </span>
          <Link href="/settings" className="rounded-full border border-ink-300/60 px-3 py-1 hover:border-brand-500 hover:text-brand-600">
            模型设置
          </Link>
          <button onClick={testLlm} disabled={testing} className="rounded-full border border-ink-300/60 px-3 py-1 hover:border-brand-500 hover:text-brand-600 disabled:opacity-50">
            {testing ? "自检中…" : "LLM 自检"}
          </button>
        </div>
      </nav>

      <section className="mx-auto max-w-3xl px-6 pb-16 pt-14 text-center">
        <h1 className="text-4xl font-extrabold tracking-tight sm:text-5xl">
          一句话,<span className="bg-gradient-to-r from-brand-500 to-brand-700 bg-clip-text text-transparent">一支 AI 团队</span>
        </h1>
        <p className="mx-auto mt-4 max-w-xl text-ink-500">
          需求分析师、产品经理、架构师、工程师与 QA 按 SOP 协同工作,把你的想法变成可运行、可访问的应用。
        </p>

        <div className="mt-8 rounded-2xl border border-ink-300/50 bg-white p-2 shadow-xl shadow-brand-500/5">
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) create(prompt);
            }}
            rows={3}
            placeholder="描述你想构建的应用… 例如:做一个待办清单,紫色主题,叫「今日事」"
            className="w-full resize-none rounded-xl px-4 py-3 text-[15px] outline-none placeholder:text-ink-300"
          />
          <div className="flex items-center justify-between px-2 pb-1">
            <span className="text-xs text-ink-300">⌘/Ctrl + Enter 发送</span>
            <button
              onClick={() => create(prompt)}
              disabled={creating || !prompt.trim()}
              className="rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-40"
            >
              {creating ? "团队集结中…" : "开始构建 →"}
            </button>
          </div>
        </div>
        {error && <p className="mt-3 text-sm text-red-500">{error}</p>}
        {testResult && <p className="mt-3 text-xs text-ink-500">{testResult}</p>}

        <div className="mt-5 flex flex-wrap justify-center gap-2">
          {EXAMPLES.map((ex) => (
            <button
              key={ex}
              onClick={() => setPrompt(ex)}
              className="rounded-full border border-ink-300/40 bg-white px-3.5 py-1.5 text-xs text-ink-500 transition hover:border-brand-500 hover:text-brand-600"
            >
              {ex}
            </button>
          ))}
        </div>
        {llm && <p className="mt-6 text-xs text-ink-300">{llm.hint}</p>}
      </section>

      {projects.length > 0 && (
        <section className="mx-auto max-w-5xl px-6 pb-24">
          <h2 className="mb-4 text-sm font-semibold text-ink-500">我的项目({projects.length})</h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {projects.map((p) => (
              <Link
                key={p.id}
                href={`/p/${p.id}`}
                className="group rounded-2xl border border-ink-300/40 bg-white p-5 transition hover:-translate-y-0.5 hover:border-brand-500/50 hover:shadow-lg hover:shadow-brand-500/5"
              >
                <div className="mb-2 flex items-center gap-2">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      p.status === "ready" ? "bg-emerald-500" : p.status === "building" ? "bg-amber-500 pulse-dot" : "bg-red-400"
                    }`}
                  />
                  <span className="text-xs text-ink-500">
                    {p.status === "ready" ? "已交付" : p.status === "building" ? "构建中" : "失败"}
                  </span>
                  <span className="ml-auto text-xs text-ink-300">{new Date(p.created_at).toLocaleDateString("zh-CN")}</span>
                </div>
                <h3 className="line-clamp-1 font-semibold group-hover:text-brand-600">{p.name}</h3>
                <p className="mt-1 line-clamp-2 text-sm text-ink-500">{p.prompt}</p>
              </Link>
            ))}
          </div>
        </section>
      )}
    </main>
  );
}
