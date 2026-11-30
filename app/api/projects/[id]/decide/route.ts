import { NextResponse } from "next/server";
import { submitDecision } from "@/server/agents/machine/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 人工确认门决策:approve 继续 / reject + 反馈 回退重做 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as {
    decision?: "approve" | "reject";
    feedback?: string;
    gate?: string;
  };
  if (body.decision !== "approve" && body.decision !== "reject") {
    return NextResponse.json({ error: "decision 必须是 approve 或 reject" }, { status: 400 });
  }
  const res = await submitDecision(id, body.decision, body.feedback ?? "");
  if (!res.ok) return NextResponse.json({ error: res.error || "决策失败" }, { status: 409 });
  return NextResponse.json({ ok: true });
}