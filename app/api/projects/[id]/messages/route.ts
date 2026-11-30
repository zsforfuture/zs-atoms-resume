import { NextResponse } from "next/server";
import { addMessage, getProject, setProjectStatus } from "@/server/repo";
import { publish } from "@/server/events";
import { runPipeline } from "@/server/agents/pipeline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 追加用户指令并触发新一轮构建(迭代能力的基础路径) */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const project = getProject(id);
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 });
  if (project.status === "building") {
    return NextResponse.json({ error: "AI 团队正在工作中,请等待本轮构建完成" }, { status: 409 });
  }

  const body = (await req.json().catch(() => ({}))) as { content?: string };
  const content = body.content?.trim();
  if (!content) return NextResponse.json({ error: "内容不能为空" }, { status: 400 });

  const message = addMessage(id, "user", content);
  publish(id, { kind: "message", message });

  setProjectStatus(id, "building");
  void runPipeline(id, content).catch((err) => console.error("pipeline error", err));

  return NextResponse.json({ message }, { status: 201 });
}
