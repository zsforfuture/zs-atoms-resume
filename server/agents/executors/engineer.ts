import * as Babel from "@babel/standalone";
import {
  formatSourceTypeDiagnostic,
  formatSourceTypeDiagnostics,
  generateCode,
  typecheckSources,
  type SourceTypeDiagnostic,
} from "../engine";
import { scaffold } from "../engine/templates/scaffold";
import { productNameFromPrd } from "../engine/intent";
import { getActiveLlm, LlmEmptyResponseError } from "../../llm/client";
import { callLlmStream, ExecError, extractJson, requirementContext } from "./helpers";
import { RunTerminationError } from "../machine/runControl";
import {
  formatRunHandoff,
  latestActiveArtifact,
  mergeContextMeta,
  selectDocument,
  selectFileContext,
} from "../context";
import { extractComponentPlan } from "./architect";
import { applyUnifiedHunks, parsePatchResponse, PatchError, PATCH_GUIDE } from "./patches";
import type { Executor, ExecutorContext } from "../machine/types";

type CodeFile = { path: string; content: string };

/** 模板串内统一换行符(避免嵌套模板内的 \n 转义混乱) */
const NEWLINE = "\n";

/** 仅接受 src/ 下组件源码(工程壳由 scaffold 保底,禁止 LLM 越权改写构建配置与项目空间存储助手) */
function sanitizeComponents(files: CodeFile[]): CodeFile[] {
  return files.filter(
    (f) => /^src\/[\w./-]+\.(tsx|ts)$/.test(f.path) && !f.path.endsWith(".d.ts") && f.path !== "src/main.tsx" && f.path !== "src/storage.ts"
  );
}

/**
 * 解析逐文件代码块。推理模型对「长代码 + JSON 转义」容易把 max_tokens 全耗在 reasoning_content,
 * 因此主契约改为 --- FILE: path --- + fenced code;JSON 仅作旧响应兼容。
 */
function parseCodeFiles(raw: string, expectedPaths: string[]): CodeFile[] {
  const marker = /(?:^|\n)\s*(?:={3,}|-{3,})?\s*FILE:\s*`?(src\/[\w./-]+\.(?:tsx|ts))`?\s*(?:={3,}|-{3,})?\s*(?=\n|$)/gi;
  const matches = [...raw.matchAll(marker)];
  if (matches.length) {
    return matches.map((match, index) => {
      const start = (match.index ?? 0) + match[0].length;
      const end = index + 1 < matches.length ? matches[index + 1].index ?? raw.length : raw.length;
      const content = raw
        .slice(start, end)
        .replace(/^\s*```(?:tsx|ts|typescript)?[^\n]*\n/i, "")
        .replace(/\n```\s*$/, "")
        .trim();
      return { path: match[1], content };
    });
  }

  // 兼容旧 JSON 文件集响应
  const parsed = extractJson(raw) as { files?: CodeFile[] } | null;
  if (parsed?.files?.length) return parsed.files;

  // 模型省略 FILE 标记时,仅在文件数量可确定映射的情况下接受裸代码块
  const fences = [...raw.matchAll(/```(?:tsx|ts|typescript)?[^\n]*\n([\s\S]*?)```/gi)].map((match) => match[1].trim());
  if (fences.length > 1 && fences.length === expectedPaths.length) {
    return fences.map((content, index) => ({ path: expectedPaths[index], content }));
  }
  if (fences.length === 1 && expectedPaths.length === 1) {
    return [{ path: expectedPaths[0], content: fences[0] }];
  }
  if (fences.length === 1 && fences[0].includes("export default function App")) {
    return [{ path: "src/App.tsx", content: fences[0] }];
  }
  return [];
}

/** 首次组件集 = LLM 完整文件集;迭代组件集 = 现有工程 + LLM 补丁;随后 scaffold 统一重组工程壳与 preview.html */
function assembleWithLlmPatch(ctx: ExecutorContext, base: CodeFile[], patch: CodeFile[]): CodeFile[] {
  // 首次构建完全采用 LLM 文件集,避免内置兜底应用的无关组件混入;仅真实迭代保留并补丁旧文件
  const components = new Map(sanitizeComponents(ctx.files.length ? base : []).map((f) => [f.path, f]));
  for (const f of sanitizeComponents(patch)) components.set(f.path, f);
  const merged = [...components.values()];
  const app = merged.find((f) => f.path === "src/App.tsx");
  if (!app || !app.content.includes("export default function App")) {
    throw new ExecError("LLM 代码未通过结构校验(缺少 src/App.tsx 根组件导出)");
  }
  const productName = productNameFromPrd(latestActiveArtifact(ctx.artifacts, "prd")?.content);
  return scaffold(productName ? { ...ctx.spec, appName: productName } : ctx.spec, merged);
}

const CODE_SYSTEM = `你是资深前端工程师。先在内部快速确定当前文件接口、状态流与关键逻辑,再基于需求与技术方案生成完整组件源码,不要输出 JSON,不要在正文复述推理。每个文件严格使用以下格式(路径行单独一行,后接代码块):
--- FILE: src/App.tsx ---
\`\`\`tsx
// 完整代码
\`\`\`
每次调用只生成用户指定的「本次目标文件」,禁止同时输出其他文件;只允许 src/ 下组件源码(App.tsx、components/*.tsx、types.ts 以及架构明确要求的其他 src/*.ts)。硬性约定:React 18 + TSX;组件文件默认导出,纯 TS 模块按架构导出命名接口;只允许依赖 react 与相对路径组件;样式用 Tailwind 静态类名(禁止动态拼接),主题色用 var(--accent);数据用 localStorage 持久化,且所有存储键必须通过 storageKey() 生成(从 ./storage 或 ../storage 导入,如 localStorage.setItem(storageKey("items"), ...)),严禁写死全局 key——不同项目共享浏览器存储,必须按项目空间隔离;代码完整可编译,不使用 dangerouslySetInnerHTML。完整文件集共同覆盖 PRD 的全部 P0 功能,当前文件只承担架构分配给它的职责,不得在单个文件中重复实现其他模块;App.tsx 只负责组合模块与轻量交互,复杂规则放入对应引擎或 Hook。界面文案与应用主题一致。内部推理只快速确定本文件接口与关键逻辑,不要推演或预写其他文件,随即直接输出当前文件的完整代码块。`;

/** patch 模式(第 1 次调用):既有文件的最小 diff 输出契约;模型不遵循时由调用方回退整文件契约 */
const PATCH_SYSTEM = `你是资深前端工程师。先在内部核对本轮指令与目标文件的最小修改点,再严格输出统一 diff hunks 格式(见用户消息中的格式说明),不要输出完整文件、不要输出 JSON、不要复述推理。若改动涉及文件整体结构重写,直接输出整文件契约(--- FILE: 路径 --- 后接完整代码块)。`;

/** LLM 生成/修复组件代码,统一逐文件代码块契约;结构问题抛 ExecError 交状态机重试 */
async function llmCode(ctx: ExecutorContext, base: CodeFile[]): Promise<CodeFile[]> {
  const { spec, feedback } = ctx;
  const architecture = latestActiveArtifact(ctx.artifacts, "architecture");
  const architectureSelection = selectDocument(architecture, 6000);
  const prd = selectDocument(latestActiveArtifact(ctx.artifacts, "prd"), 5000);
  const plan = extractComponentPlan(architecture?.content ?? "");
  const manifest = (plan.length ? plan : sanitizeComponents(base).map((f) => f.path)).join("\n");
  // 首次构建的 base 只是无 LLM 时的兜底模板,不能当作需求上下文注入;仅迭代/修复时注入真实工程文件。
  const existingFiles = ctx.files.length ? sanitizeComponents(base) : [];
  const changeRequest = [feedback, spec.instruction].filter(Boolean).join("\n");
  const incremental = ctx.scope?.mode === "incremental" && ctx.scope.files.length > 0;
  const fileSelection = incremental ? null : selectFileContext({
    files: existingFiles,
    priorityPaths: ["src/App.tsx", ...plan],
    feedback: changeRequest || null,
    maxTokens: 8_000,
  });
  ctx.stream.context(incremental
    ? { incremental: true, selectedFiles: ctx.scope?.files ?? [], reason: "最小 File Contract" }
    : mergeContextMeta(architectureSelection.meta, ...(fileSelection ? [fileSelection.meta] : [])));

  const featureLines = spec.features.map((f) => `- ${f}`).join(NEWLINE);
  const userParts = incremental
    ? [
        `项目总需求:${ctx.project.prompt}`,
        `本轮修改指令:${changeRequest || spec.instruction}`,
        `应用:${spec.appName};主色:${spec.accentName} ${spec.accent}`,
        `项目空间:${spec.workspace ?? "shared"};存储键必须经 storageKey() 生成`,
        `文件清单与接口边界:${NEWLINE}${manifest}`,
        `影响范围:仅修改 ${ctx.scope?.files.join("、")};其他文件保持不变`,
      ]
    : [
        requirementContext(ctx),
        `应用:${spec.appName}(${spec.tagline})`,
        `主色:${spec.accentName} ${spec.accent}`,
        `项目空间:${spec.workspace ?? "shared"}(工程已内置 src/storage.ts,导出 storageKey(name) 与 WORKSPACE;所有 localStorage 键必须经 storageKey() 生成)`,
        prd.text ? `需求文档(以 PRD 为准):${NEWLINE}${prd.text}` : `核心功能(规则引擎参考):${NEWLINE}${featureLines}`,
        `最新生效架构:${NEWLINE}${architectureSelection.text}`,
        `文件清单(需全部覆盖):${NEWLINE}${manifest}`,
        changeRequest ? `修改意见:${changeRequest}` : "",
        existingFiles.length
          ? `按完整文件选择的当前组件代码(增量修改基底,无对应文件则由你新建):${NEWLINE}${fileSelection?.text ?? ""}`
          : "首次构建:直接依据 PRD 与架构创建全部组件,不要参考或复述任何内置模板代码。",
        formatRunHandoff(ctx.run),
      ];
  const plannedTargets = [...new Set([...plan, ...existingFiles.map((file) => file.path)])];
  const allTargets = plannedTargets.length ? plannedTargets : sanitizeComponents(base).map((file) => file.path);
  const feedbackTargets = changeRequest ? allTargets.filter((target) => changeRequest.includes(target)) : [];
  // 总管影响范围判定优先:允许现存文件补丁,也允许明确规划的新组件文件。
  const scopeTargets = ctx.scope?.mode === "incremental" ? ctx.scope.files : [];
  const targets = scopeTargets.length ? scopeTargets : feedbackTargets.length ? feedbackTargets : allTargets;
  const patches: CodeFile[] = [];
  for (const target of targets) {
    const currentTarget = existingFiles.find((candidate) => candidate.path === target);
    let file: CodeFile | null = null;
    let patchHint = "";
    const typesContract = incremental && target !== "src/types.ts" && (!currentTarget || /["'][^"']*types["']/.test(currentTarget.content))
      ? existingFiles.find((candidate) => candidate.path === "src/types.ts")
      : null;
    const targetParts = [
      ...userParts,
      typesContract ? `相关类型契约(只读,禁止在本响应重写):${NEWLINE}${typesContract.content}` : "",
    ];

    // ①既有文件先走最小 diff(1 次调用):响应未命中 patch 形态 / hunk 应用失败 / 空响应
    //   → 回退 ②整文件;新文件 diff 无意义,恒走 ②。每个文件 LLM 调用仍以 2 次封顶,预算结构不变。
    if (currentTarget) {
      try {
        ctx.stream.phase("generating");
        const raw = await callLlmStream(
          ctx.run.id,
          [
            { role: "system", content: PATCH_SYSTEM },
            {
              role: "user",
              content: [
                ...targetParts,
                `本次目标文件:${target}(只输出该文件的最小 diff hunks,不得重写无关代码;禁止输出第二个文件)`,
                PATCH_GUIDE,
                `当前目标文件完整内容(diff 基底,上下文行必须逐字来自该内容,禁止猜测其余部分):${NEWLINE}${currentTarget.content}`,
              ].join(`${NEWLINE}${NEWLINE}`),
            },
          ],
          {
            maxTokens: 8000,
            timeoutMs: 90_000,
            totalTimeoutMs: 180_000,
            // 原始代码不过正文通道,仅透传思考
            onThinking: (d) => ctx.stream.thinking(d),
          }
        );
        ctx.stream.phase("validating");
        const parsedPatch = parsePatchResponse(raw.content, [target]);
        const filePatch = parsedPatch?.get(target);
        if (filePatch) {
          const updated = applyUnifiedHunks(currentTarget.content, filePatch.hunks);
          try {
            Babel.transform(updated, { filename: target, presets: ["react", "typescript"] });
          } catch (err) {
            const message = err instanceof Error ? err.message.split("\n")[0] : String(err);
            throw new ExecError(`最小 diff 应用后未通过 TSX 语法校验(目标 ${target}):${message}`);
          }
          file = { path: target, content: updated };
        }
      } catch (err) {
        // patch 协议兜底:不遵循 diff 格式 / hunk 应用失败 / 空响应 → 回退整文件,反馈随 ② 注入
        if (!(err instanceof PatchError || err instanceof LlmEmptyResponseError || err instanceof ExecError)) throw err;
        patchHint = err instanceof Error ? err.message : String(err);
      }
    }

    // ②整文件通道(新文件恒走此路;patch 回退仅剩 1 次调用):CODE_SYSTEM 原契约与校验不变
    if (!file) {
      // 空响应、结构不完整或语法截断都只重试当前文件;QA 指明文件时也只修复对应文件
      for (const maxTokens of currentTarget ? [16_000] : [12_000, 16_000]) {
        try {
          ctx.stream.phase("generating");
          const raw = await callLlmStream(
            ctx.run.id,
            [
              { role: "system", content: CODE_SYSTEM },
              {
                role: "user",
                content: [
                  ...targetParts,
                  `本次目标文件:${target}`,
                  currentTarget
                    ? `当前目标文件完整内容(必须在此基础上修改,不得因共享上下文截断而猜测其接口):${NEWLINE}${currentTarget.content}`
                    : "当前目标文件尚不存在,按架构与其他模块的导出契约新建。",
                  patchHint ? `上一轮最小 diff 未通过(${patchHint}),请忽略 diff 要求,直接输出完整文件内容。` : "",
                  `只生成 ${target} 的完整内容,确保与文件清单中的其他模块接口一致;禁止输出第二个文件。`,
                ].join(`${NEWLINE}${NEWLINE}`),
              },
            ],
            {
              maxTokens,
              timeoutMs: 90_000,
              totalTimeoutMs: 180_000,
              // 原始代码不过正文通道(避免与最终 src/App.tsx 产物混淆),仅透传思考
              onThinking: (d) => ctx.stream.thinking(d),
            }
          );
          ctx.stream.phase("validating");
          const parsed = parseCodeFiles(raw.content, [target]);
          const candidate = parsed.length === 1 ? parsed[0] : null;
          if (!candidate || candidate.path !== target || !candidate.content.trim()) {
            throw new ExecError(`LLM 代码输出未通过结构校验(目标 ${target},FILE 标记或代码块缺失/为空)`);
          }
          try {
            Babel.transform(candidate.content, { filename: target, presets: ["react", "typescript"] });
          } catch (err) {
            const message = err instanceof Error ? err.message.split("\n")[0] : String(err);
            throw new ExecError(`LLM 代码输出未通过 TSX 语法校验(目标 ${target}):${message}`);
          }
          file = candidate;
          break;
        } catch (err) {
          const retryable = err instanceof LlmEmptyResponseError || err instanceof ExecError;
          if (!retryable || maxTokens === 16_000) throw err;
        }
      }
    }
    if (!file) throw new ExecError(`LLM 代码输出为空(目标 ${target})`);
    patches.push(file);
  }
  return patches;
}

const MAX_TYPE_REPAIR_ROUNDS = 2;

function diagnosticSetSignature(diagnostics: SourceTypeDiagnostic[]): string {
  return diagnostics.map((diagnostic) => diagnostic.signature).sort().join("\n");
}

function reactRuntimeTypeFailure(diagnostics: SourceTypeDiagnostic[]): SourceTypeDiagnostic | undefined {
  return diagnostics.find(
    (diagnostic) => diagnostic.code === 7016 && /module ['"]react(?:-dom)?(?:\/[^'"]*)?['"]/.test(diagnostic.message)
  );
}

/** 编码产物先自检再提交;修复必须收敛,环境错误不得转化为无关源码重写。 */
async function assembleWithTypeRepair(
  ctx: ExecutorContext,
  base: CodeFile[]
): Promise<{ files: CodeFile[]; repairs: number; remainingErrors: number }> {
  let currentFiles = assembleWithLlmPatch(ctx, base, await llmCode(ctx, base));
  let currentDiagnostics = typecheckSources(currentFiles);
  let bestFiles = currentFiles;
  let bestDiagnostics = currentDiagnostics;
  let repairs = 0;
  const seen = new Set<string>();

  while (currentDiagnostics.length && repairs < MAX_TYPE_REPAIR_ROUNDS) {
    const signature = diagnosticSetSignature(currentDiagnostics);
    if (seen.has(signature)) break;
    seen.add(signature);

    const environmentFailure = reactRuntimeTypeFailure(currentDiagnostics);
    if (environmentFailure) {
      throw new ExecError(
        `QA React 类型运行环境异常:${formatSourceTypeDiagnostic(environmentFailure)};请检查 Runtime Profile 与生产依赖,停止源码返工`
      );
    }

    const feedback = `QA 未通过项:类型安全:TypeScript 跨文件检查失败:${formatSourceTypeDiagnostics(currentDiagnostics).join("；")}`;
    const repairCtx: ExecutorContext = {
      ...ctx,
      files: currentFiles.map((file) => ({
        ...file,
        project_id: ctx.project.id,
        updated_at: ctx.files.find((candidate) => candidate.path === file.path)?.updated_at ?? new Date().toISOString(),
      })),
      feedback,
      scope: null,
    };
    const repairedFiles = assembleWithLlmPatch(repairCtx, currentFiles, await llmCode(repairCtx, currentFiles));
    repairs += 1;
    const repairedDiagnostics = typecheckSources(repairedFiles);
    if (!repairedDiagnostics.length) return { files: repairedFiles, repairs, remainingErrors: 0 };

    if (repairedDiagnostics.length < bestDiagnostics.length) {
      bestFiles = repairedFiles;
      bestDiagnostics = repairedDiagnostics;
    }
    currentFiles = repairedFiles;
    currentDiagnostics = repairedDiagnostics;
  }

  return { files: bestFiles, repairs, remainingErrors: bestDiagnostics.length };
}

/**
 * 工程师:先思考实现方案,再 LLM 生成组件代码(首轮与返工统一走 LLM),工程壳由 scaffold 确定性组装。
 * - 迭代场景以现有工程文件为增量基底(而不是重新生成模板),保证第二轮改动不丢上一轮成果
 * - LLM 结构校验/调用失败 → 状态机自纠重试;仅无 Key 时使用确定性模板
 * - 无论哪条路径,产物都经 scaffold 重组,保证 preview.html 与工程源码始终同源
 */
export const engineerExecutor: Executor = {
  role: "engineer",
  async run(ctx) {
    const base: CodeFile[] = ctx.files.length
      ? ctx.files.map((f) => ({ path: f.path, content: f.content }))
      : generateCode(ctx.spec);

    // 提前开卡:LLM 生成期间仅思考通道有进度,产出后按块推送 src/App.tsx
    ctx.stream.start({ type: "code", title: "src/App.tsx" });

    let files = base;
    let usedLlm = false;
    let typeCheckSummary = "";
    if (getActiveLlm()) {
      try {
        const assembled = await assembleWithTypeRepair(ctx, base);
        files = assembled.files;
        typeCheckSummary = assembled.remainingErrors
          ? `类型自检仍余 ${assembled.remainingErrors} 项,交 QA 复核`
          : `类型自检通过${assembled.repairs ? `(内部修复 ${assembled.repairs} 轮)` : ""}`;
        usedLlm = true;
      } catch (err) {
        // 已配置 LLM 时不再静默降级模板代码:失败一律交状态机自纠重试 → 回滚 → 终止
        if (err instanceof ExecError || err instanceof RunTerminationError) throw err;
        throw new ExecError(`编码 LLM 调用失败:${err instanceof Error ? err.message : String(err)}`);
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
      summary: `编码完成${usedLlm ? "(LLM,先思考后落地)" : "(内置引擎)"}:${files.length} 个文件共 ${files.reduce((n, f) => n + f.content.split("\n").length, 0)} 行;组件:${files
        .filter((f) => f.path.startsWith("src/components/"))
        .map((f) => f.path.replace("src/components/", ""))
        .join("、") || "无"}${typeCheckSummary ? `;${typeCheckSummary}` : ""}`,
      files,
    };
  },
};