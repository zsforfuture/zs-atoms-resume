import type { AgentRole, AppFile, Artifact, ArtifactType, Project, Run } from "@/lib/types";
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
}

/**
 * 现场流(非持久化):步骤执行期间把正文/思考逐块推给前端,
 * 成功前不落库 —— commit 一次性写入 artifact 行,abort 零残留。
 */
export interface StepStream {
  /** 开始一条现场流(必须在任何 text/thinking 之前调用) */
  start(meta: { type: ArtifactType; title: string }): void;
  /** 推送正文增量 */
  text(delta: string): void;
  /** 推送思考增量(客户端灰色折叠区) */
  thinking(delta: string): void;
  /** 步骤成功后落库并发布 step_end(ok):createArtifactVersion + 全文一次性写入 */
  commit(content: string): Artifact;
  /** 失败/自纠重试:发布 step_end(!ok),无 DB 残留 */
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
  /** 现场流通道(每步由 runner 注入;执行器先 start 再喂 text/thinking) */
  stream: StepStream;
}

export interface Executor {
  role: AgentRole;
  run(ctx: ExecutorContext): Promise<StepResult>;
}