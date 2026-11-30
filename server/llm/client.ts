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
  /** 流式语义下为首 token 超时;非流式为总超时 */
  timeoutMs?: number;
  temperature?: number;
  maxTokens?: number;
}

export interface ChatStreamResult {
  content: string;
  /** 推理模型的思考过程(reasoning_content / thinking 块),非推理模型为空串 */
  thinking: string;
  model: string;
  latencyMs: number;
}

interface ChatStreamOptions extends ChatOptions {
  onText?: (delta: string) => void;
  onThinking?: (delta: string) => void;
}

interface StreamCallbacks {
  onText?: (delta: string) => void;
  onThinking?: (delta: string) => void;
}

/** 首 token 之后任意 chunk 的间隔上限(空闲超时) */
const IDLE_TIMEOUT_MS = 15_000;
/** 单次流式调用的总时长硬上限 */
export const STREAM_TOTAL_TIMEOUT_MS = 120_000;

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

/**
 * 真 token 流式调用:two 协议均开 stream,onText/onThinking 实时吐字;
 * 代理或 mock 不转发流时自动降级为整段 JSON 单块输出(行为等价旧版)。
 */
export async function chatStream(
  messages: ChatMessage[],
  opts: ChatStreamOptions = {},
  llm?: ActiveLlm
): Promise<ChatStreamResult> {
  const config = llm ?? getActiveLlm();
  if (!config) throw new Error("LLM 未配置:请在 .env.local 中设置对应模型的 API Key");

  const { timeoutMs = 25_000, temperature = 0.7, maxTokens = 2000, onText, onThinking } = opts;
  const cbs: StreamCallbacks = { onText, onThinking };
  const controller = new AbortController();
  // 超时策略:首 token timeoutMs → 之后每 chunk 重置 15s 空闲 → 120s 总上限
  let idleTimer = setTimeout(() => controller.abort(), timeoutMs);
  let received = false;
  const touch = () => {
    received = true;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => controller.abort(), IDLE_TIMEOUT_MS);
  };
  const totalTimer = setTimeout(() => controller.abort(), STREAM_TOTAL_TIMEOUT_MS);
  const started = Date.now();

  try {
    const { content, thinking } =
      config.protocol === "anthropic"
        ? await anthropicStream(config, messages, temperature, maxTokens, controller.signal, touch, cbs)
        : await openAiStream(config, messages, temperature, maxTokens, controller.signal, touch, cbs);
    if (!content) throw new Error("LLM 返回为空");
    return { content, thinking, model: config.model, latencyMs: Date.now() - started };
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(received ? "LLM 流式响应超时(长时间无新内容)" : "LLM 请求超时(首 token 未返回)");
    }
    throw err;
  } finally {
    clearTimeout(idleTimer);
    clearTimeout(totalTimer);
  }
}

/** OpenAI 兼容(DeepSeek/GPT):SSE 逐行解析;reasoning_content 归入思考通道 */
async function openAiStream(
  config: ActiveLlm,
  messages: ChatMessage[],
  temperature: number,
  maxTokens: number,
  signal: AbortSignal,
  touch: () => void,
  cbs: StreamCallbacks
): Promise<{ content: string; thinking: string }> {
  const res = await fetch(`${config.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` },
    body: JSON.stringify({ model: config.model, messages, temperature, max_tokens: maxTokens, stream: true }),
    signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);

  if (!(res.headers.get("content-type") ?? "").includes("text/event-stream")) {
    // 兜底:网关未转发流,整段 JSON 视作单块(重走旧行为)
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const content = data.choices?.[0]?.message?.content?.trim() ?? "";
    if (content) {
      cbs.onText?.(content);
      touch();
    }
    return { content, thinking: "" };
  }

  const body = res.body;
  if (!body) throw new Error("LLM 响应缺少流式响应体");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let content = "";
  let thinking = "";
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      let chunk: { choices?: { delta?: { content?: string; reasoning_content?: string } }[] };
      try {
        chunk = JSON.parse(payload);
      } catch {
        continue;
      }
      const delta = chunk.choices?.[0]?.delta;
      if (!delta) continue;
      let hit = false;
      if (typeof delta.content === "string" && delta.content) {
        content += delta.content;
        cbs.onText?.(delta.content);
        hit = true;
      }
      if (typeof delta.reasoning_content === "string" && delta.reasoning_content) {
        thinking += delta.reasoning_content;
        cbs.onThinking?.(delta.reasoning_content);
        hit = true;
      }
      if (hit) touch();
    }
  }
  return { content: content.trim(), thinking: thinking.trim() };
}

/** Anthropic:event/data 双行 SSE;thinking_delta 归入思考通道 */
async function anthropicStream(
  config: ActiveLlm,
  messages: ChatMessage[],
  temperature: number,
  maxTokens: number,
  signal: AbortSignal,
  touch: () => void,
  cbs: StreamCallbacks
): Promise<{ content: string; thinking: string }> {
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
      stream: true,
    }),
    signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);

  if (!(res.headers.get("content-type") ?? "").includes("text/event-stream")) {
    // 兜底:非流式 JSON,text 块与 thinking 块分别归位
    const data = (await res.json()) as { content?: { type: string; text?: string; thinking?: string }[] };
    const parts = data.content ?? [];
    const content = parts
      .filter((c) => c.type === "text")
      .map((c) => c.text ?? "")
      .join("")
      .trim();
    const thinking = parts
      .filter((c) => c.type === "thinking")
      .map((c) => c.thinking ?? "")
      .join("")
      .trim();
    if (content) {
      cbs.onText?.(content);
      touch();
    }
    return { content, thinking };
  }

  const body = res.body;
  if (!body) throw new Error("LLM 响应缺少流式响应体");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let content = "";
  let thinking = "";
  let buffer = "";
  let eventName = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith("event:")) {
        eventName = trimmed.slice(6).trim();
        continue;
      }
      if (!trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload) continue;
      if (eventName === "error") throw new Error(`Anthropic 流错误:${payload.slice(0, 300)}`);
      let chunk: { type?: string; delta?: { type?: string; text?: string; thinking?: string } };
      try {
        chunk = JSON.parse(payload);
      } catch {
        continue;
      }
      if (chunk.type !== "content_block_delta") continue;
      let hit = false;
      if (chunk.delta?.type === "text_delta" && chunk.delta.text) {
        content += chunk.delta.text;
        cbs.onText?.(chunk.delta.text);
        hit = true;
      } else if (chunk.delta?.type === "thinking_delta" && chunk.delta.thinking) {
        thinking += chunk.delta.thinking;
        cbs.onThinking?.(chunk.delta.thinking);
        hit = true;
      }
      if (hit) touch();
    }
  }
  return { content: content.trim(), thinking: thinking.trim() };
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
