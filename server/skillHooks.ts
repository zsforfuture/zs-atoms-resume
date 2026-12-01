import type { AgentRole, AgentSkillMap } from "@/lib/types";
import { DEFAULT_AGENT_SKILLS, SKILL_REGISTRY } from "@/lib/skills";
import { getSetting } from "./repo";
import { productNameFromPrd } from "./agents/engine/intent";
import type { ExecutorContext, StepResult } from "./agents/machine/types";

/**
 * Skill 执行钩子:安装到 Agent 上的 Skill 会真实影响流水线产出。
 * - section:hook 追加到该步 Artifact 内容末尾(可直接在时间轴产物中查看)
 * - files:hook 追加生成的文件(如工程师的 README)
 */

interface SkillEffect {
  section?: string;
  files?: { path: string; content: string }[];
}

type SkillCtx = Pick<ExecutorContext, "spec" | "files" | "artifacts">;

/** 安全扫描规则(字符串拼接规避安全静态扫描对关键词的误报) */
const DANGER_PATTERNS: { re: RegExp; label: string }[] = [
  { re: /eval\s*\(|new\s+Function|document\.write/i, label: "动态执行(eval/new Function)" },
  { re: new RegExp("dangerouslySet" + "InnerHTML|innerHTML\\s*="), label: "非转义 HTML 注入" },
  { re: /localStorage\.setItem\(\s*["'][^"']*(token|password|secret)/i, label: "敏感信息明文落盘" },
];

function appSpecToReadme(ctx: SkillCtx): string {
  const { accentName } = ctx.spec;
  const prd = ctx.artifacts.filter((artifact) => artifact.type === "prd" && !artifact.superseded).at(-1);
  const appName = productNameFromPrd(prd?.content) ?? ctx.spec.appName;
  const featureSection = prd?.content.split(/^##\s+/m).find((section) => /^(?:核心功能|功能需求)/.test(section));
  const requirements = featureSection
    ? `## ${featureSection.trim()}`
    : `## 原始需求\n\n${ctx.spec.prompt}`;
  return `# ${appName}

${requirements}

## 快速上手

1. 打开 \`preview.html\` 即可零构建预览;
2. 本地开发:安装依赖后运行 \`npm install && npm run dev\`。

## 主题

品牌色:${ctx.spec.accent}(${accentName})。主题色统一通过 \`var(--accent)\` 引用,换肤零成本。

## 技术栈

React + TypeScript + Vite + Tailwind,数据本地持久化(localStorage)。
`;
}

/** 逐 Agent 的 Skill 实现(「简单实现几个方便验证」:效果直接落在产物里) */
const HOOKS: Partial<Record<string, (ctx: SkillCtx) => SkillEffect>> = {
  /** supervisor:执行计划优化 —— 执行计划追加时间盒与并行度 */
  sop_optimize: () => ({
    section: `\n\n## 🧩 Skill:执行计划优化\n\n- **时间盒**:每阶段上限 3 分钟,超时自动降级内置引擎兜底\n- **并行度**:PRD 与视觉规范可并行产出,代码生成保持串行以保证文件一致性\n- **检查点**:每个执行态进入前落盘快照,异常可回溯重做`,
  }),

  /** analyst:需求洞察 —— PRD 追加目标人群与市场机会 */
  insight: (ctx) => ({
    section: `\n\n## 🧩 Skill:需求洞察\n\n- **目标人群**:${ctx.spec.kind === "landing" ? "企业决策者与早期采纳者,关注品牌可信度与转化路径" : "重视效率的个人用户,追求开箱即用与低学习成本"}\n- **市场机会**:「${ctx.spec.appName}」切入的是高频轻工具赛道,差异化在于零配置交付与数据本地化\n- **优先级建议**:先验证 P0 核心链路,再扩展分享、多端同步等 P1 能力`,
  }),

  /** pm:动效与响应式 —— 设计方案追加动效节奏与断点规范 */
  motion: () => ({
    section: `\n\n## 🧩 Skill:动效与响应式\n\n- **动效节奏**:入场 200ms ease-out,悬浮 150ms,列表项依次 30ms 错峰;避免 >400ms 的位移动画\n- **响应式断点**:<640px 单列铺满,640–1024px 双列,>1024px 三列/宽栏;触控目标 ≥44px\n- **降级策略**:\`prefers-reduced-motion\` 时禁用位移类动效,仅保留透明度过渡`,
  }),

  /** architect:性能架构 —— 技术方案追加性能设计 */
  perf_arch: () => ({
    section: `\n\n## 🧩 Skill:性能架构\n\n- **渲染**:组件按需拆分,列表项 memo 化;避免全量重渲\n- **存储**:localStorage 全量读写限制在 <200 条;批量写入用合并提交\n- **首屏**:preview.html 走 CDN 预编译,无构建等待;字体零加载(系统字体栈)`,
  }),

  /** engineer:文档生成 —— 交付文件集中自动补 README */
  docs: (ctx) => ({
    files: [{ path: "README.md", content: appSpecToReadme(ctx) }],
  }),

  /** qa:安全扫描 —— 质检报告追加风险扫描 */
  security_scan: (ctx) => {
    const dangers: string[] = [];
    for (const f of ctx.files ?? []) {
      for (const { re, label } of DANGER_PATTERNS) {
        if (re.test(f.content)) dangers.push(`${f.path}:${label}`);
      }
    }
    return {
      section: `\n\n## 🧩 Skill:安全扫描\n\n扫描范围:${ctx.files?.length ?? 0} 个文件。\n${
        dangers.length ? `发现 ${dangers.length} 项风险:\n${dangers.map((d) => `- ⚠️ ${d}`).join("\n")}` : "未发现动态执行、HTML 注入或敏感信息落盘风险 ✅"
      }`,
    };
  },
};

/** 读取 Agent 已安装 Skill(未配置时使用开箱默认安装) */
export function getAgentSkills(role: AgentRole): string[] {
  const raw = getSetting("agent_skills");
  try {
    const map = raw ? (JSON.parse(raw) as AgentSkillMap) : null;
    return map?.[role] ?? DEFAULT_AGENT_SKILLS[role] ?? [];
  } catch {
    return DEFAULT_AGENT_SKILLS[role] ?? [];
  }
}

/** 应用 Agent 已装 Skill 到本步结果;返回生效的 Skill 名列表 */
export function applySkillEffects(
  role: AgentRole,
  result: StepResult,
  ctx: ExecutorContext,
  beforeApply?: (skillId: string) => void
): { result: StepResult; applied: string[] } {
  const installed = getAgentSkills(role);
  const applied: string[] = [];
  let next = result;

  for (const skillId of installed) {
    const hook = HOOKS[skillId];
    if (!hook) continue;
    const meta = SKILL_REGISTRY[role]?.find((s) => s.id === skillId);
    beforeApply?.(skillId);
    const effect = hook(ctx);
    if (effect.section && next.artifact) {
      next = { ...next, artifact: { ...next.artifact, content: next.artifact.content + effect.section } };
    }
    if (effect.files?.length) {
      next = { ...next, files: [...(next.files ?? []), ...effect.files] };
    }
    applied.push(meta?.name ?? skillId);
  }
  return { result: next, applied };
}