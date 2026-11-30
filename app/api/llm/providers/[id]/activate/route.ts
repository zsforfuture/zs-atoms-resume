import { NextResponse } from "next/server";
import { activateProvider } from "@/server/llm/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!activateProvider(id)) return NextResponse.json({ error: "配置不存在" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
