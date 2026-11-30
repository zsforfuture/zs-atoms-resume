import { NextResponse } from "next/server";
import { getAutoTask } from "@/server/repo";
import { runAutoTask } from "@/server/autoScheduler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 立即执行一次自动任务(不等流水线结束,日志异步定稿) */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!getAutoTask(id)) return NextResponse.json({ error: "自动任务不存在" }, { status: 404 });
  const result = await runAutoTask(id);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 500 });
  return NextResponse.json({ ok: true, logId: result.logId });
}