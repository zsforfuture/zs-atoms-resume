import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const root = process.cwd();
const directory = mkdtempSync(path.join(tmpdir(), "atoms-production-smoke-"));
const processes = [];
const output = new Map();

function capture(name, child) {
  processes.push(child);
  output.set(name, "");
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on("data", (chunk) => {
      const previous = output.get(name) ?? "";
      output.set(name, `${previous}${String(chunk)}`.slice(-20_000));
    });
  }
  return child;
}

async function availablePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitFor(name, predicate, timeoutMs, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      if (error?.fatal) throw error;
      lastError = error;
    }
    await delay(intervalMs);
  }
  throw new Error(`${name} 等待超时${lastError ? `:${lastError.message}` : ""}\n${output.get("next") ?? ""}`);
}

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(`${options?.method ?? "GET"} ${url} -> ${response.status}:${JSON.stringify(body)}`);
    error.status = response.status;
    throw error;
  }
  return body;
}

function runCommand(command, args, cwd, timeoutMs) {
  const label = `${command} ${args.join(" ")}`;
  console.log(`执行:${label}`);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    let logs = "";
    let settled = false;
    const appendLog = (chunk) => {
      const text = String(chunk);
      logs = `${logs}${text}`.slice(-40_000);
      process.stderr.write(text);
    };
    child.stdout.on("data", appendLog);
    child.stderr.on("data", appendLog);
    const timer = setTimeout(() => {
      settled = true;
      child.kill("SIGTERM");
      reject(new Error(`${label} 执行超时\n${logs}`));
    }, timeoutMs);
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`${label} 退出码 ${code},信号 ${signal ?? "无"}\n${logs}`));
    });
  });
}

async function stopChildren() {
  await Promise.all(processes.map(async (child) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    await Promise.race([
      new Promise((resolve) => child.once("exit", resolve)),
      delay(2000).then(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }),
    ]);
  }));
}

async function main() {
  const mockPort = await availablePort();
  const appPort = await availablePort();
  const mock = capture("mock", spawn(process.execPath, ["scripts/mock-llm.mjs"], {
    cwd: root,
    env: { ...process.env, MOCK_PORT: String(mockPort), MOCK_DELAY_MS: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  }));
  await waitFor("Mock LLM", () => (output.get("mock") ?? "").includes("Mock LLM listening"), 10_000);
  assert.equal(mock.exitCode, null, `Mock LLM 提前退出:${output.get("mock")}`);

  const next = capture("next", spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(appPort)], {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      ATOMS_DB_PATH: path.join(directory, "smoke.db"),
      ATOMS_LLM_IDLE_TIMEOUT_MS: "3000",
      ATOMS_LLM_STREAM_TOTAL_TIMEOUT_MS: "20000",
      DEEPSEEK_API_KEY: "production-smoke-key",
      DEEPSEEK_BASE_URL: `http://127.0.0.1:${mockPort}/v1`,
      OPENAI_API_KEY: "",
      ANTHROPIC_API_KEY: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  }));
  const baseUrl = `http://127.0.0.1:${appPort}`;
  await waitFor("生产 Next 服务", async () => {
    if (next.exitCode !== null) throw new Error(`Next 提前退出:${output.get("next")}`);
    const response = await fetch(`${baseUrl}/api/projects`);
    return response.ok;
  }, 30_000);

  const created = await fetchJson(`${baseUrl}/api/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: "生成一个蓝色待办事项应用" }),
  });
  const projectId = created.project.id;
  assert.ok(projectId, "创建项目未返回 ID");

  let activeRunId = "";
  const finalRun = await waitFor("Agent 完整运行", async () => {
    const project = await fetchJson(`${baseUrl}/api/projects/${projectId}`);
    if (project.activeRun?.id) activeRunId = project.activeRun.id;
    if (!activeRunId) return null;
    const snapshot = await fetchJson(`${baseUrl}/api/projects/${projectId}/runs?runId=${encodeURIComponent(activeRunId)}`);
    const run = snapshot.run;
    if (run.status === "done") return run;
    if (run.status === "error") {
      const error = new Error(`Agent 运行失败:${run.termination_detail ?? run.termination_code}`);
      error.fatal = true;
      throw error;
    }
    if (run.state === "awaiting_confirm") {
      try {
        await fetchJson(`${baseUrl}/api/projects/${projectId}/decide`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ decision: "approve", feedback: "" }),
        });
      } catch (error) {
        if (error.status !== 409) throw error;
      }
    }
    return null;
  }, 90_000);
  assert.equal(finalRun.status, "done");

  const completed = await fetchJson(`${baseUrl}/api/projects/${projectId}`);
  assert.equal(completed.project.status, "ready");
  const files = completed.files;
  assert.ok(files.some((file) => file.path === "src/App.tsx"));
  assert.ok(files.some((file) => file.path === "package.json"));
  const review = completed.artifacts.find((artifact) => artifact.type === "review" && !artifact.superseded);
  assert.ok(review, "缺少 QA 审查产物");
  assert.ok(!review.content.includes("❌ 未通过"), "QA 报告仍存在失败项");

  const appDirectory = path.join(directory, "generated-app");
  for (const file of files) {
    const destination = path.resolve(appDirectory, file.path);
    assert.ok(destination.startsWith(`${path.resolve(appDirectory)}${path.sep}`), `非法产物路径:${file.path}`);
    mkdirSync(path.dirname(destination), { recursive: true });
    writeFileSync(destination, file.content, "utf8");
  }
  await runCommand("npm", ["install", "--no-audit", "--no-fund", "--loglevel=info"], appDirectory, 180_000);
  await runCommand("npm", ["run", "build"], appDirectory, 120_000);
  console.log(`生产冒烟通过:Agent run=${finalRun.id},生成工程 ${files.length} 个文件,Vite 构建成功。`);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.stack : error);
  const nextLogs = output.get("next");
  if (nextLogs) console.error(`生产服务日志:\n${nextLogs}`);
  process.exitCode = 1;
} finally {
  await stopChildren();
  rmSync(directory, { recursive: true, force: true });
}
