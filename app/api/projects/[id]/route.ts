import { NextResponse } from "next/server";
import { getProject, listAppFiles, listArtifacts, listMessages } from "@/server/repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const project = getProject(id);
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 });
  return NextResponse.json({
    project,
    messages: listMessages(id),
    artifacts: listArtifacts(id),
    files: listAppFiles(id),
  });
}
