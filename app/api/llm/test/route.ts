import { NextResponse } from "next/server";
import { ping } from "@/server/llm/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** LLM 连通性自检 */
export async function POST() {
  const result = await ping();
  return NextResponse.json(result, { status: result.ok ? 200 : 200 });
}
