"use client";

import { useEffect, useState } from "react";
import type { AgentRole, EngineerTask, LiveStep, MachineState, Run, StepPhase } from "@/lib/types";
import { AGENTS, parseRunBudgetPolicy } from "@/lib/types";

const STAGES: { state: MachineState; label: string; role: AgentRole }[] = [
  { state: "analyzing", label: "需求", role: "analyst" },
  { state: "designing", label: "设计", role: "pm" },
  { state: "architecting", label: "方案", role: "architect" },
  { state: "coding", label: "编码", role: "engineer" },
  { state: "reviewing", label: "质检", role: "qa" },
  { state: "delivering", label: "交付", role: "supervisor" },
];

const PHASE_LABEL: Record<StepPhase, string> = {
  waiting: "等待模型首个响应",
  thinking: "模型思考中",
  generating: "正在生成正式产物",
  validating: "正在校验产物",
  retrying: "临时故障,退避后重试",
};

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
  done: "已完成",
  error: "已终止",
  cancelled: "已停止",
};

function compact(value: number | null): string {
  if (value == null) return "未知";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`;
  if (value >= 1000) return `${(value / 1000).toFixed(value >= 10_000 ? 0 : 1)}k`;
  return String(value);
}

function duration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const mm = String(Math.floor(seconds / 60)).padStart(2, "0");
  const ss = String(seconds % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

export default function BuildProgress({
  machineState,
  prevState,
  currentAgent,
  startedAt,
  run,
  liveStep,
  engineerTasks = [],
  stepStartedAt,
  activityOpen,
  activityUnread,
  onToggleActivity,
  onStop,
}: {
  machineState: MachineState | null;
  prevState: MachineState | null;
  currentAgent: AgentRole | null;
  startedAt: string | null;
  run: Run | null;
  liveStep: LiveStep | null;
  engineerTasks?: EngineerTask[];
  stepStartedAt: number | null;
  activityOpen: boolean;
  activityUnread: number;
  onToggleActivity: () => void;
  onStop?: () => Promise<void>;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [stopping, setStopping] = useState(false);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const agent = currentAgent ? AGENTS[currentAgent] : null;
  const awaiting = machineState === "awaiting_confirm";
  const effective = awaiting ? prevState : machineState;
  const stageIdx = effective === "fixing"
    ? STAGES.findIndex((stage) => stage.state === "coding")
    : STAGES.findIndex((stage) => stage.state === effective);
  const policy = run ? parseRunBudgetPolicy(run) : null;
  const remaining = run?.deadline_at
    ? Math.max(0, Date.parse(run.deadline_at) - now)
    : run?.remaining_runtime_ms ?? 0;
  const elapsed = run && policy
    ? Math.max(0, policy.maxRuntimeMs - remaining)
    : startedAt
      ? Math.max(0, now - Date.parse(startedAt))
      : 0;
  const estimated = run?.usage_source === "estimated" || run?.usage_source === "mixed";
  const currentStepStartedAt = liveStep?.startedAt ?? stepStartedAt;
  const stepElapsed = currentStepStartedAt ? Math.max(0, now - currentStepStartedAt) : 0;
  const quietMs = liveStep ? Math.max(0, now - liveStep.lastActivityAt) : 0;
  const phaseLabel = liveStep ? PHASE_LABEL[liveStep.phase] : agent ? "正在准备上下文" : null;
  const engineerDone = engineerTasks.filter((task) => task.status === "done").length;
  const engineerCurrent = engineerTasks.find((task) => task.status === "running" || task.status === "error")
    ?? engineerTasks.find((task) => task.status === "pending");

  async function stop() {
    if (!onStop || stopping) return;
    setStopping(true);
    try {
      await onStop();
    } finally {
      setStopping(false);
    }
  }

  return (
    <div className="flex flex-none flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-ink-300/40 bg-white px-3 py-2 shadow-sm">
      {run && <span className="font-mono text-[10px] font-semibold text-ink-400">RUN {String(run.run_no).padStart(2, "0")}</span>}
      {agent && (
        <span
          className="flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold"
          style={{ background: `${agent.color}1a`, color: agent.color }}
        >
          <span>{agent.emoji}</span>
          {agent.name}
          <span className="hidden font-normal opacity-70 sm:inline">
            {phaseLabel ?? `正在执行:${STATE_LABEL[machineState ?? "planning"] ?? "任务"}`}
            {currentAgent === "engineer" && engineerTasks.length > 0 ? ` · 任务 ${engineerDone}/${engineerTasks.length}` : ""}
          </span>
        </span>
      )}
      {!agent && machineState && <span className="text-[11px] text-ink-500">{STATE_LABEL[machineState] ?? machineState}</span>}

      <div className="flex items-center gap-1.5">
        {STAGES.map((stage, index) => {
          const done = stageIdx >= 0 && index < stageIdx;
          const active = index === stageIdx;
          const color = AGENTS[stage.role].color;
          return (
            <span
              key={stage.state}
              title={`${stage.label} · ${AGENTS[stage.role].name}`}
              className={`flex h-2.5 w-2.5 items-center justify-center rounded-full transition ${done || active ? "" : "bg-ink-200"}`}
              style={done || active ? { background: awaiting && active ? "#f59e0b" : color } : undefined}
            >
              {active && <i className="pulse-dot h-1.5 w-1.5 rounded-full" style={{ background: awaiting ? "#f59e0b" : color }} />}
            </span>
          );
        })}
      </div>

      <div className="ml-auto flex items-center gap-1">
        <span className="font-mono text-[11px] tabular-nums text-ink-400">
          {duration(elapsed)}{policy ? `/${duration(policy.maxRuntimeMs)}` : ""}
        </span>
        <button onClick={onToggleActivity} className="relative rounded-lg px-2 py-1 text-[11px] text-ink-500 transition hover:bg-ink-100">
          团队动态
          {!activityOpen && activityUnread > 0 && <i className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-red-500" />}
        </button>
        {run?.status === "active" && onStop && (
          <button onClick={() => void stop()} disabled={stopping} className="rounded-lg px-2 py-1 text-[11px] text-red-500 transition hover:bg-red-50 disabled:opacity-40">
            {stopping ? "停止中" : "停止"}
          </button>
        )}
      </div>

      {run?.status === "active" && (phaseLabel || awaiting) && (
        <div aria-live="polite" className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 border-t border-ink-100 pt-1.5 text-[10px] text-ink-500">
          <span className={liveStep?.phase === "retrying" ? "font-semibold text-amber-600" : "font-medium text-brand-600"}>
            {awaiting ? "等待你的通过或驳回;运行计时已暂停" : phaseLabel}
          </span>
          {!awaiting && currentStepStartedAt && <span className="font-mono tabular-nums">本步 {duration(stepElapsed)}</span>}
          {!awaiting && currentAgent === "engineer" && engineerCurrent && (
            <span className="max-w-full truncate text-emerald-600" title={engineerCurrent.title}>
              当前:{engineerCurrent.title}({engineerDone}/{engineerTasks.length})
            </span>
          )}
          {!awaiting && liveStep && (
            <span className={quietMs >= 15_000 ? "text-amber-600" : "text-ink-400"}>
              {quietMs < 2000 ? "刚刚收到模型活动" : `最近活动 ${Math.floor(quietMs / 1000)} 秒前`}
              {quietMs >= 15_000 && liveStep.phase !== "validating" ? ";响应较慢,超时后会自动补试或明确上报" : ""}
            </span>
          )}
        </div>
      )}

      {run && policy && (
        <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-0.5 border-t border-ink-100 pt-1.5 font-mono text-[10px] tabular-nums text-ink-400">
          <span>步骤 {run.step_count ?? "未知"}/{policy.maxSteps}</span>
          <span title="Token、步骤与 LLM 次数为动态执行额度,触界后自动扩展">Token {estimated ? "≈" : ""}{compact(run.total_tokens)}/{compact(policy.maxTokens)}(动态)</span>
          <span>LLM {run.llm_call_count ?? "未知"}/{policy.maxLlmCalls}</span>
          <span>工具 {run.tool_call_count ?? "未知"}/{policy.maxToolCalls}</span>
          <span className="ml-auto">usage {run.usage_source}</span>
        </div>
      )}
    </div>
  );
}
