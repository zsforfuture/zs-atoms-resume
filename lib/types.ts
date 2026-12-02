/** 前后端共享的领域模型与 SSE 事件协议 */

export type ProjectStatus = "building" | "ready" | "error";

/** 多Agent 协作状态机状态 */
export type MachineState =
  | "idle"
  | "planning"
  | "analyzing"
  | "awaiting_confirm"
  | "designing"
  | "architecting"
  | "coding"
  | "reviewing"
  | "fixing"
  | "rolling_back"
  | "delivering"
  | "done"
  | "error"
  | "cancelled";

/** 人工确认门:prd=需求确认,architecture=技术方案确认,delivery=交付确认 */
export type GateId = "prd" | "architecture" | "delivery";

export type RunStatus = "active" | "done" | "error" | "cancelled";

export type UsageSource = "provider" | "estimated" | "mixed" | "unavailable";

export interface TokenUsage {
  input: number;
  output: number;
  reasoning: number;
  cachedInput: number;
  total: number;
  source: Exclude<UsageSource, "mixed">;
}

export interface RunBudgetPolicy {
  maxSteps: number;
  maxLlmCalls: number;
  maxTokens: number;
  maxToolCalls: number;
  maxRuntimeMs: number;
}

export type RunBudgetPatch = Partial<RunBudgetPolicy>;

export type RunTerminationCode =
  | "budget_steps"
  | "budget_tokens"
  | "budget_llm_calls"
  | "budget_tool_calls"
  | "tool_loop"
  | "no_progress"
  | "run_timeout"
  | "user_cancelled"
  | "execution_error";

/** 一次状态机执行的上下文(对应 runs 表);历史 run 的计数为 null,表示迁移前未知 */
export interface Run {
  id: string;
  project_id: string;
  run_no: number;
  state: MachineState;
  attempt: number;
  rollback_count: number;
  fix_count: number;
  input_message_id: string | null;
  plan: string | null;
  gate: GateId | null;
  gate_at: string | null;
  status: RunStatus;
  policy_json: string;
  context_json: string | null;
  feedback: string | null;
  auto_confirm: number;
  step_count: number | null;
  llm_call_count: number | null;
  tool_call_count: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  reasoning_tokens: number | null;
  total_tokens: number | null;
  usage_source: UsageSource;
  remaining_runtime_ms: number;
  deadline_at: string | null;
  termination_code: RunTerminationCode | null;
  termination_detail: string | null;
  resume_count: number;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

export type RunStepStatus = "running" | "done" | "error" | "aborted" | "interrupted";

export interface RunStepRecord {
  id: string;
  run_id: string;
  step_key: string;
  state: MachineState;
  role: AgentRole;
  attempt: number;
  status: RunStepStatus;
  model: string | null;
  input_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  total_tokens: number;
  usage_source: UsageSource;
  llm_call_count: number;
  tool_call_count: number;
  latency_ms: number;
  thinking: string | null;
  thinking_truncated: number;
  context_json: string | null;
  error: string | null;
  artifact_id: string | null;
  started_at: string;
  ended_at: string | null;
}

export type EngineerTaskStatus = "pending" | "running" | "done" | "error";
export type EngineerTaskKind = "implementation" | "integration";
export type EngineerTaskBatchStatus = "active" | "done" | "aborted";

/** Eva 需求级实现任务;代码快照仅保存在服务端,公开 DTO 不携带文件正文。 */
export interface EngineerTask {
  id: string;
  batch_id: string;
  run_id: string;
  position: number;
  kind: EngineerTaskKind;
  title: string;
  goal: string;
  target_files: string[];
  depends_on: string[];
  acceptance: string[];
  status: EngineerTaskStatus;
  error: string | null;
  started_at: string | null;
  ended_at: string | null;
}

export interface EngineerTaskBatch {
  id: string;
  run_id: string;
  state: "coding" | "fixing";
  status: EngineerTaskBatchStatus;
  tasks: EngineerTask[];
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

export type LlmCallStatus = "running" | "done" | "error" | "aborted" | "interrupted";

export interface LlmCallRecord {
  id: string;
  run_id: string;
  step_key: string;
  provider: string;
  model: string;
  status: LlmCallStatus;
  input_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  total_tokens: number;
  usage_source: UsageSource;
  reserved_tokens: number;
  ttft_ms: number | null;
  latency_ms: number;
  error_code: string | null;
  started_at: string;
  ended_at: string | null;
}

/** 一轮运行的影响范围判定(仅 planning 环节的总管填写;null/缺失视为全量,行为等同现状) */
export interface RunScope {
  mode: "full" | "incremental";
  /** 增量模式下限定编码的目标文件(工程组件路径) */
  files: string[];
  reason?: string;
}

export interface HandoffPacket {
  schemaVersion: 1;
  objective: string;
  currentState: MachineState;
  nextAction: string;
  decisions: string[];
  constraints: string[];
  pendingIssues: string[];
  artifactRefs: { id: string; type: ArtifactType; version: number; title: string }[];
  files: { path: string; size: number }[];
  feedback: string | null;
  messageCursor: number;
  /** 本轮影响范围判定,随 context_json 持久化并在检查点恢复时一并还原 */
  scope?: RunScope | null;
}

export function defaultRunBudgetPolicy(): RunBudgetPolicy {
  return {
    maxSteps: Number(process.env.ATOMS_MAX_RUN_STEPS ?? 40),
    maxLlmCalls: Number(process.env.ATOMS_MAX_LLM_CALLS ?? 60),
    maxTokens: Number(process.env.ATOMS_MAX_RUN_TOKENS ?? 300_000),
    maxToolCalls: Number(process.env.ATOMS_MAX_TOOL_CALLS ?? 100),
    maxRuntimeMs: Number(process.env.ATOMS_MAX_RUN_TIME_MS ?? 3_600_000),
  };
}

export function parseRunBudgetPolicy(run: Pick<Run, "policy_json">): RunBudgetPolicy {
  const fallback = defaultRunBudgetPolicy();
  try {
    const value = JSON.parse(run.policy_json) as Partial<RunBudgetPolicy>;
    return {
      maxSteps: Number(value.maxSteps ?? fallback.maxSteps),
      maxLlmCalls: Number(value.maxLlmCalls ?? fallback.maxLlmCalls),
      maxTokens: Number(value.maxTokens ?? fallback.maxTokens),
      maxToolCalls: Number(value.maxToolCalls ?? fallback.maxToolCalls),
      maxRuntimeMs: Number(value.maxRuntimeMs ?? fallback.maxRuntimeMs),
    };
  } catch {
    return fallback;
  }
}

/** 状态机检查点(对应 checkpoints 表):进入执行态前保存,出错时回溯恢复 */
export interface Checkpoint {
  id: string;
  run_id: string;
  state: MachineState;
  seq: number;
  artifact_versions: string;
  files_snapshot: string;
  message_cursor: string;
  context_snapshot: string | null;
  created_at: string;
}

/** 项目产物版本快照(对应 app_versions 表):用户可见的项目级版本历史与回退点 */
export interface AppVersion {
  id: string;
  project_id: string;
  run_id: string | null;
  title: string;
  summary: string | null;
  files_snapshot: string;
  created_at: string;
  /** 列表响应元数据:快照内文件数;files_snapshot 全文仅在按版本读取时返回 */
  file_count?: number;
}

export interface Project {
  id: string;
  name: string;
  prompt: string;
  slug: string;
  status: ProjectStatus;
  engine: "builtin" | "llm";
  created_at: string;
  updated_at: string;
  /** 所属历史分组(未分组为 null) */
  group_id: string | null;
}

/** 历史任务分组 */
export interface TaskGroup {
  id: string;
  name: string;
  created_at: string;
}

/** 自动任务设置(演示版仅持久化配置,无后台调度) */
export interface AutoTaskSettings {
  enabled: boolean;
  frequency: "6h" | "daily" | "weekly";
  /** 最近一次修改时间(仅展示用) */
  updated_at: string;
}

/** 每个 Agent 已安装的 Skill 集合 */
export type AgentSkillMap = Partial<Record<AgentRole, string[]>>;

/** 自动任务(定时用提示词驱动 AI 团队) */
export interface AutoTask {
  id: string;
  prompt: string;
  /** 执行间隔(分钟) */
  frequency_min: number;
  enabled: number;
  last_run_at: string | null;
  created_at: string;
}

export type AutoTaskLogStatus = "running" | "success" | "error";

/** 自动任务执行日志 */
export interface AutoTaskLog {
  id: string;
  task_id: string;
  prompt: string;
  status: AutoTaskLogStatus;
  project_id: string | null;
  result: string | null;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface Message {
  id: string;
  project_id: string;
  role: "user" | "agent" | "system";
  agent_role: string | null;
  content: string;
  created_at: string;
}

export type ArtifactType = "plan" | "prd" | "design" | "architecture" | "code" | "review";

export interface Artifact {
  id: string;
  project_id: string;
  agent_role: string;
  type: ArtifactType;
  title: string;
  content: string;
  seq: number;
  created_at: string;
  /** 同一步骤的重做计数;>1 表示重做版本 */
  version: number;
  /** 1 表示该版本已被回退/重做取代(时间轴保留展示) */
  superseded: number;
  run_id: string | null;
}

export interface AppFile {
  project_id: string;
  path: string;
  content: string;
  updated_at: string;
}

/** Agent 角色(对应 MetaGPT 的软件公司 SOP 分工,supervisor 为新增的项目总管) */
export type AgentRole = "supervisor" | "analyst" | "pm" | "architect" | "engineer" | "qa";

export const AGENTS: Record<
  AgentRole,
  { name: string; title: string; emoji: string; color: string; duty: string }
> = {
  supervisor: { name: "Orion", title: "项目总管", emoji: "🧭", color: "#6366f1", duty: "编排执行计划,调度多Agent协作,失败仲裁与门控审批" },
  analyst: { name: "Aria", title: "需求分析师", emoji: "🔍", color: "#0ea5e9", duty: "理解需求,输出产品需求文档" },
  pm: { name: "Max", title: "产品经理", emoji: "📋", color: "#8b5cf6", duty: "规划功能与页面,输出设计方案" },
  architect: { name: "Atlas", title: "架构师", emoji: "🏗️", color: "#f59e0b", duty: "设计组件结构与数据模型" },
  engineer: { name: "Eva", title: "工程师", emoji: "👩‍💻", color: "#10b981", duty: "编写可运行的应用代码" },
  qa: { name: "Quinn", title: "QA 工程师", emoji: "🧪", color: "#ef4444", duty: "质量检查并输出测试报告" },
};

export const PIPELINE_ORDER: AgentRole[] = ["analyst", "pm", "architect", "engineer", "qa"];

/**
 * 现场流:一个正在生成中的步骤(非持久化)。
 * 流式期间仅存在于前端内存,成功后由 step_end(ok) 携带的真实 Artifact 替代。
 */
export type StepPhase = "waiting" | "thinking" | "generating" | "validating" | "retrying";

export interface LiveStep {
  /** 合成流 ID:`${runId}:${state}:${attempt}`,非 artifact 行 ID */
  id: string;
  role: AgentRole;
  type: ArtifactType;
  title: string;
  /** 正文累积(SSE step_delta 逐 token 追加) */
  content: string;
  /** 思考过程累积(灰色折叠区,成功步骤由 run_steps 持久化) */
  thinking: string;
  /** 当前步骤阶段与前端接收活动时间,用于区分慢响应和真正卡死 */
  phase: StepPhase;
  startedAt: number;
  lastActivityAt: number;
}

/** SSE 事件协议 */
export type ServerEvent =
  | { kind: "status"; status: ProjectStatus; currentAgent?: AgentRole | null }
  | { kind: "message"; message: Message }
  | { kind: "artifact_start"; artifact: Artifact }
  | { kind: "artifact_delta"; id: string; delta: string }
  | { kind: "artifact_done"; id: string }
  | { kind: "files"; files: AppFile[] }
  | { kind: "done" }
  | { kind: "error"; message: string }
  | { kind: "run_start"; run: Run }
  | { kind: "state"; state: MachineState; from: MachineState }
  | { kind: "gate"; phase: GateId; artifact?: Artifact }
  | { kind: "retry"; role: AgentRole; attempt: number; reason: string }
  | { kind: "call_retry"; runId: string; attempt: number; maxRetries: number; reason: string; delayMs: number }
  | { kind: "context_compacted"; runId: string; beforeTokens: number; afterTokens: number; contextWindow: number; threshold: number }
  | { kind: "rollback"; fromState: MachineState; toState: MachineState; reason: string }
  | { kind: "resumed"; reason?: string; run?: Run }
  | { kind: "run_metrics"; run: Run }
  | { kind: "run_end"; run: Run }
  /** Eva 任务全量快照:计划创建与每次状态迁移后发布,客户端直接按批次替换。 */
  | { kind: "engineer_tasks"; batch: EngineerTaskBatch }
  /** 现场流(非持久化):步骤开始 → 逐 delta 推送正文/思考 → 结束(成功携带已落库 Artifact) */
  | { kind: "step_start"; id: string; runId: string; role: AgentRole; state: MachineState; attempt: number; type: ArtifactType; title: string }
  | { kind: "step_delta"; id: string; channel: "text" | "thinking"; delta: string }
  | { kind: "step_phase"; id: string; phase: StepPhase }
  | { kind: "step_end"; id: string; ok: boolean; artifact?: Artifact; step?: RunStepRecord; reason?: string };