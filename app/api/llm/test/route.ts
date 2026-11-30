import { NextResponse } from "next/server";
import { ping } from "@/server/llm/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 验证指定模型(默认当前选中)的接口连通性;Key 仅服务端读取 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { id?: string };
  const result = await ping(body.id);
  return NextResponse.json(result);
}
