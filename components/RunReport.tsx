"use client";

import { useEffect, useMemo, useState } from "react";
import type {
  Checkpoint,
  LlmCallRecord,
  Run,
  RunBudgetPatch,
  RunBudgetPolicy,
  RunStepRecord,
} from "@/lib/types";
import { AGENTS, parseRunBudgetPolicy } from "@/lib/types";

const TERMINATION_LABEL: Record<string, string> = {
  budget_steps: "步骤预算",
  budget_tokens: "Token 预算",
  budget_llm_calls: "LLM 调用预算",
  budget_tool_calls: "工具调用预算",
  tool_loop: "工具循环",
  no_progress: "无实质进展",
  run_timeout: "执行时间",
  user_cancelled: "手动停止",
  execution_error: "执行错误",
};

const PATCH_DEFAULT: Partial<Record<keyof RunBudgetPolicy, number>> = {
  maxSteps: 5,
  maxLlmCalls: 5,
  maxTokens: 30_000,
  maxToolCalls: 50,
  maxRuntimeMs: 60 * 60_000,
};

const PATCH_LABEL: Record<keyof RunBudgetPolicy, string> = {
  maxSteps: "步骤",
  maxLlmCalls: "LLM 调用",
  maxTokens: "Token",
  maxToolCalls: "工具调用",
  maxRuntimeMs: "执行毫秒",
};

function patchKey(run: Run): keyof RunBudgetPolicy | null {
  switch (run.termination_code) {
    case "budget_steps": return "maxSteps";
    case "budget_tokens": return "maxTokens";
    case "budget_llm_calls": return "maxLlmCalls";
    case "budget_tool_calls": return "maxToolCalls";
    case "run_timeout": return "maxRuntimeMs";
    default: return null;
  }
}

function usedForKey(run: Run, key: keyof RunBudgetPolicy): number | null {
  if (key === "maxSteps") return run.step_count;
  if (key === "maxLlmCalls") return run.llm_call_count;
  if (key === "maxTokens") return run.total_tokens;
  if (key === "maxToolCalls") return run.tool_call_count;
  return parseRunBudgetPolicy(run).maxRuntimeMs - run.remaining_runtime_ms;
}

function formatMs(value: number): string {
  if (value < 1000) return `${value}ms`;
  return `${(value / 1000).toFixed(value >= 10_000 ? 0 : 1)}s`;
}

function tokenPrefix(run: Run): string {
  return run.usage_source === "estimated" || run.usage_source === "mixed" ? "≈" : "";
}

function parseStepContext(value: string | null): { truncated?: boolean; omittedFiles?: string[] } | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" ? parsed as { truncated?: boolean; omittedFiles?: string[] } : null;
  } catch {
    return null;
  }
}

export default function RunReport({
  projectId,
  run,
  runs,
  steps,
  llmCalls,
  checkpoint,
  onSelectRun,
  onChanged,
}: {
  projectId: string;
  run: Run | null;
  runs: Run[];
  steps: RunStepRecord[];
  llmCalls: LlmCallRecord[];
  checkpoint: Checkpoint | null;
  onSelectRun: (runId: string) => void;
  onChanged: () => void | Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [addition, setAddition] = useState(0);
  const key = run ? patchKey(run) : null;

  useEffect(() => {
    setAddition(key ? PATCH_DEFAULT[key] ?? 1 : 0);
    setError("");
  }, [key, run?.id]);

  const suggestions = useMemo(() => {
    if (!run) return [];
    const result: string[] = [];
    if (run.fix_count > 0) result.push(`QA 已返工 ${run.fix_count} 次:优先补充具体人工反馈,检查重复失败类别。`);
    if (steps.some((step) => parseStepContext(step.context_json)?.truncated)) {
      result.push("存在上下文截断:优先检查被省略文件是否确实相关,而不是直接扩大所有上下文。");
    }
    if (llmCalls.some((call) => call.status === "error" || call.status === "interrupted")) {
      result.push("存在供应商错误或结果未知:检查模型能力与网关兼容性,保留当前 usage 来源标记。");
    }
    if (run.termination_code?.startsWith("budget_") || run.termination_code === "run_timeout") {
      result.push("预算已触界:确认最近检查点后,仅追加所需维度额度。");
    }
    const policy = parseRunBudgetPolicy(run);
    if ((run.total_tokens ?? 0) > policy.maxTokens * 0.8) {
      result.push("Token 已接近上限:建议减少无关完整文件注入,保留 Artifact 引用回查。");
    }
    return result;
  }, [run, steps, llmCalls]);

  if (!run) return <p className="py-4 text-center text-xs text-ink-300">暂无运行报告</p>;
  const policy = parseRunBudgetPolicy(run);
  const retries = steps.filter((step) => step.attempt > 1).length;
  const fallbackCount = llmCalls.filter((call) => call.status === "error").length;
  const qaLabel = run.state === "done" || run.gate === "delivery"
    ? "通过"
    : run.state === "fixing"
      ? "驳回待修复"
      : "执行中/未定论";

  async function resume() {
    if (!run || busy) return;
    setBusy(true);
    setError("");
    try {
      const budgetPatch: RunBudgetPatch = key ? { [key]: addition } : {};
      const res = await fetch(`/api/projects/${projectId}/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "resume", runId: run.id, budgetPatch }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "恢复失败");
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "恢复失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 text-xs text-ink-600">
      <div className="flex items-center gap-2">
        <select
          value={run.id}
          onChange={(event) => onSelectRun(event.target.value)}
          className="min-w-0 flex-1 rounded-lg border border-ink-200 bg-white px-2 py-1 text-[11px] outline-none focus:border-brand-500"
          aria-label="选择运行轮次"
        >
          {runs.map((item) => (
            <option key={item.id} value={item.id}>
              第 {item.run_no} 轮 · {item.status} · {new Date(item.created_at).toLocaleString("zh-CN")}
            </option>
          ))}
        </select>
        <button onClick={() => void onChanged()} className="rounded-lg px-2 py-1 text-[11px] text-ink-500 hover:bg-ink-100">
          刷新
        </button>
      </div>

      <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
        {[
          ["步骤", `${run.step_count ?? "未知"}/${policy.maxSteps}`],
          ["Token", `${tokenPrefix(run)}${run.total_tokens ?? "未知"}/${policy.maxTokens}`],
          ["LLM", `${run.llm_call_count ?? "未知"}/${policy.maxLlmCalls}`],
          ["工具", `${run.tool_call_count ?? "未知"}/${policy.maxToolCalls}`],
          ["返工/回滚", `${run.fix_count}/${run.rollback_count}`],
          ["恢复", `${run.resume_count} 次`],
        ].map(([label, value]) => (
          <div key={label} className="rounded-lg bg-ink-50 px-2 py-1.5">
            <div className="text-[9px] text-ink-400">{label}</div>
            <div className="mt-0.5 font-mono text-[11px] tabular-nums text-ink-700">{value}</div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-ink-400">
        <span>usage:{run.usage_source}</span>
        <span>重试:{retries}</span>
        <span>供应商错误/降级:{fallbackCount}</span>
        <span>QA:{qaLabel}</span>
        <span>检查点:{checkpoint ? `${checkpoint.state} · #${checkpoint.seq}` : "无"}</span>
      </div>

      {run.termination_code && (
        <div className="rounded-xl border border-red-100 bg-red-50/70 px-3 py-2 text-red-600">
          <div className="font-semibold">{TERMINATION_LABEL[run.termination_code] ?? run.termination_code}</div>
          <p className="mt-0.5 leading-relaxed">{run.termination_detail}</p>
          {key && (
            <p className="mt-1 font-mono text-[10px]">
              已用量 {usedForKey(run, key) ?? "未知"} / 原上限 {policy[key]}
            </p>
          )}
        </div>
      )}

      {(run.status === "error" || run.status === "cancelled") && (
        <div className="rounded-xl border border-brand-100 bg-brand-50/50 p-2.5">
          {key && (
            <label className="mb-2 flex items-center gap-2 text-[11px] text-ink-600">
              追加{PATCH_LABEL[key]}
              <input
                type="number"
                min={1}
                value={addition}
                onChange={(event) => setAddition(Number(event.target.value))}
                className="w-28 rounded-lg border border-ink-200 bg-white px-2 py-1 font-mono outline-none focus:border-brand-500"
              />
            </label>
          )}
          <button
            onClick={() => void resume()}
            disabled={busy || (key !== null && addition <= 0)}
            className="rounded-lg bg-brand-600 px-3 py-1.5 font-semibold text-white hover:bg-brand-700 disabled:opacity-40"
          >
            {busy ? "恢复中…" : "从检查点继续"}
          </button>
          <span className="ml-2 text-[10px] text-ink-400">累计用量不会清零</span>
        </div>
      )}
      {error && <p className="text-red-500">{error}</p>}

      <section>
        <h4 className="mb-1.5 font-semibold text-ink-700">步骤账本</h4>
        <div className="space-y-1.5">
          {steps.map((step) => {
            const context = parseStepContext(step.context_json);
            return (
              <div key={step.step_key} className="rounded-lg border border-ink-100 px-2.5 py-2">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span>{AGENTS[step.role]?.emoji} {AGENTS[step.role]?.title}</span>
                  <span className="text-ink-400">{step.state} · attempt {step.attempt}</span>
                  <span className={step.status === "done" ? "text-emerald-600" : "text-red-500"}>{step.status}</span>
                  <span className="ml-auto font-mono text-[10px] text-ink-400">{formatMs(step.latency_ms)}</span>
                </div>
                <div className="mt-1 font-mono text-[10px] text-ink-400">
                  Token {step.total_tokens} · LLM {step.llm_call_count} · 工具 {step.tool_call_count} · {step.usage_source}
                  {context?.truncated && <span className="ml-1 text-amber-600">上下文已截断</span>}
                </div>
                {step.error && <p className="mt-1 whitespace-pre-wrap break-words text-red-500">{step.error}</p>}
                {step.status !== "done" && step.thinking && (
                  <details className="mt-1.5 rounded bg-slate-50 px-2 py-1">
                    <summary className="cursor-pointer text-[10px] text-slate-400">失败尝试思考{step.thinking_truncated ? "(已截断)" : ""}</summary>
                    <pre className="thin-scroll mt-1 max-h-24 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[10px] font-normal leading-relaxed text-slate-400">{step.thinking}</pre>
                  </details>
                )}
              </div>
            );
          })}
          {!steps.length && <p className="text-ink-300">暂无步骤记录</p>}
        </div>
      </section>

      <section>
        <h4 className="mb-1.5 font-semibold text-ink-700">LLM 调用</h4>
        <div className="space-y-1">
          {llmCalls.map((call) => (
            <div key={call.id} className="grid grid-cols-2 gap-x-2 gap-y-0.5 rounded-lg bg-ink-50 px-2.5 py-1.5 font-mono text-[10px] sm:grid-cols-4">
              <span className="truncate" title={call.model}>{call.provider}/{call.model}</span>
              <span>{call.status} · {call.usage_source}</span>
              <span>TTFT {call.ttft_ms == null ? "—" : formatMs(call.ttft_ms)} · 总 {formatMs(call.latency_ms)}</span>
              <span>Token {call.total_tokens}{call.error_code ? ` · ${call.error_code}` : ""}</span>
            </div>
          ))}
          {!llmCalls.length && <p className="text-ink-300">无 LLM 调用;确定性路径不会伪造 Token</p>}
        </div>
      </section>

      {suggestions.length > 0 && (
        <section className="rounded-xl bg-amber-50/70 px-3 py-2">
          <h4 className="font-semibold text-amber-800">受控改进建议(仅供人审)</h4>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 leading-relaxed text-amber-700">
            {suggestions.map((suggestion) => <li key={suggestion}>{suggestion}</li>)}
          </ul>
        </section>
      )}
    </div>
  );
}
