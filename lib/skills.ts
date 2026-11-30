import type { AgentRole, AgentSkillMap } from "./types";

/** Skill 元数据(前后端共享):每个 Agent 拥有不同的专属技能候选 */
export interface SkillMeta {
  id: string;
  name: string;
  desc: string;
  icon: string;
}

/** 各 Agent 专属 Skill 注册表(实现见 server/skillHooks.ts) */
export const SKILL_REGISTRY: Record<AgentRole, SkillMeta[]> = {
  supervisor: [
    { id: "sop_optimize", name: "执行计划优化", desc: "在执行计划中补充时间盒与并行度安排", icon: "🗓️" },
  ],
  analyst: [
    { id: "insight", name: "需求洞察", desc: "在 PRD 中补充目标人群与市场机会分析", icon: "🔍" },
  ],
  pm: [
    { id: "motion", name: "动效与响应式", desc: "在设计方案中补充动效节奏与断点规范", icon: "🎬" },
  ],
  architect: [
    { id: "perf_arch", name: "性能架构", desc: "在技术方案中补充渲染与存储性能设计", icon: "⚡" },
  ],
  engineer: [
    { id: "docs", name: "文档生成", desc: "交付时自动生成 README 使用文档", icon: "📄" },
  ],
  qa: [
    { id: "security_scan", name: "安全扫描", desc: "质检报告附带代码安全扫描结果", icon: "🛡️" },
  ],
};

/** 开箱默认安装:每个 Agent 预置一个技能,方便直接验证 */
export const DEFAULT_AGENT_SKILLS: AgentSkillMap = {
  supervisor: ["sop_optimize"],
  analyst: ["insight"],
  pm: ["motion"],
  architect: ["perf_arch"],
  engineer: ["docs"],
  qa: ["security_scan"],
};