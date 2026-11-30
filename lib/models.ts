/** 预置模型目录:只能选择,不支持自定义添加。API Key 通过本地环境变量提供。 */

export type ModelProtocol = "openai" | "anthropic";

export interface ModelDef {
  id: string;
  label: string;
  vendor: "DeepSeek" | "OpenAI" | "Anthropic";
  protocol: ModelProtocol;
  baseUrl: string;
  model: string;
  /** 存放 API Key 的环境变量名(服务器本地 .env.local) */
  envKey: string;
  /** 可选:通过该环境变量覆盖 baseUrl(代理 / 网关 / mock) */
  envBaseUrl: string;
}

export const MODEL_CATALOG: ModelDef[] = [
  {
    id: "deepseek-chat",
    label: "DeepSeek V3(对话)",
    vendor: "DeepSeek",
    protocol: "openai",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    envKey: "DEEPSEEK_API_KEY",
    envBaseUrl: "DEEPSEEK_BASE_URL",
  },
  {
    id: "deepseek-reasoner",
    label: "DeepSeek R1(推理)",
    vendor: "DeepSeek",
    protocol: "openai",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-reasoner",
    envKey: "DEEPSEEK_API_KEY",
    envBaseUrl: "DEEPSEEK_BASE_URL",
  },
  {
    id: "gpt-4o-mini",
    label: "GPT-4o mini",
    vendor: "OpenAI",
    protocol: "openai",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    envKey: "OPENAI_API_KEY",
    envBaseUrl: "OPENAI_BASE_URL",
  },
  {
    id: "gpt-4o",
    label: "GPT-4o",
    vendor: "OpenAI",
    protocol: "openai",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o",
    envKey: "OPENAI_API_KEY",
    envBaseUrl: "OPENAI_BASE_URL",
  },
  {
    id: "claude-haiku-4-5",
    label: "Claude Haiku 4.5",
    vendor: "Anthropic",
    protocol: "anthropic",
    baseUrl: "https://api.anthropic.com",
    model: "claude-haiku-4-5",
    envKey: "ANTHROPIC_API_KEY",
    envBaseUrl: "ANTHROPIC_BASE_URL",
  },
  {
    id: "claude-sonnet-4-5",
    label: "Claude Sonnet 4.5",
    vendor: "Anthropic",
    protocol: "anthropic",
    baseUrl: "https://api.anthropic.com",
    model: "claude-sonnet-4-5",
    envKey: "ANTHROPIC_API_KEY",
    envBaseUrl: "ANTHROPIC_BASE_URL",
  },
];

export const DEFAULT_MODEL_ID = "deepseek-chat";

export function findModel(id: string | null | undefined): ModelDef {
  return MODEL_CATALOG.find((m) => m.id === id) ?? MODEL_CATALOG.find((m) => m.id === DEFAULT_MODEL_ID)!;
}

/** 对外的模型视图:只暴露是否有 Key,绝不下发 Key 本身 */
export interface ModelView {
  id: string;
  label: string;
  vendor: string;
  model: string;
  configured: boolean;
}

export function toModelView(def: ModelDef): ModelView {
  return {
    id: def.id,
    label: def.label,
    vendor: def.vendor,
    model: def.model,
    configured: Boolean(process.env[def.envKey]?.trim()),
  };
}
