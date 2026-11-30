import { generateCode } from "../engine";
import { scaffold } from "../engine/templates/scaffold";
import { getActiveLlm } from "../../llm/client";
import { callLlmStream, ExecError, extractJson } from "./helpers";
import { extractComponentPlan } from "./architect";
import type { Executor, ExecutorContext } from "../machine/types";

type CodeFile = { path: string; content: string };

/** 仅接受 src/ 下组件源码(工程壳由 scaffold 保底,禁止 LLM 越权改写构建配置) */
function sanitizeComponents(files: CodeFile[]): CodeFile[] {
  return files.filter((f) => /^src\/[\w./-]+\.(tsx|ts)$/.test(f.path) && f.path !== "src/main.tsx");
}

/** 组件集 = 基准组件 + LLM 补丁(同名覆盖/新增);随后 scaffold 统一重组工程壳与 preview.html */
function assembleWithLlmPatch(ctx: ExecutorContext, base: CodeFile[], patch: CodeFile[]): CodeFile[] {
  const components = new Map(sanitizeComponents(base).map((f) => [f.path, f]));
  for (const f of sanitizeComponents(patch)) components.set(f.path, f);
  const merged = [...components.values()];
  const app = merged.find((f) => f.path === "src/App.tsx");
  if (!app || !app.content.includes("export default function App")) {
    throw new ExecError("LLM 代码未通过结构校验(缺少 src/App.tsx 根组件导出)");
  }
  return scaffold(ctx.spec, merged);
}

/** LLM 生成/修复组件代码,统一 JSON 文件集契约;结构问题抛 ExecError 交状态机重试 */
async function llmCode(ctx: ExecutorContext, base: CodeFile[]): Promise<CodeFile[]> {
  const { spec, feedback } = ctx;
  const arch = ctx.artifacts.filter((a) => a.type === "architecture" && !a.superseded).at(-1)?.content ?? "";
  const plan = extractComponentPlan(arch);
  const manifest = (plan.length ? plan : sanitizeComponents(base).map((f) => f.path)).join("\n");
  const current = feedback
    ? `\n\n当前组件代码(供参考修改):\n${sanitizeComponents(base)
        .map((f) => `// ---- ${f.path} ----\n${f.content}`)
        .join("\n\n")
        .slice(0, 6000)}`
    : "";

  const raw = await callLlmStream(
    ctx.run.id,
    [
      {
        role: "system",
        content:
          '你是资深前端工程师。输出严格 JSON:{"files":[{"path":"src/App.tsx","content":"..."}]},只包含 src/ 下组件源码(App.tsx、components/*.tsx、types.ts)。硬性约定:React 18 + TSX;组件一律默认导出;只允许依赖 react 与相对路径组件;样式用 Tailwind 静态类名(禁止动态拼接),主题色用 var(--accent);数据用 localStorage 持久化;代码完整可编译,不使用 dangerouslySetInnerHTML。',
      },
      {
        role: "user",
        content: `应用:${spec.appName}(${spec.tagline})\n主色:${spec.accentName} ${spec.accent}\n需求:${spec.prompt}\n核心功能:\n${spec.features.map((f) => `- ${f}`).join("\n")}\n\n文件清单(需全部覆盖):\n${manifest}${feedback ? `\n\n修改意见:${feedback}` : ""}${current}`,
      },
    ],
    {
      maxTokens: 8000,
      timeoutMs: 90_000,
      // JSON 文件集不过正文通道(避免与最终 src/App.tsx 产物混淆),仅透传思考
      onThinking: (d) => ctx.stream.thinking(d),
    }
  );
  const parsed = extractJson(raw.content) as { files?: CodeFile[] } | null;
  if (!parsed?.files?.length || !parsed.files.every((f) => f.path && typeof f.content === "string" && f.content.trim())) {
    throw new ExecError("LLM 代码输出未通过结构校验(JSON 文件清单缺失或为空)");
  }
  return parsed.files;
}

/**
 * 工程师:LLM 生成组件代码(首轮与返工统一走 LLM),工程壳由 scaffold 确定性组装。
 * - LLM 结构校验失败 → 状态机自纠重试;调用失败/无 Key → 确定性模板降级
 * - 无论哪条路径,产物都经 scaffold 重组,保证 preview.html 与工程源码始终同源
 */
export const engineerExecutor: Executor = {
  role: "engineer",
  async run(ctx) {
    const base: CodeFile[] = ctx.feedback
      ? ctx.files.map((f) => ({ path: f.path, content: f.content }))
      : generateCode(ctx.spec);

    // 提前开卡:LLM 生成期间仅思考通道有进度,产出后按块推送 src/App.tsx
    ctx.stream.start({ type: "code", title: "src/App.tsx" });

    let files = base;
    let usedLlm = false;
    if (getActiveLlm()) {
      try {
        const patch = await llmCode(ctx, base);
        files = assembleWithLlmPatch(ctx, base, patch);
        usedLlm = true;
      } catch (err) {
        if (err instanceof ExecError) throw err;
        // 调用失败 → 降级:确定性基底
        files = base;
      }
    }

    if (!usedLlm && ctx.feedback) {
      // 无 LLM:确定性重生成,把反馈记录进 README
      const readme = files.find((f) => f.path === "README.md");
      if (readme) readme.content += `\n\n## 迭代反馈\n${ctx.feedback}\n`;
    }

    const appTsx = files.find((f) => f.path === "src/App.tsx");
    const code = appTsx?.content ?? "";
    // 代码体分块推流(400 字/块,一次性冲刷,保持逐行可读)
    for (let i = 0; i < code.length; i += 400) ctx.stream.text(code.slice(i, i + 400));
    return {
      artifact: {
        type: "code",
        title: "src/App.tsx",
        content: code,
      },
      summary: `编码完成${usedLlm ? "(LLM)" : ""}:${files.length} 个文件共 ${files.reduce((n, f) => n + f.content.split("\n").length, 0)} 行。`,
      files,
    };
  },
};
