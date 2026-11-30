import { NextResponse } from "next/server";
import { createAutoTask, listAutoTaskLogs, listAutoTasks } from "@/server/repo";
import { ensureAutoScheduler } from "@/server/autoScheduler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 自动任务列表 + 最近执行日志(读取时顺带确保调度器运行) */
export async function GET() {
  ensureAutoScheduler();
  return NextResponse.json({ tasks: listAutoTasks(), logs: listAutoTaskLogs(50) });
}

export async function POST(req: Request) {
  ensureAutoScheduler();
  const body = (await req.json().catch(() => ({}))) as { prompt?: string; frequency_min?: number };
  const prompt = body.prompt?.trim();
  if (!prompt) return NextResponse.json({ error: "任务提示词不能为空" }, { status: 400 });
  if (prompt.length > 2000) return NextResponse.json({ error: "提示词过长(上限 2000 字)" }, { status: 400 });
  const freq = Number(body.frequency_min ?? 60);
  if (!Number.isInteger(freq) || freq < 1 || freq > 60 * 24 * 30) {
    return NextResponse.json({ error: "频率需为 1~43200 之间的整数(分钟)" }, { status: 400 });
  }
  return NextResponse.json({ task: createAutoTask(prompt, freq) }, { status: 201 });
}