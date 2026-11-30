/** 前后端共享的领域模型与 SSE 事件协议 */

export type ProjectStatus = "building" | "ready" | "error";

export interface Project {
  id: string;
  name: string;
  prompt: string;
  slug: string;
  status: ProjectStatus;
  engine: "builtin" | "llm";
  created_at: string;
  updated_at: string;
}

export interface Message {
  id: string;
  project_id: string;
  role: "user" | "agent" | "system";
  agent_role: string | null;
  content: string;
  created_at: string;
}

export type ArtifactType = "prd" | "design" | "architecture" | "code" | "review";

export interface Artifact {
  id: string;
  project_id: string;
  agent_role: string;
  type: ArtifactType;
  title: string;
  content: string;
  seq: number;
  created_at: string;
}

export interface AppFile {
  project_id: string;
  path: string;
  content: string;
  updated_at: string;
}

/** Agent 角色(对应 MetaGPT 的软件公司 SOP 分工) */
export type AgentRole = "analyst" | "pm" | "architect" | "engineer" | "qa";

export const AGENTS: Record<
  AgentRole,
  { name: string; title: string; emoji: string; color: string; duty: string }
> = {
  analyst: { name: "Aria", title: "需求分析师", emoji: "🔍", color: "#0ea5e9", duty: "理解需求,输出产品需求文档" },
  pm: { name: "Max", title: "产品经理", emoji: "📋", color: "#8b5cf6", duty: "规划功能与页面,输出设计方案" },
  architect: { name: "Atlas", title: "架构师", emoji: "🏗️", color: "#f59e0b", duty: "设计组件结构与数据模型" },
  engineer: { name: "Eva", title: "工程师", emoji: "👩‍💻", color: "#10b981", duty: "编写可运行的应用代码" },
  qa: { name: "Quinn", title: "QA 工程师", emoji: "🧪", color: "#ef4444", duty: "质量检查并输出测试报告" },
};

export const PIPELINE_ORDER: AgentRole[] = ["analyst", "pm", "architect", "engineer", "qa"];

/** SSE 事件协议 */
export type ServerEvent =
  | { kind: "status"; status: ProjectStatus; currentAgent?: AgentRole | null }
  | { kind: "message"; message: Message }
  | { kind: "artifact_start"; artifact: Artifact }
  | { kind: "artifact_delta"; id: string; delta: string }
  | { kind: "artifact_done"; id: string }
  | { kind: "files"; files: AppFile[] }
  | { kind: "done" }
  | { kind: "error"; message: string };
