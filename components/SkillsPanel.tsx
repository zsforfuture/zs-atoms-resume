"use client";

import { useEffect, useState } from "react";
import { AGENTS, type AgentRole, type AgentSkillMap } from "@/lib/types";
import { SKILL_REGISTRY } from "@/lib/skills";

const AGENT_LIST = Object.entries(AGENTS) as [AgentRole, (typeof AGENTS)[AgentRole]][];

/** Skills 设置面板:每个 Agent 拥有专属技能候选,可单独安装/卸载 */
export default function SkillsPanel({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved?: () => void }) {
  const [skills, setSkills] = useState<AgentSkillMap>({});
  const [activeAgent, setActiveAgent] = useState<AgentRole>("analyst");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setError("");
    fetch("/api/settings?key=agent_skills")
      .then((r) => r.json())
      .then((d) => setSkills((d.value as AgentSkillMap) ?? {}))
      .catch(() => setError("读取配置失败"));
  }, [open]);

  if (!open) return null;

  const installed = skills[activeAgent] ?? [];
  const candidates = SKILL_REGISTRY[activeAgent];

  function toggle(skillId: string) {
    setSkills((prev) => {
      const cur = prev[activeAgent] ?? [];
      const next = cur.includes(skillId) ? cur.filter((s) => s !== skillId) : [...cur, skillId];
      return { ...prev, [activeAgent]: next.length ? next : undefined };
    });
  }

  async function save() {
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "agent_skills", value: skills }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "保存失败");
      onSaved?.();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink-900/40 p-4" onClick={onClose}>
      <div
        className="fade-up flex max-h-[80vh] w-full max-w-3xl flex-col rounded-2xl border border-ink-300/40 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-ink-100 px-6 py-4">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-50 text-lg">🧩</span>
          <div>
            <h2 className="font-bold">Skills</h2>
            <p className="text-xs text-ink-500">为每个 Agent 单独安装技能扩展</p>
          </div>
          <button
            onClick={onClose}
            aria-label="关闭"
            className="ml-auto rounded-lg px-2 py-1 text-lg text-ink-300 transition hover:bg-ink-100 hover:text-ink-900"
          >
            ×
          </button>
        </div>

        <div className="thin-scroll flex min-h-0 flex-1">
          {/* Agent 列表 */}
          <nav className="thin-scroll w-56 flex-none overflow-y-auto border-r border-ink-100 bg-ink-100/40 p-3">
            {AGENT_LIST.map(([role, agent]) => (
              <button
                key={role}
                onClick={() => setActiveAgent(role)}
                className={`mb-1 flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left transition ${
                  activeAgent === role ? "bg-white shadow-sm ring-1 ring-brand-500/30" : "hover:bg-white/60"
                }`}
              >
                <span className="text-lg">{agent.emoji}</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{agent.name}</span>
                  <span className="block truncate text-xs text-ink-500">{agent.title}</span>
                </span>
                {(skills[role]?.length ?? 0) > 0 && (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-brand-600 px-1 text-[10px] font-bold text-white">
                    {skills[role]!.length}
                  </span>
                )}
              </button>
            ))}
          </nav>

          {/* Skill 勾选 */}
          <div className="thin-scroll flex-1 overflow-y-auto p-5">
            <div className="mb-4 flex items-center gap-2">
              <span className="text-xl">{AGENTS[activeAgent].emoji}</span>
              <div>
                <p className="text-sm font-semibold">
                  {AGENTS[activeAgent].name} · {AGENTS[activeAgent].title}
                </p>
                <p className="text-xs text-ink-500">{AGENTS[activeAgent].duty}</p>
              </div>
            </div>

            <p className="mb-2 text-xs text-ink-300">该角色可选技能({candidates.length})</p>
            <div className="flex flex-col gap-2">
              {candidates.map((skill) => {
                const on = installed.includes(skill.id);
                return (
                  <button
                    key={skill.id}
                    onClick={() => toggle(skill.id)}
                    aria-pressed={on}
                    className={`flex items-center gap-3 rounded-xl border px-4 py-3 text-left transition ${
                      on ? "border-brand-500 bg-brand-50" : "border-ink-300/40 bg-white hover:border-ink-500"
                    }`}
                  >
                    <span className="text-xl">{skill.icon}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold">{skill.name}</span>
                      <span className="block truncate text-xs text-ink-500">{skill.desc}</span>
                    </span>
                    <span
                      className={`flex h-5 w-5 flex-none items-center justify-center rounded-md border text-xs font-bold transition ${
                        on ? "border-brand-600 bg-brand-600 text-white" : "border-ink-300 text-transparent"
                      }`}
                    >
                      ✓
                    </span>
                  </button>
                );
              })}
              {candidates.length === 0 && <p className="text-xs text-ink-300">该角色暂无可用技能</p>}
              {installed.length > 0 && (
                <p className="mt-1 rounded-lg bg-brand-50 px-3 py-2 text-[11px] leading-relaxed text-brand-700">
                  已安装 {installed.length} 个技能:安装后将在 AI 团队执行对应步骤时自动生效(结果写入产物)。
                </p>
              )}
            </div>

            {error && <p className="mt-3 text-sm text-red-500">{error}</p>}
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-ink-100 px-6 py-4">
          <button
            onClick={onClose}
            className="rounded-xl px-4 py-2 text-sm font-medium text-ink-500 transition hover:bg-ink-100"
          >
            取消
          </button>
          <button
            onClick={save}
            disabled={saving}
            className="rounded-xl bg-brand-600 px-5 py-2 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-40"
          >
            {saving ? "保存中…" : "保存"}
          </button>
        </div>
      </div>
    </div>
  );
}