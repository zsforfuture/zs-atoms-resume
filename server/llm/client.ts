import { getActiveProvider } from "./store";
import { protocolOf } from "./providers";
import type { Protocol } from "./providers";

/**
 * 统一 LLM 访问层:
 * - 优先使用数据库中 is_active 的 Provider(多厂商、可切换)
 * - 无配置时回退到环境变量 OPENAI_*(OpenAI 兼容),仍无则由内置引擎接管
 * - 协议适配:OpenAI chat/completions 与 Anthropic messages
 */

export interface ActiveLlm {
  source: "database" | "env";
  name: string;
  protocol: Protocol;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export function getActiveLlm(): ActiveLlm | null {
  const provider = getActiveProvider();
  if (provider) {
    return {
      source: "database",
      name: provider.name,
      protocol: protocolOf(provider.kind),
      baseUrl: provider.base_url.replace(/\/$/, ""),
      apiKey: provider.api_key,
      model: provider.model,
    };
  }
  const envKey = process.env.OPENAI_API_KEY?.trim();
  if (envKey) {
    return {
      source: "env",
      name: "环境变量配置",
      protocol: "openai",
      baseUrl: (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, ""),
      apiKey: envKey,
      model: process.env.OPENAI_MODEL || "gpt-4o-mini",
    };
  }
  return null;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatResult {
  content: string;
  model: string;
  latencyMs: number;
}

interface ChatOptions {
  timeoutMs?: number;
  temperature?: number;
  maxTokens?: number;
}

export async function chat(messages: ChatMessage[], opts: ChatOptions = {}, llm?: ActiveLlm): Promise<ChatResult> {
  const config = llm ?? getActiveLlm();
  if (!config) throw new Error("LLM 未配置:请在「模型设置」中添加 Provider");

  const { timeoutMs = 30_000, temperature = 0.7, maxTokens = 2000 } = opts;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();

  try {
    const content =
      config.protocol === "anthropic"
        ? await anthropicChat(config, messages, temperature, maxTokens, controller.signal)
        : await openAiChat(config, messages, temperature, maxTokens, controller.signal);
    if (!content) throw new Error("LLM 返回为空");
    return { content, model: config.model, latencyMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

async function openAiChat(
  config: ActiveLlm,
  messages: ChatMessage[],
  temperature: number,
  maxTokens: number,
  signal: AbortSignal
): Promise<string> {
  const res = await fetch(`${config.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` },
    body: JSON.stringify({ model: config.model, messages, temperature, max_tokens: maxTokens }),
    signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return data.choices?.[0]?.message?.content?.trim() ?? "";
}

async function anthropicChat(
  config: ActiveLlm,
  messages: ChatMessage[],
  temperature: number,
  maxTokens: number,
  signal: AbortSignal
): Promise<string> {
  // base 兼容两种填法:https://api.anthropic.com 或 .../v1
  const url = `${config.baseUrl}${config.baseUrl.endsWith("/v1") ? "" : "/v1"}/messages`;
  const system = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n");
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": config.apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: config.model,
      max_tokens: maxTokens,
      temperature,
      ...(system ? { system } : {}),
      messages: messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: m.content })),
    }),
    signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);
  const data = (await res.json()) as { content?: { type: string; text?: string }[] };
  return (data.content ?? [])
    .filter((c) => c.type === "text")
    .map((c) => c.text ?? "")
    .join("")
    .trim();
}

/** 连通性自检:验证 Key、网络、模型可用性 */
export async function ping(llm?: ActiveLlm): Promise<{ ok: boolean; detail: string; latencyMs?: number }> {
  const config = llm ?? getActiveLlm();
  if (!config) return { ok: false, detail: "未配置任何 LLM,当前使用内置生成引擎" };
  try {
    const result = await chat(
      [
        { role: "system", content: "You are a health-check probe. Reply with exactly: pong" },
        { role: "user", content: "ping" },
      ],
      { timeoutMs: 20_000, maxTokens: 16, temperature: 0 },
      config
    );
    return {
      ok: true,
      detail: `${config.name} · ${config.model} 响应正常:${result.content.slice(0, 60)}`,
      latencyMs: result.latencyMs,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, detail: `${config.name} 连接失败:${detail.includes("aborted") ? "请求超时" : detail}` };
  }
}
