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
  const body = (await req.json().catch(() => ({}))) as {
    prompt?: string;
    group_id?: string | null;
    attachments?: { name?: string; text?: string }[];
  };
  const basePrompt = body.prompt?.trim() ?? "";

  // 附件:文本已在 /api/files 解析,此处仅做边界校验后拼入需求上下文
  const attachments = (Array.isArray(body.attachments) ? body.attachments : [])
    .filter((a) => a?.name && a?.text)
    .slice(0, 5)
    .map((a) => ({ name: String(a.name).slice(0, 120), text: String(a.text).slice(0, 20_000) }));

  if (!basePrompt && attachments.length === 0) {
    return NextResponse.json({ error: "prompt 不能为空" }, { status: 400 });
  }
  if (basePrompt.length > 2000) return NextResponse.json({ error: "prompt 过长(上限 2000 字)" }, { status: 400 });

  const attachSection = attachments.map((a) => `\n\n【附件:${a.name}】\n${a.text}`).join("");
  const prompt = (basePrompt || "请阅读以下附件内容,理解其中的需求并完成实现。") + attachSection;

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
