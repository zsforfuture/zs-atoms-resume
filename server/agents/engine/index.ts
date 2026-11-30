import type { AppSpec } from "./intent";
import { buildSpec } from "./intent";
import { todoTemplate } from "./templates/todo";
import { notesTemplate } from "./templates/notes";
import { landingTemplate } from "./templates/landing";
import { scaffold } from "./templates/scaffold";

export { buildSpec };
export type { AppSpec };

const KIND_LABEL: Record<AppSpec["kind"], string> = {
  todo: "效率工具 / 任务管理",
  notes: "效率工具 / 笔记记录",
  landing: "营销页面 / 品牌落地页",
};

/** 规则版 PRD(LLM 未配置或调用失败时的确定性回退) */
export function makePrd(spec: AppSpec): string {
  return `# 产品需求文档:${spec.appName}

## 1. 需求背景
用户原始输入:「${spec.prompt}」
识别产品形态:**${KIND_LABEL[spec.kind]}**,面向追求简洁高效的个人用户。

## 2. 产品目标
- 一句话定位:${spec.appName} —— ${spec.tagline}
- 零学习成本:打开即用,核心操作不超过 2 步
- 数据不丢失:浏览器本地持久化,刷新后状态完整恢复

## 3. 功能需求(P0)
${spec.features.map((f, i) => `${i + 1}. ${f}`).join("\n")}

## 4. 非功能需求
- React + TypeScript 工程化交付,组件化拆分,可下载继续开发
- 桌面端优先布局,兼容常见屏幕宽度
- preview.html 即时预览,零构建等待;沙箱可运行真实 Vite 工程
- 首屏渲染 < 1s(即时预览 CDN 编译)

## 5. 验收标准
- 所有 P0 功能可手工操作验证
- 刷新页面后用户数据仍在
- 空状态、边界输入(空文本/超长文本)有妥善处理
`;
}

export function makeDesign(spec: AppSpec): string {
  return `# 设计方案:${spec.appName}

## 设计原则
**少即是多** —— 单一核心任务导向,用留白和层次代替装饰。

## 视觉规范
| 令牌 | 值 | 用途 |
| --- | --- | --- |
| accent | \`${spec.accent}\`(${spec.accentName}) | 品牌色:主按钮、强调、进度 |
| ink | \`#1a2233\` | 主文本 |
| muted | \`#8a94a6\` | 次要文本 |
| surface | \`#ffffff\` | 卡片表面 |

- 字体:系统字体栈(-apple-system / PingFang SC),保证零加载成本
- 圆角语言:卡片 14–20px、按钮 12–14px、胶囊筛选器 99px
- 阴影:仅品牌色软阴影,用于主按钮与悬浮态

## 交互设计
- 新增操作:输入框回车 / 点击主按钮,即时上屏并伴随 200ms 入场动画
- 反馈:所有操作即时可见,保存状态有明确提示
- 空状态:插画 emoji + 引导文案,不出现空白死屏

## 页面结构
${spec.kind === "notes" ? "双栏工作台:左侧笔记列表(搜索 + 新建),右侧编辑器(标题 + 正文 + 状态栏)" : spec.kind === "todo" ? "单列聚焦流:品牌头部 → 输入区 → 进度统计 → 筛选器 → 任务列表 → 空状态" : "营销叙事流:导航 → Hero → 特性矩阵 → 数据背书 → 订阅 CTA → 页脚"}
`;
}

export function makeArchitecture(spec: AppSpec, files: { path: string }[]): string {
  const tree = files.map((f) => `├── ${f.path}`).join("\n");
  return `# 技术方案:${spec.appName}

## 架构决策
采用 **React + TypeScript + Vite + Tailwind CSS** 工程化架构(对齐 Atoms 产物形态),理由:
1. 组件化 + 类型系统:LLM 生成质量最高,便于后续增量修改与人工维护
2. 标准工程可交付:下载后 npm install 即可继续开发、构建与部署
3. 双模式预览:preview.html(CDN React + Babel 编译)零构建即时预览;WebContainers 沙箱可运行真实 Vite dev server

## File Tree Plan(架构先行)
\`\`\`
${spec.appName}/
${tree}
\`\`\`

## 数据模型
\`\`\`ts
${spec.kind === "notes" ? `Note { id: string; title: string; body: string; updatedAt: number }
// 存储键:atoms-notes-v1(数组,按 updatedAt 倒序)` : spec.kind === "todo" ? `Task { id: string; text: string; done: boolean; createdAt: number }
// 存储键:atoms-todo-v1(数组,新任务置顶)` : `Subscriber { email: string }
// 存储键:atoms-landing-subs(去重数组)`}
\`\`\`

## 关键机制
- **状态管理**:React Hooks(useState/useMemo),状态变更驱动声明式重渲染,杜绝手动 DOM 操作与 XSS
- **持久化**:写操作统一序列化入 localStorage;读取时 try/catch 容错
- **主题令牌**:CSS 变量 --accent 贯穿组件,Tailwind 静态类名保证双模式(构建时/运行时)一致
`;
}

export function generateCode(spec: AppSpec): { path: string; content: string }[] {
  const components =
    spec.kind === "notes" ? notesTemplate(spec) : spec.kind === "landing" ? landingTemplate(spec) : todoTemplate(spec);
  return scaffold(spec, components);
}

export interface QaCheck {
  name: string;
  ok: boolean;
  detail: string;
}

/** QA 结构化检查:供状态机判定 pass/fail(报告文本由 reviewCode 生成) */
export function runChecks(spec: AppSpec, files: { path: string; content: string }[]): QaCheck[] {
  const pkg = files.find((f) => f.path === "package.json")?.content ?? "";
  const preview = files.find((f) => f.path === "preview.html")?.content ?? "";
  const appTsx = files.find((f) => f.path === "src/App.tsx")?.content ?? "";
  const allContent = files.map((f) => f.content).join("\n");
  const componentCount = files.filter((f) => f.path.startsWith("src/components/") && f.path.endsWith(".tsx")).length;
  return [
    { name: "工程配置完整", ok: pkg.includes('"dev"') && files.some((f) => f.path === "vite.config.ts"), detail: "package.json 含 dev 脚本与 Vite 配置" },
    { name: "入口组件存在", ok: appTsx.includes("export default function App"), detail: "src/App.tsx 导出根组件" },
    { name: "组件化拆分", ok: componentCount >= 3, detail: `src/components/ 下共 ${componentCount} 个组件` },
    { name: "即时预览可用", ok: preview.includes("Babel.transform") && preview.includes("react@18"), detail: "preview.html 内联 TSX + CDN 编译" },
    { name: "类型安全", ok: files.some((f) => f.path === "src/types.ts") || spec.kind === "landing", detail: "共享类型定义或纯展示页" },
    { name: "数据持久化", ok: allContent.includes("localStorage"), detail: "使用 localStorage 保存用户数据" },
    { name: "XSS 防护", ok: !allContent.includes("dangerouslySetInnerHTML"), detail: "声明式渲染,未使用危险 HTML 注入" },
    { name: "主题令牌统一", ok: allContent.includes("var(--accent)"), detail: `品牌色 ${spec.accent}(${spec.accentName}) 经 CSS 变量贯穿` },
  ];
}

/** QA:对生成产物执行真实的静态检查并输出报告 */
export function reviewCode(spec: AppSpec, files: { path: string; content: string }[]): string {
  const checks = runChecks(spec, files);
  const passed = checks.filter((c) => c.ok).length;
  return `# 质量检查报告:${spec.appName}

**结论:${passed}/${checks.length} 项通过${passed === checks.length ? ",准予交付 ✅" : ",存在风险项 ⚠️"}**

| 检查项 | 结果 | 说明 |
| --- | --- | --- |
${checks.map((c) => `| ${c.name} | ${c.ok ? "✅ 通过" : "❌ 未通过"} | ${c.detail} |`).join("\n")}

## 手工验收建议
1. 在预览面板完成一次完整的核心操作(新增 → 变更 → 删除)
2. 刷新预览,确认数据仍在
3. 通过独立访问链接在新窗口验证
`;
}
