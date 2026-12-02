import { NextResponse } from "next/server";
import { getActiveRun, getProject, getRun, latestCheckpoint, listEngineerTaskBatches, listLlmCalls, listRuns, listRunSteps } from "@/server/repo";
import { resumeRun, stopRun } from "@/server/agents/machine/runner";
import type { RunBudgetPatch } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const project = getProject(id);
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 });
  const runId = new URL(req.url).searchParams.get("runId");
  const selected = runId ? getRun(runId) : undefined;
  if (runId && (!selected || selected.project_id !== id)) {
    return NextResponse.json({ error: "运行不属于该项目" }, { status: 404 });
  }
  return NextResponse.json({
    activeRun: getActiveRun(id) ?? null,
    runs: listRuns(id),
    run: selected ?? null,
    steps: selected ? listRunSteps(selected.id) : [],
    llmCalls: selected ? listLlmCalls(selected.id) : [],
    engineerTaskBatches: selected ? listEngineerTaskBatches(selected.id) : [],
    checkpoint: selected ? latestCheckpoint(selected.id) ?? null : null,
  });
}

export async function POST(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  if (!getProject(id)) return NextResponse.json({ error: "项目不存在" }, { status: 404 });
  const body = await req.json().catch(() => ({})) as {
    action?: "resume" | "stop";
    runId?: string;
    budgetPatch?: RunBudgetPatch;
  };
  const run = body.runId ? getRun(body.runId) : undefined;
  if (!run || run.project_id !== id) return NextResponse.json({ error: "运行不属于该项目" }, { status: 404 });

  if (body.action === "stop") {
    return NextResponse.json({ run: stopRun(run.id) ?? run });
  }
  if (body.action === "resume") {
    const result = await resumeRun(run.id, body.budgetPatch ?? {});
    return NextResponse.json(result, { status: result.status });
  }
  return NextResponse.json({ error: "不支持的运行操作" }, { status: 400 });
}
