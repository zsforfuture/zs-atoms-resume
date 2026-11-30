/**
 * 本地 OpenAI 兼容 Mock 服务,用于离线验证 LLM 链路:
 *   node scripts/mock-llm.mjs  →  http://localhost:3999/v1
 * 在「模型设置」中添加自定义 Provider,base_url 填 http://localhost:3999/v1 即可。
 */
import http from "node:http";

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (req.method === "POST" && req.url === "/v1/chat/completions") {
      const reqBody = JSON.parse(body || "{}");
      const isProbe = (reqBody.max_tokens ?? 0) <= 16;
      const content = isProbe
        ? "pong"
        : "# 产品需求文档(Mock LLM)\n\n## 需求背景\n由本地 Mock 服务生成,用于验证 LLM 调用链路。\n\n## 核心功能\n1. 功能验证通过\n";
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          model: reqBody.model || "mock-1",
          choices: [{ message: { role: "assistant", content } }],
        })
      );
    } else {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    }
  });
});

server.listen(3999, () => console.log("Mock LLM  listening on http://localhost:3999/v1"));
