import {
  addMessage,
  createAutoTaskLog,
  createProject,
  getActiveRun,
  getAutoTask,
  getProject,
  listAppFiles,
  listArtifacts,
  listAutoTaskLogs,
  listAutoTasks,
  listRuns,
  setProjectStatus,
  updateAutoTask,
  updateAutoTaskLog,
} from "./repo";
import { getActiveLlm } from "./llm/client";
import { runPipeline } from "./agents/pipeline";
import { terminateRun } from "./agents/machine/runControl";
import { now } from "./db";
import { defaultRunBudgetPolicy } from "@/lib/types";

/** 单进程自动任务调度;run 的持久化预算是唯一超时权威 */
const TICK_MS = 30_000;
const RUN_TIMEOUT_MS = defaultRunBudgetPolicy().maxRuntimeMs;

export function ensureAutoScheduler(): void {
  const g = globalThis as unknown as { __atomsAutoScheduler?: ReturnType<typeof setInterval> };
  if (g.__atomsAutoScheduler) return;
  g.__atomsAutoScheduler = setInterval(() => {
    void tick().catch((err) => console.error("auto scheduler tick error", err));
  }, TICK_MS);
  void tick().catch((err) => console.error("auto scheduler initial tick error", err));
}

async function tick(): Promise<void> {
  await finalizeRunningLogs();
  const due = listAutoTasks().filter((task) => task.enabled === 1 && isDue(task.last_run_at, task.frequency_min));
  for (const task of due) await runAutoTask(task.id);
}

function isDue(lastRunAt: string | null, frequencyMin: number): boolean {
  if (!lastRunAt) return true;
  return Date.now() - Date.parse(lastRunAt) >= frequencyMin * 60_000;
}

function runSummary(projectId: string): string {
  const run = listRuns(projectId)[0];
  if (!run) return "无运行指标";
  const tokens = run.total_tokens == null ? "未知" : `${run.total_tokens}${run.usage_source === "provider" ? "" : "≈"}`;
  return `第 ${run.run_no} 轮 · 步骤 ${run.step_count ?? "未知"} · Token ${tokens} · LLM ${run.llm_call_count ?? "未知"} · 工具 ${run.tool_call_count ?? "未知"}`;
}

export async function runAutoTask(taskId: string): Promise<{ ok: boolean; logId?: string; error?: string }> {
  const task = getAutoTask(taskId);
  if (!task) return { ok: false, error: "自动任务不存在" };
  const existing = listAutoTaskLogs(50).find((log) => log.task_id === taskId && log.status === "running");
  if (existing) return { ok: false, logId: existing.id, error: "该自动任务已有运行中的执行记录" };

  const log = createAutoTaskLog(task.id, task.prompt);
  try {
    const engine = getActiveLlm() ? "llm" : "builtin";
    const project = createProject(task.prompt, engine);
    addMessage(project.id, "user", task.prompt);
    updateAutoTaskLog(log.id, { project_id: project.id });
    updateAutoTask(task.id, { last_run_at: now() });
    await runPipeline(project.id, task.prompt, {
      autoConfirm: true,
      policy: { ...defaultRunBudgetPolicy(), maxRuntimeMs: RUN_TIMEOUT_MS },
    });
    return { ok: true, logId: log.id };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    updateAutoTaskLog(log.id, { status: "error", error: reason, finished_at: now() });
    return { ok: false, logId: log.id, error: reason };
  }
}

export async function finalizeRunningLogs(): Promise<void> {
  const running = listAutoTaskLogs(50).filter((log) => log.status === "running");
  for (const log of running) {
    if (!log.project_id) continue;
    const project = getProject(log.project_id);
    if (!project) {
      updateAutoTaskLog(log.id, { status: "error", error: "关联项目已不存在", finished_at: now() });
      continue;
    }
    if (project.status === "building") {
      if (Date.now() - Date.parse(log.started_at) > RUN_TIMEOUT_MS) {
        const active = getActiveRun(project.id);
        const detail = `自动任务执行时间已达 ${Math.round(RUN_TIMEOUT_MS / 60_000)} 分钟上限`;
        if (active) terminateRun(active.id, "run_timeout", detail);
        else setProjectStatus(project.id, "error");
        updateAutoTaskLog(log.id, {
          status: "error",
          error: `${detail};${runSummary(project.id)}`,
          finished_at: now(),
        });
      }
      continue;
    }
    if (project.status === "ready") {
      const files = listAppFiles(log.project_id);
      const artifacts = listArtifacts(log.project_id);
      updateAutoTaskLog(log.id, {
        status: "success",
        result: `已交付「${project.name}」:${files.length} 个文件、${artifacts.length} 份产物;${runSummary(project.id)}`,
        finished_at: now(),
      });
    } else {
      const run = listRuns(project.id)[0];
      updateAutoTaskLog(log.id, {
        status: "error",
        error: `${run?.termination_detail ?? `构建失败(项目状态 ${project.status})`};${runSummary(project.id)}`,
        finished_at: now(),
      });
    }
  }
}
