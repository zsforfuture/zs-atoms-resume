import { NextResponse } from "next/server";
import {
  deleteProject,
  getActiveRun,
  getGroup,
  getProject,
  listAppFiles,
  listArtifacts,
  listMessages,
  setProjectGroup,
} from "@/server/repo";
import { recoverStaleRuns } from "@/server/agents/machine/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, ctx: Ctx) {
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

/** 移动项目到分组(group_id 为 null 表示未分组) */
export async function PATCH(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  if (!getProject(id)) return NextResponse.json({ error: "项目不存在" }, { status: 404 });
  const body = (await req.json().catch(() => ({}))) as { group_id?: string | null };
  const { group_id = null } = body;
  if (group_id !== null && !getGroup(group_id)) {
    return NextResponse.json({ error: "目标分组不存在" }, { status: 400 });
  }
  return NextResponse.json({ project: setProjectGroup(id, group_id) });
}

/** 删除项目(级联清理消息/产物/文件/运行记录) */
export async function DELETE(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  if (!getProject(id)) return NextResponse.json({ error: "项目不存在" }, { status: 404 });
  deleteProject(id);
  return NextResponse.json({ ok: true });
}