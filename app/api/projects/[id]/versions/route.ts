import { NextResponse } from "next/server";
import { getActiveRun, getProject, listAppVersions, saveAppVersion } from "@/server/repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 版本列表(项目级历史快照,支撑查看/手动保存/回退;与 run 内检查点机制分表独立) */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!getProject(id)) return NextResponse.json({ error: "项目不存在" }, { status: 404 });
  return NextResponse.json({ versions: listAppVersions(id) });
}

/** 手动保存当前版本快照;构建中拒绝(文件所有权在 run,防竞态) */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const project = getProject(id);
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 });
  if (getActiveRun(id) || project.status === "building") {
    return NextResponse.json({ error: "AI 团队正在工作中,请等待本轮构建完成后再保存版本" }, { status: 409 });
  }
  const body = (await req.json().catch(() => ({}))) as { title?: string };
  const title = typeof body.title === "string" ? body.title.trim() : "";
  if (!title) return NextResponse.json({ error: "缺少版本标题" }, { status: 400 });
  if (title.length > 80) return NextResponse.json({ error: "版本标题最长 80 字" }, { status: 400 });
  const version = saveAppVersion(id, { title });
  return NextResponse.json({ version, versions: listAppVersions(id) });
}