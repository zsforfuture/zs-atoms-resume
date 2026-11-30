"use client";

import { useEffect, useState } from "react";
import type { AgentRole, MachineState } from "@/lib/types";
import { AGENTS } from "@/lib/types";

const STAGES: { state: MachineState; label: string; role: AgentRole }[] = [
  { state: "analyzing", label: "需求", role: "analyst" },
  { state: "designing", label: "设计", role: "pm" },
  { state: "architecting", label: "方案", role: "architect" },
  { state: "coding", label: "编码", role: "engineer" },
  { state: "reviewing", label: "质检", role: "qa" },
  { state: "delivering", label: "交付", role: "supervisor" },
];

const STATE_LABEL: Partial<Record<MachineState, string>> = {
  planning: "制定执行计划",
  analyzing: "需求分析",
  designing: "产品设计",
  architecting: "技术架构",
  coding: "编写代码",
  fixing: "修复问题",
  reviewing: "质量检查",
  rolling_back: "检查点回退",
  delivering: "整理交付",
  awaiting_confirm: "等待确认",
};

/**
 * 构建进程条(L1 常驻,仅 building 时渲染):
 * 当前角色胶囊 + 六阶段圆点 + 运行计时 + 团队动态入口,构建完成即整体隐藏。
 */
export default function BuildProgress({
  machineState,
  prevState,
  currentAgent,
  startedAt,
  activityOpen,
  activityUnread,
  onToggleActivity,
}: {
  machineState: MachineState | null;
  /** awaiting_confirm 时用于定位阶段圆点 */
  prevState: MachineState | null;
  currentAgent: AgentRole | null;
  startedAt: string | null;
  activityOpen: boolean;
  activityUnread: number;
  onToggleActivity: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const agent = currentAgent ? AGENTS[currentAgent] : null;
  const awaiting = machineState === "awaiting_confirm";
  /** 修复/回退与编码同源;等待确认沿用上一执行态,其余直接取当前 */
  const effective = awaiting ? prevState : machineState;
  const stageIdx =
    effective === "fixing"
      ? STAGES.findIndex((s) => s.state === "coding")
      : STAGES.findIndex((s) => s.state === effective);
  const elapsedSec = startedAt ? Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000)) : 0;
  const mm = String(Math.floor(elapsedSec / 60)).padStart(2, "0");
  const ss = String(elapsedSec % 60).padStart(2, "0");

  return (
    <div className="flex flex-none flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-ink-300/40 bg-white px-3 py-2 shadow-sm">
      {/* 当前角色胶囊 */}
      {agent && (
        <span
          className="flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold"
          style={{ background: `${agent.color}1a`, color: agent.color }}
        >
          <span>{agent.emoji}</span>
          {agent.name}
          <span className="hidden font-normal opacity-70 sm:inline">· {STATE_LABEL[machineState ?? "planning"] ?? "工作中"}</span>
        </span>
      )}

      {/* 六阶段圆点 */}
      <div className="flex items-center gap-1.5">
        {STAGES.map((s, i) => {
          const done = stageIdx >= 0 && i < stageIdx;
          const active = i === stageIdx;
          const color = AGENTS[s.role].color;
          return (
            <span
              key={s.state}
              title={`${s.label} · ${AGENTS[s.role].name}`}
              className={`flex h-2.5 w-2.5 items-center justify-center rounded-full transition ${
                done ? "" : active ? "" : "bg-ink-200"
              }`}
              style={done || active ? { background: awaiting && active ? "#f59e0b" : color } : undefined}
            >
              {active && (
                <i
                  className="pulse-dot h-1.5 w-1.5 rounded-full"
                  style={{ background: awaiting ? "#f59e0b" : color }}
                />
              )}
            </span>
          );
        })}
      </div>

      {/* 计时 + 团队动态入口 */}
      <div className="ml-auto flex items-center gap-2">
        <span className="font-mono text-[11px] tabular-nums text-ink-400">
          {mm}:{ss}
        </span>
        <button
          onClick={onToggleActivity}
          className="relative rounded-lg px-2 py-1 text-[11px] text-ink-500 transition hover:bg-ink-100"
        >
          团队动态
          {!activityOpen && activityUnread > 0 && (
            <i className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-red-500" />
          )}
        </button>
      </div>
    </div>
  );
}