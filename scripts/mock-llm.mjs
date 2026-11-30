/**
 * 本地 OpenAI 兼容 Mock 服务,用于离线验证 LLM 链路:
 *   node scripts/mock-llm.mjs  →  http://localhost:3999/v1
 * 以 DEEPSEEK_BASE_URL=http://localhost:3999/v1 重启 dev 即可把六角色全部重定向到 mock。
 *
 * 按 system prompt 关键词路由到角色响应(项目总管/需求分析师/产品经理/架构师/前端工程师/QA)。
 *
 * 故障注入(用于验证多Agent状态机的 重试/降级/回滚/升级 路径):
 *   MOCK_FAIL_ALWAYS=1       所有调用返回 500(验证降级 → 规则引擎)
 *   MOCK_FAIL_AT=2           第 2 次调用返回 500
 *   MOCK_BAD_PRD_UNTIL=3     前 3 次分析师调用返回无标题文本(验证结构校验失败 → 自纠重试)
 *   MOCK_BROKEN_CODE=1       工程师返回缺 localStorage 的代码(结构合法但 QA 静态驳回 → 返工循环)
 */
import http from "node:http";

const failAlways = process.env.MOCK_FAIL_ALWAYS === "1";
const failAt = Number(process.env.MOCK_FAIL_AT || 0);
const badPrdUntil = Number(process.env.MOCK_BAD_PRD_UNTIL || 0);
const brokenCode = process.env.MOCK_BROKEN_CODE === "1";

const PRD =
  "# 产品需求文档(Mock LLM)\n\n## 需求背景\n由本地 Mock 服务生成,用于验证 LLM 调用链路。\n\n## 目标用户\n追求效率的个人用户\n\n## 核心功能(P0)\n1. 功能验证通过\n2. 数据持久化可用\n\n## 非功能需求\n- 响应式布局\n\n## 验收标准\n- 核心操作可手工验证\n";

const PLAN =
  "# 执行计划(Mock LLM)\n\n## SOP 执行顺序\n1. analyzing 需求分析\n2. designing 功能与页面规划\n3. architecting 技术方案\n4. coding 代码生成\n5. reviewing 质量检查\n6. delivering 交付\n\n## 人工确认门\nG1 需求 / G2 方案 / G3 交付\n\n## 预算与容错\n重试 2 次,回滚 2 次,QA 返工 3 次。\n";

const DESIGN =
  "# 设计方案(Mock LLM)\n\n## 功能清单\n1. 核心功能演示\n2. 本地持久化\n\n## 页面结构\n品牌头部 → 主操作区 → 列表区 → 空状态\n\n## 视觉规范\n主色 var(--accent),系统字体,卡片圆角 16px\n\n## 交互设计\n回车新增,即时反馈。\n";

const ARCH =
  "# 技术方案(Mock LLM)\n\n## 架构决策\nReact + TypeScript + Vite + Tailwind\n\n## 数据模型\nItem { id: string; text: string; done: boolean }\n存储键:atoms-mock-items\n\n## File Tree Plan\n```\nsrc/App.tsx\nsrc/types.ts\nsrc/components/Header.tsx\nsrc/components/ItemList.tsx\nsrc/components/Footer.tsx\n```\n";

/** 默认:结构合法且能通过 QA 静态检查的组件集(App 导出根组件 + localStorage + var(--accent) + 3 组件) */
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

/** MOCK_BROKEN_CODE=1:结构合法(可过 JSON/根组件校验)但缺 localStorage,触发 QA 静态驳回 → 返工循环 */
const BROKEN_APP = GOOD_APP.replace('JSON.parse(localStorage.getItem("atoms-mock-items") || "[]")', "[]").replace(
  '    localStorage.setItem("atoms-mock-items", JSON.stringify(next));\n',
  ""
);

const COMPONENT_FILES = (app) => [
  { path: "src/App.tsx", content: app },
  { path: "src/types.ts", content: "export interface Item { id: string; text: string; done: boolean }\n" },
  { path: "src/components/Header.tsx", content: 'export default function Header() { return <h1 className="text-2xl font-bold">Mock 应用</h1>; }\n' },
  {
    path: "src/components/ItemList.tsx",
    content:
      'import type { Item } from "../types";\nexport default function ItemList({ items }: { items: Item[] }) { return <ul>{items.map((i) => <li key={i.id}>{i.text}</li>)}</ul>; }\n',
  },
  { path: "src/components/Footer.tsx", content: 'export default function Footer() { return <p className="text-sm text-gray-400">由 Mock LLM 生成</p>; }\n' },
];

let callCount = 0;

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
      return;
    }

    callCount++;
    const reqBody = JSON.parse(body || "{}");
    const isProbe = (reqBody.max_tokens ?? 0) <= 16;
    const system = (reqBody.messages ?? [])
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n");

    // 故障注入:HTTP 500
    if (failAlways || (failAt > 0 && callCount === failAt)) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "injected failure" }));
      return;
    }

    let content;
    let role = "other";
    if (isProbe) {
      content = "pong";
      role = "probe";
    } else if (system.includes("QA 工程师")) {
      role = "qa";
      content = JSON.stringify({ passed: true, issues: [] });
    } else if (system.includes("前端工程师")) {
      role = "engineer";
      content = JSON.stringify({ files: COMPONENT_FILES(brokenCode ? BROKEN_APP : GOOD_APP) });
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
      content = PLAN;
    } else {
      content = PRD;
    }
    console.log(`[mock] call#${callCount} role=${role} stream=${reqBody.stream === true}`);

    // 非流式:整段 JSON(旧行为,验证客户端兜底路径)
    if (reqBody.stream !== true) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          model: reqBody.model || "mock-1",
          choices: [{ message: { role: "assistant", content } }],
        })
      );
      return;
    }

    // 流式:text/event-stream,正文约 20 字/5ms;
    // reasoner 模型(如 deepseek-reasoner)先发 reasoning_content 块,验证思考通道。
    const model = reqBody.model || "mock-1";
    const reasoning = `模拟推理链:角色=${role} → 核对 system 约束 → 匹配模板 → 组织输出。`;
    const isReasoner = /reasoner/i.test(model);
    const chunks = [];
    if (isReasoner) for (let i = 0; i < reasoning.length; i += 16) chunks.push({ r: reasoning.slice(i, i + 16) });
    for (let i = 0; i < content.length; i += 20) chunks.push({ c: content.slice(i, i + 20) });

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    let idx = 0;
    const timer = setInterval(() => {
      if (idx >= chunks.length) {
        clearInterval(timer);
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      const ch = chunks[idx++];
      const delta =
        ch.r !== undefined
          ? { reasoning_content: ch.r, content: "" }
          : { content: ch.c };
      res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
    }, 5);
  });
});

server.listen(3999, () => console.log("Mock LLM  listening on http://localhost:3999/v1"));
