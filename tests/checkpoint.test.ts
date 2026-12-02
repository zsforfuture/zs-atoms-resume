import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { CommitStepSuccessInput } from "../server/repo";
import type { ExecutorContext } from "../server/agents/machine/types";

const directory = mkdtempSync(path.join(tmpdir(), "atoms-checkpoint-"));
process.env.ATOMS_DB_PATH = path.join(directory, "test.db");
process.env.DEEPSEEK_API_KEY = "";
process.env.OPENAI_API_KEY = "";
process.env.ANTHROPIC_API_KEY = "";

const repo = await import("../server/repo");
const { getDb } = await import("../server/db");
const { captureCheckpoint, restoreCheckpoint } = await import("../server/agents/machine/checkpoint");
const { releaseRun, terminateRun } = await import("../server/agents/machine/runControl");
const { isTransientExecutionError, recoverRunsAtStartup, resumeRun, runLoop } = await import("../server/agents/machine/runner");
const { ExecError } = await import("../server/agents/executors/helpers");
const { LlmEmptyResponseError, LlmTransientError } = await import("../server/llm/client");
const { engineerExecutor } = await import("../server/agents/executors/engineer");
const { buildSpec, generateCode } = await import("../server/agents/engine");

function setup() {
  const project = repo.createProject(`恢复测试 ${Math.random()}`, "builtin");
  const run = repo.createRun(project.id, null);
  return { project, run };
}

function commitInput(runId: string, stepKey: string): CommitStepSuccessInput {
  return {
    runId,
    stepKey,
    role: "analyst",
    artifact: { type: "prd", title: "PRD", content: "完整 PRD" },
    files: [{ path: "src/App.tsx", content: "snapshot" }],
    messages: [{ role: "agent", agentRole: "analyst", content: "步骤完成" }],
    thinking: "持久化思考",
    thinkingTruncated: true,
    contextJson: JSON.stringify({ truncated: false }),
    checkpointState: "designing",
    next: { state: "designing" },
  };
}

after(() => {
  getDb().close();
  const globalForDb = globalThis as Record<string, unknown>;
  delete globalForDb.__atomsDb;
  delete globalForDb.__atomsSchemaV;
  rmSync(directory, { recursive: true, force: true });
});

test("同一状态再次进入时跳过已提交 attempt,QA 多轮返工不碰撞历史步骤", () => {
  const { run } = setup();
  repo.updateRun(run.id, { state: "reviewing", attempt: 0 });
  for (const expected of [1, 2, 3]) {
    const current = repo.getRun(run.id)!;
    assert.equal(repo.nextExecutableRunAttempt(current), expected);
    const attempted = repo.updateRun(run.id, { attempt: expected })!;
    const step = repo.startRunStep(attempted, "qa");
    repo.updateRunStep(step.step_key, { status: "done", ended_at: new Date().toISOString() });
    repo.updateRun(run.id, { attempt: 0 });
  }
  assert.deepEqual(repo.listRunSteps(run.id).map((step) => step.attempt), [1, 2, 3]);
});

test("checkpoint 精确恢复 Artifact ID/version 与完整文件集,消息只追加", () => {
  const { project, run } = setup();
  const original = repo.createArtifactVersion(project.id, "analyst", "prd", "PRD v1", run.id);
  repo.appendArtifactContent(original.id, "快照正文");
  repo.saveAppFiles(project.id, [
    { path: "src/App.tsx", content: "old" },
    { path: "src/Keep.tsx", content: "keep" },
  ]);
  repo.addMessage(project.id, "user", "快照前消息", null, run.id);
  repo.updateRun(run.id, {
    context_json: JSON.stringify({ schemaVersion: 1, objective: "快照交接" }),
    total_tokens: 99,
    step_count: 4,
  });
  const cp = captureCheckpoint(repo.getRun(run.id)!, "analyzing");

  const newer = repo.createArtifactVersion(project.id, "analyst", "prd", "PRD v2", run.id);
  repo.appendArtifactContent(newer.id, "快照后正文");
  repo.saveAppFiles(project.id, [
    { path: "src/App.tsx", content: "changed" },
    { path: "src/Extra.tsx", content: "extra" },
  ]);
  repo.addMessage(project.id, "system", "快照后消息仍保留", null, run.id);
  const before = repo.getRun(run.id)!;
  restoreCheckpoint(before, cp);

  const artifacts = repo.listArtifacts(project.id);
  assert.equal(artifacts.find((item) => item.id === original.id)?.superseded, 0);
  assert.equal(artifacts.find((item) => item.id === newer.id)?.superseded, 1);
  assert.deepEqual(repo.listAppFiles(project.id).map((file) => [file.path, file.content]), [
    ["src/App.tsx", "old"],
    ["src/Keep.tsx", "keep"],
  ]);
  assert.equal(repo.listMessages(project.id).length, 2);
  const restored = repo.getRun(run.id)!;
  assert.equal(restored.total_tokens, before.total_tokens);
  assert.equal(restored.step_count, before.step_count);
  assert.ok(restored.context_json?.includes("快照交接"));

  restoreCheckpoint(restored, cp);
  assert.equal(repo.listArtifacts(project.id).length, 2);
  assert.equal(repo.listAppFiles(project.id).length, 2);
  assert.equal(repo.getRun(run.id)?.total_tokens, 99);
});

test("commitStepSuccess 原子写入 thinking/Artifact/文件/消息/checkpoint,重复提交无副作用", () => {
  const { project, run } = setup();
  repo.updateRun(run.id, { state: "analyzing", attempt: 1 });
  const step = repo.startRunStep(repo.getRun(run.id)!, "analyst");
  const input = commitInput(run.id, step.step_key);
  const committed = repo.commitStepSuccess(input);

  assert.equal(committed.artifact?.content, "完整 PRD");
  assert.equal(committed.step.thinking, "持久化思考");
  assert.equal(committed.step.thinking_truncated, 1);
  assert.equal(committed.checkpoint?.state, "designing");
  assert.equal(repo.getRun(run.id)?.state, "designing");
  assert.ok(repo.getRun(run.id)?.context_json?.includes("artifactRefs"));
  assert.equal(repo.listArtifacts(project.id).length, 1);
  assert.equal(repo.listMessages(project.id).length, 1);
  assert.throws(() => repo.commitStepSuccess(input), /拒绝重复提交|步骤不在可提交状态/);
  assert.equal(repo.listArtifacts(project.id).length, 1);
  assert.equal(repo.listMessages(project.id).length, 1);
  assert.equal(repo.listRunSteps(run.id).length, 1);
});

test("LLM 返回后事务中途失败:无空 Artifact、部分文件、消息或状态迁移", () => {
  const { project, run } = setup();
  repo.updateRun(run.id, { state: "analyzing", attempt: 1 });
  const step = repo.startRunStep(repo.getRun(run.id)!, "analyst");
  const input = commitInput(run.id, step.step_key);
  input.artifact = { type: "prd", title: "坏产物", content: null as unknown as string };
  assert.throws(() => repo.commitStepSuccess(input));

  assert.equal(repo.listArtifacts(project.id).length, 0);
  assert.equal(repo.listAppFiles(project.id).length, 0);
  assert.equal(repo.listMessages(project.id).length, 0);
  assert.equal(repo.latestCheckpoint(run.id), undefined);
  assert.equal(repo.getRun(run.id)?.state, "analyzing");
  assert.equal(repo.getRunStep(step.step_key)?.status, "running");
});

test("工程师任务状态持久化、恢复重放与公开 DTO 源码隔离", () => {
  const { run } = setup();
  repo.updateRun(run.id, { state: "coding" });
  const batch = repo.createEngineerTaskBatch({
    runId: run.id,
    state: "coding",
    baseFiles: [{ path: "src/App.tsx", content: "private base" }],
    tasks: [
      {
        id: "task-1",
        kind: "implementation",
        title: "实现入口",
        goal: "更新入口",
        targetFiles: ["src/App.tsx"],
        dependsOn: [],
        acceptance: ["入口可运行"],
      },
      {
        id: "integration",
        kind: "integration",
        title: "集成检查",
        goal: "检查完整工程",
        targetFiles: [],
        dependsOn: ["task-1"],
        acceptance: ["类型检查通过"],
      },
    ],
  });

  repo.startEngineerTask(batch.id, "task-1");
  repo.failEngineerTask(batch.id, "task-1", "临时失败");
  assert.equal(repo.getEngineerTaskBatch(batch.id)?.tasks[0].error, "临时失败");
  repo.startEngineerTask(batch.id, "task-1");
  repo.completeEngineerTask(batch.id, "task-1", [{ path: "src/App.tsx", content: "private output" }]);

  const publicBatch = repo.listEngineerTaskBatches(run.id)[0];
  assert.equal(publicBatch.tasks[0].status, "done");
  assert.equal(publicBatch.tasks[0].error, null);
  assert.ok(!("base_files" in publicBatch));
  assert.ok(publicBatch.tasks.every((task) => !("output_files" in task)));
  assert.ok(!JSON.stringify(publicBatch).includes("private output"));
  const workspace = repo.getEngineerTaskWorkspace(batch.id);
  assert.equal(workspace.baseFiles[0].content, "private base");
  assert.equal(workspace.completed[0].files[0].content, "private output");

  assert.equal(repo.abortActiveEngineerTaskBatch(run.id)?.status, "aborted");
  assert.equal(repo.getActiveEngineerTaskBatch(run.id), undefined);
});

test("集成快照已完成但最终提交前中断时,直接恢复完整文件且不重新规划", async () => {
  const { project, run } = setup();
  repo.updateRun(run.id, { state: "coding" });
  const finalFiles = [
    { path: "src/App.tsx", content: "export default function App() { return <main>recovered</main>; }" },
    { path: "preview.html", content: "<html>recovered</html>" },
  ];
  const batch = repo.createEngineerTaskBatch({
    runId: run.id,
    state: "coding",
    baseFiles: [],
    tasks: [{
      id: "integration",
      kind: "integration",
      title: "集成检查",
      goal: "组装工程",
      targetFiles: [],
      dependsOn: [],
      acceptance: ["类型检查通过"],
    }],
  });
  repo.startEngineerTask(batch.id, "integration");
  repo.completeEngineerTask(batch.id, "integration", finalFiles);
  const stream: ExecutorContext["stream"] = {
    start() {}, text() {}, thinking() {}, phase() {}, context() {}, tasks() {}, abort() {},
    snapshot: () => ({ thinking: "", thinkingTruncated: false, contextJson: null }),
  };
  const result = await engineerExecutor.run({
    project,
    run: repo.getRun(run.id)!,
    spec: buildSpec(project.prompt),
    feedback: null,
    artifacts: [],
    files: [],
    history: "",
    scope: null,
    stream,
  });

  assert.deepEqual(result.files, finalFiles);
  assert.equal(result.engineerBatchId, batch.id);
  assert.match(result.summary, /持久化集成快照恢复/);
  assert.equal(repo.listLlmCalls(run.id).length, 0);
});

test("进程启动恢复直接提交已完成的集成快照,任务不重复执行", async () => {
  const { project, run } = setup();
  const spec = buildSpec(project.prompt);
  const finalFiles = generateCode(spec);
  repo.updateRun(run.id, { state: "coding", auto_confirm: 1 });
  captureCheckpoint(repo.getRun(run.id)!, "coding");
  const batch = repo.createEngineerTaskBatch({
    runId: run.id,
    state: "coding",
    baseFiles: [],
    tasks: [{
      id: "integration",
      kind: "integration",
      title: "集成检查",
      goal: "组装工程",
      targetFiles: [],
      dependsOn: [],
      acceptance: ["类型检查通过"],
    }],
  });
  repo.startEngineerTask(batch.id, "integration");
  repo.completeEngineerTask(batch.id, "integration", finalFiles);

  await recoverRunsAtStartup();
  await runLoop(run.id);

  assert.equal(repo.getRun(run.id)?.status, "done");
  assert.equal(repo.getRun(run.id)?.resume_count, 1);
  assert.equal(repo.getEngineerTaskBatch(batch.id)?.status, "done");
  assert.equal(repo.getEngineerTaskBatch(batch.id)?.tasks[0].status, "done");
  assert.equal(repo.listAppFiles(project.id).length, finalFiles.length);
  assert.equal(repo.listLlmCalls(run.id).length, 0);
});

test("工程师最终文件与批次完成同事务提交,失败时不发布部分文件", () => {
  const { project, run } = setup();
  repo.updateRun(run.id, { state: "coding", attempt: 1 });
  const step = repo.startRunStep(repo.getRun(run.id)!, "engineer");
  const batch = repo.createEngineerTaskBatch({
    runId: run.id,
    state: "coding",
    baseFiles: [],
    tasks: [{
      id: "integration",
      kind: "integration",
      title: "集成检查",
      goal: "组装工程",
      targetFiles: [],
      dependsOn: [],
      acceptance: ["类型检查通过"],
    }],
  });
  repo.startEngineerTask(batch.id, "integration");
  repo.completeEngineerTask(batch.id, "integration", [{ path: "src/App.tsx", content: "final app" }]);
  const input = {
    ...commitInput(run.id, step.step_key),
    role: "engineer" as const,
    artifact: { type: "code" as const, title: "src/App.tsx", content: "final app" },
    files: [{ path: "src/App.tsx", content: "final app" }],
    engineerBatchId: batch.id,
    next: { state: "reviewing" as const },
  };

  const failed = { ...input, artifact: { ...input.artifact, content: null as unknown as string } };
  assert.throws(() => repo.commitStepSuccess(failed));
  assert.equal(repo.listAppFiles(project.id).length, 0);
  assert.equal(repo.getEngineerTaskBatch(batch.id)?.status, "active");
  assert.equal(repo.getRunStep(step.step_key)?.status, "running");

  repo.commitStepSuccess(input);
  assert.equal(repo.getEngineerTaskBatch(batch.id)?.status, "done");
  assert.ok(repo.getEngineerTaskBatch(batch.id)?.finished_at);
  assert.equal(repo.listAppFiles(project.id)[0].content, "final app");
});

test("终止后的迟到提交被拒绝且不产生 Artifact", () => {
  const { project, run } = setup();
  repo.updateRun(run.id, { state: "analyzing", attempt: 1 });
  const step = repo.startRunStep(repo.getRun(run.id)!, "analyst");
  const input = commitInput(run.id, step.step_key);
  try {
    terminateRun(run.id, "user_cancelled", "测试停止");
    assert.throws(() => repo.commitStepSuccess(input), /运行已终止/);
    assert.equal(repo.listArtifacts(project.id).length, 0);
    assert.equal(repo.listMessages(project.id).filter((message) => message.role === "agent").length, 0);
  } finally {
    releaseRun(run.id);
  }
});

test("未完成供应商调用标记 outcome_unknown,重复恢复不重复计费估算", () => {
  const { run } = setup();
  repo.updateRun(run.id, { state: "analyzing", attempt: 1 });
  const step = repo.startRunStep(repo.getRun(run.id)!, "analyst");
  const call = repo.startLlmCall({
    runId: run.id,
    stepKey: step.step_key,
    provider: "test",
    model: "unknown",
    reservedTokens: 123,
  });
  assert.equal(repo.markInterruptedLlmCalls(), 1);
  const interrupted = repo.listLlmCalls(run.id)[0];
  assert.equal(interrupted.id, call.id);
  assert.equal(interrupted.status, "interrupted");
  assert.equal(interrupted.error_code, "outcome_unknown");
  assert.equal(interrupted.total_tokens, 123);
  assert.equal(repo.getRun(run.id)?.total_tokens, 123);
  assert.equal(repo.getRunStep(step.step_key)?.status, "interrupted");
  assert.equal(repo.markInterruptedLlmCalls(), 0);
  assert.equal(repo.getRun(run.id)?.total_tokens, 123);
});

test("临时模型故障允许检查点自动恢复,代码结构错误不自动续跑", () => {
  assert.equal(isTransientExecutionError(new LlmEmptyResponseError(null)), true);
  assert.equal(isTransientExecutionError(new LlmTransientError("LLM 网络错误:fetch failed")), true);
  assert.equal(isTransientExecutionError(new ExecError("需求分析 LLM 调用失败:LLM 返回为空:供应商未返回正文")), true);
  assert.equal(isTransientExecutionError(new ExecError("编码 LLM 调用失败:LLM 流式总超时(180000ms)")), true);
  assert.equal(isTransientExecutionError(new ExecError("编码 LLM 调用失败:LLM HTTP 503")), true);
  assert.equal(isTransientExecutionError(new ExecError("LLM 代码输出未通过 TSX 语法校验")), false);
  assert.equal(isTransientExecutionError(new ExecError("产品需求文档缺少标题")), false);
  assert.equal(isTransientExecutionError(new Error("普通状态机异常")), false);
});

test("预算续跑必须显式追加额度且累计用量、feedback、auto_confirm 不清零", async () => {
  const { run } = setup();
  repo.updateRun(run.id, {
    feedback: "保留反馈",
    auto_confirm: 1,
    total_tokens: 88,
    llm_call_count: 3,
    step_count: 4,
  });
  captureCheckpoint(repo.getRun(run.id)!, "done");
  terminateRun(run.id, "budget_tokens", "Token 上限");
  try {
    const missing = await resumeRun(run.id);
    assert.equal(missing.status, 400);
    const invalid = await resumeRun(run.id, { maxTokens: 0 });
    assert.equal(invalid.status, 400);
    const resumed = await resumeRun(run.id, { maxTokens: 100 });
    assert.equal(resumed.status, 200);
    await runLoop(run.id);
    const final = repo.getRun(run.id)!;
    assert.equal(final.status, "active");
    assert.equal(final.total_tokens, 88);
    assert.equal(final.llm_call_count, 3);
    assert.equal(final.step_count, 4);
    assert.equal(final.feedback, "保留反馈");
    assert.equal(final.auto_confirm, 1);
    assert.equal(final.resume_count, 1);
    assert.equal(JSON.parse(final.policy_json).maxTokens, 300100);
  } finally {
    releaseRun(run.id);
  }
});
