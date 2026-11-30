import {
  addMessage,
  createAutoTaskLog,
  createProject,
  getAutoTask,
  getProject,
  listAppFiles,
  listArtifacts,
  listAutoTaskLogs,
  listAutoTasks,
  updateAutoTask,
  updateAutoTaskLog,
} from "./repo";
import { getActiveLlm } from "./llm/client";
import { runPipeline } from "./agents/pipeline";
import { autoConfirmProjects } from "./agents/machine/runner";
import { now } from "./db";

/**
 * 自动任务调度器:定时巡检到期任务,用提示词驱动 AI 团队跑完整 SOP 流水线。
 * - 确认门自动通过(登记 autoConfirmProjects)
 * - 执行日志实时落库,运行中的日志在下一次巡检时定稿
 * - 单进程内存定时器,经 globalThis 防重(ch dev 热重载/instrumentation 与 API 双入口)
 */

const TICK_MS = 30_000;
/** 单次执行超时保护 */
const RUN_TIMEOUT_MS = 15 * 60_000;

export function ensureAutoScheduler(): void {
  const g = globalThis as unknown as { __atomsAutoScheduler?: ReturnType<typeof setInterval> };
  if (g.__atomsAutoScheduler) return;
  g.__atomsAutoScheduler = setInterval(() => {
    void tick().catch((err) => console.error("auto scheduler tick error", err));
  }, TICK_MS);
  void tick().catch((err) => console.error("auto scheduler initial tick error", err));
}

/** 巡检:先定稿运行中的日志,再触发到期任务 */
async function tick(): Promise<void> {
  await finalizeRunningLogs();
  const due = listAutoTasks().filter((t) => t.enabled === 1 && isDue(t.last_run_at, t.frequency_min));
  for (const task of due) {
    await runAutoTask(task.id);
  }
}

function isDue(lastRunAt: string | null, frequencyMin: number): boolean {
  if (!lastRunAt) return true;
  return Date.now() - Date.parse(lastRunAt) >= frequencyMin * 60_000;
}

/** 执行一次自动任务(立即执行 / 定时调度共用) */
export async function runAutoTask(taskId: string): Promise<{ ok: boolean; logId?: string; error?: string }> {
  const task = getAutoTask(taskId);
  if (!task) return { ok: false, error: "自动任务不存在" };
  const log = createAutoTaskLog(task.id, task.prompt);
  try {
    const engine = getActiveLlm() ? "llm" : "builtin";
    const project = createProject(task.prompt, engine);
    addMessage(project.id, "user", task.prompt);
    autoConfirmProjects.add(project.id); // 确认门自动通过
    updateAutoTaskLog(log.id, { project_id: project.id });
    updateAutoTask(task.id, { last_run_at: now() });
    await runPipeline(project.id, task.prompt);
    // 状态机异步推进,日志由下次巡检定稿
    return { ok: true, logId: log.id };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    updateAutoTaskLog(log.id, { status: "error", error: reason, finished_at: now() });
    return { ok: false, logId: log.id, error: reason };
  }
}

/** 巡检运行中的日志:项目状态落定后写入结果/错误 */
async function finalizeRunningLogs(): Promise<void> {
  const running = listAutoTaskLogs(50).filter((l) => l.status === "running");
  for (const log of running) {
    if (!log.project_id) continue;
    const project = getProject(log.project_id);
    if (!project) {
      updateAutoTaskLog(log.id, { status: "error", error: "关联项目已不存在", finished_at: now() });
      continue;
    }
    if (project.status === "building") {
      if (Date.now() - Date.parse(log.started_at) > RUN_TIMEOUT_MS) {
        updateAutoTaskLog(log.id, { status: "error", error: "执行超时(15 分钟),已放弃等待", finished_at: now() });
      }
      continue;
    }
    if (project.status === "ready") {
      const files = listAppFiles(log.project_id);
      const artifacts = listArtifacts(log.project_id);
      updateAutoTaskLog(log.id, {
        status: "success",
        result: `已交付「${project.name}」:${files.length} 个文件、${artifacts.length} 份产物`,
        finished_at: now(),
      });
    } else {
      updateAutoTaskLog(log.id, { status: "error", error: `构建失败(项目状态 ${project.status})`, finished_at: now() });
    }
  }
}