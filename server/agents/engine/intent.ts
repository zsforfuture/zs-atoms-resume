/**
 * 需求理解:从自然语言 prompt 中抽取应用类型、名称、主题色等结构化参数(确定性规则引擎)。
 * 规则引擎只做「命名与外观」的结构化兜底;真正的产品理解由 LLM 完成,
 * 未匹配任何已知形态的输入一律归入通用 app(绝不默认成 todo,避免产物与需求脱节)。
 */

export type AppKind = "todo" | "notes" | "landing" | "app";

export interface AppSpec {
  kind: AppKind;
  appName: string;
  tagline: string;
  /** 原始项目总需求(迭代场景始终保持,不被后续指令覆盖) */
  prompt: string;
  /** 本轮增量指令(最近一条与总需求不同的用户输入;首次构建为 null) */
  instruction?: string | null;
  accent: string;
  accentName: string;
  features: string[];
  /** 项目空间标识(=项目 slug):每个项目独立工作区,产物存储与运行时按此隔离 */
  workspace?: string;
}

/** 项目级存储命名空间:同一项目内共享,跨项目互不可见(避免 localStorage 串台) */
export function storagePrefix(spec: AppSpec): string {
  return `atoms:${spec.workspace ?? "shared"}`;
}

/** PRD 明确命名后,工程标题与交付文档统一采用产品名,不再使用规则引擎的临时对象名 */
export function productNameFromPrd(content?: string): string | null {
  return content?.match(/应用名(?:定为|为|：|:)?\s*[《「"“]([^》」"”\n]{2,40})[》」"”]/)?.[1] ?? null;
}

const COLORS: [RegExp, string, string][] = [
  [/蓝|blue/i, "#3b82f6", "海洋蓝"],
  [/紫|purple|violet/i, "#8b5cf6", "暮光紫"],
  [/绿|green/i, "#10b981", "翡翠绿"],
  [/红|red/i, "#ef4444", "活力红"],
  [/橙|orange/i, "#f97316", "落日橙"],
  [/粉|pink/i, "#ec4899", "樱花粉"],
  [/青|teal|cyan/i, "#14b8a6", "青瓷色"],
  [/靛|indigo/i, "#6366f1", "靛蓝"],
  [/黑|深色|dark/i, "#1e293b", "石墨黑"],
];

const KIND_RULES: [AppKind, RegExp][] = [
  ["todo", /待办|todo|任务管理|任务清单|清单|task|事项/i],
  ["notes", /笔记|便签|备忘录|日记|note|memo|journal/i],
  ["landing", /落地页|官网|宣传|介绍页|landing|主页|首页|产品页/i],
];

const DEFAULT_NAMES: Record<AppKind, [string, string]> = {
  todo: ["Focus 待办", "把每一件事,都推进一点"],
  notes: ["Inkwell 笔记", "捕捉灵感,沉淀思考"],
  landing: ["Nova", "为下一个想法而生"],
  app: ["灵感画布", "一句话需求,即刻生成"],
};

const DEFAULT_FEATURES: Record<AppKind, string[]> = {
  todo: ["任务的新增、完成与删除", "按状态筛选任务", "完成进度可视化", "本地数据持久化"],
  notes: ["笔记的创建、编辑与删除", "全文搜索", "自动保存与字数统计", "本地数据持久化"],
  landing: ["品牌化 Hero 区", "产品特性展示", "数据与口碑背书", "订阅表单(本地保存)"],
  app: ["需求陈述卡片", "围绕需求的核心功能交互", "本地数据持久化", "即时预览与工程导出"],
};

/**
 * 增量迭代友好:当新指令未提及产品形态/名称/主题色时,继承上一轮 spec。
 * inherit 传 null 可强制不继承(旧调用方不变)。
 * 未命中任何已知形态 → 通用 app 类型(规则引擎不再默认 todo)。
 */
export function buildSpec(prompt: string, inherit?: Partial<AppSpec> | null): AppSpec {
  const text = prompt.trim();

  const kind = KIND_RULES.find(([, re]) => re.test(text))?.[0] ?? inherit?.kind ?? "app";

  // 局部背景/文字/按钮换色不等于修改全局品牌色,避免快速路径连带重写 index.css。
  const localColorEdit = inherit != null
    && /(背景色|文字颜色|文本颜色|按钮颜色|边框颜色|局部颜色)/i.test(text)
    && !/(主色|主题色|品牌色|配色|全局|整体)/i.test(text);
  const color = localColorEdit ? undefined : COLORS.find(([re]) => re.test(text));
  const accent = color?.[1] ?? inherit?.accent ?? "#6366f1";
  const accentName = color?.[2] ?? inherit?.accentName ?? "靛蓝(默认)";

  // 名称抽取:《XX》、"XX"、叫 XX / 名为 XX;通用 app 再从「做一个/实现 XX」中抽取对象名,失败则取类型默认名
  const quoted = text.match(/[《「"“']([^》」"”']{2,20})[》」"”']/)?.[1];
  const named = text.match(/(?:叫做?|名为|起名|叫)\s*([^\s,。,.]{2,20})/)?.[1];
  const object =
    kind === "app"
      ? text.match(
          /(?:做一个|做个|实现|开发|搭建|生成|创建|设计一个|设计|写一个|写个|来一个|来一款|来个|要一个|要个|搞个|弄个|画个|帮我做|帮我写)\s*(?:一个|个|一款|款|一套|套)?\s*([^\s,，。、:：!！?？;；,，]{2,18})/
        )?.[1]
      : undefined;
  // 迭代中只有显式「《XX》/名为 XX」才改名;文件路径或「重新生成 XX」不能覆盖原项目名
  const appName = quoted || named || (!inherit?.appName ? object : undefined) || inherit?.appName || DEFAULT_NAMES[kind][0];
  const tagline = inherit?.tagline ?? DEFAULT_NAMES[kind][1];

  return {
    kind,
    appName,
    tagline,
    prompt: text,
    accent,
    accentName,
    features: inherit?.features ?? DEFAULT_FEATURES[kind],
  };
}
