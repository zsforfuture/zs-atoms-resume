"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import type { AutoTask, AutoTaskLog } from "@/lib/types";

const FREQ_OPTIONS: { value: number; label: string }[] = [
  { value: 5, label: "每 5 分钟" },
  { value: 30, label: "每 30 分钟" },
  { value: 60, label: "每小时" },
  { value: 360, label: "每 6 小时" },
  { value: 1440, label: "每天" },
  { value: 10080, label: "每周" },
];

const fmtFreq = (min: number) => FREQ_OPTIONS.find((f) => f.value === min)?.label ?? `每 ${min} 分钟`;
const fmtTime = (iso: string) => new Date(iso).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** 自动任务面板:任务管理(提示词+频率+开关)+ 执行日志与结果 */
export default function AutoTaskPanel({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved?: () => void }) {
  const [tasks, setTasks] = useState<AutoTask[]>([]);
  const [logs, setLogs] = useState<AutoTaskLog[]>([]);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ prompt: "", freq: 30 });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  const refresh = useCallback(async (silent = false) => {
    try {
      const res = await fetch("/api/autotasks");
      const data = await res.json();
      if (res.ok) {
        setTasks(data.tasks ?? []);
        setLogs(data.logs ?? []);
      } else if (!silent) {
        setError(data.error || "读取失败");
      }
    } catch {
      if (!silent) setError("读取失败");
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setError("");
    setAdding(false);
    void refresh();
    const timer = setInterval(() => void refresh(true), 10_000);
    return () => clearInterval(timer);
  }, [open, refresh]);

  if (!open) return null;

  async function addTask() {
    const prompt = draft.prompt.trim();
    if (!prompt || busy) return;
    setBusy("add");
    setError("");
    try {
      const res = await fetch("/api/autotasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt, frequency_min: draft.freq }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || "创建失败");
        return;
      }
      setDraft({ prompt: "", freq: 30 });
      setAdding(false);
      await refresh();
      onSaved?.();
    } finally {
      setBusy(null);
    }
  }

  async function toggleTask(task: AutoTask) {
    await fetch(`/api/autotasks/${task.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: !task.enabled }),
    });
    await refresh();
    onSaved?.();
  }

  async function runTask(task: AutoTask) {
    if (busy) return;
    setBusy(`run-${task.id}`);
    setError("");
    try {
      const res = await fetch(`/api/autotasks/${task.id}/run`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) setError(data.error || "执行失败");
    } finally {
      setBusy(null);
    }
    // 任务开始执行:日志区域刷新可见 running 状态
    await refresh();
  }

  async function removeTask(task: AutoTask) {
    if (!confirm(`删除自动任务「${task.prompt.slice(0, 20)}…」及其执行日志?`)) return;
    await fetch(`/api/autotasks/${task.id}`, { method: "DELETE" });
    await refresh();
    onSaved?.();
  }

  const runningCount = logs.filter((l) => l.status === "running").length;
  const runningTaskIds = new Set(logs.filter((log) => log.status === "running").map((log) => log.task_id));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink-900/40 p-4" onClick={onClose}>
      <div
        className="fade-up flex max-h-[85vh] w-full max-w-2xl flex-col rounded-2xl border border-ink-300/40 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-ink-100 px-6 py-4">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-50 text-lg">⏱️</span>
          <div>
            <h2 className="font-bold">自动任务</h2>
            <p className="text-xs text-ink-500">
              按计划用提示词驱动 AI 团队自动构建{runningCount > 0 && <span className="ml-1 text-amber-600">{runningCount} 个执行中</span>}
            </p>
          </div>
          <button
            onClick={onClose}
            aria-label="关闭"
            className="ml-auto rounded-lg px-2 py-1 text-lg text-ink-300 transition hover:bg-ink-100 hover:text-ink-900"
          >
            ×
          </button>
        </div>

        <div className="thin-scroll min-h-0 flex-1 overflow-y-auto px-6 py-4">
          {/* 任务列表 */}
          {tasks.map((task) => (
            <div key={task.id} className="mb-2.5 rounded-xl border border-ink-300/40 bg-white p-3.5 shadow-sm">
              <div className="flex items-start gap-2">
                <p className="min-w-0 flex-1 text-sm font-medium leading-relaxed text-ink-900">{task.prompt}</p>
                <button
                  role="switch"
                  aria-checked={task.enabled === 1}
                  onClick={() => toggleTask(task)}
                  title={task.enabled ? "关闭任务" : "启用任务"}
                  className={`relative h-5 w-9 flex-none rounded-full transition ${task.enabled ? "bg-brand-600" : "bg-ink-300"}`}
                >
                  <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${task.enabled ? "left-[18px]" : "left-0.5"}`} />
                </button>
              </div>
              <div className="mt-1.5 flex items-center gap-2">
                <span className="text-xs text-ink-500">📅 {fmtFreq(task.frequency_min)}</span>
                {task.last_run_at && <span className="text-xs text-ink-300">上次执行 {fmtTime(task.last_run_at)}</span>}
                <span className="ml-auto flex gap-1.5">
                  <button
                    onClick={() => runTask(task)}
                    disabled={busy === `run-${task.id}` || runningTaskIds.has(task.id)}
                    className="rounded-lg border border-brand-500/50 px-2.5 py-1 text-xs font-medium text-brand-600 transition hover:bg-brand-50 disabled:opacity-40"
                  >
                    {busy === `run-${task.id}` ? "启动中…" : runningTaskIds.has(task.id) ? "执行中" : "▶ 立即执行"}
                  </button>
                  <button
                    onClick={() => removeTask(task)}
                    className="rounded-lg px-2 py-1 text-xs text-ink-400 transition hover:bg-red-50 hover:text-red-500"
                  >
                    删除
                  </button>
                </span>
              </div>
            </div>
          ))}

          {/* 添加任务 */}
          {adding ? (
            <div className="mb-3 rounded-xl border border-brand-500/40 bg-brand-50/40 p-3.5">
              <textarea
                autoFocus
                value={draft.prompt}
                onChange={(e) => setDraft((d) => ({ ...d, prompt: e.target.value }))}
                placeholder="自动任务提示词,如:每天早上帮我做一个待办清单应用,紫色主题"
                rows={2}
                className="w-full resize-none rounded-lg border border-ink-300/40 bg-white px-3 py-2 text-sm outline-none focus:border-brand-500"
              />
              <div className="mt-2 flex items-center gap-2">
                <select
                  value={draft.freq}
                  onChange={(e) => setDraft((d) => ({ ...d, freq: Number(e.target.value) }))}
                  className="cursor-pointer rounded-lg border border-ink-300/60 px-2 py-1.5 text-xs text-ink-700 outline-none focus:border-brand-500"
                >
                  {FREQ_OPTIONS.map((f) => (
                    <option key={f.value} value={f.value}>
                      {f.label}
                    </option>
                  ))}
                </select>
                <span className="ml-auto flex gap-2">
                  <button
                    onClick={() => setAdding(false)}
                    className="rounded-lg px-3 py-1.5 text-xs text-ink-500 transition hover:bg-ink-100"
                  >
                    取消
                  </button>
                  <button
                    onClick={addTask}
                    disabled={!draft.prompt.trim() || busy === "add"}
                    className="rounded-lg bg-brand-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-brand-700 disabled:opacity-40"
                  >
                    保存
                  </button>
                </span>
              </div>
            </div>
          ) : (
            tasks.length < 10 && (
              <button
                onClick={() => setAdding(true)}
                className="mb-3 w-full rounded-xl border border-dashed border-ink-300 px-4 py-2.5 text-sm text-ink-500 transition hover:border-brand-500 hover:text-brand-600"
              >
                ＋ 添加自动任务
              </button>
            )
          )}

          {error && <p className="mb-3 text-sm text-red-500">{error}</p>}

          {/* 执行日志 */}
          <div className="mb-1 mt-4 flex items-center gap-2">
            <span className="text-sm font-semibold">执行日志</span>
            {logs.some((l) => l.status === "running") && <span className="pulse-dot h-1.5 w-1.5 rounded-full bg-amber-500" />}
          </div>
          {logs.length === 0 ? (
            <p className="rounded-xl bg-ink-100/50 px-4 py-6 text-center text-xs text-ink-300">还没有执行记录,点击任务下方「立即执行」开始第一次运行</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {logs.map((log) => (
                <li key={log.id} className="rounded-xl border border-ink-300/40 bg-white px-3.5 py-3">
                  <div className="flex items-center gap-2">
                    <span
                      className={`flex-none rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        log.status === "success"
                          ? "bg-emerald-100 text-emerald-700"
                          : log.status === "running"
                            ? "bg-amber-100 text-amber-700"
                            : "bg-red-100 text-red-600"
                      }`}
                    >
                      {log.status === "success" ? "成功" : log.status === "running" ? "执行中" : "失败"}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-xs text-ink-500">{log.prompt}</span>
                    <span className="flex-none text-[11px] text-ink-300">{fmtTime(log.started_at)}</span>
                  </div>
                  <div className="mt-1.5 text-xs leading-relaxed">
                    {log.status === "running" && <span className="text-amber-600">AI 团队正在工作中,稍后自动更新结果…</span>}
                    {log.status === "success" && (
                      <span className="flex items-center gap-2">
                        <span className="text-emerald-700">{log.result}</span>
                        {log.project_id && (
                          <Link href={`/p/${log.project_id}`} onClick={onClose} className="flex-none font-medium text-brand-600 hover:underline">
                            查看项目 →
                          </Link>
                        )}
                      </span>
                    )}
                    {log.status === "error" && <span className="text-red-500">{log.error}</span>}
                    {log.status !== "success" && log.project_id && (
                      <Link href={`/p/${log.project_id}`} onClick={onClose} className="ml-2 font-medium text-brand-600 hover:underline">
                        检查项目与恢复 →
                      </Link>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-[11px] leading-relaxed text-ink-300">
            调度器每 30 秒巡检一次,到期的启用任务将自动执行;执行中的任务走完整 AI 团队流水线,确认门自动通过。
          </p>
        </div>
      </div>
    </div>
  );
}