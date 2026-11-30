import { NextResponse } from "next/server";
import { getLlmConfig } from "@/server/llm/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const config = getLlmConfig();
  return NextResponse.json({
    configured: Boolean(config),
    engine: config ? "llm" : "builtin",
    baseUrl: config?.baseUrl ?? null,
    model: config?.model ?? null,
    hint: config
      ? "LLM 引擎已启用:需求分析由真实大模型驱动,失败自动回退内置引擎"
      : "当前为内置生成引擎(零配置)。配置 OPENAI_API_KEY 后启用真实 LLM",
  });
}
