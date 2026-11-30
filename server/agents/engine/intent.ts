/** 需求理解:从自然语言 prompt 中抽取应用类型、名称、主题色等结构化参数(确定性规则引擎) */

export type AppKind = "todo" | "notes" | "landing";

export interface AppSpec {
  kind: AppKind;
  appName: string;
  tagline: string;
  prompt: string;
  accent: string;
  accentName: string;
  features: string[];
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
};

const DEFAULT_FEATURES: Record<AppKind, string[]> = {
  todo: ["任务的新增、完成与删除", "按状态筛选任务", "完成进度可视化", "本地数据持久化"],
  notes: ["笔记的创建、编辑与删除", "全文搜索", "自动保存与字数统计", "本地数据持久化"],
  landing: ["品牌化 Hero 区", "产品特性展示", "数据与口碑背书", "订阅表单(本地保存)"],
};

/**
 * 增量迭代友好:当新指令未提及产品形态/名称/主题色时,继承上一轮 spec。
 * inherit 传 null 可强制不继承(旧调用方不变)。
 */
export function buildSpec(prompt: string, inherit?: Partial<AppSpec> | null): AppSpec {
  const text = prompt.trim();

  const kind = KIND_RULES.find(([, re]) => re.test(text))?.[0] ?? inherit?.kind ?? "todo";

  const color = COLORS.find(([re]) => re.test(text));
  const accent = color?.[1] ?? inherit?.accent ?? "#6366f1";
  const accentName = color?.[2] ?? inherit?.accentName ?? "靛蓝(默认)";

  // 名称抽取:《XX》、"XX"、叫 XX / 名为 XX,失败则继承或取类型默认名
  const quoted = text.match(/[《「"“']([^》」"”']{2,20})[》」"”']/)?.[1];
  const named = text.match(/(?:叫做?|名为|起名|叫)\s*([^\s,。,.]{2,20})/)?.[1];
  const appName = quoted || named || inherit?.appName || DEFAULT_NAMES[kind][0];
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
