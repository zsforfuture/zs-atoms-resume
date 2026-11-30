/** Provider 类型与预设:新增厂商只需在这里加一条预设 */

export type ProviderKind = "openai" | "anthropic" | "deepseek" | "custom";
export type Protocol = "openai" | "anthropic";

export interface LlmProvider {
  id: string;
  name: string;
  kind: ProviderKind;
  base_url: string;
  api_key: string;
  model: string;
  is_active: number;
  last_test_at: string | null;
  last_test_ok: number | null;
  last_test_detail: string | null;
  created_at: string;
  updated_at: string;
}

/** 对外返回的脱敏视图:绝不下发完整 API Key */
export type SafeProvider = Omit<LlmProvider, "api_key"> & {
  has_api_key: boolean;
  key_preview: string;
};

export function toSafeProvider(p: LlmProvider): SafeProvider {
  const { api_key, ...rest } = p;
  return {
    ...rest,
    has_api_key: Boolean(api_key),
    key_preview: api_key ? `${api_key.slice(0, 3)}••••••${api_key.slice(-4)}` : "",
  };
}

export function protocolOf(kind: ProviderKind): Protocol {
  return kind === "anthropic" ? "anthropic" : "openai";
}

export const PRESETS: Record<
  Exclude<ProviderKind, "custom">,
  { label: string; baseUrl: string; model: string; protocol: Protocol; doc: string }
> = {
  openai: {
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    protocol: "openai",
    doc: "GPT 系列,OpenAI 兼容协议",
  },
  anthropic: {
    label: "Anthropic",
    baseUrl: "https://api.anthropic.com",
    model: "claude-haiku-4-5",
    protocol: "anthropic",
    doc: "Claude 系列,Messages 协议",
  },
  deepseek: {
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    protocol: "openai",
    doc: "DeepSeek 系列,OpenAI 兼容协议",
  },
};

export const CUSTOM_PRESET = {
  label: "自定义(OpenAI 兼容)",
  doc: "任意 OpenAI 兼容服务:Moonshot、通义、智谱、Ollama、vLLM、OneAPI 网关等",
};
