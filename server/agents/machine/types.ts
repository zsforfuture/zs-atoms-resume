import type {
  AgentRole,
  AppFile,
  EngineerTaskBatch,
  Artifact,
  ArtifactType,
  MachineState,
  Project,
  Run,
  RunScope,
  StepPhase,
} from "@/lib/types";
import type { AppSpec } from "../engine";

/**
 * 状态机执行契约:每个角色执行器实现统一接口,
 * 由 runner 驱动「进入执行态 → 执行 → 产物落库 → 状态迁移」。
 */

export interface StepResult {
  /** 该步骤产出的 Artifact(如 delivering 等无产物步骤可省略) */
  artifact?: { type: ArtifactType; title: string; content: string };
  /** 角色总结消息(时间线气泡) */
  summary: string;
  /** QA 专用:结构化检查结论 */
  qa?: { passed: boolean; failures: string[] };
  /** 工程师专用:变更后的完整文件集(由 runner 落库后转为 AppFile) */
  files?: { path: string; content: string }[];
  /** 工程师专用:随最终文件事务标记完成的任务批次。 */
  engineerBatchId?: string;
  /**
   * 总管(planning)专用:LLM 基于项目状态判定的续作环节。
   * 允许跳过已完成/未变更的 SOP 环节(如历史产物齐全时直接从 coding 继续)。
   */
  nextState?: MachineState;
  /** 总管(planning)专用:LLM 判定的影响范围(增量诉求只改指定文件);缺省视为全量 */
  scope?: RunScope | null;
}

/** 现场流只负责 SSE delta、思考快照与上下文元数据,不直接写业务产物 */
export interface StepStream {
  /** 开始一条现场流(必须在任何 text/thinking 之前调用) */
  start(meta: { type: ArtifactType; title: string }): void;
  /** 推送正文增量 */
  text(delta: string): void;
  /** 推送思考增量(客户端灰色折叠区) */
  thinking(delta: string): void;
  /** 推送等待、思考、生成、校验等明确阶段 */
  phase(phase: StepPhase): void;
  /** 记录本步实际选择的 Artifact/文件与裁剪原因 */
  context(meta: unknown): void;
  /** 发布已持久化的 Eva 任务全量快照,不承载源码。 */
  tasks(batch: EngineerTaskBatch): void;
  /** 成功/失败尝试共用的持久化快照 */
  snapshot(): { thinking: string; thinkingTruncated: boolean; contextJson: string | null };
  /** 失败/自纠重试:发布 step_end(!ok),由 runner 保留失败审计 */
  abort(reason: string): void;
}

export interface ExecutorContext {
  project: Project;
  run: Run;
  spec: AppSpec;
  /** 注入的失败/驳回反馈(重试、回滚、人工门驳回时由状态机写入,消费后清除) */
  feedback: string | null;
  artifacts: Artifact[];
  files: AppFile[];
  /** 原始需求以来的对话历史(用户 / 系统 / Agent 总结,预算内截断) */
  history: string;
  /** 本轮影响范围判定(来自总管 planning 决策,随 handoff 持久化并随检查点恢复) */
  scope?: RunScope | null;
  /** 现场流通道(每步由 runner 注入;执行器先 start 再喂 text/thinking) */
  stream: StepStream;
}

export interface Executor {
  role: AgentRole;
  run(ctx: ExecutorContext): Promise<StepResult>;
}