import { findModel } from "@/lib/models";
import type { ModelDef, ModelProtocol } from "@/lib/models";
import type { TokenUsage } from "@/lib/types";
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
  vendor: ModelDef["vendor"];
  protocol: ModelProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  supportsThinking: boolean;
  supportsStreamUsage: boolean;
  contextWindow: number;
}

function resolve(def: ModelDef): ActiveLlm {
  return {
    id: def.id,
    name: def.label,
    vendor: def.vendor,
    protocol: def.protocol,
    baseUrl: (process.env[def.envBaseUrl]?.trim() || def.baseUrl).replace(/\/$/, ""),
    apiKey: process.env[def.envKey]?.trim() ?? "",
    model: def.model,
    supportsThinking: Boolean(def.supportsThinking),
    supportsStreamUsage: Boolean(def.supportsStreamUsage),
    contextWindow: def.contextWindow,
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
  thinking: string;
  provider: string;
  model: string;
  usage: TokenUsage;
  ttftMs: number | null;
  latencyMs: number;
  thinkingTruncated: boolean;
}

interface ChatOptions {
  /** 流式语义下为首 token 超时;非流式为总超时 */
  timeoutMs?: number;
  /** 流式请求总时限;长代码生成可单独放宽,不影响普通对话 */
  totalTimeoutMs?: number;
  temperature?: number;
  maxTokens?: number;
  /** run 级预算/停止信号;与单请求超时分开归因 */
  signal?: AbortSignal;
}

export type ChatStreamResult = ChatResult;

interface ChatStreamOptions extends ChatOptions {
  onText?: (delta: string) => void;
  onThinking?: (delta: string) => void;
}

interface StreamCallbacks {
  onText?: (delta: string) => void;
  onThinking?: (delta: string) => void;
}

interface ProtocolResult {
  content: string;
  thinking: string;
  usage: TokenUsage | null;
  finishReason?: string | null;
}

/** 空正文保留供应商 finish_reason 与真实用量,避免推理耗尽被误报成普通空响应并按 0 计费 */
export class LlmEmptyResponseError extends Error {
  constructor(
    public readonly usage: TokenUsage | null,
    finishReason?: string | null,
    hasThinking = false
  ) {
    const reason = finishReason ? `(finish_reason=${finishReason})` : "";
    const detail = finishReason === "length"
      ? "已达到 max_tokens,正文尚未生成;请缩小上下文/拆分生成任务或提高输出预算"
      : hasThinking
        ? "仅返回了推理内容"
        : "供应商未返回正文";
    super(`LLM 返回为空${reason}:${detail}`);
    this.name = "LlmEmptyResponseError";
  }
}

function assertContent(result: ProtocolResult): void {
  if (!result.content) throw new LlmEmptyResponseError(result.usage, result.finishReason, Boolean(result.thinking));
}

export class LlmExternalAbortError extends Error {
  constructor() {
    super("LLM 请求已被运行控制器中止");
    this.name = "LlmExternalAbortError";
  }
}

/** 未收到任何模型内容的临时故障;只有此类错误允许在治理层自动补试,避免重复拼接流式正文。 */
export class LlmTransientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LlmTransientError";
  }
}

function transientBeforeOutput(err: unknown): boolean {
  if (err instanceof LlmEmptyResponseError || err instanceof LlmExternalAbortError) return false;
  const message = err instanceof Error ? err.message : String(err);
  return /HTTP (?:408|425|429|5\d\d)\b/i.test(message)
    || err instanceof TypeError
    || /fetch failed|network|ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|socket/i.test(message);
}

/** 首 token 之后任意 chunk 的间隔上限(空闲超时) */
const IDLE_TIMEOUT_MS = Number(process.env.ATOMS_LLM_IDLE_TIMEOUT_MS ?? 15_000);
/** 单次流式调用的总时长硬上限 */
export const STREAM_TOTAL_TIMEOUT_MS = Number(process.env.ATOMS_LLM_STREAM_TOTAL_TIMEOUT_MS ?? 120_000);

/** 无跨供应商统一 tokenizer 时,以 UTF-8 字节数做保守上限;展示会明确标记估算 */
export function estimateTextTokens(text: string): number {
  return text ? Math.max(1, Buffer.byteLength(text, "utf8")) : 0;
}

export function estimateMessagesTokens(messages: ChatMessage[]): number {
  return messages.reduce((sum, message) => sum + estimateTextTokens(message.content) + 4, 0);
}

export function estimateUsage(messages: ChatMessage[], content = "", thinking = ""): TokenUsage {
  const input = estimateMessagesTokens(messages);
  const output = estimateTextTokens(content) + estimateTextTokens(thinking);
  return { input, output, reasoning: 0, cachedInput: 0, total: input + output, source: "estimated" };
}

function emptyUsage(source: TokenUsage["source"] = "unavailable"): TokenUsage {
  return { input: 0, output: 0, reasoning: 0, cachedInput: 0, total: 0, source };
}

/** 网关能力按 baseUrl + model 缓存;仅明确的 include_usage 400 会关闭该能力 */
const streamUsageCapabilities = new Map<string, boolean>();

function openAiUsage(raw: unknown): TokenUsage | null {
  if (!raw || typeof raw !== "object") return null;
  const usage = raw as {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
    completion_tokens_details?: { reasoning_tokens?: number };
  };
  const input = Number(usage.prompt_tokens ?? 0);
  const output = Number(usage.completion_tokens ?? 0);
  const total = Number(usage.total_tokens ?? input + output);
  if (!input && !output && !total) return null;
  return {
    input,
    output,
    reasoning: Number(usage.completion_tokens_details?.reasoning_tokens ?? 0),
    cachedInput: Number(usage.prompt_tokens_details?.cached_tokens ?? 0),
    total,
    source: "provider",
  };
}

function anthropicBudget(config: ActiveLlm): number {
  if (!config.supportsThinking) return 0;
  return Math.max(1024, Number(process.env.ATOMS_THINKING_BUDGET_TOKENS ?? 1024));
}

function externalGuard(signal: AbortSignal | undefined, controller: AbortController): () => void {
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener("abort", abort, { once: true });
  return () => signal?.removeEventListener("abort", abort);
}

export async function chat(messages: ChatMessage[], opts: ChatOptions = {}, llm?: ActiveLlm): Promise<ChatResult> {
  const config = llm ?? getActiveLlm();
  if (!config) throw new Error("LLM 未配置:请在 .env.local 中设置对应模型的 API Key");

  const { timeoutMs = 30_000, temperature = 0.7, maxTokens = 2000 } = opts;
  const controller = new AbortController();
  const detach = externalGuard(opts.signal, controller);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();

  try {
    const result =
      config.protocol === "anthropic"
        ? await anthropicChat(config, messages, temperature, maxTokens, controller.signal)
        : await openAiChat(config, messages, temperature, maxTokens, controller.signal);
    assertContent(result);
    return {
      content: result.content,
      thinking: result.thinking,
      provider: config.vendor,
      model: config.model,
      usage: result.usage ?? estimateUsage(messages, result.content, result.thinking),
      ttftMs: null,
      latencyMs: Date.now() - started,
      thinkingTruncated: false,
    };
  } catch (err) {
    if (opts.signal?.aborted) throw new LlmExternalAbortError();
    throw err;
  } finally {
    clearTimeout(timer);
    detach();
  }
}

/** 真 token 流式调用;代理不转发流时降级为整段 JSON,仍统一返回 thinking 与 usage */
export async function chatStream(
  messages: ChatMessage[],
  opts: ChatStreamOptions = {},
  llm?: ActiveLlm
): Promise<ChatStreamResult> {
  const config = llm ?? getActiveLlm();
  if (!config) throw new Error("LLM 未配置:请在 .env.local 中设置对应模型的 API Key");

  const {
    timeoutMs = 25_000,
    totalTimeoutMs = STREAM_TOTAL_TIMEOUT_MS,
    temperature = 0.7,
    maxTokens = 2000,
    onText,
    onThinking,
  } = opts;
  const cbs: StreamCallbacks = { onText, onThinking };
  const controller = new AbortController();
  const detach = externalGuard(opts.signal, controller);
  let received = false;
  let ttftMs: number | null = null;
  let timeoutDetail = "LLM 请求超时(首 token 未返回)";
  const started = Date.now();
  let idleTimer = setTimeout(() => controller.abort(), timeoutMs);
  const touch = () => {
    if (!received) ttftMs = Date.now() - started;
    received = true;
    timeoutDetail = "LLM 流式响应超时(长时间无新内容)";
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timeoutDetail = "LLM 流式响应超时(长时间无新内容)";
      controller.abort();
    }, IDLE_TIMEOUT_MS);
  };
  const totalTimer = setTimeout(() => {
    timeoutDetail = "LLM 流式响应超时(达到单请求总上限)";
    controller.abort();
  }, totalTimeoutMs);

  try {
    const result =
      config.protocol === "anthropic"
        ? await anthropicStream(config, messages, temperature, maxTokens, controller.signal, touch, cbs)
        : await openAiStream(config, messages, temperature, maxTokens, controller.signal, touch, cbs);
    assertContent(result);
    return {
      content: result.content,
      thinking: result.thinking,
      provider: config.vendor,
      model: config.model,
      usage: result.usage ?? estimateUsage(messages, result.content, result.thinking),
      ttftMs,
      latencyMs: Date.now() - started,
      thinkingTruncated: false,
    };
  } catch (err) {
    if (opts.signal?.aborted) throw new LlmExternalAbortError();
    if (controller.signal.aborted) {
      if (!received) throw new LlmTransientError(timeoutDetail);
      throw new Error(timeoutDetail);
    }
    if (!received && transientBeforeOutput(err)) throw new LlmTransientError(err instanceof Error ? err.message : String(err));
    throw err;
  } finally {
    clearTimeout(idleTimer);
    clearTimeout(totalTimer);
    detach();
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
): Promise<ProtocolResult> {
  const request = async (includeUsage: boolean) =>
    fetch(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({
        model: config.model,
        messages,
        temperature,
        max_tokens: maxTokens,
        stream: true,
        ...(includeUsage ? { stream_options: { include_usage: true } } : {}),
      }),
      signal,
    });

  const capabilityKey = `${config.baseUrl}\n${config.model}`;
  let includeUsage = streamUsageCapabilities.get(capabilityKey) ?? config.supportsStreamUsage;
  let res = await request(includeUsage);
  if (!res.ok && res.status === 400 && includeUsage) {
    const detail = await res.text().catch(() => "");
    if (/stream_options|include_usage|unknown|unsupported|不支持/i.test(detail)) {
      includeUsage = false;
      streamUsageCapabilities.set(capabilityKey, false);
      res = await request(false);
    } else {
      throw new Error(`HTTP 400: ${detail.slice(0, 300)}`);
    }
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);
  if (includeUsage) streamUsageCapabilities.set(capabilityKey, true);

  if (!(res.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const data = (await res.json()) as {
      choices?: { message?: { content?: string; reasoning_content?: string }; finish_reason?: string | null }[];
      usage?: unknown;
    };
    const choice = data.choices?.[0];
    const content = choice?.message?.content?.trim() ?? "";
    const thinking = choice?.message?.reasoning_content?.trim() ?? "";
    if (content) cbs.onText?.(content);
    if (thinking) cbs.onThinking?.(thinking);
    if (content || thinking) touch();
    return { content, thinking, usage: openAiUsage(data.usage), finishReason: choice?.finish_reason ?? null };
  }

  const body = res.body;
  if (!body) throw new Error("LLM 响应缺少流式响应体");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let content = "";
  let thinking = "";
  let usage: TokenUsage | null = null;
  let finishReason: string | null = null;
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
      let chunk: {
        choices?: { delta?: { content?: string; reasoning_content?: string }; finish_reason?: string | null }[];
        usage?: unknown;
      };
      try {
        chunk = JSON.parse(payload);
      } catch {
        continue;
      }
      // 最终 usage chunk 的 choices 可能为空,必须早于 delta 判断读取
      usage = openAiUsage(chunk.usage) ?? usage;
      const choice = chunk.choices?.[0];
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      const delta = choice?.delta;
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
  return { content: content.trim(), thinking: thinking.trim(), usage, finishReason };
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
): Promise<ProtocolResult> {
  const url = `${config.baseUrl}${config.baseUrl.endsWith("/v1") ? "" : "/v1"}/messages`;
  const system = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n");
  const thinkingBudget = anthropicBudget(config);
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": config.apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: config.model,
      max_tokens: maxTokens + thinkingBudget,
      temperature: thinkingBudget ? 1 : temperature,
      ...(system ? { system } : {}),
      ...(thinkingBudget ? { thinking: { type: "enabled", budget_tokens: thinkingBudget } } : {}),
      messages: messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: m.content })),
      stream: true,
    }),
    signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);

  if (!(res.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const data = (await res.json()) as {
      content?: { type: string; text?: string; thinking?: string }[];
      usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number };
    };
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
    if (content) cbs.onText?.(content);
    if (thinking) cbs.onThinking?.(thinking);
    if (content || thinking) touch();
    const input = Number(data.usage?.input_tokens ?? 0);
    const output = Number(data.usage?.output_tokens ?? 0);
    const usage = input || output ? { ...emptyUsage("provider"), input, output, total: input + output } : null;
    if (usage) usage.cachedInput = Number(data.usage?.cache_read_input_tokens ?? 0);
    return { content, thinking, usage };
  }

  const body = res.body;
  if (!body) throw new Error("LLM 响应缺少流式响应体");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let content = "";
  let thinking = "";
  let buffer = "";
  let eventName = "";
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedInput = 0;
  let hasUsage = false;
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
      let chunk: {
        type?: string;
        message?: { usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number } };
        usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number };
        delta?: { type?: string; text?: string; thinking?: string };
      };
      try {
        chunk = JSON.parse(payload);
      } catch {
        continue;
      }
      if (chunk.type === "message_start") {
        const usage = chunk.message?.usage;
        inputTokens = Number(usage?.input_tokens ?? inputTokens);
        outputTokens = Number(usage?.output_tokens ?? outputTokens);
        cachedInput = Number(usage?.cache_read_input_tokens ?? cachedInput);
        hasUsage = Boolean(usage) || hasUsage;
        continue;
      }
      if (chunk.type === "message_delta") {
        // Anthropic 流式 output_tokens 是累计值,对账更新而不是逐块累加
        outputTokens = Number(chunk.usage?.output_tokens ?? outputTokens);
        inputTokens = Number(chunk.usage?.input_tokens ?? inputTokens);
        cachedInput = Number(chunk.usage?.cache_read_input_tokens ?? cachedInput);
        hasUsage = Boolean(chunk.usage) || hasUsage;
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
  const usage = hasUsage
    ? { ...emptyUsage("provider"), input: inputTokens, output: outputTokens, cachedInput, total: inputTokens + outputTokens }
    : null;
  return { content: content.trim(), thinking: thinking.trim(), usage };
}

async function openAiChat(
  config: ActiveLlm,
  messages: ChatMessage[],
  temperature: number,
  maxTokens: number,
  signal: AbortSignal
): Promise<ProtocolResult> {
  const res = await fetch(`${config.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` },
    body: JSON.stringify({ model: config.model, messages, temperature, max_tokens: maxTokens }),
    signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);
  const data = (await res.json()) as {
    choices?: { message?: { content?: string; reasoning_content?: string }; finish_reason?: string | null }[];
    usage?: unknown;
  };
  const choice = data.choices?.[0];
  return {
    content: choice?.message?.content?.trim() ?? "",
    thinking: choice?.message?.reasoning_content?.trim() ?? "",
    usage: openAiUsage(data.usage),
    finishReason: choice?.finish_reason ?? null,
  };
}

async function anthropicChat(
  config: ActiveLlm,
  messages: ChatMessage[],
  temperature: number,
  maxTokens: number,
  signal: AbortSignal
): Promise<ProtocolResult> {
  const url = `${config.baseUrl}${config.baseUrl.endsWith("/v1") ? "" : "/v1"}/messages`;
  const system = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n");
  const thinkingBudget = anthropicBudget(config);
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": config.apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: config.model,
      max_tokens: maxTokens + thinkingBudget,
      temperature: thinkingBudget ? 1 : temperature,
      ...(system ? { system } : {}),
      ...(thinkingBudget ? { thinking: { type: "enabled", budget_tokens: thinkingBudget } } : {}),
      messages: messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: m.content })),
    }),
    signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);
  const data = (await res.json()) as {
    content?: { type: string; text?: string; thinking?: string }[];
    usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number };
  };
  const parts = data.content ?? [];
  const input = Number(data.usage?.input_tokens ?? 0);
  const output = Number(data.usage?.output_tokens ?? 0);
  const usage = input || output ? { ...emptyUsage("provider"), input, output, total: input + output } : null;
  if (usage) usage.cachedInput = Number(data.usage?.cache_read_input_tokens ?? 0);
  return {
    content: parts
      .filter((c) => c.type === "text")
      .map((c) => c.text ?? "")
      .join("")
      .trim(),
    thinking: parts
      .filter((c) => c.type === "thinking")
      .map((c) => c.thinking ?? "")
      .join("")
      .trim(),
    usage,
  };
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
