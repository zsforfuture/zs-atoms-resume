import test from "node:test";
import assert from "node:assert/strict";
import { anthropicFrame, dataFrame, fragmentedSse, json, withHttpServer } from "./http";

process.env.ATOMS_LLM_IDLE_TIMEOUT_MS = "35";
process.env.ATOMS_LLM_STREAM_TOTAL_TIMEOUT_MS = "160";
process.env.ATOMS_THINKING_BUDGET_TOKENS = "1024";

const { chat, chatStream, LlmEmptyResponseError, LlmExternalAbortError } = await import("../server/llm/client");
type ActiveLlm = import("../server/llm/client").ActiveLlm;
type ChatMessage = import("../server/llm/client").ChatMessage;

const messages: ChatMessage[] = [
  { role: "system", content: "输出测试结果" },
  { role: "user", content: "开始" },
];

function config(baseUrl: string, protocol: "openai" | "anthropic" = "openai", thinking = true): ActiveLlm {
  return {
    id: `test-${protocol}`,
    name: "test",
    vendor: protocol === "openai" ? "OpenAI" : "Anthropic",
    protocol,
    baseUrl: protocol === "openai" ? `${baseUrl}/v1` : baseUrl,
    apiKey: "test-key",
    model: protocol === "openai" ? "test-reasoner" : "claude-test",
    supportsThinking: thinking,
    supportsStreamUsage: true,
    contextWindow: 128_000,
  };
}

test("OpenAI 分片 SSE 保留 reasoning 和最终空 choices usage", async () => {
  await withHttpServer((req, res, body) => {
    assert.equal(req.url, "/v1/chat/completions");
    assert.equal(JSON.parse(body).stream_options.include_usage, true);
    fragmentedSse(res, [
      dataFrame({ choices: [{ delta: { reasoning_content: "推" } }] }),
      dataFrame({ choices: [{ delta: { reasoning_content: "理", content: "你" } }] }),
      dataFrame({ choices: [{ delta: { content: "好" } }] }),
      dataFrame({
        choices: [],
        usage: {
          prompt_tokens: 12,
          completion_tokens: 7,
          total_tokens: 19,
          prompt_tokens_details: { cached_tokens: 2 },
          completion_tokens_details: { reasoning_tokens: 3 },
        },
      }),
      "data: [DONE]\n\n",
    ]);
  }, async (baseUrl) => {
    let text = "";
    let thinking = "";
    const result = await chatStream(messages, {
      onText: (delta) => (text += delta),
      onThinking: (delta) => (thinking += delta),
    }, config(baseUrl));
    assert.equal(result.content, "你好");
    assert.equal(result.thinking, "推理");
    assert.equal(text, "你好");
    assert.equal(thinking, "推理");
    assert.deepEqual(result.usage, {
      input: 12,
      output: 7,
      reasoning: 3,
      cachedInput: 2,
      total: 19,
      source: "provider",
    });
    assert.ok(result.ttftMs !== null);
    assert.equal(result.thinkingTruncated, false);
  });
});

test("OpenAI 推理耗尽且正文为空时保留 finish_reason 与供应商用量", async () => {
  await withHttpServer((_req, res) => {
    fragmentedSse(res, [
      dataFrame({ choices: [{ delta: { reasoning_content: "持续推理但未输出正文" }, finish_reason: null }] }),
      dataFrame({
        choices: [{ delta: {}, finish_reason: "length" }],
        usage: {
          prompt_tokens: 5000,
          completion_tokens: 12000,
          total_tokens: 17000,
          completion_tokens_details: { reasoning_tokens: 12000 },
        },
      }),
      "data: [DONE]\n\n",
    ]);
  }, async (baseUrl) => {
    await assert.rejects(chatStream(messages, { maxTokens: 12000 }, config(baseUrl)), (error) => {
      assert.ok(error instanceof LlmEmptyResponseError);
      assert.match(error.message, /finish_reason=length/);
      assert.match(error.message, /max_tokens/);
      assert.equal(error.usage?.output, 12000);
      assert.equal(error.usage?.reasoning, 12000);
      return true;
    });
  });
});

test("OpenAI 无 usage 时保守估算且不按 0", async () => {
  await withHttpServer((_req, res) => {
    fragmentedSse(res, [dataFrame({ choices: [{ delta: { content: "ok" } }] }), "data: [DONE]\n\n"]);
  }, async (baseUrl) => {
    const result = await chatStream(messages, {}, config(baseUrl));
    assert.equal(result.usage.source, "estimated");
    assert.ok(result.usage.total > 0);
  });
});

test("OpenAI 非 SSE JSON 兜底同时返回 reasoning 与 usage", async () => {
  await withHttpServer((_req, res) => {
    json(res, 200, {
      choices: [{ message: { content: "正文", reasoning_content: "非流式思考" } }],
      usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 },
    });
  }, async (baseUrl) => {
    let thinking = "";
    const result = await chatStream(messages, { onThinking: (delta) => (thinking += delta) }, config(baseUrl));
    assert.equal(result.content, "正文");
    assert.equal(result.thinking, "非流式思考");
    assert.equal(thinking, "非流式思考");
    assert.equal(result.usage.total, 9);
    assert.equal(result.usage.source, "provider");
  });
});

test("include_usage 明确不支持时仅重试一次并按 baseUrl+model 缓存", async () => {
  const requests: { includeUsage: boolean }[] = [];
  await withHttpServer((_req, res, body) => {
    const parsed = JSON.parse(body);
    const requested = Boolean(parsed.stream_options?.include_usage);
    requests.push({ includeUsage: requested });
    if (requested) return json(res, 400, { error: "unsupported include_usage" });
    fragmentedSse(res, [dataFrame({ choices: [{ delta: { content: "ok" } }] }), "data: [DONE]\n\n"]);
  }, async (baseUrl) => {
    const llm = config(baseUrl);
    await chatStream(messages, {}, llm);
    await chatStream(messages, {}, llm);
    assert.deepEqual(requests, [
      { includeUsage: true },
      { includeUsage: false },
      { includeUsage: false },
    ]);
  });
});

test("其他 HTTP 400 不盲目重试", async () => {
  let requests = 0;
  await withHttpServer((_req, res) => {
    requests++;
    json(res, 400, { error: "temperature invalid" });
  }, async (baseUrl) => {
    await assert.rejects(chatStream(messages, {}, config(baseUrl)), /HTTP 400/);
    assert.equal(requests, 1);
  });
});

test("Anthropic 开启 thinking,累计 usage 采用对账更新", async () => {
  await withHttpServer((_req, res, body) => {
    const parsed = JSON.parse(body);
    assert.equal(parsed.max_tokens, 1124);
    assert.equal(parsed.temperature, 1);
    assert.deepEqual(parsed.thinking, { type: "enabled", budget_tokens: 1024 });
    fragmentedSse(res, [
      anthropicFrame("message_start", {
        type: "message_start",
        message: { usage: { input_tokens: 20, output_tokens: 1, cache_read_input_tokens: 2 } },
      }),
      anthropicFrame("content_block_delta", {
        type: "content_block_delta",
        delta: { type: "thinking_delta", thinking: "思考" },
      }),
      anthropicFrame("content_block_delta", {
        type: "content_block_delta",
        delta: { type: "text_delta", text: "答案" },
      }),
      anthropicFrame("message_delta", {
        type: "message_delta",
        usage: { input_tokens: 20, output_tokens: 9, cache_read_input_tokens: 2 },
      }),
      anthropicFrame("message_stop", { type: "message_stop" }),
    ]);
  }, async (baseUrl) => {
    let thinking = "";
    const result = await chatStream(messages, {
      maxTokens: 100,
      onThinking: (delta) => (thinking += delta),
    }, config(baseUrl, "anthropic"));
    assert.equal(result.content, "答案");
    assert.equal(result.thinking, "思考");
    assert.equal(thinking, "思考");
    assert.equal(result.usage.input, 20);
    assert.equal(result.usage.output, 9);
    assert.equal(result.usage.total, 29);
    assert.equal(result.usage.cachedInput, 2);
  });
});

test("Anthropic 非流式 thinking 触发回调,不支持 thinking 时不发送参数", async () => {
  const bodies: Record<string, unknown>[] = [];
  await withHttpServer((_req, res, body) => {
    bodies.push(JSON.parse(body));
    json(res, 200, {
      content: [
        { type: "thinking", thinking: "完整思考" },
        { type: "text", text: "完整正文" },
      ],
      usage: { input_tokens: 4, output_tokens: 6 },
    });
  }, async (baseUrl) => {
    let thinking = "";
    const enabled = await chatStream(messages, { onThinking: (delta) => (thinking += delta) }, config(baseUrl, "anthropic"));
    assert.equal(enabled.thinking, "完整思考");
    assert.equal(thinking, "完整思考");
    assert.equal(enabled.usage.total, 10);

    const disabled = config(baseUrl, "anthropic", false);
    const result = await chat(messages, { temperature: 0.4, maxTokens: 100 }, disabled);
    assert.equal(result.thinking, "完整思考");
    assert.equal(result.thinkingTruncated, false);
    assert.equal(bodies[0].thinking !== undefined, true);
    assert.equal(bodies[0].max_tokens, 3024);
    assert.equal(bodies[1].thinking, undefined);
    assert.equal(bodies[1].max_tokens, 100);
    assert.equal(bodies[1].temperature, 0.4);
  });
});

test("外部 AbortSignal 分类为运行取消而非 LLM 超时", async () => {
  await withHttpServer((_req, res) => {
    setTimeout(() => {
      if (!res.destroyed) json(res, 200, { choices: [{ message: { content: "late" } }] });
    }, 100);
  }, async (baseUrl) => {
    const controller = new AbortController();
    const pending = chatStream(messages, { signal: controller.signal, timeoutMs: 1000 }, config(baseUrl));
    setTimeout(() => controller.abort(), 10);
    await assert.rejects(pending, (error) => error instanceof LlmExternalAbortError);
  });
});

test("首 token、流空闲和单请求总超时分别归因", async () => {
  await withHttpServer(() => undefined, async (baseUrl) => {
    await assert.rejects(
      chatStream(messages, { timeoutMs: 20 }, config(baseUrl)),
      /首 token 未返回/
    );
  });

  await withHttpServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(dataFrame({ choices: [{ delta: { content: "first" } }] }));
    setTimeout(() => {
      if (!res.destroyed) res.end(dataFrame({ choices: [{ delta: { content: "late" } }] }));
    }, 100);
  }, async (baseUrl) => {
    await assert.rejects(
      chatStream(messages, { timeoutMs: 500 }, config(baseUrl)),
      /长时间无新内容/
    );
  });

  await withHttpServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const timer = setInterval(() => {
      if (res.destroyed) return clearInterval(timer);
      res.write(dataFrame({ choices: [{ delta: { content: "x" } }] }));
    }, 10);
  }, async (baseUrl) => {
    await assert.rejects(
      chatStream(messages, { timeoutMs: 500 }, config(baseUrl)),
      /单请求总上限/
    );
  });
});
