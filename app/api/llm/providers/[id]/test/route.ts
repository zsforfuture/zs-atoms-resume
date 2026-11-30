import { NextResponse } from "next/server";
import { getProvider, recordTestResult } from "@/server/llm/store";
import { ping } from "@/server/llm/client";
import { protocolOf } from "@/server/llm/providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 连通性测试:Key 只在服务端读取并发起请求,永不经过前端 */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const provider = getProvider(id);
  if (!provider) return NextResponse.json({ error: "配置不存在" }, { status: 404 });

  const result = await ping({
    source: "database",
    name: provider.name,
    protocol: protocolOf(provider.kind),
    baseUrl: provider.base_url.replace(/\/$/, ""),
    apiKey: provider.api_key,
    model: provider.model,
  });
  recordTestResult(id, result.ok, result.detail);
  return NextResponse.json(result);
}
