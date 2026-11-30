import { generateCode } from "../engine";
import { getActiveLlm } from "../../llm/client";
import { callLlm, ExecError, extractJson } from "./helpers";
import type { Executor } from "../machine/types";

/**
 * 工程师:生成完整 React + TSX 工程并落库。
 * - 无反馈:按 spec 确定性生成脚手架
 * - 有反馈(QA 驳回/人工门驳回):LLM 可用时让模型修复文件集,否则确定性重生成 + 反馈记录
 */
export const engineerExecutor: Executor = {
  role: "engineer",
  async run(ctx) {
    let files = generateCode(ctx.spec);

    if (ctx.feedback && getActiveLlm()) {
      try {
        const manifest = files.map((f) => f.path).join("\n");
        const raw = await callLlm(
          ctx.run.id,
          [
            {
              role: "system",
              content:
                "你是资深前端工程师。用户对当前 React + TypeScript(Vite)工程有修改意见,请返回严格 JSON:{\"files\":[{\"path\":\"...\",\"content\":\"...\"}]},只包含需要修改的文件,content 为完整文件内容。",
            },
            {
              role: "user",
              content: `修改意见:${ctx.feedback}\n\n当前工程文件清单:\n${manifest}`,
            },
          ],
          { maxTokens: 4000, timeoutMs: 60_000 }
        );
        const parsed = extractJson(raw) as { files?: { path: string; content: string }[] } | null;
        if (!parsed?.files?.length || !parsed.files.every((f) => f.path && typeof f.content === "string")) {
          throw new ExecError("LLM 修复输出未通过结构校验(JSON 文件清单缺失)");
        }
        // 以修复结果为基准,未提及的文件保持原样
        const patched = new Map(files.map((f) => [f.path, f]));
        for (const f of parsed.files) patched.set(f.path, f);
        files = [...patched.values()];
      } catch (err) {
        if (err instanceof ExecError) throw err;
        // LLM 调用失败 → 降级:确定性重生成,不影响交付
        files = generateCode(ctx.spec);
      }
    } else if (ctx.feedback) {
      // 无 LLM:确定性重生成,把反馈记录进 README
      const readme = files.find((f) => f.path === "README.md");
      if (readme) readme.content += `\n\n## 迭代反馈\n${ctx.feedback}\n`;
    }

    const appTsx = files.find((f) => f.path === "src/App.tsx");
    return {
      artifact: {
        type: "code",
        title: "src/App.tsx",
        content: appTsx?.content ?? "",
      },
      summary: `编码完成:${files.length} 个文件共 ${files.reduce((n, f) => n + f.content.split("\n").length, 0)} 行。`,
      files,
    };
  },
};