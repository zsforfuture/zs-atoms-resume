/**
 * 本地 OpenAI 兼容 Mock 服务,用于离线验证 LLM 链路:
 *   node scripts/mock-llm.mjs  →  http://localhost:3999/v1
 * 在「模型设置」中添加自定义 Provider,base_url 填 http://localhost:3999/v1 即可。
 *
 * 故障注入(用于验证多Agent状态机的 重试/降级/回滚/升级 路径):
 *   MOCK_FAIL_ALWAYS=1       所有调用返回 500(验证降级 → 规则引擎)
 *   MOCK_FAIL_AT=2           第 2 次调用返回 500
 *   MOCK_BAD_PRD_UNTIL=3     前 3 次分析师调用返回无标题文本(验证结构校验失败 → 自纠重试)
 */
import http from "node:http";

const failAlways = process.env.MOCK_FAIL_ALWAYS === "1";
const failAt = Number(process.env.MOCK_FAIL_AT || 0);
const badPrdUntil = Number(process.env.MOCK_BAD_PRD_UNTIL || 0);

const PRD =
  "# 产品需求文档(Mock LLM)\n\n## 需求背景\n由本地 Mock 服务生成,用于验证 LLM 调用链路。\n\n## 目标用户\n追求效率的个人用户\n\n## 核心功能(P0)\n1. 功能验证通过\n2. 数据持久化可用\n\n## 非功能需求\n- 响应式布局\n\n## 验收标准\n- 核心操作可手工验证\n";

/** QA 注入:工程师修复调用返回「坏」文件,触发 QA 驳回 → 返工循环 → 升级人工 */
const BROKEN_TSX = "export default function Broken() {\n  return <div>无效入口</div>;\n}\n";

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
    if (isProbe) {
      content = "pong";
    } else if (system.includes("分析师")) {
      content = badPrdUntil > 0 && callCount <= badPrdUntil ? "这是一段缺少文档标题的测试响应。" : PRD;
    } else if (system.includes("工程师")) {
      content = JSON.stringify({ files: [{ path: "src/App.tsx", content: BROKEN_TSX }] });
    } else {
      content = PRD;
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        model: reqBody.model || "mock-1",
        choices: [{ message: { role: "assistant", content } }],
      })
    );
  });
});

server.listen(3999, () => console.log("Mock LLM  listening on http://localhost:3999/v1"));