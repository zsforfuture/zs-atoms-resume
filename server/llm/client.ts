import { findModel } from "@/lib/models";
import type { ModelDef, ModelProtocol } from "@/lib/models";
import { getSelectedModelId } from "./selection";

/**
 * 统一 LLM 访问层:
 * - 模型来自预置目录(lib/models.ts),当前选中项持久化在服务器
 * - API Key 只从服务器本地环境变量读取(.env.local),不入库、不下发
 * - 协议适配:OpenAI chat/completions 与 Anthropic messages
 */

export interface ActiveLlm {
  id: string;
  name: string;
  protocol: ModelProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
}

function resolve(def: ModelDef): ActiveLlm {
  return {
    id: def.id,
    name: def.label,
    protocol: def.protocol,
    baseUrl: (process.env[def.envBaseUrl]?.trim() || def.baseUrl).replace(/\/$/, ""),
    apiKey: process.env[def.envKey]?.trim() ?? "",
    model: def.model,
  };
}

/** 当前选中的模型;本地未配置 Key 时返回 null(流水线回退内置引擎) */
export function getActiveLlm(): ActiveLlm | null {
  const llm = resolve(findModel(getSelectedModelId()));
  return llm.apiKey ? llm : null;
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
  if (!config) throw new Error("LLM 未配置:请在 .env.local 中设置对应模型的 API Key");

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

/** 连通性自检:验证指定(或当前选中)模型的 Key、网络与可用性 */
export async function ping(modelId?: string): Promise<{ ok: boolean; detail: string; latencyMs?: number }> {
  const def = findModel(modelId ?? getSelectedModelId());
  const config = resolve(def);
  if (!config.apiKey) {
    return {
      ok: false,
      detail: `${def.label}:本地未配置 API Key。请在项目根目录 .env.local 添加 ${def.envKey}=你的密钥 并重启服务`,
    };
  }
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
      detail: `${def.label} 连接正常:${result.content.slice(0, 60)}`,
      latencyMs: result.latencyMs,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, detail: `${def.label} 连接失败:${detail.includes("aborted") ? "请求超时" : detail}` };
  }
}
