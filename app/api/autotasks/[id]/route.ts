import { NextResponse } from "next/server";
import { deleteAutoTask, getAutoTask, updateAutoTask } from "@/server/repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** 更新任务:开关 / 频率 / 提示词 */
export async function PATCH(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  if (!getAutoTask(id)) return NextResponse.json({ error: "自动任务不存在" }, { status: 404 });
  const body = (await req.json().catch(() => ({}))) as { enabled?: boolean; frequency_min?: number; prompt?: string };
  const patch: { enabled?: number; frequency_min?: number; prompt?: string } = {};
  if (typeof body.enabled === "boolean") patch.enabled = body.enabled ? 1 : 0;
  if (body.prompt !== undefined) {
    const prompt = body.prompt.trim();
    if (!prompt) return NextResponse.json({ error: "任务提示词不能为空" }, { status: 400 });
    patch.prompt = prompt;
  }
  if (body.frequency_min !== undefined) {
    const freq = Number(body.frequency_min);
    if (!Number.isInteger(freq) || freq < 1 || freq > 60 * 24 * 30) {
      return NextResponse.json({ error: "频率需为 1~43200 之间的整数(分钟)" }, { status: 400 });
    }
    patch.frequency_min = freq;
  }
  return NextResponse.json({ task: updateAutoTask(id, patch) });
}

/** 删除任务(级联清理执行日志) */
export async function DELETE(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  if (!getAutoTask(id)) return NextResponse.json({ error: "自动任务不存在" }, { status: 404 });
  deleteAutoTask(id);
  return NextResponse.json({ ok: true });
}