import { chatStream } from "../../llm/client";
import type { ChatMessage, ChatStreamResult } from "../../llm/client";

/**
 * 执行器公共设施:
 * - execPerRun LLM 调用预算(成本保护)
 * - ExecError 可恢复失败(状态机据此重试 → 回滚 → 升级人工)
 */

export class ExecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExecError";
  }
}

/** 单轮 run 的 LLM 调用预算(防失控:重试 × 回滚 × 人工门逐步放大调用量);
 * 六角色全 LLM 时一轮基础 6 次调用,默认 30 次覆盖重试与返工余量 */
const MAX_LLM_CALLS = Number(process.env.ATOMS_MAX_LLM_CALLS ?? 30);

const llmCalls = new Map<string, number>();

export function resetLlmBudget(runId: string) {
  llmCalls.delete(runId);
}

export function llmCallsUsed(runId: string): number {
  return llmCalls.get(runId) ?? 0;
}

/** 带预算的流式 LLM 调用:onText/onThinking 实时吐字,结构校验仍在返回的全文上执行 */
export async function callLlmStream(
  runId: string,
  messages: ChatMessage[],
  opts?: Parameters<typeof chatStream>[1]
): Promise<ChatStreamResult> {
  const used = llmCalls.get(runId) ?? 0;
  if (used >= MAX_LLM_CALLS) {
    throw new ExecError(`本轮 LLM 调用已达预算上限(${MAX_LLM_CALLS} 次),为控制成本任务终止`);
  }
  llmCalls.set(runId, used + 1);
  return chatStream(messages, opts);
}

/** 从 LLM 输出中抽取首个 JSON 代码块或花括号片段,失败返回 null */
export function extractJson(raw: string): unknown {
  const block = raw.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1];
  const candidates = [block, raw].filter(Boolean) as string[];
  for (const c of candidates) {
    const start = c.indexOf("{");
    const end = c.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(c.slice(start, end + 1));
      } catch {
        /* 继续尝试下一个候选 */
      }
    }
  }
  return null;
}