import { NextResponse } from "next/server";
import { getActiveRun, getProject, listRuns } from "@/server/repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 状态机快照:当前活跃 run 与历史 run 列表 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const project = getProject(id);
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 });
  return NextResponse.json({ activeRun: getActiveRun(id) ?? null, runs: listRuns(id) });
}