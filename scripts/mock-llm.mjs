/**
 * 本地 OpenAI / Anthropic Mock 服务:http://localhost:3999/v1
 * 以对应 *_BASE_URL=http://localhost:3999/v1(Anthropic 可用 http://localhost:3999)重启 dev。
 *
 * 故障注入:
 *   MOCK_FAIL_ALWAYS=1 / MOCK_FAIL_AT=2
 *   MOCK_BAD_PRD_UNTIL=3 / MOCK_BROKEN_CODE=1 / MOCK_TYPE_ERROR_ONCE=1
 *   MOCK_USAGE=0                 不返回 usage,验证保守估算
 *   MOCK_NON_STREAM=1            流式请求也返回完整 JSON
 *   MOCK_UNSUPPORTED_STREAM_USAGE=1  明确拒绝 stream_options.include_usage
 *   MOCK_DELAY_MS=20             首包与分片延迟
 *   MOCK_ABORT_AFTER_CHUNKS=2    指定分片后断开连接
 *   MOCK_EMPTY_TARGET=src/App.tsx 指定文件首次返回空正文,验证单文件重试
 *   MOCK_EMPTY_FULL_TARGET=src/App.tsx 既有文件 patch 与首次完整正文均为空,验证回退后重试
 *   MOCK_EMPTY_TASK=task-2     指定任务连续两次空响应,验证外层自纠只重做当前任务
 *   MOCK_BAD_TASK=task-2       指定任务持续返回语法错误,验证回滚废弃活动批次
 *   MOCK_QA_FAIL_ONCE=1        首次 QA 语义审查驳回,验证返工创建新批次
 *   MOCK_EMPTY_ALL_UNTIL=3     第 2 次至指定调用均为空,验证阶段自动恢复
 */
import http from "node:http";

const failAlways = process.env.MOCK_FAIL_ALWAYS === "1";
const failAt = Number(process.env.MOCK_FAIL_AT || 0);
const badPrdUntil = Number(process.env.MOCK_BAD_PRD_UNTIL || 0);
const brokenCode = process.env.MOCK_BROKEN_CODE === "1";
const typeErrorOnce = process.env.MOCK_TYPE_ERROR_ONCE === "1";
let typeErrorPending = typeErrorOnce;
const supervisorState = process.env.MOCK_SUPERVISOR_STATE || "";
const emptyTarget = process.env.MOCK_EMPTY_TARGET || "";
const emptyFullTarget = process.env.MOCK_EMPTY_FULL_TARGET || "";
const emptyTask = process.env.MOCK_EMPTY_TASK || "";
const badTask = process.env.MOCK_BAD_TASK || "";
const qaFailOnce = process.env.MOCK_QA_FAIL_ONCE === "1";
let qaFailPending = qaFailOnce;
const emptyAllUntil = Number(process.env.MOCK_EMPTY_ALL_UNTIL || 0);
const emptiedTargets = new Set();
const emptyTaskCalls = new Map();
const includeUsage = process.env.MOCK_USAGE !== "0";
const forceNonStream = process.env.MOCK_NON_STREAM === "1";
const unsupportedStreamUsage = process.env.MOCK_UNSUPPORTED_STREAM_USAGE === "1";
const delayMs = Math.max(0, Number(process.env.MOCK_DELAY_MS || 5));
const abortAfterChunks = Math.max(0, Number(process.env.MOCK_ABORT_AFTER_CHUNKS || 0));

const PRD =
  "# 产品需求文档(Mock LLM)\n\n## 需求背景\n由本地 Mock 服务生成,用于验证 LLM 调用链路。\n\n## 目标用户\n追求效率的个人用户\n\n## 核心功能(P0)\n1. 功能验证通过\n2. 数据持久化可用\n\n## 非功能需求\n- 响应式布局\n\n## 验收标准\n- 核心操作可手工验证\n";
const PLAN =
  "# 执行计划(Mock LLM)\n\n## SOP 执行顺序\n1. analyzing 需求分析\n2. designing 功能与页面规划\n3. architecting 技术方案\n4. coding 代码生成\n5. reviewing 质量检查\n6. delivering 交付\n\n## 人工确认门\nG1 需求 / G2 方案 / G3 交付\n\n## 预算与容错\n重试 2 次,回滚 2 次,QA 返工 3 次。\n";
const DESIGN =
  "# 设计方案(Mock LLM)\n\n## 功能清单\n1. 核心功能演示\n2. 本地持久化\n\n## 页面结构\n品牌头部 → 主操作区 → 列表区 → 空状态\n\n## 视觉规范\n主色 var(--accent),系统字体,卡片圆角 16px\n\n## 交互设计\n回车新增,即时反馈。\n";
const ARCH =
  "# 技术方案(Mock LLM)\n\n## 架构决策\nReact + TypeScript + Vite + Tailwind\n\n## 数据模型\nItem { id: string; text: string; done: boolean }\n存储键:atoms-mock-items\n\n## File Tree Plan\n```\nsrc/App.tsx\nsrc/types.ts\nsrc/components/Header.tsx\nsrc/components/ItemList.tsx\nsrc/components/Footer.tsx\n```\n";

const GOOD_APP = `import { useState } from "react";
import Header from "./components/Header";
import ItemList from "./components/ItemList";
import Footer from "./components/Footer";
import type { Item } from "./types";

export default function App() {
  const [items, setItems] = useState<Item[]>(() => JSON.parse(localStorage.getItem("atoms-mock-items") || "[]"));
  const add = (text: string) => {
    const next = [{ id: String(Date.now()), text, done: false }, ...items];
    setItems(next);
    localStorage.setItem("atoms-mock-items", JSON.stringify(next));
  };
  return (
    <main className="mx-auto max-w-xl p-6">
      <Header />
      <button className="rounded-xl bg-[var(--accent)] px-4 py-2 text-white" onClick={() => add("示例")}>新增</button>
      <ItemList items={items} />
      <Footer />
    </main>
  );
}`;
const BROKEN_APP = GOOD_APP.replace('JSON.parse(localStorage.getItem("atoms-mock-items") || "[]")', "[]").replace(
  '    localStorage.setItem("atoms-mock-items", JSON.stringify(next));\n',
  ""
);
const componentFiles = (app) => [
  { path: "src/App.tsx", content: app },
  { path: "src/types.ts", content: "export interface Item { id: string; text: string; done: boolean }\n" },
  { path: "src/components/Header.tsx", content: 'export default function Header() { return <h1 className="text-2xl font-bold">Mock 应用</h1>; }\n' },
  {
    path: "src/components/ItemList.tsx",
    content: 'import type { Item } from "../types";\nexport default function ItemList({ items }: { items: Item[] }) { return <ul>{items.map((i) => <li key={i.id}>{i.text}</li>)}</ul>; }\n',
  },
  { path: "src/components/Footer.tsx", content: 'export default function Footer() { return <p className="text-sm text-gray-400">由 Mock LLM 生成</p>; }\n' },
];

let callCount = 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const usageFor = (reqBody, content, reasoning) => {
  const inputText = JSON.stringify(reqBody.messages ?? []) + (reqBody.system ?? "");
  const input = Math.max(1, Buffer.byteLength(inputText));
  const reasoningTokens = Math.max(0, Buffer.byteLength(reasoning));
  const output = Math.max(1, Buffer.byteLength(content) + reasoningTokens);
  return { input, output, reasoning: reasoningTokens, cachedInput: 0, total: input + output };
};

function engineerPlan(userText) {
  const section = userText.match(/目标文件\(任务必须恰好覆盖\):([\s\S]*?)(?:\n\n|$)/)?.[1] ?? "src/App.tsx";
  const targets = [...new Set(section.match(/src\/[\w./-]+\.(?:tsx|ts)/g) ?? [])];
  const orderedTargets = [...targets].sort((a, b) => {
    if (a === "src/App.tsx") return 1;
    if (b === "src/App.tsx") return -1;
    if (a === "src/types.ts") return -1;
    if (b === "src/types.ts") return 1;
    return a.localeCompare(b);
  });
  const groups = orderedTargets.map((target) => [target]);
  return JSON.stringify({
    tasks: groups.map((targetFiles, index) => {
      const isApp = targetFiles.includes("src/App.tsx");
      return {
        id: `task-${index + 1}`,
        title: isApp ? "集成应用入口" : index === 0 && targetFiles.includes("src/types.ts") ? "建立数据契约" : "实现功能组件",
        goal: `Mock 实现 ${targetFiles.join("、")}`,
        targetFiles,
        dependsOn: isApp ? groups.slice(0, -1).map((_, depIndex) => `task-${depIndex + 1}`) : index ? [`task-${index}`] : [],
        acceptance: ["语法有效且满足 Mock 验收"],
      };
    }),
  });
}

function responseFor(reqBody, system) {
  let content;
  let role = "other";
  const isProbe = (reqBody.max_tokens ?? 0) <= 16;
  if (isProbe) {
    content = "pong";
    role = "probe";
  } else if (system.includes("QA 工程师")) {
    role = "qa";
    const shouldFail = qaFailPending;
    qaFailPending = false;
    content = JSON.stringify(shouldFail ? { passed: false, issues: ["src/App.tsx: Mock 要求返工"] } : { passed: true, issues: [] });
  } else if (system.includes("任务规划器")) {
    role = "engineer_plan";
    const userText = (reqBody.messages ?? [])
      .filter((message) => message.role === "user")
      .map((message) => message.content)
      .join("\n");
    content = engineerPlan(userText);
  } else if (system.includes("前端工程师")) {
    role = "engineer";
    const userText = (reqBody.messages ?? [])
      .filter((message) => message.role === "user")
      .map((message) => message.content)
      .join("\n");
    const target = userText.match(/本次目标文件:(src\/[\w./-]+\.(?:tsx|ts))/)?.[1];
    const currentTask = userText.match(/当前任务:(task-[\w-]+)/)?.[1] ?? "";
    if (typeErrorOnce && userText.includes("TypeScript 跨文件检查失败") && target !== "src/components/Header.tsx") {
      throw new Error(`类型返工命中了非诊断文件:${target ?? "未知"}`);
    }
    // patch 协议验证(仅当请求携带 diff 格式说明):App/Footer 返回真实 hunks,其余文件返回整文件走回退路径
    if (userText.includes("最小 diff hunks")) {
      if (target === emptyFullTarget) {
        content = "";
      } else if (target === "src/App.tsx") {
        content = '--- FILE: src/App.tsx ---\n```diff\n@@ -52,4 +52,4 @@\n   return (\n-    <main className="mx-auto max-w-xl p-6">\n+    <main className="mx-auto max-w-xl bg-[linear-gradient(135deg,#e0f2fe,#f5f3ff)] p-6 shadow-[0_0_40px_rgba(59,130,246,0.25)]">\n       <Header />\n```';
      } else if (target === "src/components/Footer.tsx") {
        content = '--- FILE: src/components/Footer.tsx ---\n```diff\n@@ -1,1 +1,1 @@\n-export default function Footer() { return <p className="text-sm text-gray-400">由 Mock LLM 生成</p>; }\n+export default function Footer() { return <p className="text-sm text-gray-400">由 Mock LLM 生成(已修复)</p>; }\n```';
      } else {
        const file = componentFiles(brokenCode ? BROKEN_APP : GOOD_APP).find((item) => item.path === target);
        if (!file) throw new Error(`Mock 未配置目标文件:${target}`);
        content = `--- FILE: ${file.path} ---\n\`\`\`tsx\n${file.content}\n\`\`\``;
      }
    } else if (!target) {
      content = "按文件清单拆分实现,统一数据模型与组件接口,并使用项目级存储键。";
    } else {
      const file = componentFiles(brokenCode ? BROKEN_APP : GOOD_APP).find((item) => item.path === target);
      if (!file) throw new Error(`Mock 未配置目标文件:${target}`);
      const taskCalls = (emptyTaskCalls.get(currentTask) ?? 0) + 1;
      emptyTaskCalls.set(currentTask, taskCalls);
      if (currentTask && currentTask === badTask) {
        content = `--- FILE: ${file.path} ---\n\`\`\`tsx\nexport default function Broken( {\n\`\`\``;
      } else if (currentTask && currentTask === emptyTask && taskCalls <= 2) {
        content = "";
      } else if (target === emptyFullTarget && !emptiedTargets.has(`full:${target}`)) {
        emptiedTargets.add(`full:${target}`);
        content = "";
      } else if (target === emptyTarget && !emptiedTargets.has(target)) {
        emptiedTargets.add(target);
        content = "";
      } else if (typeErrorPending && target === "src/components/Header.tsx") {
        typeErrorPending = false;
        content = '--- FILE: src/components/Header.tsx ---\n```tsx\nexport default function Header() { return <h1>{missingRevealRef}</h1>; }\n```';
      } else {
        content = `--- FILE: ${file.path} ---\n\`\`\`tsx\n${file.content}\n\`\`\``;
      }
    }
  } else if (system.includes("需求分析师")) {
    role = "analyst";
    content = badPrdUntil > 0 && callCount <= badPrdUntil ? "这是一段缺少文档标题的测试响应。" : PRD;
  } else if (system.includes("产品经理")) {
    role = "pm";
    content = DESIGN;
  } else if (system.includes("架构师")) {
    role = "architect";
    content = ARCH;
  } else if (system.includes("项目总管")) {
    role = "supervisor";
    content = supervisorState ? `${PLAN}\n\n{"continue_state":"${supervisorState}"}` : PLAN;
  } else {
    content = PRD;
  }
  if (callCount > 1 && callCount <= emptyAllUntil) content = "";
  return { role, content };
}

function writeJson(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(value));
}

async function openAi(reqBody, res, system) {
  if (unsupportedStreamUsage && reqBody.stream_options?.include_usage) {
    writeJson(res, 400, { error: { message: "unsupported stream_options.include_usage" } });
    return;
  }
  const model = reqBody.model || "mock-1";
  const { role, content } = responseFor(reqBody, system);
  const reasoning = /reasoner/i.test(model) ? `模拟推理链:角色=${role} → 核对约束 → 组织输出。` : "";
  const usage = usageFor(reqBody, content, reasoning);
  console.log(`[mock] call#${callCount} protocol=openai role=${role} stream=${reqBody.stream === true}`);

  if (reqBody.stream !== true || forceNonStream) {
    writeJson(res, 200, {
      model,
      choices: [{ message: { role: "assistant", content, ...(reasoning ? { reasoning_content: reasoning } : {}) } }],
      ...(includeUsage ? {
        usage: {
          prompt_tokens: usage.input,
          completion_tokens: usage.output,
          total_tokens: usage.total,
          prompt_tokens_details: { cached_tokens: 0 },
          completion_tokens_details: { reasoning_tokens: usage.reasoning },
        },
      } : {}),
    });
    return;
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  const chunks = [];
  if (reasoning) for (let i = 0; i < reasoning.length; i += 12) chunks.push({ reasoning_content: reasoning.slice(i, i + 12) });
  for (let i = 0; i < content.length; i += 20) chunks.push({ content: content.slice(i, i + 20) });
  await sleep(delayMs);
  for (let index = 0; index < chunks.length; index++) {
    if (res.destroyed) return;
    if (abortAfterChunks && index === abortAfterChunks) {
      res.destroy();
      return;
    }
    res.write(`data: ${JSON.stringify({ model, choices: [{ index: 0, delta: chunks[index] }] })}\n\n`);
    await sleep(delayMs);
  }
  if (includeUsage && reqBody.stream_options?.include_usage) {
    res.write(`data: ${JSON.stringify({
      model,
      choices: [],
      usage: {
        prompt_tokens: usage.input,
        completion_tokens: usage.output,
        total_tokens: usage.total,
        prompt_tokens_details: { cached_tokens: 0 },
        completion_tokens_details: { reasoning_tokens: usage.reasoning },
      },
    })}\n\n`);
  }
  res.write("data: [DONE]\n\n");
  res.end();
}

async function anthropic(reqBody, res, system) {
  const model = reqBody.model || "mock-anthropic";
  const { role, content } = responseFor(reqBody, system);
  const thinking = reqBody.thinking?.type === "enabled" ? `核对角色 ${role} 的约束,再生成可审计结果。` : "";
  const usage = usageFor(reqBody, content, thinking);
  console.log(`[mock] call#${callCount} protocol=anthropic role=${role} stream=${reqBody.stream === true}`);

  if (reqBody.stream !== true || forceNonStream) {
    writeJson(res, 200, {
      model,
      content: [
        ...(thinking ? [{ type: "thinking", thinking }] : []),
        { type: "text", text: content },
      ],
      ...(includeUsage ? {
        usage: { input_tokens: usage.input, output_tokens: usage.output, cache_read_input_tokens: 0 },
      } : {}),
    });
    return;
  }

  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  await sleep(delayMs);
  send("message_start", {
    type: "message_start",
    message: { model, usage: { input_tokens: usage.input, output_tokens: 1, cache_read_input_tokens: 0 } },
  });
  let emitted = 0;
  if (thinking) {
    send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } });
    for (let i = 0; i < thinking.length; i += 12) {
      if (abortAfterChunks && emitted === abortAfterChunks) return res.destroy();
      send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: thinking.slice(i, i + 12) } });
      emitted++;
      await sleep(delayMs);
    }
    send("content_block_stop", { type: "content_block_stop", index: 0 });
  }
  const textIndex = thinking ? 1 : 0;
  send("content_block_start", { type: "content_block_start", index: textIndex, content_block: { type: "text", text: "" } });
  for (let i = 0; i < content.length; i += 20) {
    if (abortAfterChunks && emitted === abortAfterChunks) return res.destroy();
    send("content_block_delta", { type: "content_block_delta", index: textIndex, delta: { type: "text_delta", text: content.slice(i, i + 20) } });
    emitted++;
    await sleep(delayMs);
  }
  send("content_block_stop", { type: "content_block_stop", index: textIndex });
  if (includeUsage) {
    send("message_delta", {
      type: "message_delta",
      delta: { stop_reason: "end_turn" },
      usage: { input_tokens: usage.input, output_tokens: usage.output, cache_read_input_tokens: 0 },
    });
  }
  send("message_stop", { type: "message_stop" });
  res.end();
}

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    void (async () => {
      const protocol = req.url === "/v1/chat/completions" ? "openai" : req.url === "/v1/messages" ? "anthropic" : null;
      if (req.method !== "POST" || !protocol) return writeJson(res, 404, { error: "not found" });
      callCount++;
      if (failAlways || (failAt > 0 && callCount === failAt)) return writeJson(res, 500, { error: "injected failure" });
      const reqBody = JSON.parse(body || "{}");
      const system = protocol === "anthropic"
        ? String(reqBody.system ?? "")
        : (reqBody.messages ?? []).filter((message) => message.role === "system").map((message) => message.content).join("\n");
      if (protocol === "openai") await openAi(reqBody, res, system);
      else await anthropic(reqBody, res, system);
    })().catch((error) => {
      console.error("[mock] request error", error);
      if (!res.headersSent) writeJson(res, 500, { error: String(error) });
      else res.destroy();
    });
  });
});

const port = Number(process.env.MOCK_PORT || 3999);
server.listen(port, () => console.log(`Mock LLM listening on http://localhost:${port}/v1`));
