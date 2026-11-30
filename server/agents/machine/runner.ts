import { publish } from "../../events";
import { buildSpec } from "../engine";
import type { AppSpec } from "../engine";
import {
  addMessage,
  appendArtifactContent,
  createArtifactVersion,
  createRun,
  getActiveRun,
  getProject,
  getRun,
  latestCheckpoint,
  latestUserMessage,
  listAppFiles,
  listArtifacts,
  listRuns,
  saveAppFiles,
  setProjectStatus,
  updateRun,
} from "../../repo";
import type { AgentRole, Artifact, ArtifactType, GateId, MachineState, Message, Run, ServerEvent } from "@/lib/types";
import { analystExecutor } from "../executors/analyst";
import { pmExecutor } from "../executors/pm";
import { architectExecutor } from "../executors/architect";
import { engineerExecutor } from "../executors/engineer";
import { qaExecutor } from "../executors/qa";
import { supervisorExecutor } from "./supervisor";
import { captureCheckpoint, restoreCheckpoint } from "./checkpoint";
import { rollbackToPrevious } from "./rollback";
import { resetLlmBudget } from "../executors/helpers";
import { applySkillEffects } from "../../skillHooks";
import type { Executor, ExecutorContext, StepResult, StepStream } from "./types";

/**
 * 状态机 runner:读状态 → 查执行器 → 执行 → 产物落库 → 状态迁移(每次迁移落库,可恢复)。
 * - 出错时:同态重试(自纠) → 检查点回滚(上游重做) → 升级人工(error)
 * - awaiting_confirm 时暂停,等待用户 decide 后从该状态继续(持久化,进程重启可恢复)
 * - 单进程防重入:同一 run 的循环只存在一个(loops Map)
 */

const MAX_RETRY = 2;
const MAX_FIX = 3;
export const GATE_TIMEOUT_MS = Number(process.env.ATOMS_GATE_TIMEOUT_MS ?? 24 * 3600 * 1000);
const RUN_STALE_MS = Number(process.env.ATOMS_RUN_STALE_MS ?? 5 * 60 * 1000);

/** 有执行器、且进入前需落检查点的状态 */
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

/** 每步执行时的注入反馈(重试/驳回/回滚时写入,执行前消费并清除);单进程内存即可 */
const feedbackByRun = new Map<string, string>();
const loops = new Map<string, Promise<void>>();

/** 自动任务项目:确认门自动通过(由 autoScheduler 在项目创建时登记,完成后清理) */
export const autoConfirmProjects = new Set<string>();

function setFeedback(runId: string, feedback: string) {
  feedbackByRun.set(runId, feedback);
}

// ---------- 上下文与状态迁移 ----------

function buildSpecForRun(projectId: string): AppSpec {
  const project = getProject(projectId)!;
  const base = buildSpec(project.prompt);
  const latest = latestUserMessage(projectId);
  if (!latest || latest.content === project.prompt) return base;
  // 增量迭代:新指令缺少字段时继承上一轮识别结果
  return buildSpec(latest.content, base);
}

/** 现场流由 executeStep 注入,此处不构造(保持 Omit 避免漏传) */
function buildCtx(run: Run): Omit<ExecutorContext, "stream"> {
  const project = getProject(run.project_id)!;
  return {
    project,
    run,
    spec: buildSpecForRun(run.project_id),
    feedback: feedbackByRun.get(run.id) ?? null,
    artifacts: listArtifacts(run.project_id),
    files: listAppFiles(run.project_id),
  };
}

function transitionTo(runId: string, to: MachineState, opts: { gate?: GateId | null } = {}) {
  const run = getRun(runId);
  if (!run) return;
  if (EXEC_STATES.has(to)) captureCheckpoint(run, to);
  const gate = opts.gate ?? null;
  updateRun(runId, { state: to, attempt: 0, gate, gate_at: gate ? new Date().toISOString() : null });
  publish(run.project_id, { kind: "state", state: to, from: run.state });
  publish(run.project_id, { kind: "status", status: "building", currentAgent: STATE_AGENT[to] ?? null });
  setProjectStatus(run.project_id, "building");
}

// ---------- 现场流(非持久化推流)→ 成功后由 commit 一次性落库 ----------

/** 思考过程 SSE 累积上限(防推理模型超长输出洪泛,超出截断) */
const THINKING_CAP = 12_000;

/**
 * 现场流工厂:步骤执行期间 text/thinking 只推 SSE 不写 DB;
 * commit 一次性 createArtifactVersion + 全文写入并发布 step_end(ok),
 * abort 发布 step_end(!ok) 且零 DB 残留(结构校验失败自纠重试时走此路径)。
 */
function createStepStream(projectId: string, run: Run, role: AgentRole): StepStream {
  let stepId: string | null = null;
  let meta: { type: ArtifactType; title: string } | null = null;
  let thinkingLen = 0;

  const running = () => getRun(run.id)?.status === "active";
  /** run 被取消/终止后停止推送(沿用旧 publishArtifact 的取消语义) */
  const emit = (event: ServerEvent) => {
    if (running()) publish(projectId, event);
  };
  const synthId = () => stepId ?? `${run.id}:${run.state}:${run.attempt}`;

  return {
    start(m) {
      const fresh = getRun(run.id);
      if (!fresh || fresh.status !== "active") return;
      meta = m;
      stepId = `${fresh.id}:${fresh.state}:${fresh.attempt}`;
      emit({
        kind: "step_start",
        id: stepId,
        runId: fresh.id,
        role,
        state: fresh.state,
        attempt: fresh.attempt,
        type: m.type,
        title: m.title,
      });
    },
    text(delta) {
      if (!stepId || !delta) return;
      emit({ kind: "step_delta", id: stepId, channel: "text", delta });
    },
    thinking(delta) {
      if (!stepId || !delta || thinkingLen >= THINKING_CAP) return;
      const room = THINKING_CAP - thinkingLen;
      const chunk = delta.length > room ? delta.slice(0, room) + "\n…(思考过程过长,已截断)" : delta;
      thinkingLen += chunk.length;
      emit({ kind: "step_delta", id: stepId, channel: "thinking", delta: chunk });
    },
    commit(content) {
      if (!meta) throw new Error("stream.commit 必须在 stream.start 之后调用");
      const row = createArtifactVersion(projectId, role, meta.type, meta.title, run.id);
      appendArtifactContent(row.id, content);
      const artifact: Artifact = { ...row, content };
      publish(projectId, { kind: "step_end", id: synthId(), ok: true, artifact });
      return artifact;
    },
    abort(reason) {
      publish(projectId, { kind: "step_end", id: synthId(), ok: false, reason });
      stepId = null;
      meta = null;
      thinkingLen = 0;
    },
  };
}

async function onStepSuccess(run: Run, executor: Executor, result: StepResult, artifact?: Artifact): Promise<void> {
  const projectId = run.project_id;

  if (result.files?.length) {
    const saved = saveAppFiles(projectId, result.files.map((f) => ({ path: f.path, content: f.content })));
    publish(projectId, { kind: "files", files: saved });
  }
  if (result.summary) {
    const msg = addMessage(projectId, "agent", result.summary, executor.role, run.id);
    publish(projectId, { kind: "message", message: msg });
  }

  switch (run.state) {
    case "planning":
      transitionTo(run.id, "analyzing");
      return;
    case "analyzing":
      enterGate(run, "prd", artifact);
      return;
    case "designing":
      transitionTo(run.id, "architecting");
      return;
    case "architecting":
      enterGate(run, "architecture", artifact);
      return;
    case "coding":
      transitionTo(run.id, "reviewing");
      return;
    case "fixing":
      transitionTo(run.id, "reviewing");
      return;
    case "reviewing":
      if (result.qa?.passed) {
        enterGate(run, "delivery", artifact);
      } else {
        qaReject(run, result.qa?.failures ?? ["未知质检问题"]);
      }
      return;
    default:
      return;
  }
}

function enterGate(run: Run, gate: GateId, artifact?: Artifact) {
  // 自动任务模式:确认门自动通过,不等待人工
  if (autoConfirmProjects.has(run.project_id)) {
    const note = addMessage(run.project_id, "system", `🤖 自动任务模式:「${GATE_LABEL[gate]}」已自动确认,团队继续推进。`, null, run.id);
    publish(run.project_id, { kind: "message", message: note });
    transitionTo(run.id, GATE_NEXT[gate]);
    return;
  }
  transitionTo(run.id, "awaiting_confirm", { gate });
  publish(run.project_id, { kind: "gate", phase: gate, artifact });
  const msg = addMessage(run.project_id, "system", `⏸️ 团队已产出「${GATE_LABEL[gate]}」,等待你的确认(通过 / 驳回)。`, null, run.id);
  publish(run.project_id, { kind: "message", message: msg });
}

function qaReject(run: Run, failures: string[]) {
  if (run.fix_count + 1 > MAX_FIX) {
    escalateError(run, `QA 连续 ${MAX_FIX} 次质检未通过,问题集中在:${failures.slice(0, 3).join("; ")}`);
    return;
  }
  const feedback = `QA 未通过项:${failures.join("; ")}`;
  setFeedback(run.id, feedback);
  updateRun(run.id, { fix_count: run.fix_count + 1 });
  const msg = addMessage(run.project_id, "system", `🧪 QA 驳回(第 ${run.fix_count + 1}/${MAX_FIX} 次):${failures.join("; ")}`, null, run.id);
  publish(run.project_id, { kind: "message", message: msg });
  transitionTo(run.id, "fixing");
}

async function executeStep(run: Run): Promise<void> {
  const executor = STATE_EXECUTOR[run.state];
  if (!executor) return;

  let attempt = 0;
  for (;;) {
    attempt++;
    const fresh = getRun(run.id);
    if (!fresh || fresh.status !== "active") return;
    updateRun(run.id, { attempt });
    publish(run.project_id, { kind: "status", status: "building", currentAgent: executor.role });

    const stream = createStepStream(run.project_id, fresh, executor.role);
    const ctx: ExecutorContext = { ...buildCtx(fresh), stream };
    try {
      const raw = await executor.run(ctx);
      // 执行后应用该 Agent 已安装的 Skill(产物追加章节 / 追加文件)
      const { result, applied } = applySkillEffects(executor.role, raw, ctx);
      if (applied.length) {
        const msg = addMessage(run.project_id, "system", `🧩 技能已生效:${applied.join("、")}`, executor.role, run.id);
        publish(run.project_id, { kind: "message", message: msg });
      }
      // 步骤成功:现场流一次性落库(无产物步骤跳过)
      const artifact = result.artifact ? stream.commit(result.artifact.content) : undefined;
      await onStepSuccess(fresh, executor, result, artifact);
      return;
    } catch (err) {
      const reason = err instanceof Error ? err.message || String(err) : String(err);
      stream.abort(reason);
      if (attempt <= MAX_RETRY) {
        // 自纠:失败信息注入下一轮(model-driven adaptation)
        setFeedback(run.id, reason);
        publish(run.project_id, { kind: "retry", role: executor.role, attempt, reason });
        continue;
      }
      // 递进:重试耗尽 → 检查点回滚 → 无法回滚则升级人工
      const rollbackTarget = rollbackToPrevious(fresh, reason);
      if (!rollbackTarget) {
        escalateError(fresh, `${executor.role} 执行失败且无法回滚:${reason}`);
      }
      return;
    }
  }
}

function escalateError(run: Run, detail: string) {
  updateRun(run.id, { status: "error", state: "error", gate: null, gate_at: null });
  feedbackByRun.delete(run.id);
  autoConfirmProjects.delete(run.project_id);
  resetLlmBudget(run.id);
  const project = getProject(run.project_id);
  if (!project) return;
  setProjectStatus(run.project_id, "error");
  const msg = addMessage(run.project_id, "system", `❌ 任务终止(需人工介入):${detail}`);
  publish(run.project_id, { kind: "message", message: msg });
  publish(run.project_id, { kind: "state", state: "error", from: run.state });
  publish(run.project_id, { kind: "error", message: detail });
}

function finalizeDone(run: Run) {
  updateRun(run.id, { status: "done", state: "done", gate: null, gate_at: null });
  feedbackByRun.delete(run.id);
  autoConfirmProjects.delete(run.project_id);
  resetLlmBudget(run.id);
  const project = getProject(run.project_id);
  if (!project) return;
  const spec = buildSpecForRun(run.project_id);
  const deliver = addMessage(
    run.project_id,
    "system",
    `✅ **${spec.appName}** 已生成并通过质检。\n\n- 预览:右侧面板即时可交互(preview.html 零构建)\n- 代码:React + TSX 完整工程,目录树可浏览与编辑\n- 运行:「沙箱运行」在浏览器内启动真实 Vite dev server\n- 下载:面板右上角导出完整工程 ZIP\n- 独立访问:/apps/${project.slug}`
  );
  publish(run.project_id, { kind: "message", message: deliver });
  setProjectStatus(run.project_id, "ready");
  publish(run.project_id, { kind: "status", status: "ready", currentAgent: null });
  publish(run.project_id, { kind: "done" });
}

// ---------- run 循环(可重入暂停:awaiting_confirm 时返回,decide 后再次调用) ----------

export function runLoop(runId: string): Promise<void> {
  const existing = loops.get(runId);
  if (existing) return existing;
  const task = (async () => {
    try {
      for (;;) {
        const run = getRun(runId);
        if (!run || run.status !== "active") return;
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
      const reason = err instanceof Error ? err.message : String(err);
      console.error("state machine loop error", err);
      const run = getRun(runId);
      if (run && run.status === "active") escalateError(run, `状态机执行异常:${reason}`);
    } finally {
      loops.delete(runId);
    }
  })();
  loops.set(runId, task);
  return task;
}

// ---------- 对外入口(API 路由调用) ----------

/** 启动新一轮 run:调用方已写入用户消息;有活跃任务(含等待确认)时直接返回 */
export async function startRun(projectId: string): Promise<void> {
  const project = getProject(projectId);
  if (!project) return;
  const active = getActiveRun(projectId);
  if (active) return;
  const latest = latestUserMessage(projectId) ?? addMessage(projectId, "user", project.prompt);
  const run = createRun(projectId, latest.id);
  setProjectStatus(projectId, "building");
  publish(projectId, { kind: "status", status: "building", currentAgent: "supervisor" });
  publish(projectId, { kind: "run_start", run });
  publish(projectId, { kind: "state", state: "idle", from: "idle" });
  void runLoop(run.id);
}

/** 用户追加指令:等待确认期间 = 驳回 + 该指令作为反馈;空闲期 = 新一轮 run */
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
    // 等待确认期间的追加指令 = 驳回当前门 + 指令内容作为反馈
    const gate = active.gate as GateId;
    const note = addMessage(projectId, "system", `↩️ 您追加了新指令,视为驳回「${GATE_LABEL[gate]}」,团队将按新意见重做。`, null, active.id);
    publish(projectId, { kind: "message", message: note });
    setFeedback(active.id, content);
    transitionTo(active.id, GATE_REDO[gate]);
    void runLoop(active.id);
    return { message: msg };
  }

  // 兜底:残留活跃任务先取消再开新轮
  if (active) updateRun(active.id, { status: "cancelled", state: "cancelled", gate: null, gate_at: null });
  const run = createRun(projectId, msg.id);
  setProjectStatus(projectId, "building");
  publish(projectId, { kind: "run_start", run });
  publish(projectId, { kind: "state", state: "idle", from: "idle" });
  void runLoop(run.id);
  return { message: msg };
}

/** 人工确认门决策(decide API) */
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
  if (decision === "reject" && !feedback?.trim()) {
    return { ok: false, error: "驳回需填写反馈意见" };
  }

  if (decision === "approve") {
    const note = addMessage(projectId, "system", `✅ 你已确认「${GATE_LABEL[gate]}」,进入下一阶段。`, null, run.id);
    publish(projectId, { kind: "message", message: note });
    transitionTo(run.id, GATE_NEXT[gate]);
  } else {
    const note = addMessage(projectId, "system", `↩️ 你已驳回「${GATE_LABEL[gate]}」,反馈:${feedback}`, null, run.id);
    publish(projectId, { kind: "message", message: note });
    setFeedback(run.id, feedback);
    transitionTo(run.id, GATE_REDO[gate]);
  }
  void runLoop(run.id);
  return { ok: true };
}

/** 中断恢复:进程重启/长时间无响应时,从检查点续跑或按门超时策略推进 */
export async function recoverStaleRuns(projectId: string): Promise<void> {
  const actives = listRuns(projectId).filter((r) => r.status === "active");
  for (const run of actives) {
    if (run.state === "awaiting_confirm") {
      // 人工门超时 → 自动通过(可配置,默认 24h)
      if (run.gate_at && Date.now() - Date.parse(run.gate_at) > GATE_TIMEOUT_MS) {
        const gate = run.gate as GateId;
        const note = addMessage(projectId, "system", `⏰ 超过 ${Math.round(GATE_TIMEOUT_MS / 3600_000)} 小时未确认,「${GATE_LABEL[gate]}」自动通过。`, null, run.id);
        publish(projectId, { kind: "message", message: note });
        transitionTo(run.id, GATE_NEXT[gate]);
        void runLoop(run.id);
      }
      continue;
    }
    // 执行态长时间未推进(进程曾中断)→ 从最近检查点续跑
    if (Date.now() - Date.parse(run.updated_at) > RUN_STALE_MS) {
      publish(projectId, { kind: "resumed", reason: `检测到中断的任务(${run.state}),从最近检查点恢复` });
      const cp = latestCheckpoint(run.id);
      if (cp) {
        restoreCheckpoint(run, cp);
        updateRun(run.id, { state: cp.state as MachineState, attempt: 0 });
        publish(projectId, { kind: "state", state: cp.state as MachineState, from: run.state });
        void runLoop(run.id);
      } else {
        escalateError(run, "任务中断且无可用检查点,请重新发起指令");
      }
    }
  }
}