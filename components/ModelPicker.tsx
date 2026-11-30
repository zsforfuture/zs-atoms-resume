"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ModelView } from "@/lib/models";

/**
 * 模型选择器:预置目录(不可添加),默认 DeepSeek。
 * 选中状态持久化在服务器;Key 来自本地 .env.local,可一键验证连通性。
 */
export default function ModelPicker({ compact = false }: { compact?: boolean }) {
  const [models, setModels] = useState<ModelView[]>([]);
  const [selected, setSelected] = useState("deepseek-chat");
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    fetch("/api/llm/models")
      .then((r) => r.json())
      .then((d) => {
        setModels(d.models ?? []);
        setSelected(d.selected);
      })
      .catch(() => {});
  }, []);

  const showResult = useCallback((ok: boolean, text: string) => {
    setResult({ ok, text });
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setResult(null), 8000);
  }, []);

  async function select(id: string) {
    setSelected(id);
    setResult(null);
    await fetch("/api/llm/models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    }).catch(() => {});
  }

  async function test() {
    setTesting(true);
    try {
      const res = await fetch("/api/llm/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: selected }),
      });
      const data = await res.json();
      showResult(data.ok, `${data.ok ? "✅" : "❌"} ${data.detail}${data.latencyMs ? `(${data.latencyMs}ms)` : ""}`);
    } catch {
      showResult(false, "❌ 测试请求失败");
    } finally {
      setTesting(false);
    }
  }

  const current = models.find((m) => m.id === selected);

  return (
    <div className="relative">
      <div className="flex items-center gap-2 text-xs">
        <span
          title={current?.configured ? "本地已配置 API Key" : "本地未配置 API Key,将使用内置引擎"}
          className={`h-1.5 w-1.5 flex-none rounded-full ${current?.configured ? "bg-emerald-500" : "bg-ink-300"}`}
        />
        <select
          value={selected}
          onChange={(e) => select(e.target.value)}
          className="max-w-44 cursor-pointer rounded-lg border border-ink-300/60 bg-white px-2 py-1.5 text-xs text-ink-700 outline-none hover:border-brand-500 focus:border-brand-500"
          title="选择模型(预置目录,Key 在本地 .env.local 配置)"
        >
          {["DeepSeek", "OpenAI", "Anthropic"].map((vendor) => (
            <optgroup key={vendor} label={vendor}>
              {models
                .filter((m) => m.vendor === vendor)
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                    {m.configured ? "" : "(未配置 Key)"}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
        <button
          onClick={test}
          disabled={testing}
          className="flex-none rounded-lg border border-ink-300/60 px-2.5 py-1.5 text-ink-500 hover:border-brand-500 hover:text-brand-600 disabled:opacity-50"
        >
          {testing ? "验证中…" : "验证连通性"}
        </button>
      </div>
      {result && (
        <p
          className={`fade-up text-xs leading-relaxed ${
            compact
              ? `absolute right-0 top-full z-20 mt-2 w-80 rounded-xl border bg-white p-3 shadow-lg ${result.ok ? "border-emerald-200 text-emerald-600" : "border-red-200 text-red-500"}`
              : `mt-2 ${result.ok ? "text-emerald-600" : "text-red-500"}`
          }`}
        >
          {result.text}
        </p>
      )}
    </div>
  );
}
