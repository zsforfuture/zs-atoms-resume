"use client";

import { useState } from "react";
import type { EngineerTask, EngineerTaskBatch, StepPhase } from "@/lib/types";

const STATUS_LABEL: Record<EngineerTask["status"], string> = {
  pending: "待执行",
  running: "执行中",
  done: "已完成",
  error: "待重试",
};

const PHASE_LABEL: Record<StepPhase, string> = {
  waiting: "等待模型响应",
  thinking: "正在梳理实现方式",
  generating: "正在生成代码",
  validating: "正在校验产物",
  retrying: "临时故障,等待补试",
};

function statusClass(status: EngineerTask["status"]): string {
  if (status === "done") return "border-emerald-200 bg-emerald-50/60";
  if (status === "running") return "border-brand-200 bg-brand-50/50";
  if (status === "error") return "border-red-200 bg-red-50/60";
  return "border-ink-100 bg-white";
}

export default function EngineerTaskList({
  batch,
  currentPhase,
}: {
  batch: EngineerTaskBatch | null;
  currentPhase?: StepPhase | null;
}) {
  const [open, setOpen] = useState(batch?.status === "active");
  if (!batch) return null;
  const done = batch.tasks.filter((task) => task.status === "done").length;
  const total = batch.tasks.length;
  const progress = total ? Math.round((done / total) * 100) : 0;

  return (
    <section aria-label="Eva 工程师实现任务" className="flex-none overflow-hidden rounded-xl border border-emerald-200/70 bg-white shadow-sm">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left transition hover:bg-emerald-50/40"
      >
        <span className="text-[9px] text-ink-400">{open ? "▼" : "▶"}</span>
        <span className="text-xs font-semibold text-ink-700">Eva 实现任务</span>
        <span className="font-mono text-[10px] tabular-nums text-emerald-600">{done}/{total}</span>
        {batch.status === "aborted" && <span className="rounded bg-ink-100 px-1.5 py-0.5 text-[10px] text-ink-500">已废弃</span>}
        {batch.status === "done" && <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] text-emerald-700">全部完成</span>}
        <span className="ml-auto font-mono text-[10px] text-ink-400">{progress}%</span>
      </button>
      <div className="h-1 bg-ink-100" aria-hidden="true">
        <div className="h-full bg-emerald-500 transition-all" style={{ width: `${progress}%` }} />
      </div>
      {open && (
        <ol className="thin-scroll max-h-72 space-y-1.5 overflow-y-auto border-t border-ink-100 p-2">
          {batch.tasks.map((task) => (
            <li key={task.id} className={`rounded-lg border px-2.5 py-2 ${statusClass(task.status)}`}>
              <div className="flex items-start gap-2">
                <span className={`mt-1.5 h-2 w-2 flex-none rounded-full ${
                  task.status === "done" ? "bg-emerald-500" : task.status === "running" ? "pulse-dot bg-brand-500" : task.status === "error" ? "bg-red-500" : "bg-ink-300"
                }`} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="text-xs font-medium text-ink-700">{task.title}</span>
                    <span className={`text-[10px] ${task.status === "error" ? "text-red-600" : "text-ink-400"}`}>
                      {STATUS_LABEL[task.status]}
                    </span>
                    {task.status === "running" && currentPhase && (
                      <span className="text-[10px] text-brand-600">{PHASE_LABEL[currentPhase]}</span>
                    )}
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-ink-500">{task.goal}</p>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {task.target_files.length ? task.target_files.map((file) => (
                      <code key={file} className="rounded bg-white/80 px-1.5 py-0.5 font-mono text-[9px] text-ink-500 ring-1 ring-ink-200/60">
                        {file}
                      </code>
                    )) : <span className="text-[10px] text-ink-400">完整工程</span>}
                  </div>
                  {task.depends_on.length > 0 && (
                    <p className="mt-1 text-[9px] text-ink-400">依赖:{task.depends_on.join("、")}</p>
                  )}
                  {task.error && <p className="mt-1 whitespace-pre-wrap break-words text-[10px] leading-relaxed text-red-600">{task.error}</p>}
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
