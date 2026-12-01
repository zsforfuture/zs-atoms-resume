import { publish } from "../../events";
import {
  addMessage,
  finishLlmCall,
  getActiveRun,
  getProject,
  getReservedTokens,
  getRun,
  getRunStep,
  incrementToolCall,
  latestMessageRowid,
  listAppFiles,
  listArtifacts,
  setProjectStatus,
  startLlmCall,
  startRunStep,
  updateRun,
  updateRunStep,
} from "../../repo";
import {
  chatStream,
  estimateMessagesTokens,
  estimateUsage,
  getActiveLlm,
  LlmEmptyResponseError,
  LlmExternalAbortError,
  LlmTransientError,
} from "../../llm/client";
import { buildHandoffPacket, compactMessagesForContext } from "../context";
import type { ChatMessage, ChatStreamResult } from "../../llm/client";
import type {
  AgentRole,
  LlmCallRecord,
  Run,
  RunStepRecord,
  RunTerminationCode,
  TokenUsage,
} from "@/lib/types";
import { parseRunBudgetPolicy } from "@/lib/types";

/** 不可重试、不可降级、不可回滚的运行终止错误 */
export class RunTerminationError extends Error {
  constructor(
    public readonly runId: string,
    public readonly code: RunTerminationCode,
    message: string
  ) {
    super(message);
    this.name = "RunTerminationError";
  }
}

interface RunHandle {
  controller: AbortController;
  timer: ReturnType<typeof setTimeout> | null;
  stepKey: string | null;
  metricsAt: number;
}

const handles = new Map<string, RunHandle>();
const MAX_TRANSIENT_RETRIES = 1;
const RETRY_BASE_MS = Math.max(1, Number(process.env.ATOMS_LLM_RETRY_BASE_MS ?? 600));

function handleFor(runId: string): RunHandle {
  let handle = handles.get(runId);
  if (!handle || handle.controller.signal.aborted) {
    if (handle?.timer) clearTimeout(handle.timer);
    handle = { controller: new AbortController(), timer: null, stepKey: null, metricsAt: 0 };
    handles.set(runId, handle);
  }
  return handle;
}

export function currentStepKey(runId: string): string {
  const handle = handles.get(runId);
  if (handle?.stepKey) return handle.stepKey;
  const run = getRun(runId);
  if (!run) throw new Error("运行不存在");
  return `${run.id}:${run.state}:${run.attempt}`;
}

export function publishRunMetrics(runId: string, force = false): Run | undefined {
  const run = getRun(runId);
  if (!run) return undefined;
  const handle = handleFor(runId);
  const now = Date.now();
  if (force || now - handle.metricsAt >= 500) {
    handle.metricsAt = now;
    publish(run.project_id, { kind: "run_metrics", run });
  }
  return run;
}

function terminationFromRun(run: Run): RunTerminationError {
  return new RunTerminationError(
    run.id,
    run.termination_code ?? "execution_error",
    run.termination_detail ?? "任务已终止"
  );
}

export function assertRunActive(runId: string): Run {
  const run = getRun(runId);
  if (!run || run.status !== "active") {
    if (run) throw terminationFromRun(run);
    throw new RunTerminationError(runId, "execution_error", "运行不存在或已结束");
  }
  if (run.deadline_at && Date.parse(run.deadline_at) <= Date.now()) {
    const policy = parseRunBudgetPolicy(run);
    terminateRun(runId, "run_timeout", `执行时间已达上限 ${Math.ceil(policy.maxRuntimeMs / 1000)} 秒`);
    throw terminationFromRun(getRun(runId)!);
  }
  return run;
}

function armDeadline(runId: string): void {
  const handle = handleFor(runId);
  if (handle.timer) clearTimeout(handle.timer);
  handle.timer = null;
  const run = getRun(runId);
  if (!run || run.status !== "active" || !run.deadline_at) return;
  const delay = Date.parse(run.deadline_at) - Date.now();
  if (delay <= 0) {
    queueMicrotask(() => {
      const fresh = getRun(runId);
      if (fresh?.status === "active") {
        const policy = parseRunBudgetPolicy(fresh);
        terminateRun(runId, "run_timeout", `执行时间已达上限 ${Math.ceil(policy.maxRuntimeMs / 1000)} 秒`);
      }
    });
    return;
  }
  handle.timer = setTimeout(() => {
    const fresh = getRun(runId);
    if (fresh?.status !== "active" || !fresh.deadline_at) return;
    const policy = parseRunBudgetPolicy(fresh);
    terminateRun(runId, "run_timeout", `执行时间已达上限 ${Math.ceil(policy.maxRuntimeMs / 1000)} 秒`);
  }, delay);
}

export function registerRun(runId: string): void {
  handleFor(runId);
  armDeadline(runId);
}

export function releaseRun(runId: string): void {
  const handle = handles.get(runId);
  if (handle?.timer) clearTimeout(handle.timer);
  handles.delete(runId);
}

export function pauseRunClock(runId: string): Run | undefined {
  const run = getRun(runId);
  if (!run) return undefined;
  const remaining = run.deadline_at
    ? Math.max(0, Date.parse(run.deadline_at) - Date.now())
    : run.remaining_runtime_ms;
  const handle = handleFor(runId);
  if (handle.timer) clearTimeout(handle.timer);
  handle.timer = null;
  return updateRun(runId, { remaining_runtime_ms: remaining, deadline_at: null });
}

export function resumeRunClock(runId: string): Run | undefined {
  const run = getRun(runId);
  if (!run) return undefined;
  const remaining = Math.max(0, run.remaining_runtime_ms);
  const updated = updateRun(runId, {
    remaining_runtime_ms: remaining,
    deadline_at: new Date(Date.now() + remaining).toISOString(),
  });
  registerRun(runId);
  return updated;
}

export function terminateRun(
  runId: string,
  code: RunTerminationCode,
  detail: string,
  opts: { report?: boolean } = {}
): Run | undefined {
  const run = getRun(runId);
  if (!run || run.status !== "active") return run;
  const remaining = run.deadline_at
    ? Math.max(0, Date.parse(run.deadline_at) - Date.now())
    : run.remaining_runtime_ms;
  const status = code === "user_cancelled" ? "cancelled" : "error";
  const state = code === "user_cancelled" ? "cancelled" : "error";
  const ts = new Date().toISOString();
  const stepKey = handles.get(runId)?.stepKey;
  if (stepKey && getRunStep(stepKey)?.status === "running") {
    const step = getRunStep(stepKey)!;
    updateRunStep(stepKey, {
      status: "aborted",
      error: detail,
      ended_at: ts,
      latency_ms: Math.max(0, Date.now() - Date.parse(step.started_at)),
    });
  }
  const updated = updateRun(runId, {
    status,
    state,
    gate: null,
    gate_at: null,
    deadline_at: null,
    remaining_runtime_ms: remaining,
    termination_code: code,
    termination_detail: detail,
    finished_at: ts,
  });
  const handle = handles.get(runId);
  if (handle?.timer) clearTimeout(handle.timer);
  handle?.controller.abort();
  setProjectStatus(run.project_id, "error");
  if (opts.report !== false) {
    const msg = addMessage(run.project_id, "system", `⛔ 任务终止:${detail}`, null, runId);
    publish(run.project_id, { kind: "message", message: msg });
  }
  publish(run.project_id, { kind: "state", state, from: run.state });
  publish(run.project_id, { kind: "error", message: detail });
  if (updated) publish(run.project_id, { kind: "run_end", run: updated });
  return updated;
}

export function beforeStep(run: Run, role: AgentRole): RunStepRecord {
  const fresh = assertRunActive(run.id);
  registerRun(run.id);
  const policy = parseRunBudgetPolicy(fresh);
  if ((fresh.step_count ?? 0) >= policy.maxSteps) {
    const detail = `步骤预算已达上限(${policy.maxSteps}),任务终止`;
    terminateRun(run.id, "budget_steps", detail);
    throw new RunTerminationError(run.id, "budget_steps", detail);
  }
  const step = startRunStep(fresh, role);
  handleFor(run.id).stepKey = step.step_key;
  publishRunMetrics(run.id, true);
  return step;
}

export function beforeToolCall(runId: string, _name: string): void {
  const run = assertRunActive(runId);
  const policy = parseRunBudgetPolicy(run);
  if ((run.tool_call_count ?? 0) >= policy.maxToolCalls) {
    const detail = `工具调用预算已达上限(${policy.maxToolCalls}),任务终止`;
    terminateRun(runId, "budget_tool_calls", detail);
    throw new RunTerminationError(runId, "budget_tool_calls", detail);
  }
  incrementToolCall(runId, currentStepKey(runId));
  publishRunMetrics(runId);
}

export async function executeTool<T>(runId: string, name: string, fn: () => T | Promise<T>): Promise<T> {
  beforeToolCall(runId, name);
  return await fn();
}

function reservedUsage(messages: ChatMessage[], reservedTokens: number): TokenUsage {
  const input = estimateMessagesTokens(messages);
  const output = Math.max(0, reservedTokens - input);
  return { input, output, reasoning: 0, cachedInput: 0, total: input + output, source: "estimated" };
}

function settleCall(
  call: LlmCallRecord,
  status: "done" | "error" | "aborted",
  usage: TokenUsage,
  result: { ttftMs: number | null; latencyMs: number; errorCode?: string | null }
): void {
  finishLlmCall(call.id, { status, usage, ...result });
}

/** 单次物理调用:预检/预留 → 流式调用 → usage 对账。临时故障补试由外层重新走完整预算预检。 */
async function callGovernedLlmOnce(
  runId: string,
  messages: ChatMessage[],
  opts: Parameters<typeof chatStream>[1] = {}
): Promise<ChatStreamResult> {
  let run = assertRunActive(runId);
  registerRun(runId);
  const config = getActiveLlm();
  if (!config) throw new Error("LLM 未配置");
  const policy = parseRunBudgetPolicy(run);
  if ((run.llm_call_count ?? 0) >= policy.maxLlmCalls) {
    const detail = `LLM 调用预算已达上限(${policy.maxLlmCalls}),任务终止`;
    terminateRun(runId, "budget_llm_calls", detail);
    throw new RunTerminationError(runId, "budget_llm_calls", detail);
  }

  const inputReservation = estimateMessagesTokens(messages);
  const thinkingReservation = config.protocol === "anthropic" && config.supportsThinking
    ? Math.max(1024, Number(process.env.ATOMS_THINKING_BUDGET_TOKENS ?? 1024))
    : 0;
  const alreadyReserved = getReservedTokens(runId);
  const available = policy.maxTokens - (run.total_tokens ?? 0) - alreadyReserved;
  const requestedOutput = Math.max(1, opts.maxTokens ?? 2000);
  const allowedOutput = Math.floor(available - inputReservation - thinkingReservation);
  if (allowedOutput <= 0) {
    const detail = `Token 预算已达上限(${policy.maxTokens}),任务终止`;
    terminateRun(runId, "budget_tokens", detail);
    throw new RunTerminationError(runId, "budget_tokens", detail);
  }
  const adjustedOutput = Math.min(requestedOutput, allowedOutput);
  const reservedTokens = inputReservation + thinkingReservation + adjustedOutput;
  const stepKey = currentStepKey(runId);
  const call = startLlmCall({
    runId,
    stepKey,
    provider: config.vendor,
    model: config.model,
    reservedTokens,
  });
  const started = Date.now();
  let result: ChatStreamResult | null = null;
  try {
    result = await chatStream(
      messages,
      { ...opts, maxTokens: adjustedOutput, signal: handleFor(runId).controller.signal },
      config
    );
    settleCall(call, "done", result.usage, {
      ttftMs: result.ttftMs,
      latencyMs: result.latencyMs,
    });
    run = assertRunActive(runId);
    if ((run.total_tokens ?? 0) >= policy.maxTokens) {
      const detail = `Token 消耗已达上限(${run.total_tokens}/${policy.maxTokens}),任务终止`;
      terminateRun(runId, "budget_tokens", detail);
      throw new RunTerminationError(runId, "budget_tokens", detail);
    }
    publishRunMetrics(runId, true);
    return result;
  } catch (err) {
    const fresh = getRun(runId);
    const terminated = err instanceof RunTerminationError || !fresh || fresh.status !== "active";
    // 空正文也可能已经消耗大量推理 token;供应商已返回 usage 时必须按真实值对账
    const providerUsage = err instanceof LlmEmptyResponseError ? err.usage : null;
    const usage = terminated ? reservedUsage(messages, reservedTokens) : providerUsage ?? estimateUsage(messages);
    settleCall(call, terminated ? "aborted" : "error", usage, {
      ttftMs: result?.ttftMs ?? null,
      latencyMs: Date.now() - started,
      errorCode: err instanceof LlmExternalAbortError ? "run_aborted" : err instanceof Error ? err.name : "unknown",
    });
    publishRunMetrics(runId, true);
    if (fresh && fresh.status !== "active") throw terminationFromRun(fresh);
    if (err instanceof RunTerminationError) throw err;
    if (err instanceof LlmExternalAbortError) {
      const latest = getRun(runId);
      if (latest && latest.status !== "active") throw terminationFromRun(latest);
    }
    throw err;
  }
}

function handoffForRun(run: Run) {
  if (run.context_json) {
    try {
      return JSON.parse(run.context_json) as import("@/lib/types").HandoffPacket;
    } catch {
      // 损坏的旧交接不阻断压缩,下面用权威存储重建。
    }
  }
  const project = getProject(run.project_id);
  if (!project) return null;
  return buildHandoffPacket({
    project,
    run,
    artifacts: listArtifacts(run.project_id),
    files: listAppFiles(run.project_id),
    messageCursor: latestMessageRowid(run.project_id),
  });
}

function waitBeforeRetry(runId: string, delayMs: number): Promise<void> {
  const signal = handleFor(runId).controller.signal;
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, delayMs);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

/** 所有角色共享的统一入口:80% 上下文压缩、临时故障一次退避补试、逐次预算与用量对账。 */
export async function callGovernedLlm(
  runId: string,
  messages: ChatMessage[],
  opts: Parameters<typeof chatStream>[1] = {}
): Promise<ChatStreamResult> {
  const initial = assertRunActive(runId);
  registerRun(runId);
  const config = getActiveLlm();
  if (!config) throw new Error("LLM 未配置");
  const { messages: prepared, compaction } = compactMessagesForContext({
    messages,
    contextWindow: config.contextWindow,
    handoff: handoffForRun(initial),
  });
  if (compaction) {
    const stepKey = currentStepKey(runId);
    const step = getRunStep(stepKey);
    if (step) {
      let previous: Record<string, unknown> = {};
      try {
        previous = step.context_json ? JSON.parse(step.context_json) as Record<string, unknown> : {};
      } catch {
        previous = {};
      }
      updateRunStep(stepKey, { context_json: JSON.stringify({ ...previous, compaction }) });
    }
    publish(initial.project_id, { kind: "context_compacted", runId, ...compaction });
  }

  for (let retry = 0; ; retry++) {
    try {
      return await callGovernedLlmOnce(runId, prepared, opts);
    } catch (err) {
      if (!(err instanceof LlmTransientError) || retry >= MAX_TRANSIENT_RETRIES) throw err;
      assertRunActive(runId);
      const delayMs = RETRY_BASE_MS + Math.floor(Math.random() * Math.max(1, RETRY_BASE_MS / 4));
      publish(initial.project_id, {
        kind: "call_retry",
        runId,
        attempt: retry + 1,
        maxRetries: MAX_TRANSIENT_RETRIES,
        reason: err.message,
        delayMs,
      });
      await waitBeforeRetry(runId, delayMs);
      assertRunActive(runId);
    }
  }
}

export function activeRunForProject(projectId: string): Run | undefined {
  return getActiveRun(projectId);
}

export function runProject(runId: string) {
  const run = getRun(runId);
  return run ? getProject(run.project_id) : undefined;
}
