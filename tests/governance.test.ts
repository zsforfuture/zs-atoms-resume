import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { dataFrame, fragmentedSse, json, withHttpServer } from "./http";

const directory = mkdtempSync(path.join(tmpdir(), "atoms-governance-"));
process.env.ATOMS_DB_PATH = path.join(directory, "test.db");
process.env.DEEPSEEK_API_KEY = "test-key";
process.env.DEEPSEEK_BASE_URL = "http://127.0.0.1:1/v1";
process.env.OPENAI_API_KEY = "";
process.env.ANTHROPIC_API_KEY = "";
process.env.ATOMS_LLM_RETRY_BASE_MS = "1";

const { defaultRunBudgetPolicy, parseRunBudgetPolicy } = await import("../lib/types");
const {
  createProject,
  createRun,
  getProject,
  getRun,
  listArtifacts,
  listLlmCalls,
  listRunSteps,
  updateRun,
} = await import("../server/repo");
const { getDb } = await import("../server/db");
const {
  assertRunActive,
  assertStepProgress,
  beforeStep,
  beforeToolCall,
  callGovernedLlm,
  releaseRun,
  RunTerminationError,
} = await import("../server/agents/machine/runControl");
const { ExecError, thinkPhase } = await import("../server/agents/executors/helpers");
const { subscribe } = await import("../server/events");

function setup(policyPatch: Partial<ReturnType<typeof defaultRunBudgetPolicy>> = {}) {
  const project = createProject(`预算测试 ${Math.random()}`, "llm");
  const policy = { ...defaultRunBudgetPolicy(), maxRuntimeMs: 60_000, ...policyPatch };
  const run = createRun(project.id, null, null, { policy });
  return { project, run };
}

function expectTermination(error: unknown, runId: string, code: string) {
  assert.ok(error instanceof RunTerminationError);
  assert.ok(!(error instanceof ExecError));
  assert.equal(error.runId, runId);
  assert.equal(error.code, code);
}

after(() => {
  getDb().close();
  const globalForDb = globalThis as Record<string, unknown>;
  delete globalForDb.__atomsDb;
  delete globalForDb.__atomsSchemaV;
  rmSync(directory, { recursive: true, force: true });
});

test("步骤执行额度触界:自动扩展并继续,不终止、不清零累计用量", () => {
  const { project, run } = setup({ maxSteps: 0 });
  const events: string[] = [];
  const unsubscribe = subscribe(project.id, (event) => events.push(event.kind));
  try {
    const step = beforeStep(run, "analyst");
    const final = getRun(run.id)!;
    assert.equal(final.status, "active");
    assert.equal(final.step_count, 1);
    assert.ok(parseRunBudgetPolicy(final).maxSteps >= 1);
    assert.equal(getProject(project.id)?.status, "building");
    assert.equal(listRunSteps(run.id).length, 1);
    assert.ok(!events.includes("run_end"));
    assert.ok(!events.includes("retry"));
    assert.ok(!events.includes("rollback"));
    assert.equal(step.status, "running");
  } finally {
    unsubscribe();
    releaseRun(run.id);
  }
});

test("工具预算触界:不执行工具且生成持久化终态", () => {
  const { run } = setup({ maxToolCalls: 0 });
  try {
    assert.throws(() => beforeToolCall(run.id, "qa.static_check"), (error) => {
      expectTermination(error, run.id, "budget_tool_calls");
      return true;
    });
    assert.equal(getRun(run.id)?.tool_call_count, 0);
    assert.equal(getRun(run.id)?.termination_code, "budget_tool_calls");
    assert.equal(listArtifacts(run.project_id).length, 0);
  } finally {
    releaseRun(run.id);
  }
});

test("同一原子步骤重复调用同名工具:识别 tool_loop 并在第四次前终止", () => {
  const { run } = setup();
  updateRun(run.id, { state: "reviewing", attempt: 1 });
  try {
    beforeStep(getRun(run.id)!, "qa");
    for (let index = 0; index < 3; index++) beforeToolCall(run.id, "qa.static_check");
    assert.throws(() => beforeToolCall(run.id, "qa.static_check"), (error) => {
      expectTermination(error, run.id, "tool_loop");
      return true;
    });
    assert.equal(getRun(run.id)?.tool_call_count, 3);
    assert.equal(getRun(run.id)?.termination_code, "tool_loop");
  } finally {
    releaseRun(run.id);
  }
});

test("编码再次产生完全相同文件与产物:识别 no_progress,不重复提交", () => {
  const { run } = setup();
  const active = updateRun(run.id, { state: "fixing", attempt: 1 })!;
  const files = [{ path: "src/App.tsx", content: "export default function App(){return null}" }];
  const result = { files, artifact: { content: files[0].content } };
  try {
    assertStepProgress(active, result, files);
    assert.throws(() => assertStepProgress(active, result, files), (error) => {
      expectTermination(error, run.id, "no_progress");
      return true;
    });
    assert.equal(getRun(run.id)?.termination_code, "no_progress");
    assert.equal(listArtifacts(run.project_id).length, 0);
  } finally {
    releaseRun(run.id);
  }
});

test("LLM 次数执行额度触界:自动扩展后仍发送请求并完成记账", async () => {
  await withHttpServer((_req, res) => {
    fragmentedSse(res, [dataFrame({ choices: [{ delta: { content: "继续完成" } }] }), "data: [DONE]\n\n"]);
  }, async (baseUrl) => {
    process.env.DEEPSEEK_BASE_URL = `${baseUrl}/v1`;
    const { run } = setup({ maxLlmCalls: 0 });
    try {
      const result = await callGovernedLlm(run.id, [{ role: "user", content: "继续当前任务" }], { maxTokens: 20 });
      assert.equal(result.content, "继续完成");
      assert.equal(listLlmCalls(run.id).length, 1);
      assert.equal(getRun(run.id)?.llm_call_count, 1);
      assert.equal(getRun(run.id)?.status, "active");
      assert.ok(parseRunBudgetPolicy(getRun(run.id)!).maxLlmCalls >= 1);
    } finally {
      releaseRun(run.id);
    }
  });
});

test("Token 执行额度触界:按当前输入与输出需求扩展,成功后不 retroactive 终止", async () => {
  const { project, run } = setup({ maxTokens: 1 });
  const events: string[] = [];
  const unsubscribe = subscribe(project.id, (event) => events.push(event.kind));
  await withHttpServer((_req, res) => {
    fragmentedSse(res, [dataFrame({ choices: [{ delta: { content: "任务继续" } }] }), "data: [DONE]\n\n"]);
  }, async (baseUrl) => {
    process.env.DEEPSEEK_BASE_URL = `${baseUrl}/v1`;
    try {
      const result = await callGovernedLlm(run.id, [{ role: "user", content: "需要超过一 Token 的输入" }], { maxTokens: 20 });
      assert.equal(result.content, "任务继续");
      const final = getRun(run.id)!;
      assert.equal(final.status, "active");
      assert.equal(listLlmCalls(run.id).length, 1);
      assert.ok(parseRunBudgetPolicy(final).maxTokens > 1);
      assert.ok((final.total_tokens ?? 0) > 0);
      assert.equal(listArtifacts(project.id).length, 0);
      assert.ok(!events.includes("run_end"));
      assert.ok(!events.includes("retry"));
      assert.ok(!events.includes("rollback"));
    } finally {
      unsubscribe();
      releaseRun(run.id);
    }
  });
});

test("默认完整项目预算:60 分钟与 100 次工具调用,动态额度保持不变", () => {
  const policy = defaultRunBudgetPolicy();
  assert.equal(policy.maxRuntimeMs, 3_600_000);
  assert.equal(policy.maxToolCalls, 100);
  assert.equal(policy.maxTokens, 300_000);
});

test("持久化 deadline 触界:运行时间终止且项目不停留 building", () => {
  const { project, run } = setup();
  updateRun(run.id, { deadline_at: new Date(Date.now() - 1).toISOString() });
  try {
    assert.throws(() => assertRunActive(run.id), (error) => {
      expectTermination(error, run.id, "run_timeout");
      return true;
    });
    assert.equal(getRun(run.id)?.termination_code, "run_timeout");
    assert.equal(getProject(project.id)?.status, "error");
    assert.equal(listArtifacts(project.id).length, 0);
  } finally {
    releaseRun(run.id);
  }
});

test("provider usage 响应后对账,reasoning 是 output 细分不重复累计", async () => {
  await withHttpServer((_req, res) => {
    fragmentedSse(res, [
      dataFrame({ choices: [{ delta: { content: "完成", reasoning_content: "思考" } }] }),
      dataFrame({
        choices: [],
        usage: {
          prompt_tokens: 12,
          completion_tokens: 7,
          total_tokens: 19,
          completion_tokens_details: { reasoning_tokens: 3 },
        },
      }),
      "data: [DONE]\n\n",
    ]);
  }, async (baseUrl) => {
    process.env.DEEPSEEK_BASE_URL = `${baseUrl}/v1`;
    const { run } = setup({ maxTokens: 1000 });
    updateRun(run.id, { state: "analyzing", attempt: 1 });
    try {
      const step = beforeStep(getRun(run.id)!, "analyst");
      const result = await callGovernedLlm(run.id, [{ role: "user", content: "测试" }], { maxTokens: 20 });
      assert.equal(result.usage.total, 19);
      const final = getRun(run.id)!;
      assert.equal(final.llm_call_count, 1);
      assert.equal(final.input_tokens, 12);
      assert.equal(final.output_tokens, 7);
      assert.equal(final.reasoning_tokens, 3);
      assert.equal(final.total_tokens, 19);
      assert.equal(final.usage_source, "provider");
      const persistedStep = listRunSteps(run.id).find((item) => item.step_key === step.step_key)!;
      assert.equal(persistedStep.total_tokens, 19);
      assert.equal(persistedStep.reasoning_tokens, 3);
      assert.equal(listLlmCalls(run.id)[0].status, "done");
    } finally {
      releaseRun(run.id);
    }
  });
});

test("临时 503 仅自动补试一次并逐次记账,成功后发布明确通知", async () => {
  let requests = 0;
  await withHttpServer((_req, res) => {
    requests++;
    if (requests === 1) return json(res, 503, { error: "temporarily unavailable" });
    fragmentedSse(res, [dataFrame({ choices: [{ delta: { content: "恢复成功" } }] }), "data: [DONE]\n\n"]);
  }, async (baseUrl) => {
    process.env.DEEPSEEK_BASE_URL = `${baseUrl}/v1`;
    const { project, run } = setup({ maxTokens: 10_000 });
    updateRun(run.id, { state: "analyzing", attempt: 1 });
    const events: string[] = [];
    const unsubscribe = subscribe(project.id, (event) => events.push(event.kind));
    try {
      beforeStep(getRun(run.id)!, "analyst");
      const result = await callGovernedLlm(run.id, [{ role: "user", content: "测试临时故障" }], { maxTokens: 20 });
      assert.equal(result.content, "恢复成功");
      assert.equal(requests, 2);
      assert.equal(getRun(run.id)?.llm_call_count, 2);
      assert.deepEqual(listLlmCalls(run.id).map((call) => call.status), ["error", "done"]);
      assert.ok(events.includes("call_retry"));
    } finally {
      unsubscribe();
      releaseRun(run.id);
    }
  });
});

test("思考阶段 HTTP 400 不吞错、不自动重试", async () => {
  let requests = 0;
  await withHttpServer((_req, res) => {
    requests++;
    json(res, 400, { error: "invalid temperature" });
  }, async (baseUrl) => {
    process.env.DEEPSEEK_BASE_URL = `${baseUrl}/v1`;
    const { project, run } = setup({ maxTokens: 10_000 });
    updateRun(run.id, { state: "analyzing", attempt: 1 });
    const events: string[] = [];
    const unsubscribe = subscribe(project.id, (event) => events.push(event.kind));
    try {
      beforeStep(getRun(run.id)!, "analyst");
      const ctx = {
        run: getRun(run.id)!,
        stream: {
          phase: () => undefined,
          thinking: () => undefined,
        },
      } as unknown as Parameters<typeof thinkPhase>[0];
      await assert.rejects(thinkPhase(ctx, "先思考", "项目需求"), /HTTP 400/);
      assert.equal(requests, 1);
      assert.ok(!events.includes("call_retry"));
      assert.equal(getRun(run.id)?.status, "active");
      assert.equal(listArtifacts(project.id).length, 0);
    } finally {
      unsubscribe();
      releaseRun(run.id);
    }
  });
});

test("临时故障补试自动扩展 LLM 执行额度且逐次记账", async () => {
  let requests = 0;
  await withHttpServer((_req, res) => {
    requests++;
    json(res, 503, { error: "unavailable" });
  }, async (baseUrl) => {
    process.env.DEEPSEEK_BASE_URL = `${baseUrl}/v1`;
    const { run } = setup({ maxLlmCalls: 1, maxTokens: 10_000 });
    updateRun(run.id, { state: "analyzing", attempt: 1 });
    try {
      beforeStep(getRun(run.id)!, "analyst");
      await assert.rejects(callGovernedLlm(run.id, [{ role: "user", content: "测试动态额度" }]), /503|unavailable/);
      assert.equal(requests, 2);
      assert.equal(listLlmCalls(run.id).length, 2);
      assert.equal(getRun(run.id)?.status, "active");
      assert.ok(parseRunBudgetPolicy(getRun(run.id)!).maxLlmCalls >= 2);
    } finally {
      releaseRun(run.id);
    }
  });
});

test("统一治理入口在 80% 上下文主动压缩并持久化审计", async () => {
  let requestBody = "";
  await withHttpServer((_req, res, body) => {
    requestBody = body;
    fragmentedSse(res, [dataFrame({ choices: [{ delta: { content: "ok" } }] }), "data: [DONE]\n\n"]);
  }, async (baseUrl) => {
    process.env.DEEPSEEK_BASE_URL = `${baseUrl}/v1`;
    const { project, run } = setup({ maxTokens: 100_000 });
    updateRun(run.id, { state: "coding", attempt: 1 });
    const events: string[] = [];
    const unsubscribe = subscribe(project.id, (event) => events.push(event.kind));
    try {
      const step = beforeStep(getRun(run.id)!, "engineer");
      const result = await callGovernedLlm(run.id, [{
        role: "user",
        content: `项目总需求:${project.prompt}\n\n${"旧上下文段落。\n\n".repeat(12_000)}只输出最新目标文件`,
      }], { maxTokens: 20 });
      assert.equal(result.content, "ok");
      assert.ok(events.includes("context_compacted"));
      assert.ok(requestBody.includes("上下文已触发自动压缩"));
      assert.ok(requestBody.includes("只输出最新目标文件"));
      const persisted = listRunSteps(run.id).find((item) => item.step_key === step.step_key);
      assert.ok(persisted?.context_json?.includes("compaction"));
      assert.ok(persisted?.context_json?.includes("beforeTokens"));
    } finally {
      unsubscribe();
      releaseRun(run.id);
    }
  });
});

test("空正文但已消耗推理 token 时,失败调用仍按 provider usage 对账", async () => {
  await withHttpServer((_req, res) => {
    fragmentedSse(res, [
      dataFrame({ choices: [{ delta: { reasoning_content: "只有推理" }, finish_reason: null }] }),
      dataFrame({
        choices: [{ delta: {}, finish_reason: "length" }],
        usage: {
          prompt_tokens: 30,
          completion_tokens: 50,
          total_tokens: 80,
          completion_tokens_details: { reasoning_tokens: 50 },
        },
      }),
      "data: [DONE]\n\n",
    ]);
  }, async (baseUrl) => {
    process.env.DEEPSEEK_BASE_URL = `${baseUrl}/v1`;
    const { run } = setup({ maxTokens: 1000 });
    updateRun(run.id, { state: "coding", attempt: 1 });
    try {
      const step = beforeStep(getRun(run.id)!, "engineer");
      await assert.rejects(
        callGovernedLlm(run.id, [{ role: "user", content: "生成代码" }], { maxTokens: 100 }),
        /finish_reason=length/
      );
      const final = getRun(run.id)!;
      assert.equal(final.status, "active");
      assert.equal(final.input_tokens, 30);
      assert.equal(final.output_tokens, 50);
      assert.equal(final.reasoning_tokens, 50);
      assert.equal(final.total_tokens, 80);
      assert.equal(final.usage_source, "provider");
      assert.equal(listRunSteps(run.id).find((item) => item.step_key === step.step_key)?.total_tokens, 80);
      const call = listLlmCalls(run.id)[0];
      assert.equal(call.status, "error");
      assert.equal(call.error_code, "LlmEmptyResponseError");
    } finally {
      releaseRun(run.id);
    }
  });
});
