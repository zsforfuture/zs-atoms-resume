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

/** 一次状态机执行的上下文(对应 runs 表) */
export interface Run {
  id: string;
  project_id: string;
  state: MachineState;
  attempt: number;
  rollback_count: number;
  fix_count: number;
  input_message_id: string | null;
  plan: string | null;
  gate: GateId | null;
  gate_at: string | null;
  status: RunStatus;
  created_at: string;
  updated_at: string;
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
  created_at: string;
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
export interface LiveStep {
  /** 合成流 ID:`${runId}:${state}:${attempt}`,非 artifact 行 ID */
  id: string;
  role: AgentRole;
  type: ArtifactType;
  title: string;
  /** 正文累积(SSE step_delta 逐 token 追加) */
  content: string;
  /** 思考过程累积(灰色折叠区,刷新即失) */
  thinking: string;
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
  | { kind: "rollback"; fromState: MachineState; toState: MachineState; reason: string }
  | { kind: "resumed"; reason?: string }
  /** 现场流(非持久化):步骤开始 → 逐 delta 推送正文/思考 → 结束(成功携带已落库 Artifact) */
  | { kind: "step_start"; id: string; runId: string; role: AgentRole; state: MachineState; attempt: number; type: ArtifactType; title: string }
  | { kind: "step_delta"; id: string; channel: "text" | "thinking"; delta: string }
  | { kind: "step_end"; id: string; ok: boolean; artifact?: Artifact; reason?: string };