import { publish } from "../../events";
import { buildSpec } from "../engine";
import type { AppSpec } from "../engine";
import {
  addMessage,
  commitStepSuccess,
  completeRun,
  createRun,
  getActiveRun,
  getEngineerTaskBatch,
  getProject,
  getRun,
  getRunStep,
  latestCheckpoint,
  latestUserMessage,
  listActiveRuns,
  listAppFiles,
  listArtifacts,
  listMessages,
  listRuns,
  markInterruptedLlmCalls,
  nextExecutableRunAttempt,
  saveAppVersion,
  setProjectStatus,
  updateRun,
  updateRunStep,
} from "../../repo";
import { buildHistoryText } from "../context";
import type { CommitStepSuccessInput, CommittedStep } from "../../repo";
import type {
  AgentRole,
  ArtifactType,
  GateId,
  HandoffPacket,
  MachineState,
  Message,
  Run,
  RunBudgetPatch,
  RunBudgetPolicy,
  RunScope,
  RunStepRecord,
  ServerEvent,
} from "@/lib/types";
import { parseRunBudgetPolicy } from "@/lib/types";
import { analystExecutor } from "../executors/analyst";
import { pmExecutor } from "../executors/pm";
import { architectExecutor } from "../executors/architect";
import { engineerExecutor } from "../executors/engineer";
import { ExecError } from "../executors/helpers";
import { LlmEmptyResponseError, LlmTransientError } from "../../llm/client";
import { qaExecutor } from "../executors/qa";
import { supervisorExecutor } from "./supervisor";
import { captureCheckpoint, restoreCheckpoint } from "./checkpoint";
import { rollbackToPrevious } from "./rollback";
import { applySkillEffects } from "../../skillHooks";
import {
  assertRunActive,
  assertStepProgress,
  beforeStep,
  beforeToolCall,
  pauseRunClock,
  publishRunMetrics,
  registerRun,
  releaseRun,
  resumeRunClock,
  RunTerminationError,
  terminateRun,
} from "./runControl";
import type { Executor, ExecutorContext, StepResult, StepStream } from "./types";

/** 单进程状态机;权威反馈、预算与自动确认全部持久化在 run */
const MAX_RETRY = 1;
export const GATE_TIMEOUT_MS = Number(process.env.ATOMS_GATE_TIMEOUT_MS ?? 24 * 3600 * 1000);
const RUN_STALE_MS = Number(process.env.ATOMS_RUN_STALE_MS ?? 5 * 60 * 1000);
const THINKING_CAP = 12_000;
const MAX_AUTO_RECOVERIES = 2;
const autoRecoveries = new Map<string, number>();

/** 仅临时供应商故障自动续跑;代码结构、语法、人工停止和循环治理仍保持终止语义。 */
export function isTransientExecutionError(error: unknown): boolean {
  if (error instanceof LlmEmptyResponseError || error instanceof LlmTransientError) return true;
  if (!(error instanceof ExecError)) return false;
  return /(模型返回空内容|返回为空|返回空|空响应|LLM .*超时|LLM 网络错误|fetch failed|LLM HTTP (?:408|409|425|429|500|502|503|504))/i.test(error.message);
}

const EXEC_STATES = new Set<MachineState>([
  "planning",
  "analyzing",
  "designing",
  "architecting",
  "coding",
  "reviewing",
  "fixing",
  "delivering",
]);

const STATE_EXECUTOR: Partial<Record<MachineState, Executor>> = {
  planning: supervisorExecutor,
  analyzing: analystExecutor,
  designing: pmExecutor,
  architecting: architectExecutor,
  coding: engineerExecutor,
  reviewing: qaExecutor,
  fixing: engineerExecutor,
};

const STATE_AGENT: Partial<Record<MachineState, AgentRole>> = {
  planning: "supervisor",
  analyzing: "analyst",
  designing: "pm",
  architecting: "architect",
  coding: "engineer",
  reviewing: "qa",
  fixing: "engineer",
  delivering: "supervisor",
};

export const GATE_NEXT: Record<GateId, MachineState> = {
  prd: "designing",
  architecture: "coding",
  delivery: "delivering",
};

export const GATE_REDO: Record<GateId, MachineState> = {
  prd: "analyzing",
  architecture: "architecting",
  delivery: "coding",
};

export const GATE_LABEL: Record<GateId, string> = {
  prd: "产品需求文档(PRD)",
  architecture: "技术方案",
  delivery: "应用交付",
};

const loops = new Map<string, Promise<void>>();

/**
 * 构建本轮 spec:原始项目需求永远作为 spec.prompt(修复迭代时需求被最新指令覆盖的问题),
 * 最新用户指令单列为 spec.instruction;形态/名称/主题色以「总需求 + 最新指令」合并检测。
 */
function buildSpecForRun(projectId: string): AppSpec {
  const project = getProject(projectId)!;
  const base = buildSpec(project.prompt);
  const latest = latestUserMessage(projectId);
  // workspace = 项目 slug:每个项目独立项目空间,生成物的本地存储按此命名空间隔离
  if (!latest || latest.content === project.prompt) return { ...base, instruction: null, workspace: project.slug };
  const merged = buildSpec(latest.content, base);
  return {
    ...base,
    kind: merged.kind,
    accent: merged.accent,
    accentName: merged.accentName,
    appName: merged.appName,
    instruction: latest.content,
    workspace: project.slug,
  };
}

function buildCtx(run: Run): Omit<ExecutorContext, "stream"> {
  const project = getProject(run.project_id)!;
  // 影响范围判定随 handoff 持久化在 run.context_json(checkpoint 恢复链路天然覆盖),解析失败一律视为未判定
  let scope: RunScope | null = null;
  if (run.context_json) {
    try {
      const packet = JSON.parse(run.context_json) as HandoffPacket;
      scope = packet.scope && (packet.scope.mode === "full" || packet.scope.mode === "incremental") ? packet.scope : null;
    } catch {
      scope = null;
    }
  }
  return {
    project,
    run,
    spec: buildSpecForRun(run.project_id),
    feedback: run.feedback,
    artifacts: listArtifacts(run.project_id),
    files: listAppFiles(run.project_id),
    history: buildHistoryText(listMessages(run.project_id)),
    scope,
  };
}

/** 非步骤提交的状态入口:初始 idle 与人工门决策 */
function transitionTo(runId: string, to: MachineState, opts: { gate?: GateId | null; feedback?: string | null } = {}) {
  const run = getRun(runId);
  if (!run) return;
  if (EXEC_STATES.has(to)) captureCheckpoint(run, to);
  const gate = opts.gate ?? null;
  updateRun(runId, {
    state: to,
    attempt: 0,
    gate,
    gate_at: gate ? new Date().toISOString() : null,
    feedback: opts.feedback ?? null,
    termination_code: null,
    termination_detail: null,
    finished_at: null,
  });
  if (run.state === "awaiting_confirm" && to !== "awaiting_confirm") resumeRunClock(runId);
  publish(run.project_id, { kind: "state", state: to, from: run.state });
  publish(run.project_id, { kind: "status", status: "building", currentAgent: STATE_AGENT[to] ?? null });
  setProjectStatus(run.project_id, "building");
}

function createStepStream(projectId: string, run: Run, role: AgentRole, stepKey: string): StepStream {
  let meta: { type: ArtifactType; title: string } | null = null;
  let thinking = "";
  let thinkingTruncated = false;
  let contextJson: string | null = null;

  const emit = (event: ServerEvent) => {
    if (getRun(run.id)?.status === "active") publish(projectId, event);
  };
  const snapshot = () => ({ thinking, thinkingTruncated, contextJson });

  return {
    start(nextMeta) {
      if (meta || getRun(run.id)?.status !== "active") return;
      meta = nextMeta;
      emit({
        kind: "step_start",
        id: stepKey,
        runId: run.id,
        role,
        state: run.state,
        attempt: run.attempt,
        type: nextMeta.type,
        title: nextMeta.title,
      });
    },
    text(delta) {
      if (meta && delta) emit({ kind: "step_delta", id: stepKey, channel: "text", delta });
    },
    thinking(delta) {
      if (!meta || !delta || thinking.length >= THINKING_CAP) {
        if (delta) thinkingTruncated = true;
        return;
      }
      const room = THINKING_CAP - thinking.length;
      const chunk = delta.length > room ? delta.slice(0, room) : delta;
      if (chunk.length < delta.length) thinkingTruncated = true;
      thinking += chunk;
      emit({ kind: "step_delta", id: stepKey, channel: "thinking", delta: chunk });
    },
    phase(phase) {
      emit({ kind: "step_phase", id: stepKey, phase });
    },
    tasks(batch) {
      emit({ kind: "engineer_tasks", batch });
    },
    context(meta) {
      let previous: Record<string, unknown> = {};
      const raw = contextJson ?? getRunStep(stepKey)?.context_json;
      try {
        previous = raw ? JSON.parse(raw) as Record<string, unknown> : {};
      } catch {
        previous = {};
      }
      const next = typeof meta === "object" && meta !== null ? meta as Record<string, unknown> : { value: meta };
      contextJson = JSON.stringify({ ...previous, ...next, compaction: previous.compaction ?? next.compaction });
    },
    snapshot,
    abort(reason) {
      const current = getRun(run.id);
      const step = updateRunStep(stepKey, {
        status: current?.status === "active" ? "error" : "aborted",
        thinking: thinking || null,
        thinking_truncated: thinkingTruncated ? 1 : 0,
        context_json: contextJson,
        error: reason,
        ended_at: new Date().toISOString(),
      });
      if (current?.status === "active") {
        publish(projectId, { kind: "step_end", id: stepKey, ok: false, reason, step });
      }
    },
  };
}

function gateMessages(run: Run, gate: GateId): CommitStepSuccessInput["messages"] {
  return [
    run.auto_confirm
      ? {
          role: "system",
          content: `🤖 自动任务模式:「${GATE_LABEL[gate]}」已自动确认,团队继续推进。`,
        }
      : {
          role: "system",
          content: `⏸️ 团队已产出「${GATE_LABEL[gate]}」,等待你的确认(通过 / 驳回)。`,
        },
  ];
}

function successCommitInput(
  run: Run,
  executor: Executor,
  result: StepResult,
  step: RunStepRecord,
  stream: StepStream,
  applied: string[]
): CommitStepSuccessInput {
  const messages: CommitStepSuccessInput["messages"] = [];
  if (applied.length) {
    messages.push({ role: "system", content: `🧩 技能已生效:${applied.join("、")}`, agentRole: executor.role });
  }
  if (result.summary) messages.push({ role: "agent", content: result.summary, agentRole: executor.role });

  const next: CommitStepSuccessInput["next"] = { state: run.state, feedback: null };
  let pendingIssues: string[] | undefined;
  const enterGate = (gate: GateId) => {
    if (run.auto_confirm) {
      next.state = GATE_NEXT[gate];
    } else {
      next.state = "awaiting_confirm";
      next.gate = gate;
      next.pauseClock = true;
    }
    messages.push(...gateMessages(run, gate));
  };

  /** planning 决策:允许跳过的 SOP 环节(按执行顺序,含 delivering 代表直接交付) */
  const SKIPPABLE = new Set<MachineState>([
    "analyzing",
    "designing",
    "architecting",
    "coding",
    "reviewing",
    "delivering",
  ]);
  const SOP_LABEL: Record<string, string> = {
    analyzing: "需求分析",
    designing: "产品设计",
    architecting: "技术方案",
    coding: "编码",
    reviewing: "质检",
    delivering: "交付",
  };

  switch (run.state) {
    case "planning": {
      // 总管 LLM 判定续作环节,跳过已完成/未变更环节(迭代与「继续完成」场景)
      const decided = result.nextState;
      if (decided && SKIPPABLE.has(decided) && decided !== "planning") {
        next.state = decided;
        const labels = [...SKIPPABLE]
          .slice(0, [...SKIPPABLE].indexOf(decided) + 1)
          .slice(0, -1)
          .map((state) => SOP_LABEL[state]);
        messages.push({
          role: "system",
          content:
            decided === "delivering"
              ? "🎯 总管评估:项目需求已满足,直接进入交付环节(已完成的 SOP 环节不再重复执行)。"
              : `🎯 总管评估:${labels.length ? `跳过「${labels.join("、")}」环节,` : ""}直接从「${SOP_LABEL[decided]}」继续,完成后进入后续环节。`,
        });
        if (result.scope?.mode === "incremental" && decided === "coding") {
          messages.push({
            role: "system",
            content: `🎯 总管影响范围判定:仅需修改 ${result.scope.files.length} 个文件(${result.scope.files.join("、")})${
              result.scope.reason ? `,依据:${result.scope.reason}` : ""
            },编码环节将只改动这些文件(最小 diff)。`,
          });
        }
      } else {
        next.state = "analyzing";
      }
      break;
    }
    case "analyzing":
      enterGate("prd");
      break;
    case "designing":
      next.state = "architecting";
      break;
    case "architecting":
      enterGate("architecture");
      break;
    case "coding":
    case "fixing":
      next.state = "reviewing";
      break;
    case "reviewing":
      if (result.qa?.passed) {
        enterGate("delivery");
      } else {
        const failures = result.qa?.failures ?? ["未知质检问题"];
        pendingIssues = failures;
        // 返工由「相同代码/产物指纹」判停,不再用固定次数打断仍在推进的修复。
        next.state = "fixing";
        next.fixCount = run.fix_count + 1;
        next.feedback = `QA 未通过项:${failures.join("; ")}`;
        messages.push({
          role: "system",
          content: `🧪 QA 驳回(第 ${run.fix_count + 1} 次):${failures.join("; ")}`,
        });
      }
      break;
    default:
      break;
  }

  return {
    runId: run.id,
    stepKey: step.step_key,
    role: executor.role,
    artifact: result.artifact,
    files: result.files,
    engineerBatchId: result.engineerBatchId,
    messages,
    ...stream.snapshot(),
    pendingIssues,
    checkpointState: EXEC_STATES.has(next.state) ? next.state : undefined,
    // scope 仅 supervisor 填写,其余执行器为 undefined → repo 层按 null 写入 handoff
    scope: result.scope ?? null,
    next,
  };
}

function publishCommittedStep(
  previous: Run,
  input: CommitStepSuccessInput,
  committed: CommittedStep
): void {
  const { run, step, artifact, files, messages } = committed;
  publish(run.project_id, { kind: "step_end", id: input.stepKey, ok: true, artifact, step });
  if (input.engineerBatchId) {
    const batch = getEngineerTaskBatch(input.engineerBatchId);
    if (batch) publish(run.project_id, { kind: "engineer_tasks", batch });
  }
  if (input.files) publish(run.project_id, { kind: "files", files });
  for (const message of messages) publish(run.project_id, { kind: "message", message });
  if (previous.state !== run.state) publish(run.project_id, { kind: "state", state: run.state, from: previous.state });
  if (run.gate && committed.artifact) {
    publish(run.project_id, { kind: "gate", phase: run.gate, artifact: committed.artifact });
  }
  publish(run.project_id, {
    kind: "status",
    status: run.status === "active" ? "building" : "error",
    currentAgent: run.status === "active" ? STATE_AGENT[run.state] ?? null : null,
  });
  registerRun(run.id);
  publishRunMetrics(run.id, true);
  if (run.status !== "active") {
    if (run.termination_detail) publish(run.project_id, { kind: "error", message: run.termination_detail });
    publish(run.project_id, { kind: "run_end", run });
  }
}

function recoverTransientStep(run: Run, error: unknown): boolean {
  if (!isTransientExecutionError(error)) return false;
  const cp = latestCheckpoint(run.id);
  const recoveryCount = autoRecoveries.get(run.id) ?? 0;
  if (!cp || recoveryCount >= MAX_AUTO_RECOVERIES) return false;

  autoRecoveries.set(run.id, recoveryCount + 1);
  pauseRunClock(run.id);
  releaseRun(run.id);
  const files = restoreCheckpoint(run, cp, {
    runPatch: {
      status: "active",
      state: cp.state,
      attempt: 0,
      feedback: null,
      termination_code: null,
      termination_detail: null,
      finished_at: null,
      resume_count: run.resume_count + 1,
    },
  });
  setProjectStatus(run.project_id, "building");
  const resumed = resumeRunClock(run.id)!;
  const reason = error instanceof Error ? error.message : String(error);
  const message = addMessage(
    run.project_id,
    "system",
    `检测到临时模型/网络故障,已自动从「${cp.state}」检查点恢复(第 ${recoveryCount + 1}/${MAX_AUTO_RECOVERIES} 次):${reason}`,
    null,
    run.id
  );
  publish(run.project_id, { kind: "message", message });
  publish(run.project_id, { kind: "files", files });
  publish(run.project_id, { kind: "resumed", reason: "临时故障自动恢复", run: resumed });
  publishRunMetrics(run.id, true);
  return true;
}

async function executeStep(run: Run): Promise<void> {
  const executor = STATE_EXECUTOR[run.state];
  if (!executor) return;

  for (;;) {
    let stream: StepStream | null = null;
    let attempt = nextExecutableRunAttempt(run);
    let fresh = run;
    try {
      fresh = assertRunActive(run.id);
      if (fresh.state !== run.state) return;
      attempt = nextExecutableRunAttempt(fresh);
      fresh = updateRun(run.id, { attempt })!;
      publish(run.project_id, { kind: "status", status: "building", currentAgent: executor.role });
      const step = beforeStep(fresh, executor.role);
      stream = createStepStream(run.project_id, fresh, executor.role, step.step_key);
      const ctx: ExecutorContext = { ...buildCtx(fresh), stream };
      const raw = await executor.run(ctx);
      assertRunActive(run.id);
      stream.phase("validating");
      const { result, applied } = applySkillEffects(executor.role, raw, ctx, (skillId) =>
        beforeToolCall(run.id, `skill:${skillId}`)
      );
      assertRunActive(run.id);
      assertStepProgress(fresh, result, ctx.files);
      const input = successCommitInput(fresh, executor, result, step, stream, applied);
      const committed = commitStepSuccess(input);
      publishCommittedStep(fresh, input, committed);
      return;
    } catch (err) {
      const reason = err instanceof Error ? err.message || String(err) : String(err);
      const latest = getRun(run.id);
      const terminated = err instanceof RunTerminationError || !latest || latest.status !== "active";
      stream?.abort(reason);
      if (terminated) return;
      if (attempt <= MAX_RETRY) {
        updateRun(run.id, { feedback: reason });
        publish(run.project_id, { kind: "retry", role: executor.role, attempt, reason });
        continue;
      }
      if (recoverTransientStep(latest!, err)) return;
      const rollbackTarget = rollbackToPrevious(latest!, reason);
      if (!rollbackTarget) terminateRun(run.id, "execution_error", `${executor.role} 执行失败且无法回滚:${reason}`);
      return;
    }
  }
}

function finalizeDone(run: Run) {
  const project = getProject(run.project_id);
  if (!project) return;
  const spec = buildSpecForRun(run.project_id);
  const { run: completed, message } = completeRun(
    run.id,
    `✅ **${spec.appName}** 已生成并通过质检。\n\n- 预览:右侧面板即时可交互(preview.html 零构建)\n- 代码:React + TSX 完整工程,目录树可浏览与编辑\n- 运行:「沙箱运行」在浏览器内启动真实 Vite dev server\n- 下载:面板右上角导出完整工程 ZIP\n- 独立访问:/apps/${project.slug}`
  );
  // 交付版本入册:run 成功后快照产物,用户可在版本历史中查看/回退本轮结果(序号取运行轮次,与基线标题对齐)
  saveAppVersion(run.project_id, {
    title: `v${run.run_no} · 交付`,
    summary: spec.appName,
    runId: run.id,
  });
  publish(run.project_id, { kind: "message", message });
  publish(run.project_id, { kind: "status", status: "ready", currentAgent: null });
  publishRunMetrics(run.id, true);
  publish(run.project_id, { kind: "run_end", run: completed });
  publish(run.project_id, { kind: "done" });
}

export function runLoop(runId: string): Promise<void> {
  const existing = loops.get(runId);
  if (existing) return existing;
  const task = (async () => {
    try {
      registerRun(runId);
      for (;;) {
        const run = getRun(runId);
        if (!run || run.status !== "active") return;
        assertRunActive(runId);
        switch (run.state) {
          case "idle":
            transitionTo(runId, "planning");
            continue;
          case "awaiting_confirm":
          case "done":
          case "error":
          case "cancelled":
            return;
          case "delivering":
            finalizeDone(run);
            return;
          default:
            break;
        }
        if (!EXEC_STATES.has(run.state)) return;
        await executeStep(run);
      }
    } catch (err) {
      if (err instanceof RunTerminationError) return;
      const reason = err instanceof Error ? err.message : String(err);
      console.error("state machine loop error", err);
      const run = getRun(runId);
      if (run?.status === "active") terminateRun(runId, "execution_error", `状态机执行异常:${reason}`);
    } finally {
      releaseRun(runId);
      autoRecoveries.delete(runId);
      loops.delete(runId);
    }
  })();
  loops.set(runId, task);
  return task;
}

export async function startRun(
  projectId: string,
  opts: { policy?: RunBudgetPolicy; autoConfirm?: boolean } = {}
): Promise<Run | undefined> {
  const project = getProject(projectId);
  if (!project) return undefined;
  const active = getActiveRun(projectId);
  if (active) return active;
  const latest = latestUserMessage(projectId) ?? addMessage(projectId, "user", project.prompt);
  // 迭代基线入册:项目已有产物时,新一轮运行开始前保存基线快照,支持回退到本轮之前的状态
  if (listAppFiles(projectId).length > 0) {
    const nextRunNo = Math.max(0, ...listRuns(projectId).map((item) => item.run_no)) + 1;
    saveAppVersion(projectId, {
      title: `第 ${nextRunNo} 轮前基线`,
      summary: latest.content.length > 80 ? `${latest.content.slice(0, 80)}…` : latest.content,
    });
  }
  const run = createRun(projectId, latest.id, null, opts);
  setProjectStatus(projectId, "building");
  publish(projectId, { kind: "status", status: "building", currentAgent: "supervisor" });
  publish(projectId, { kind: "run_start", run });
  publish(projectId, { kind: "state", state: "idle", from: "idle" });
  void runLoop(run.id);
  return run;
}

export async function handleUserMessage(
  projectId: string,
  content: string
): Promise<{ message: Message } | { error: string }> {
  await recoverStaleRuns(projectId);
  const project = getProject(projectId);
  if (!project) return { error: "项目不存在" };
  const active = getActiveRun(projectId);
  const waitingGate = active?.state === "awaiting_confirm";
  if (project.status === "building" && !waitingGate) {
    return { error: "AI 团队正在工作中,请等待本轮构建完成" };
  }

  const msg = addMessage(projectId, "user", content, null, active?.id ?? null);
  publish(projectId, { kind: "message", message: msg });
  if (active && waitingGate) {
    const gate = active.gate as GateId;
    // 「继续/通过」类指令视为人工确认;其余视为驳回反馈(由上游角色结合历史上下文重做)
    if (/^(继续|继续完成|接着做|通过|确认|好的|同意|没问题|approve|ok|okay|go on|continue)[。.．!！]?$/i.test(content.trim())) {
      const note = addMessage(
        projectId,
        "system",
        `✅ 你的指令「${content}」视为确认「${GATE_LABEL[gate]}」,进入下一阶段。`,
        null,
        active.id
      );
      publish(projectId, { kind: "message", message: note });
      transitionTo(active.id, GATE_NEXT[gate]);
      void runLoop(active.id);
      return { message: msg };
    }
    const note = addMessage(
      projectId,
      "system",
      `↩️ 您追加了新指令,视为驳回「${GATE_LABEL[gate]}」,团队将结合历史上下文按新意见重做。`,
      null,
      active.id
    );
    publish(projectId, { kind: "message", message: note });
    transitionTo(active.id, GATE_REDO[gate], { feedback: content });
    void runLoop(active.id);
    return { message: msg };
  }

  if (active) terminateRun(active.id, "user_cancelled", "用户发起新一轮指令", { report: false });
  await startRun(projectId);
  return { message: msg };
}

export async function submitDecision(
  projectId: string,
  decision: "approve" | "reject",
  feedback: string
): Promise<{ ok: boolean; error?: string }> {
  await recoverStaleRuns(projectId);
  const run = getActiveRun(projectId);
  if (!run || run.state !== "awaiting_confirm") {
    return { ok: false, error: "当前没有等待确认的环节(可能已超时自动通过或任务已结束)" };
  }
  const gate = run.gate as GateId;
  if (decision === "reject" && !feedback?.trim()) return { ok: false, error: "驳回需填写反馈意见" };

  if (decision === "approve") {
    const note = addMessage(projectId, "system", `✅ 你已确认「${GATE_LABEL[gate]}」,进入下一阶段。`, null, run.id);
    publish(projectId, { kind: "message", message: note });
    transitionTo(run.id, GATE_NEXT[gate]);
  } else {
    const note = addMessage(projectId, "system", `↩️ 你已驳回「${GATE_LABEL[gate]}」,反馈:${feedback}`, null, run.id);
    publish(projectId, { kind: "message", message: note });
    transitionTo(run.id, GATE_REDO[gate], { feedback });
  }
  void runLoop(run.id);
  return { ok: true };
}

export function stopRun(runId: string): Run | undefined {
  return terminateRun(runId, "user_cancelled", "用户手动停止任务");
}

const BUDGET_PATCH_KEY: Partial<Record<Run["termination_code"] & string, keyof RunBudgetPolicy>> = {
  budget_steps: "maxSteps",
  budget_tokens: "maxTokens",
  budget_llm_calls: "maxLlmCalls",
  budget_tool_calls: "maxToolCalls",
  run_timeout: "maxRuntimeMs",
};

export async function resumeRun(
  runId: string,
  budgetPatch: RunBudgetPatch = {}
): Promise<{ ok: boolean; status: number; run?: Run; error?: string }> {
  const run = getRun(runId);
  if (!run) return { ok: false, status: 404, error: "运行不存在" };
  if (run.status === "active" && run.state === "awaiting_confirm") {
    return { ok: false, status: 409, run, error: "任务正在等待人工确认,请使用通过或驳回操作" };
  }
  if (run.status === "active") return { ok: true, status: 200, run };
  if (run.status === "done") return { ok: false, status: 409, run, error: "已完成任务不可恢复" };
  const cp = latestCheckpoint(runId);
  if (!cp) return { ok: false, status: 409, run, error: "没有可用检查点,请重新发起任务" };

  const policy = parseRunBudgetPolicy(run);
  let remaining = run.remaining_runtime_ms;
  const requiredKey = run.termination_code?.startsWith("budget_") || run.termination_code === "run_timeout"
    ? BUDGET_PATCH_KEY[run.termination_code]
    : undefined;
  if (run.termination_code?.startsWith("budget_") || run.termination_code === "run_timeout") {
    const addition = requiredKey ? budgetPatch[requiredKey] : undefined;
    if (!requiredKey || typeof addition !== "number" || !Number.isFinite(addition) || addition <= 0) {
      return { ok: false, status: 400, run, error: "预算终止后必须为对应维度追加正数额度" };
    }
  }
  for (const key of Object.keys(budgetPatch) as (keyof RunBudgetPatch)[]) {
    const addition = budgetPatch[key];
    if (typeof addition !== "number" || !Number.isFinite(addition) || addition <= 0) {
      return { ok: false, status: 400, run, error: "预算追加额度必须为正数" };
    }
    policy[key] += addition;
    if (key === "maxRuntimeMs") remaining += addition;
  }

  releaseRun(runId);
  const files = restoreCheckpoint(run, cp, {
    runPatch: {
      status: "active",
      state: cp.state,
      attempt: 0,
      gate: null,
      gate_at: null,
      policy_json: JSON.stringify(policy),
      remaining_runtime_ms: remaining,
      deadline_at: null,
      termination_code: null,
      termination_detail: null,
      finished_at: null,
      resume_count: run.resume_count + 1,
    },
  });
  setProjectStatus(run.project_id, "building");
  const resumed = resumeRunClock(runId)!;
  const message = addMessage(run.project_id, "system", `▶️ 已从检查点「${cp.state}」继续,累计预算与 Token 用量保持不变。`, null, runId);
  publish(run.project_id, { kind: "message", message });
  publish(run.project_id, { kind: "files", files });
  publish(run.project_id, { kind: "resumed", reason: "从检查点继续", run: resumed });
  publishRunMetrics(runId, true);
  void runLoop(runId);
  return { ok: true, status: 200, run: resumed };
}

/** 进程启动恢复:先保守结算未知供应商结果,再检查绝对 deadline 并恢复执行态 */
export async function recoverRunsAtStartup(): Promise<void> {
  markInterruptedLlmCalls();
  for (const initial of listActiveRuns()) {
    if (loops.has(initial.id)) continue;
    const run = getRun(initial.id);
    if (!run) continue;
    try {
      assertRunActive(run.id);
    } catch (err) {
      if (err instanceof RunTerminationError) continue;
      throw err;
    }
    if (run.state === "awaiting_confirm") {
      await recoverStaleRuns(run.project_id);
      continue;
    }
    if (run.state === "idle") {
      void runLoop(run.id);
      continue;
    }
    const cp = latestCheckpoint(run.id);
    if (!cp) {
      terminateRun(run.id, "execution_error", "进程中断且无可用检查点");
      continue;
    }
    const files = restoreCheckpoint(run, cp, {
      runPatch: { state: cp.state, attempt: 0, resume_count: run.resume_count + 1 },
    });
    setProjectStatus(run.project_id, "building");
    publish(run.project_id, { kind: "resumed", reason: "进程重启后从检查点恢复", run: getRun(run.id) });
    publish(run.project_id, { kind: "files", files });
    void runLoop(run.id);
  }
}

export async function recoverStaleRuns(projectId: string): Promise<void> {
  const actives = listRuns(projectId).filter((run) => run.status === "active");
  for (const run of actives) {
    try {
      assertRunActive(run.id);
    } catch (err) {
      if (err instanceof RunTerminationError) continue;
      throw err;
    }
    if (run.state === "awaiting_confirm") {
      if (run.gate_at && Date.now() - Date.parse(run.gate_at) > GATE_TIMEOUT_MS) {
        const gate = run.gate as GateId;
        const note = addMessage(
          projectId,
          "system",
          `⏰ 超过 ${Math.round(GATE_TIMEOUT_MS / 3600_000)} 小时未确认,「${GATE_LABEL[gate]}」自动通过。`,
          null,
          run.id
        );
        publish(projectId, { kind: "message", message: note });
        transitionTo(run.id, GATE_NEXT[gate]);
        void runLoop(run.id);
      }
      continue;
    }
    if (Date.now() - Date.parse(run.updated_at) > RUN_STALE_MS) {
      const cp = latestCheckpoint(run.id);
      if (!cp) {
        terminateRun(run.id, "execution_error", "任务中断且无可用检查点,请重新发起指令");
        continue;
      }
      const files = restoreCheckpoint(run, cp, {
        runPatch: { state: cp.state, attempt: 0, resume_count: run.resume_count + 1 },
      });
      registerRun(run.id);
      publish(projectId, { kind: "resumed", reason: `检测到中断的任务(${run.state}),从最近检查点恢复`, run: getRun(run.id) });
      publish(projectId, { kind: "files", files });
      publish(projectId, { kind: "state", state: cp.state, from: run.state });
      void runLoop(run.id);
    }
  }
}
