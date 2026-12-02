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
} from "../context";
import { extractComponentPlan } from "./architect";
import { applyUnifiedHunks, parsePatchResponse, PatchError, PATCH_GUIDE } from "./patches";
import type { Executor, ExecutorContext } from "../machine/types";
import type { EngineerTaskBatch } from "@/lib/types";
import {
  completeEngineerTask,
  createEngineerTaskBatch,
  failEngineerTask,
  getActiveEngineerTaskBatch,
  getEngineerTaskWorkspace,
  startEngineerTask,
  type EngineerTaskDraft,
} from "../../repo";
import {
  deterministicEngineerTaskPlan,
  ENGINEER_PLAN_SYSTEM,
  parseEngineerTaskPlan,
  replayEngineerTaskFiles,
  sourceFileContract,
} from "./engineerTasks";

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
每次调用只生成用户指定的「本次目标文件」,禁止同时输出其他文件;只允许 src/ 下组件源码(App.tsx、components/*.tsx、types.ts 以及架构明确要求的其他 src/*.ts)。硬性约定:React 18 + TSX;组件文件默认导出,纯 TS 模块按架构导出命名接口;只允许依赖 react 与相对路径组件;样式用 Tailwind 静态类名(禁止动态拼接),主题色用 var(--accent);数据用 localStorage 持久化,且所有存储键必须通过 storageKey() 生成(从 ./storage 或 ../storage 导入,如 localStorage.setItem(storageKey("items"), ...)),严禁写死全局 key——不同项目共享浏览器存储,必须按项目空间隔离;代码完整可编译,不使用 dangerouslySetInnerHTML。完整文件集共同覆盖 PRD 的全部 P0 功能,当前文件只承担架构分配给它的职责,不得在单个文件中重复实现其他模块;App.tsx 只负责组合模块与轻量交互,复杂规则、表单和展示模块放入架构已有组件或 Hook;App.tsx 控制在 120 行以内,其他单文件原则上控制在 180 行以内,不得为了凑功能在一个文件重复实现其他模块。界面文案与应用主题一致。内部推理只快速确定本文件接口与关键逻辑,不要推演或预写其他文件,随即直接输出当前文件的完整代码块。`;

/** patch 模式(第 1 次调用):既有文件的最小 diff 输出契约;模型不遵循时由调用方回退整文件契约 */
const PATCH_SYSTEM = `你是资深前端工程师。先在内部核对本轮指令与目标文件的最小修改点,再严格输出统一 diff hunks 格式(见用户消息中的格式说明),不要输出完整文件、不要输出 JSON、不要复述推理。若改动涉及文件整体结构重写,直接输出整文件契约(--- FILE: 路径 --- 后接完整代码块)。`;

/** 目标文件只由架构、现有工程和 RunScope 决定,任务计划无权扩大修改范围。 */
function resolveEngineerTargets(ctx: ExecutorContext, base: CodeFile[]): string[] {
  const architecture = latestActiveArtifact(ctx.artifacts, "architecture");
  const plan = extractComponentPlan(architecture?.content ?? "");
  const existingFiles = ctx.files.length ? sanitizeComponents(base) : [];
  const plannedTargets = [...new Set([...plan, ...existingFiles.map((file) => file.path)])];
  const allTargets = plannedTargets.length ? plannedTargets : sanitizeComponents(base).map((file) => file.path);
  const changeRequest = [ctx.feedback, ctx.spec.instruction].filter(Boolean).join("\n");
  const feedbackTargets = changeRequest ? allTargets.filter((target) => changeRequest.includes(target)) : [];
  const scopeTargets = ctx.scope?.mode === "incremental" ? ctx.scope.files : [];
  return scopeTargets.length ? scopeTargets : feedbackTargets.length ? feedbackTargets : allTargets;
}

/** 全局需求只由规划调用阅读一次,后续任务使用规划出的最小目标与验收契约。 */
async function planEngineerTasks(
  ctx: ExecutorContext,
  targets: string[]
): Promise<EngineerTaskDraft[]> {
  const architectureSelection = selectDocument(latestActiveArtifact(ctx.artifacts, "architecture"), 6000);
  const prd = selectDocument(latestActiveArtifact(ctx.artifacts, "prd"), 5000);
  ctx.stream.context({
    ...mergeContextMeta(architectureSelection.meta),
    taskPlanning: true,
    selectedFiles: targets,
    reason: "全局需求仅进入任务规划,实现阶段使用最小 File Contract",
  });
  ctx.stream.phase("thinking");
  const raw = await callLlmStream(
    ctx.run.id,
    [
      { role: "system", content: ENGINEER_PLAN_SYSTEM },
      {
        role: "user",
        content: [
          requirementContext(ctx),
          `应用:${ctx.spec.appName}(${ctx.spec.tagline});主色:${ctx.spec.accentName} ${ctx.spec.accent}`,
          prd.text ? `需求文档:${NEWLINE}${prd.text}` : `核心功能:${NEWLINE}${ctx.spec.features.join(NEWLINE)}`,
          `最新生效架构:${NEWLINE}${architectureSelection.text}`,
          ctx.feedback ? `本轮反馈:${ctx.feedback}` : "",
          ctx.scope?.mode === "incremental" ? `影响范围:仅允许 ${ctx.scope.files.join("、")}` : "",
          `目标文件(任务必须恰好覆盖):${NEWLINE}${targets.join(NEWLINE)}`,
          formatRunHandoff(ctx.run),
        ].filter(Boolean).join(`${NEWLINE}${NEWLINE}`),
      },
    ],
    {
      maxTokens: 4000,
      timeoutMs: 60_000,
      totalTimeoutMs: 120_000,
      onThinking: (delta) => ctx.stream.thinking(delta),
    }
  );
  return parseEngineerTaskPlan(raw.content, targets);
}

/** 在单个需求任务内逐文件生成;只注入任务契约、目标文件与直接相关的纯 TS 类型契约。 */
async function llmCode(
  ctx: ExecutorContext,
  base: CodeFile[],
  task: EngineerTaskDraft,
  allTargets: string[]
): Promise<CodeFile[]> {
  const { spec } = ctx;
  const existingFiles = sanitizeComponents(base);
  const userParts = [
    `应用:${spec.appName};主色:${spec.accentName} ${spec.accent}`,
    `项目空间:${spec.workspace ?? "shared"};存储键必须经 storageKey() 生成`,
    `当前任务:${task.id} · ${task.title}`,
    `任务目标:${task.goal}`,
    `验收点:${NEWLINE}${task.acceptance.map((item) => `- ${item}`).join(NEWLINE)}`,
    `完整文件清单与接口边界:${NEWLINE}${allTargets.join(NEWLINE)}`,
    `本任务目标文件:${task.targetFiles.join("、")};禁止修改其它文件`,
    task.dependsOn.length ? `已完成依赖任务:${task.dependsOn.join("、")}` : "",
    ctx.feedback ? `当前反馈:${ctx.feedback}` : "",
  ].filter(Boolean);
  ctx.stream.context({
    taskId: task.id,
    selectedFiles: task.targetFiles,
    reason: "任务级最小 File Contract",
  });

  const patches: CodeFile[] = [];
  for (const target of task.targetFiles) {
    const currentTarget = existingFiles.find((candidate) => candidate.path === target);
    let file: CodeFile | null = null;
    let patchHint = "";
    const relatedContracts = existingFiles
      .filter((candidate) => candidate.path !== target)
      .map((candidate) => ({ ...candidate, content: sourceFileContract(candidate) }));
    const targetParts = [
      ...userParts,
      relatedContracts.length
        ? `跨文件类型与组件导出契约(只读,禁止在本响应重写;调用方必须严格匹配 Props):${NEWLINE}${relatedContracts
            .map((contract) => `--- FILE: ${contract.path} ---${NEWLINE}${contract.content}`)
            .join(NEWLINE)}`
        : "",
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
            timeoutMs: 120_000,
            totalTimeoutMs: 300_000,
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
        if (!(err instanceof PatchError || err instanceof LlmEmptyResponseError || err instanceof ExecError)) throw err;
        patchHint = err instanceof Error ? err.message : String(err);
      }
    }

    // ②整文件通道(新文件恒走此路;patch 回退后允许当前文件补试 1 次):CODE_SYSTEM 原契约与校验不变
    if (!file) {
      const fullFileAttempts = currentTarget ? [16_000, 16_000] : [12_000, 16_000];
      for (const [attemptIndex, maxTokens] of fullFileAttempts.entries()) {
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
                    : "当前目标文件尚不存在,按当前任务目标与已完成模块的导出契约新建。",
                  patchHint ? `上一轮最小 diff 未通过(${patchHint}),请忽略 diff 要求,直接输出完整文件内容。` : "",
                  `只生成 ${target} 的完整内容,确保与文件清单中的其他模块接口一致;禁止输出第二个文件。`,
                ].join(`${NEWLINE}${NEWLINE}`),
              },
            ],
            {
              maxTokens,
              timeoutMs: 120_000,
              totalTimeoutMs: 300_000,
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
          if (!retryable || attemptIndex === fullFileAttempts.length - 1) throw err;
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
  base: CodeFile[],
  implementationFiles: CodeFile[]
): Promise<{ files: CodeFile[]; repairs: number; remainingErrors: number }> {
  let currentFiles = assembleWithLlmPatch(ctx, base, implementationFiles);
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
    const repairTargets = sanitizeComponents(currentFiles).map((file) => file.path);
    const diagnosticTargets = repairTargets.filter((target) => feedback.includes(target));
    const repairTask: EngineerTaskDraft = {
      id: `integration-repair-${repairs + 1}`,
      kind: "integration",
      title: "定向修复跨文件类型诊断",
      goal: feedback,
      targetFiles: diagnosticTargets.length ? diagnosticTargets : repairTargets,
      dependsOn: [],
      acceptance: ["仅修改诊断涉及文件", "修复后跨文件诊断数量不得增加"],
    };
    const repairedFiles = assembleWithLlmPatch(
      repairCtx,
      currentFiles,
      await llmCode(repairCtx, currentFiles, repairTask, repairTargets)
    );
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

    // 提前开卡:任务计划、实现与集成均复用同一条工程师现场流。
    ctx.stream.start({ type: "code", title: "src/App.tsx" });
    const usedLlm = Boolean(getActiveLlm());
    let batch: EngineerTaskBatch | undefined = getActiveEngineerTaskBatch(ctx.run.id);
    let workingFiles: CodeFile[];
    let skipped = 0;

    try {
      if (!batch) {
        const targets = resolveEngineerTargets(ctx, base);
        if (!targets.length) throw new ExecError("工程师任务规划缺少目标文件");
        const tasks = usedLlm ? await planEngineerTasks(ctx, targets) : deterministicEngineerTaskPlan(targets);
        const baseFiles = ctx.files.length ? sanitizeComponents(base) : [];
        batch = createEngineerTaskBatch({
          runId: ctx.run.id,
          state: ctx.run.state === "fixing" ? "fixing" : "coding",
          baseFiles,
          tasks,
        });
        workingFiles = baseFiles;
      } else {
        skipped = batch.tasks.filter((task) => task.status === "done").length;
        workingFiles = replayEngineerTaskFiles(getEngineerTaskWorkspace(batch.id));
      }
      ctx.stream.tasks(batch);

      const activeBatch = batch;
      const allTargets = activeBatch.tasks.flatMap((task) => task.target_files);
      const integration = activeBatch.tasks.find((task) => task.kind === "integration");
      if (!integration) throw new ExecError(`工程师任务批次 ${activeBatch.id} 缺少集成任务`);

      let files = workingFiles;
      let typeCheckSummary = "";
      if (integration.status === "done") {
        // 最终提交前崩溃:集成任务快照就是完整交付文件集,直接提交,不再调用 LLM。
        files = workingFiles;
        typeCheckSummary = "已从持久化集成快照恢复,无需重复生成";
      } else {
        for (const task of activeBatch.tasks) {
          if (task.kind === "integration" || task.status === "done") continue;
          batch = startEngineerTask(activeBatch.id, task.id);
          ctx.stream.tasks(batch);
          try {
            const output = usedLlm
              ? await llmCode(ctx, workingFiles, {
                  id: task.id,
                  kind: task.kind,
                  title: task.title,
                  goal: task.goal,
                  targetFiles: task.target_files,
                  dependsOn: task.depends_on,
                  acceptance: task.acceptance,
                }, allTargets)
              : sanitizeComponents(base).filter((file) => task.target_files.includes(file.path));
            if (output.length !== task.target_files.length) {
              throw new ExecError(`任务 ${task.id} 未产出全部目标文件:${task.target_files.join("、")}`);
            }
            const merged = new Map(workingFiles.map((file) => [file.path, file]));
            for (const file of output) merged.set(file.path, file);
            workingFiles = [...merged.values()];
            batch = completeEngineerTask(activeBatch.id, task.id, output);
            ctx.stream.tasks(batch);
          } catch (err) {
            const reason = err instanceof Error ? err.message : String(err);
            batch = failEngineerTask(activeBatch.id, task.id, reason);
            ctx.stream.tasks(batch);
            throw err;
          }
        }

        batch = startEngineerTask(activeBatch.id, integration.id);
        ctx.stream.tasks(batch);
        try {
          if (usedLlm) {
            const assembled = await assembleWithTypeRepair(ctx, base, workingFiles);
            files = assembled.files;
            typeCheckSummary = assembled.remainingErrors
              ? `类型自检仍余 ${assembled.remainingErrors} 项,交 QA 复核`
              : `类型自检通过${assembled.repairs ? `(内部修复 ${assembled.repairs} 轮)` : ""}`;
          } else {
            files = assembleWithLlmPatch(ctx, base, workingFiles);
            typeCheckSummary = "内置引擎确定性组装完成";
          }
          if (!usedLlm && ctx.feedback) {
            const readme = files.find((file) => file.path === "README.md");
            if (readme) readme.content += `\n\n## 迭代反馈\n${ctx.feedback}\n`;
          }
          batch = completeEngineerTask(activeBatch.id, integration.id, files);
          ctx.stream.tasks(batch);
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          batch = failEngineerTask(activeBatch.id, integration.id, reason);
          ctx.stream.tasks(batch);
          throw err;
        }
      }

      const appTsx = files.find((file) => file.path === "src/App.tsx");
      const code = appTsx?.content ?? "";
      for (let i = 0; i < code.length; i += 400) ctx.stream.text(code.slice(i, i + 400));
      return {
        artifact: {
          type: "code",
          title: "src/App.tsx",
          content: code,
        },
        summary: `编码完成${usedLlm ? "(LLM,任务化串行实现)" : "(内置引擎)"}:任务 ${activeBatch.tasks.length}/${activeBatch.tasks.length}${skipped ? `(恢复时跳过 ${skipped} 项)` : ""};${files.length} 个文件共 ${files.reduce((n, file) => n + file.content.split("\n").length, 0)} 行;组件:${files
          .filter((file) => file.path.startsWith("src/components/"))
          .map((file) => file.path.replace("src/components/", ""))
          .join("、") || "无"}${typeCheckSummary ? `;${typeCheckSummary}` : ""}`,
        files,
        engineerBatchId: activeBatch.id,
      };
    } catch (err) {
      // 已配置 LLM 时不静默降级模板;任务快照保留,由状态机自纠或续跑。
      if (err instanceof ExecError || err instanceof RunTerminationError) throw err;
      throw new ExecError(`编码 LLM 调用失败:${err instanceof Error ? err.message : String(err)}`);
    }
  },
};