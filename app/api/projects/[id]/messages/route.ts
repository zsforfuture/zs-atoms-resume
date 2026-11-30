import { NextResponse } from "next/server";
import { handleUserMessage } from "@/server/agents/machine/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 追加用户指令:空闲时启动新 run(迭代);等待确认门期间视为驳回 + 反馈 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { content?: string };
  const content = body.content?.trim();
  if (!content) return NextResponse.json({ error: "内容不能为空" }, { status: 400 });

  const res = await handleUserMessage(id, content);
  if ("error" in res) {
    const status = res.error === "项目不存在" ? 404 : 409;
    return NextResponse.json({ error: res.error }, { status });
  }
  return NextResponse.json({ message: res.message }, { status: 201 });
}