import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { CommitStepSuccessInput } from "../server/repo";

const directory = mkdtempSync(path.join(tmpdir(), "atoms-checkpoint-"));
process.env.ATOMS_DB_PATH = path.join(directory, "test.db");
process.env.DEEPSEEK_API_KEY = "";
process.env.OPENAI_API_KEY = "";
process.env.ANTHROPIC_API_KEY = "";

const repo = await import("../server/repo");
const { getDb } = await import("../server/db");
const { captureCheckpoint, restoreCheckpoint } = await import("../server/agents/machine/checkpoint");
const { releaseRun, terminateRun } = await import("../server/agents/machine/runControl");
const { resumeRun, runLoop } = await import("../server/agents/machine/runner");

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
