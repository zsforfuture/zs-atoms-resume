import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

const directory = mkdtempSync(path.join(tmpdir(), "atoms-pipeline-"));
process.env.ATOMS_DB_PATH = path.join(directory, "test.db");
process.env.ATOMS_LLM_IDLE_TIMEOUT_MS = "2000";
process.env.ATOMS_LLM_STREAM_TOTAL_TIMEOUT_MS = "15000";

const repo = await import("../server/repo");
const { getDb } = await import("../server/db");
const { setSelectedModelId } = await import("../server/llm/selection");
const { subscribe } = await import("../server/events");
const {
  recoverStaleRuns,
  runLoop,
  startRun,
  stopRun,
  submitDecision,
} = await import("../server/agents/machine/runner");
const { finalizeRunningLogs, runAutoTask } = await import("../server/autoScheduler");

function clearKeys() {
  process.env.DEEPSEEK_API_KEY = "";
  process.env.OPENAI_API_KEY = "";
  process.env.ANTHROPIC_API_KEY = "";
}

async function availablePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function startMock(env: Record<string, string> = {}): Promise<() => Promise<void>> {
  const port = await availablePort();
  const child = spawn(process.execPath, ["scripts/mock-llm.mjs"], {
    env: { ...process.env, MOCK_PORT: String(port), MOCK_DELAY_MS: "0", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += String(chunk); });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Mock 启动超时:${stderr}`)), 5000);
    child.stdout.on("data", (chunk) => {
      if (!String(chunk).includes("Mock LLM listening")) return;
      clearTimeout(timer);
      resolve();
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      if (code && code !== 0) {
        clearTimeout(timer);
        reject(new Error(`Mock 提前退出(${code}):${stderr}`));
      }
    });
  });
  process.env.DEEPSEEK_API_KEY = "test-key";
  process.env.DEEPSEEK_BASE_URL = `http://127.0.0.1:${port}/v1`;
  process.env.OPENAI_API_KEY = "";
  process.env.ANTHROPIC_API_KEY = "";
  setSelectedModelId("deepseek-reasoner");
  return async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));
  };
}

function setupProject(engine: "builtin" | "llm" = "llm") {
  return repo.createProject(`端到端测试 ${Math.random()}`, engine);
}

after(() => {
  getDb().close();
  const globalForDb = globalThis as Record<string, unknown>;
  delete globalForDb.__atomsDb;
  delete globalForDb.__atomsSchemaV;
  rmSync(directory, { recursive: true, force: true });
});

test("正常 mock 流式完成六份 Artifact,思考与 provider usage 全链路持久化", { timeout: 20000 }, async () => {
  const stopMock = await startMock();
  const project = setupProject();
  const thinkingDeltas: string[] = [];
  const unsubscribe = subscribe(project.id, (event) => {
    if (event.kind === "step_delta" && event.channel === "thinking") thinkingDeltas.push(event.delta);
  });
  try {
    const run = await startRun(project.id, { autoConfirm: true });
    assert.ok(run);
    await runLoop(run.id);

    const final = repo.getRun(run.id)!;
    assert.equal(final.status, "done");
    assert.equal(final.state, "done");
    assert.equal(repo.getProject(project.id)?.status, "ready");
    assert.deepEqual(repo.listArtifacts(project.id).map((artifact) => artifact.type).sort(), [
      "architecture", "code", "design", "plan", "prd", "review",
    ]);
    assert.equal(final.step_count, 6);
    assert.equal(final.llm_call_count, 10); // 总管/分析/设计/架构/QA 各 1 次 + 逐文件生成 5 次
    assert.equal(final.tool_call_count, 7); // 六个 Skill hook + 一次 QA 静态检查
    const filePaths = repo.listAppFiles(project.id).map((file) => file.path);
    assert.ok(!filePaths.includes("src/components/RequirementCard.tsx")); // 首次 LLM 构建不混入内置兜底组件
    assert.ok(!filePaths.includes("src/components/DemoChecklist.tsx"));
    const readme = repo.listAppFiles(project.id).find((file) => file.path === "README.md")?.content ?? "";
    assert.match(readme, /功能验证通过/);
    assert.ok(!readme.includes("需求陈述卡片"));
    assert.equal(final.usage_source, "provider");
    assert.ok((final.total_tokens ?? 0) > 0);
    assert.ok((final.reasoning_tokens ?? 0) > 0);
    assert.ok(thinkingDeltas.length > 0);
    const steps = repo.listRunSteps(run.id);
    assert.equal(steps.filter((step) => step.status === "done").length, 6);
    assert.ok(steps.every((step) => Boolean(step.thinking)));
    assert.equal(repo.listLlmCalls(run.id).filter((call) => call.status === "done").length, 10);
    assert.ok(repo.listLlmCalls(run.id).every((call) => call.usage_source === "provider"));
  } finally {
    unsubscribe();
    await stopMock();
  }
});

test("单文件空响应仅重试该文件,不回炉整个工程师环节", { timeout: 20000 }, async () => {
  const stopMock = await startMock({ MOCK_EMPTY_TARGET: "src/App.tsx" });
  const project = setupProject();
  try {
    const run = await startRun(project.id, { autoConfirm: true });
    assert.ok(run);
    await runLoop(run.id);

    const final = repo.getRun(run.id)!;
    assert.equal(final.status, "done");
    assert.equal(final.llm_call_count, 11);
    const codingSteps = repo.listRunSteps(run.id).filter((step) => step.state === "coding");
    assert.equal(codingSteps.length, 1);
    assert.equal(codingSteps[0].status, "done");
    const calls = repo.listLlmCalls(run.id);
    assert.equal(calls.filter((call) => call.status === "error").length, 1);
    assert.equal(calls.filter((call) => call.status === "done").length, 10);
    assert.ok(repo.listAppFiles(project.id).some((file) => file.path === "src/App.tsx"));
  } finally {
    await stopMock();
  }
});

test("工程师提交前定向修复类型错误,不进入外层 QA 返工", { timeout: 20000 }, async () => {
  const stopMock = await startMock({ MOCK_TYPE_ERROR_ONCE: "1" });
  const project = setupProject();
  try {
    const run = await startRun(project.id, { autoConfirm: true });
    assert.ok(run);
    await runLoop(run.id);

    const final = repo.getRun(run.id)!;
    assert.equal(final.status, "done");
    assert.equal(final.fix_count, 0);
    assert.equal(final.llm_call_count, 12); // 正常 10 次 + Header patch/整文件修复各 1 次
    const states = repo.listRunSteps(run.id).filter((step) => step.status === "done").map((step) => step.state);
    assert.ok(!states.includes("fixing"));
    assert.equal(states.filter((state) => state === "coding").length, 1);
    const header = repo.listAppFiles(project.id).find((file) => file.path === "src/components/Header.tsx");
    assert.ok(header?.content.includes("Mock 应用"));
    assert.ok(!header?.content.includes("missingRevealRef"));
  } finally {
    await stopMock();
  }
});

test("坏 PRD 首次失败进入自纠,保留失败审计且无污染 Artifact", { timeout: 20000 }, async () => {
  // 单次 Reasoner 调用:总管第 1 次,需求分析师首次主调用为第 2 次
  const stopMock = await startMock({ MOCK_BAD_PRD_UNTIL: "2" });
  const project = setupProject();
  const events: string[] = [];
  const unsubscribe = subscribe(project.id, (event) => events.push(event.kind));
  try {
    const run = await startRun(project.id, { autoConfirm: true });
    assert.ok(run);
    await runLoop(run.id);

    assert.equal(repo.getRun(run.id)?.status, "done");
    const attempts = repo.listRunSteps(run.id).filter((step) => step.state === "analyzing");
    assert.equal(attempts.length, 2);
    assert.equal(attempts[0].status, "error");
    assert.match(attempts[0].error ?? "", /产品需求文档/);
    assert.equal(attempts[1].status, "done");
    const prds = repo.listArtifacts(project.id).filter((artifact) => artifact.type === "prd");
    assert.equal(prds.length, 1);
    assert.match(prds[0].content, /# 产品需求文档/);
    assert.ok(!prds.some((artifact) => artifact.content.includes("缺少文档标题的测试响应")));
    assert.equal(events.filter((kind) => kind === "retry").length, 1);
    assert.equal(repo.getRun(run.id)?.llm_call_count, 11); // 正常 10 次 + 需求分析首次失败 1 次
  } finally {
    unsubscribe();
    await stopMock();
  }
});

test("已有工程局部调色直达最小 diff,跳过完整 SOP 且不改其他源码", { timeout: 20000 }, async () => {
  const stopMock = await startMock();
  const project = setupProject();
  try {
    const initial = await startRun(project.id, { autoConfirm: true });
    assert.ok(initial);
    await runLoop(initial.id);
    assert.equal(repo.getRun(initial.id)?.status, "done");

    const beforeFiles = repo.listAppFiles(project.id);
    const beforeOtherSource = new Map(
      beforeFiles
        .filter((file) => file.path.startsWith("src/") && file.path !== "src/App.tsx")
        .map((file) => [file.path, file.content])
    );
    repo.addMessage(project.id, "user", "把主区域背景色调成浅蓝色");
    const run = await startRun(project.id, { autoConfirm: true });
    assert.ok(run);
    await runLoop(run.id);

    const final = repo.getRun(run.id)!;
    assert.equal(final.status, "done");
    assert.equal(final.step_count, 3);
    assert.equal(final.llm_call_count, 3);
    const steps = repo.listRunSteps(run.id);
    assert.deepEqual(steps.filter((step) => step.status === "done").map((step) => step.state), [
      "planning", "coding", "reviewing",
    ]);
    assert.equal(repo.listLlmCalls(run.id).filter((call) => call.status === "done").length, 3);

    const afterFiles = repo.listAppFiles(project.id);
    const app = afterFiles.find((file) => file.path === "src/App.tsx");
    assert.ok(app?.content.includes('className="mx-auto max-w-xl bg-sky-50 p-6"'));
    assert.notEqual(app?.content, beforeFiles.find((file) => file.path === "src/App.tsx")?.content);
    for (const [filePath, content] of beforeOtherSource) {
      assert.equal(afterFiles.find((file) => file.path === filePath)?.content, content, `${filePath} 不应被修改`);
    }
  } finally {
    await stopMock();
  }
});

test("全新项目即使被 LLM 错判 reviewing,也强制从需求分析开始", { timeout: 20000 }, async () => {
  const stopMock = await startMock({ MOCK_SUPERVISOR_STATE: "reviewing" });
  const project = setupProject();
  try {
    const run = await startRun(project.id, { autoConfirm: true });
    assert.ok(run);
    await runLoop(run.id);

    assert.equal(repo.getRun(run.id)?.status, "done");
    const successfulStates = repo.listRunSteps(run.id).filter((step) => step.status === "done").map((step) => step.state);
    assert.deepEqual(successfulStates.slice(0, 2), ["planning", "analyzing"]);
    const plan = repo.listArtifacts(project.id).find((artifact) => artifact.type === "plan");
    assert.match(plan?.content ?? "", /决策校正/);
    assert.match(plan?.content ?? "", /continue_state=reviewing/);
    assert.match(plan?.content ?? "", /analyzing/);
  } finally {
    await stopMock();
  }
});

test("无 Key 确定性路径完整成功,LLM 与 Token 为真实 0", async () => {
  clearKeys();
  const project = setupProject("builtin");
  const run = await startRun(project.id, { autoConfirm: true });
  assert.ok(run);
  await runLoop(run.id);

  const final = repo.getRun(run.id)!;
  assert.equal(final.status, "done");
  assert.equal(repo.listArtifacts(project.id).length, 6);
  assert.equal(final.llm_call_count, 0);
  assert.equal(final.total_tokens, 0);
  assert.equal(final.input_tokens, 0);
  assert.equal(final.output_tokens, 0);
  assert.equal(final.usage_source, "unavailable");
  assert.equal(final.tool_call_count, 7); // 六个 Skill hook + 一次 QA 静态检查
  assert.equal(repo.listLlmCalls(run.id).length, 0);
});

test("人工门等待暂停执行预算,通过后重新续算", async () => {
  clearKeys();
  const project = setupProject("builtin");
  const run = await startRun(project.id);
  assert.ok(run);
  await runLoop(run.id);
  const waiting = repo.getRun(run.id)!;
  assert.equal(waiting.state, "awaiting_confirm");
  assert.equal(waiting.gate, "prd");
  assert.equal(waiting.deadline_at, null);
  const remaining = waiting.remaining_runtime_ms;

  await new Promise((resolve) => setTimeout(resolve, 40));
  await recoverStaleRuns(project.id);
  const stillWaiting = repo.getRun(run.id)!;
  assert.equal(stillWaiting.state, "awaiting_confirm");
  assert.equal(stillWaiting.remaining_runtime_ms, remaining);
  assert.equal(stillWaiting.deadline_at, null);

  assert.deepEqual(await submitDecision(project.id, "approve", ""), { ok: true });
  await runLoop(run.id);
  const nextGate = repo.getRun(run.id)!;
  assert.equal(nextGate.state, "awaiting_confirm");
  assert.equal(nextGate.gate, "architecture");
  assert.equal(nextGate.deadline_at, null);
  assert.ok(nextGate.remaining_runtime_ms <= remaining);
  stopRun(run.id);
  await runLoop(run.id);
});

test("自动任务超时真正中止在途请求并结算日志,重复启动复用 running 记录", { timeout: 20000 }, async () => {
  const stopMock = await startMock({ MOCK_DELAY_MS: "5000" });
  const task = repo.createAutoTask(`自动超时测试 ${Math.random()}`, 60, false);
  try {
    const first = await runAutoTask(task.id);
    assert.equal(first.ok, true);
    assert.ok(first.logId);
    const runningLog = repo.listAutoTaskLogs().find((log) => log.id === first.logId)!;
    assert.ok(runningLog.project_id);
    const run = repo.getActiveRun(runningLog.project_id)!;
    assert.ok(run);

    const duplicate = await runAutoTask(task.id);
    assert.equal(duplicate.ok, false);
    assert.equal(duplicate.logId, first.logId);
    assert.match(duplicate.error ?? "", /已有运行中/);

    getDb().prepare(`UPDATE auto_task_logs SET started_at = ? WHERE id = ?`).run(
      new Date(Date.now() - 16 * 60_000).toISOString(),
      first.logId
    );
    await finalizeRunningLogs();
    await runLoop(run.id);

    const final = repo.getRun(run.id)!;
    assert.equal(final.status, "error");
    assert.equal(final.termination_code, "run_timeout");
    assert.equal(repo.getProject(run.project_id)?.status, "error");
    const finishedLog = repo.listAutoTaskLogs().find((log) => log.id === first.logId)!;
    assert.equal(finishedLog.status, "error");
    assert.match(finishedLog.error ?? "", /15 分钟上限/);
    assert.ok(finishedLog.finished_at);
    assert.ok(repo.listLlmCalls(run.id).every((call) => call.status !== "running"));
  } finally {
    await stopMock();
  }
});
