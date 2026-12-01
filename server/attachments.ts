import { PDFParse } from "pdf-parse";
import mammoth from "mammoth";
import { getActiveLlm } from "./llm/client";

/**
 * 任务附件解析:上传文件 → 提取文本注入任务提示词。
 * - 文本类(代码/Markdown/CSV 等):直接读取
 * - PDF / DOCX:本地解析提取文字(pdf-parse / mammoth)
 * - 图片:走视觉模型转述为中文描述(DeepSeek 用 deepseek-flash,OpenAI 用 gpt-4o-mini);
 *   未配置 Key 或解析失败时降级为占位说明,不阻塞任务创建
 */

export interface ParsedAttachment {
  name: string;
  size: number;
  kind: "text" | "pdf" | "docx" | "image";
  text: string;
  truncated: boolean;
}

/** 单文件提取文本上限,避免撑爆提示词 */
const MAX_TEXT = 20_000;

const TEXT_EXTENSIONS = new Set([
  "txt", "md", "markdown", "json", "jsonl", "js", "jsx", "ts", "tsx", "mjs", "cjs",
  "css", "scss", "html", "htm", "xml", "yaml", "yml", "csv", "tsv", "log", "sql",
  "py", "java", "go", "rs", "c", "h", "cpp", "hpp", "cs", "rb", "php", "sh", "env",
  "toml", "ini", "cfg", "conf", "svg", "vue", "svelte",
]);

const IMAGE_MIMES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
};

function extOf(name: string): string {
  return name.split(".").pop()?.toLowerCase() ?? "";
}

function clip(text: string): { text: string; truncated: boolean } {
  const clean = text.replaceAll("\r\n", "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (clean.length <= MAX_TEXT) return { text: clean, truncated: false };
  return { text: `${clean.slice(0, MAX_TEXT)}\n…(内容过长已截断)`, truncated: true };
}

/** 图片 → 视觉模型转述;不可用返回空串由调用方降级 */
async function describeImage(mime: string, buf: Buffer): Promise<string> {
  const llm = getActiveLlm();
  if (!llm || llm.protocol !== "openai") return "";
  // 由模型名/网关地址推断厂商(不依赖 ActiveLlm 扩展字段,兼容不同版本 LLM 客户端)
  const isDeepSeek = llm.model.startsWith("deepseek") || llm.baseUrl.includes("deepseek");
  const isOpenAI = llm.model.startsWith("gpt") || llm.baseUrl.includes("openai");
  const model = isDeepSeek ? "deepseek-flash" : isOpenAI ? "gpt-4o-mini" : "";
  if (!model) return "";
  try {
    const res = await fetch(`${llm.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${llm.apiKey}` },
      body: JSON.stringify({
        model,
        max_tokens: 800,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: "请描述这张图片,供软件需求分析使用。重点提取:界面布局与结构、图中的文字信息、数据与图表、配色与视觉风格。若图中包含明确的功能需求请逐条列出。输出 300 字内中文。",
              },
              { type: "image_url", image_url: { url: `data:${mime};base64,${buf.toString("base64")}` } },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) return "";
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    return data.choices?.[0]?.message?.content?.trim() ?? "";
  } catch {
    return "";
  }
}

export async function parseAttachment(name: string, mime: string, buf: Buffer): Promise<ParsedAttachment> {
  const ext = extOf(name);
  const base = { name, size: buf.length };

  if (IMAGE_MIMES[ext] || mime.startsWith("image/")) {
    const description = await describeImage(IMAGE_MIMES[ext] ?? mime, buf);
    return {
      ...base,
      kind: "image",
      text: description
        ? `图片内容(视觉模型转述):\n${description}`
        : `图片文件「${name}」(未配置视觉模型或解析失败,无法读取图片内容,请结合文件名理解)`,
      truncated: false,
    };
  }

  if (ext === "pdf" || mime === "application/pdf") {
    const parser = new PDFParse({ data: new Uint8Array(buf) });
    try {
      const { text } = await parser.getText();
      return { ...base, kind: "pdf", ...clip(text) };
    } finally {
      await parser.destroy().catch(() => {});
    }
  }

  if (ext === "docx" || mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    const { value } = await mammoth.extractRawText({ buffer: buf });
    return { ...base, kind: "docx", ...clip(value) };
  }

  if (TEXT_EXTENSIONS.has(ext) || mime.startsWith("text/")) {
    return { ...base, kind: "text", ...clip(buf.toString("utf-8")) };
  }

  throw new Error(`不支持的文件格式(.${ext || "未知"}),支持文本/代码、PDF、DOCX 与图片`);
}