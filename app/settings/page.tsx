"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

type Kind = "openai" | "anthropic" | "deepseek" | "custom";

interface SafeProvider {
  id: string;
  name: string;
  kind: Kind;
  base_url: string;
  model: string;
  is_active: number;
  has_api_key: boolean;
  key_preview: string;
  last_test_at: string | null;
  last_test_ok: number | null;
  last_test_detail: string | null;
}

const KIND_META: Record<Kind, { label: string; baseUrl: string; model: string; doc: string }> = {
  openai: { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", doc: "GPT 系列 · OpenAI 兼容协议" },
  anthropic: { label: "Anthropic", baseUrl: "https://api.anthropic.com", model: "claude-haiku-4-5", doc: "Claude 系列 · Messages 协议" },
  deepseek: { label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", doc: "DeepSeek 系列 · OpenAI 兼容协议" },
  custom: { label: "自定义", baseUrl: "", model: "", doc: "任意 OpenAI 兼容服务:Moonshot / 通义 / 智谱 / Ollama / vLLM / OneAPI 网关等" },
};

interface FormState {
  id: string | null;
  kind: Kind;
  name: string;
  base_url: string;
  api_key: string;
  model: string;
}

const EMPTY_FORM: FormState = { id: null, kind: "deepseek", name: "", base_url: KIND_META.deepseek.baseUrl, api_key: "", model: KIND_META.deepseek.model };

export default function SettingsPage() {
  const [providers, setProviders] = useState<SafeProvider[]>([]);
  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testMsg, setTestMsg] = useState<Record<string, string>>({});

  const reload = useCallback(async () => {
    const res = await fetch("/api/llm/providers");
    const data = await res.json();
    setProviders(data.providers ?? []);
  }, []);

  useEffect(() => {
    reload().catch(() => {});
  }, [reload]);

  function selectKind(kind: Kind) {
    if (!form) return;
    const meta = KIND_META[kind];
    setForm({ ...form, kind, base_url: meta.baseUrl || form.base_url, model: meta.model || form.model });
  }

  async function save() {
    if (!form) return;
    setSaving(true);
    setError("");
    try {
      const isEdit = Boolean(form.id);
      const res = await fetch(isEdit ? `/api/llm/providers/${form.id}` : "/api/llm/providers", {
        method: isEdit ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: form.kind,
          name: form.name,
          base_url: form.base_url,
          api_key: form.api_key,
          model: form.model,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "保存失败");
      setForm(null);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function activate(id: string) {
    await fetch(`/api/llm/providers/${id}/activate`, { method: "POST" });
    await reload();
  }

  async function remove(id: string, name: string) {
    if (!window.confirm(`确定删除配置「${name}」?该操作不可恢复。`)) return;
    await fetch(`/api/llm/providers/${id}`, { method: "DELETE" });
    await reload();
  }

  async function test(id: string) {
    setTestingId(id);
    setTestMsg((m) => ({ ...m, [id]: "" }));
    try {
      const res = await fetch(`/api/llm/providers/${id}/test`, { method: "POST" });
      const data = await res.json();
      setTestMsg((m) => ({ ...m, [id]: `${data.ok ? "✅" : "❌"} ${data.detail}${data.latencyMs ? ` · ${data.latencyMs}ms` : ""}` }));
      await reload();
    } catch {
      setTestMsg((m) => ({ ...m, [id]: "❌ 测试请求失败" }));
    } finally {
      setTestingId(null);
    }
  }

  return (
    <main className="min-h-screen bg-ink-100/40">
      <nav className="mx-auto flex max-w-4xl items-center gap-3 px-6 py-5">
        <Link href="/" className="text-sm text-ink-500 hover:text-brand-600">← 返回首页</Link>
        <h1 className="text-lg font-bold">模型设置</h1>
        <span className="ml-auto text-xs text-ink-500">🔒 API Key 仅存储在服务器,绝不下发浏览器</span>
      </nav>

      <div className="mx-auto max-w-4xl space-y-4 px-6 pb-24">
        <div className="flex items-center justify-between">
          <p className="text-sm text-ink-500">
            共 {providers.length} 个配置 · 当前启用:{providers.find((p) => p.is_active)?.name ?? "无(使用内置生成引擎)"}
          </p>
          <button
            onClick={() => setForm({ ...EMPTY_FORM })}
            className="rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700"
          >
            + 添加模型
          </button>
        </div>

        {/* 新建 / 编辑表单 */}
        {form && (
          <div className="fade-up rounded-2xl border border-brand-500/30 bg-white p-5 shadow-lg shadow-brand-500/5">
            <h2 className="mb-4 text-sm font-semibold">{form.id ? "编辑配置" : "添加模型配置"}</h2>
            <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {(Object.keys(KIND_META) as Kind[]).map((k) => (
                <button
                  key={k}
                  onClick={() => selectKind(k)}
                  className={`rounded-xl border px-3 py-2.5 text-left text-sm transition ${
                    form.kind === k ? "border-brand-500 bg-brand-50 text-brand-700" : "border-ink-300/50 text-ink-500 hover:border-brand-500/50"
                  }`}
                >
                  <div className="font-semibold">{KIND_META[k].label}</div>
                </button>
              ))}
            </div>
            <p className="mb-4 text-xs text-ink-500">{KIND_META[form.kind].doc}</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-xs text-ink-500">
                显示名称(可选)
                <input
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder={`${KIND_META[form.kind].label} · ${form.model || "model"}`}
                  className="mt-1 w-full rounded-xl border border-ink-300/50 px-3 py-2.5 text-sm outline-none focus:border-brand-500"
                />
              </label>
              <label className="text-xs text-ink-500">
                模型 Model *
                <input
                  value={form.model}
                  onChange={(e) => setForm({ ...form, model: e.target.value })}
                  placeholder="如 deepseek-chat / gpt-4o-mini / claude-haiku-4-5"
                  className="mt-1 w-full rounded-xl border border-ink-300/50 px-3 py-2.5 font-mono text-sm outline-none focus:border-brand-500"
                />
              </label>
              <label className="text-xs text-ink-500 sm:col-span-2">
                Base URL *
                <input
                  value={form.base_url}
                  onChange={(e) => setForm({ ...form, base_url: e.target.value })}
                  placeholder="https://api.example.com/v1"
                  className="mt-1 w-full rounded-xl border border-ink-300/50 px-3 py-2.5 font-mono text-sm outline-none focus:border-brand-500"
                />
              </label>
              <label className="text-xs text-ink-500 sm:col-span-2">
                API Key *{form.id && <span className="text-ink-300">(留空表示不修改)</span>}
                <input
                  type="password"
                  value={form.api_key}
                  onChange={(e) => setForm({ ...form, api_key: e.target.value })}
                  placeholder={form.id ? "留空保持不变" : "sk-..."}
                  autoComplete="off"
                  className="mt-1 w-full rounded-xl border border-ink-300/50 px-3 py-2.5 font-mono text-sm outline-none focus:border-brand-500"
                />
              </label>
            </div>
            {error && <p className="mt-3 text-sm text-red-500">{error}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setForm(null)} className="rounded-xl border border-ink-300/50 px-4 py-2 text-sm text-ink-500 hover:border-ink-500">
                取消
              </button>
              <button
                onClick={save}
                disabled={saving || !form.base_url || !form.model || (!form.id && !form.api_key)}
                className="rounded-xl bg-brand-600 px-5 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-40"
              >
                {saving ? "保存中…" : "保存配置"}
              </button>
            </div>
          </div>
        )}

        {/* 配置列表 */}
        {providers.map((p) => (
          <div key={p.id} className={`rounded-2xl border bg-white p-5 shadow-sm ${p.is_active ? "border-emerald-300" : "border-ink-300/40"}`}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{p.name}</span>
              <span className="rounded-full bg-ink-100 px-2 py-0.5 text-xs text-ink-500">{KIND_META[p.kind]?.label ?? p.kind}</span>
              {Boolean(p.is_active) && <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs text-emerald-600">● 当前启用</span>}
              <div className="ml-auto flex gap-2 text-xs">
                {!p.is_active && (
                  <button onClick={() => activate(p.id)} className="rounded-lg border border-ink-300/50 px-2.5 py-1.5 text-ink-500 hover:border-emerald-500 hover:text-emerald-600">
                    设为启用
                  </button>
                )}
                <button
                  onClick={() => test(p.id)}
                  disabled={testingId === p.id}
                  className="rounded-lg border border-ink-300/50 px-2.5 py-1.5 text-ink-500 hover:border-brand-500 hover:text-brand-600 disabled:opacity-50"
                >
                  {testingId === p.id ? "测试中…" : "测试连通性"}
                </button>
                <button
                  onClick={() => setForm({ id: p.id, kind: p.kind, name: p.name, base_url: p.base_url, api_key: "", model: p.model })}
                  className="rounded-lg border border-ink-300/50 px-2.5 py-1.5 text-ink-500 hover:border-brand-500 hover:text-brand-600"
                >
                  编辑
                </button>
                <button onClick={() => remove(p.id, p.name)} className="rounded-lg border border-ink-300/50 px-2.5 py-1.5 text-ink-500 hover:border-red-400 hover:text-red-500">
                  删除
                </button>
              </div>
            </div>
            <div className="mt-3 grid gap-1 font-mono text-xs text-ink-500">
              <span>model: {p.model}</span>
              <span className="break-all">base: {p.base_url}</span>
              <span>key: {p.key_preview}</span>
            </div>
            {(testMsg[p.id] || p.last_test_detail) && (
              <p className={`mt-3 text-xs ${(testMsg[p.id] || p.last_test_detail || "").startsWith("✅") || (!testMsg[p.id] && p.last_test_ok) ? "text-emerald-600" : "text-red-500"}`}>
                {testMsg[p.id] || `上次测试:${p.last_test_ok ? "✅" : "❌"} ${p.last_test_detail}`}
              </p>
            )}
          </div>
        ))}

        {providers.length === 0 && !form && (
          <div className="rounded-2xl border border-dashed border-ink-300/60 bg-white/60 p-12 text-center text-sm text-ink-500">
            <p className="mb-2 text-2xl">🧠</p>
            还没有模型配置。点击「添加模型」接入 OpenAI / Anthropic / DeepSeek 或任意 OpenAI 兼容服务。
            <br />
            <span className="text-xs text-ink-300">未配置时,系统使用内置生成引擎,所有功能仍可完整体验。</span>
          </div>
        )}
      </div>
    </main>
  );
}
