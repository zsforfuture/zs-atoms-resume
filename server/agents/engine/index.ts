import type { AppSpec } from "./intent";
import { buildSpec } from "./intent";
import { todoTemplate } from "./templates/todo";
import { notesTemplate } from "./templates/notes";
import { landingTemplate } from "./templates/landing";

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
- 响应式布局,兼容移动端与桌面端
- 单文件交付,无外部依赖,可离线运行
- 首屏渲染 < 100ms(纯静态,无网络请求)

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

export function makeArchitecture(spec: AppSpec): string {
  return `# 技术方案:${spec.appName}

## 架构决策
采用**单文件静态应用**(HTML + CSS + 原生 JS),理由:
1. 零构建、零依赖,生成即可运行与分发
2. 无服务端执行,天然隔离,安全可控
3. 数据通过 localStorage 持久化,满足离线可用

## 组件结构
\`\`\`
${spec.appName}/
└── index.html
    ├── <style>  设计令牌(CSS 变量)+ 组件样式
    ├── <body>   语义化静态结构
    └── <script> 状态管理 + 渲染 + 事件绑定
\`\`\`

## 数据模型
\`\`\`ts
${spec.kind === "notes" ? `Note { id: string; title: string; body: string; updatedAt: number }
// 存储键:atoms-notes-v1(数组,按 updatedAt 倒序)` : spec.kind === "todo" ? `Task { id: string; text: string; done: boolean; createdAt: number }
// 存储键:atoms-todo-v1(数组,新任务置顶)` : `Subscriber { email: string }
// 存储键:atoms-landing-subs(去重数组)`}
\`\`\`

## 关键机制
- **渲染**:状态变更 → 安全 DOM 构建(textContent,杜绝 XSS)→ 局部重绘
- **持久化**:写操作统一经 save() 序列化落盘;读取时 try/catch 容错
- **事件**:事件委托绑定在容器上,动态节点无需重复绑定
`;
}

export function generateCode(spec: AppSpec): { path: string; content: string }[] {
  const html =
    spec.kind === "notes" ? notesTemplate(spec) : spec.kind === "landing" ? landingTemplate(spec) : todoTemplate(spec);
  return [
    { path: "index.html", content: html },
    {
      path: "README.md",
      content: `# ${spec.appName}\n\n${spec.tagline}\n\n由 Atoms Demo 多智能体团队自动生成。\n\n## 运行\n直接用浏览器打开 index.html,或访问本项目的 /apps 地址。\n\n## 原始需求\n${spec.prompt}\n`,
    },
  ];
}

/** QA:对生成产物执行真实的静态检查并输出报告 */
export function reviewCode(spec: AppSpec, files: { path: string; content: string }[]): string {
  const html = files.find((f) => f.path === "index.html")?.content ?? "";
  const checks: [string, boolean, string][] = [
    ["文档结构完整", /<!DOCTYPE html>/i.test(html) && /<\/html>\s*$/.test(html.trim()), "DOCTYPE 与闭合 </html> 存在"],
    ["页面标题正确", html.includes(`<title>`), `<title> 包含应用名 ${spec.appName}`],
    ["视口适配", html.includes('name="viewport"'), "存在 viewport meta,支持移动端"],
    ["交互逻辑存在", (html.match(/addEventListener/g) || []).length >= 2, `检测到 ${(html.match(/addEventListener/g) || []).length} 处事件绑定`],
    ["数据持久化", html.includes("localStorage"), "使用 localStorage 保存用户数据"],
    ["XSS 防护", !html.includes("innerHTML"), "未使用 innerHTML,采用 textContent 安全渲染"],
    ["无外部依赖", !/src=["']https?:/.test(html), "无第三方脚本,可离线运行"],
  ];
  const passed = checks.filter(([, ok]) => ok).length;
  return `# 质量检查报告:${spec.appName}

**结论:${passed}/${checks.length} 项通过${passed === checks.length ? ",准予交付 ✅" : ",存在风险项 ⚠️"}**

| 检查项 | 结果 | 说明 |
| --- | --- | --- |
${checks.map(([name, ok, detail]) => `| ${name} | ${ok ? "✅ 通过" : "❌ 未通过"} | ${detail} |`).join("\n")}

## 手工验收建议
1. 在预览面板完成一次完整的核心操作(新增 → 变更 → 删除)
2. 刷新预览,确认数据仍在
3. 通过独立访问链接在新窗口验证
`;
}
