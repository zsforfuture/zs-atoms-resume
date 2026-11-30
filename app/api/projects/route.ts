import { NextResponse } from "next/server";
import { addMessage, createProject, getGroup, listProjects } from "@/server/repo";
import { runPipeline } from "@/server/agents/pipeline";
import { getActiveLlm } from "@/server/llm/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ projects: listProjects() });
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { prompt?: string; group_id?: string | null };
  const prompt = body.prompt?.trim();
  if (!prompt) return NextResponse.json({ error: "prompt 不能为空" }, { status: 400 });
  if (prompt.length > 2000) return NextResponse.json({ error: "prompt 过长(上限 2000 字)" }, { status: 400 });

  const groupId = body.group_id ?? null;
  if (groupId !== null && !getGroup(groupId)) {
    return NextResponse.json({ error: "目标分组不存在" }, { status: 400 });
  }

  const engine = getActiveLlm() ? "llm" : "builtin";
  const project = createProject(prompt, engine, groupId);
  addMessage(project.id, "user", prompt);

  // 后台启动 SOP 流水线(单进程 Node 服务器,事件经 SSE 推送)
  void runPipeline(project.id, prompt).catch((err) => console.error("pipeline error", err));

  return NextResponse.json({ project }, { status: 201 });
}
