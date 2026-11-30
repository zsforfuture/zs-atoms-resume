import { NextResponse } from "next/server";
import { getActiveLlm } from "@/server/llm/client";
import { listSafeProviders } from "@/server/llm/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const active = getActiveLlm();
  return NextResponse.json({
    configured: Boolean(active),
    engine: active ? "llm" : "builtin",
    name: active?.name ?? null,
    model: active?.model ?? null,
    protocol: active?.protocol ?? null,
    source: active?.source ?? null,
    providerCount: listSafeProviders().length,
    hint: active
      ? `LLM 引擎已启用:${active.name} · ${active.model}(需求分析由真实大模型驱动,失败自动回退内置引擎)`
      : "当前为内置生成引擎(零配置)。在「模型设置」中添加 Provider 后启用真实 LLM",
  });
}
