import { chatStream, getActiveLlm } from "../../llm/client";
import type { ChatMessage, ChatStreamResult } from "../../llm/client";
import { callGovernedLlm } from "../machine/runControl";
import { getRun } from "../../repo";
import type { ExecutorContext } from "../machine/types";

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

/** 兼容旧的只读调用;权威计数已迁移到 SQLite runs 表 */
export function llmCallsUsed(runId: string): number {
  return getRun(runId)?.llm_call_count ?? 0;
}

/** 带持久化硬预算的流式 LLM 调用;预算/停止错误不会被当作普通 ExecError */
export async function callLlmStream(
  runId: string,
  messages: ChatMessage[],
  opts?: Parameters<typeof chatStream>[1]
): Promise<ChatStreamResult> {
  return callGovernedLlm(runId, messages, opts);
}

/**
 * 思考→生成两段式的「思考阶段」:LLM 先输出内部思考,全部进入思维通道(用户可见可折叠)。
 * 已配置 LLM 时失败必须交状态机处理,不能吞错后伪装成已完成规划;仅无 LLM 时走内置兜底。
 * 调用前必须已 ctx.stream.start(),思考增量才会随现场流推送并被持久化。
 */
export async function thinkPhase(
  ctx: ExecutorContext,
  system: string,
  userContent: string,
  maxTokens = 1600
): Promise<string> {
  if (!getActiveLlm()) return "";
  ctx.stream.phase("thinking");
  const { content } = await callLlmStream(
    ctx.run.id,
    [
      { role: "system", content: system },
      { role: "user", content: userContent },
    ],
    { maxTokens, timeoutMs: 45_000, temperature: 0.6, onThinking: (d) => ctx.stream.thinking(d) }
  );
  return content?.trim() ?? "";
}

/** 需求上下文:总需求 + 本轮增量指令 + 历史对话,各执行器统一注入(修复迭代忘上下文的问题) */
export function requirementContext(ctx: ExecutorContext): string {
  const parts = [`项目总需求:${ctx.project.prompt}`];
  if (ctx.spec.instruction) parts.push(`本轮指令:${ctx.spec.instruction}`);
  if (ctx.history) parts.push(ctx.history);
  return parts.join("\n\n");
}

/** 把内部思考拼入生成阶段的输入,供模型参考(上限 3000 字) */
export function withThinking(prefix: string, thinking: string): string {
  const text = thinking?.trim();
  return text ? `${prefix}${text.slice(0, 3000)}` : "";
}

/**
 * 从 LLM 产物提炼一句实质摘要(跳过标题/代码块/表格/JSON),
 * 供团队动态展示「本次真实结论」,替代写死的模板话术。
 */
export function summarize(content: string, max = 90): string {
  let inFence = false;
  for (const raw of content.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !line) continue;
    if (line.startsWith("#") || line.startsWith("|") || line.startsWith("{") || line.startsWith("}")) continue;
    const text = line
      .replace(/^[-*>\s]+/, "")
      .replace(/^\d+[.、)]\s*/, "")
      .replace(/\*\*/g, "")
      .trim();
    if (text.length < 6) continue;
    return text.length > max ? `${text.slice(0, max)}…` : text;
  }
  return "";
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