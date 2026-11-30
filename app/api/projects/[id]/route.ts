import { NextResponse } from "next/server";
import { getActiveRun, getProject, listAppFiles, listArtifacts, listMessages } from "@/server/repo";
import { recoverStaleRuns } from "@/server/agents/machine/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const project = getProject(id);
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 });
  // 进程中断恢复:检测残留活跃任务并从检查点续跑(或按人工门超时策略推进)
  await recoverStaleRuns(id);
  return NextResponse.json({
    project,
    messages: listMessages(id),
    artifacts: listArtifacts(id),
    files: listAppFiles(id),
    activeRun: getActiveRun(id) ?? null,
  });
}