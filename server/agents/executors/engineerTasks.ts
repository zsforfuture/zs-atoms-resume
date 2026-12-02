import ts from "typescript";
import type { EngineerTaskBatch } from "@/lib/types";
import type { EngineerTaskDraft } from "../../repo";
import { ExecError, extractJson } from "./helpers";

export const ENGINEER_PLAN_SYSTEM = `你是资深前端工程师 Eva 的任务规划器。你只负责把需求拆成可串行交付的小任务,不要生成源码。输出一个 JSON 对象,格式为 {"tasks":[{"id":"task-1","title":"短标题","goal":"本任务要满足的需求与交互","targetFiles":["src/types.ts"],"dependsOn":[],"acceptance":["可验证的验收点"]}]}。规则:每个实现任务恰好包含一个目标文件,把跨文件接口与实现拆成独立小步骤;共享类型和底层工具先行,组件按依赖顺序实现;每个目标文件只能归属一个任务,必须恰好覆盖用户给出的全部目标文件;目标文件禁止超出清单;dependsOn 只能引用前面的任务;src/App.tsx 必须放在最后一个实现任务,只组合已有模块并依赖其它全部实现任务;增量修改只有单文件时只输出一个任务;实现任务总数为 1-16 个。不要输出 Markdown 代码块或解释。`;

type PlanResponse = {
  tasks?: {
    id?: unknown;
    title?: unknown;
    goal?: unknown;
    targetFiles?: unknown;
    target_files?: unknown;
    dependsOn?: unknown;
    depends_on?: unknown;
    acceptance?: unknown;
  }[];
};

/** 只向后续任务传递跨文件类型与导出签名,避免重复注入完整组件实现。 */
export function sourceFileContract(file: { path: string; content: string }): string {
  const source = ts.createSourceFile(
    file.path,
    file.content,
    ts.ScriptTarget.Latest,
    true,
    file.path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const parts: string[] = [];
  for (const statement of source.statements) {
    if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement) || ts.isEnumDeclaration(statement)) {
      parts.push(statement.getText(source));
      continue;
    }
    if (ts.isFunctionDeclaration(statement)) {
      const modifiers = statement.modifiers?.map((modifier) => modifier.kind) ?? [];
      if (!modifiers.includes(ts.SyntaxKind.ExportKeyword) && !modifiers.includes(ts.SyntaxKind.DefaultKeyword)) continue;
      const header = statement.body
        ? statement.getText(source).slice(0, statement.body.getStart(source) - statement.getStart(source)).trim()
        : statement.getText(source);
      parts.push(`${header};`);
      continue;
    }
    if (ts.isVariableStatement(statement)) {
      const exported = statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
      if (!exported) continue;
      for (const declaration of statement.declarationList.declarations) {
        const initializer = declaration.initializer;
        if (initializer && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))) {
          const parameters = initializer.parameters.map((parameter) => parameter.getText(source)).join(", ");
          const returnType = initializer.type?.getText(source) ?? "unknown";
          parts.push(`export declare const ${declaration.name.getText(source)}: (${parameters}) => ${returnType};`);
        } else if (declaration.type) {
          parts.push(`export declare const ${declaration.name.getText(source)}: ${declaration.type.getText(source)};`);
        }
      }
      continue;
    }
    if (ts.isExportAssignment(statement)) parts.push(statement.getText(source));
  }
  return (parts.join("\n\n") || file.content).slice(0, 5000);
}

function stringList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) {
    throw new ExecError(`工程师任务计划字段 ${field} 必须为非空字符串数组`);
  }
  return value.map((item) => item.trim());
}

function assertAcyclic(tasks: EngineerTaskDraft[]): void {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const visit = (id: string) => {
    if (visiting.has(id)) throw new ExecError(`工程师任务计划存在循环依赖:${id}`);
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of byId.get(id)?.dependsOn ?? []) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  };
  for (const task of tasks) visit(task.id);
}

function sortByDependencies(tasks: EngineerTaskDraft[]): EngineerTaskDraft[] {
  const pending = [...tasks];
  const ordered: EngineerTaskDraft[] = [];
  const completed = new Set<string>();
  while (pending.length) {
    const index = pending.findIndex((task) => task.dependsOn.every((dependency) => completed.has(dependency)));
    if (index < 0) throw new ExecError("工程师任务计划无法按依赖排序");
    const [task] = pending.splice(index, 1);
    ordered.push(task);
    completed.add(task.id);
  }
  return ordered;
}

export function appendIntegrationTask(tasks: EngineerTaskDraft[]): EngineerTaskDraft[] {
  return [
    ...tasks,
    {
      id: "integration",
      kind: "integration",
      title: "集成与跨文件类型检查",
      goal: "组装完整工程,执行 TypeScript 跨文件检查,并只针对诊断涉及文件进行定向修复。",
      targetFiles: [],
      dependsOn: tasks.map((task) => task.id),
      acceptance: ["工程壳与组件源码同源组装", "跨文件诊断通过或将剩余问题明确交给 QA"],
    },
  ];
}

/** 解析并严格校验 LLM 计划;实现任务必须恰好覆盖目标文件,集成任务由系统确定性追加。 */
export function parseEngineerTaskPlan(raw: string, allowedTargets: string[]): EngineerTaskDraft[] {
  const parsed = extractJson(raw) as PlanResponse | null;
  if (!parsed?.tasks?.length) throw new ExecError("工程师任务计划为空或不是有效 JSON");
  if (parsed.tasks.length > 16) throw new ExecError("工程师实现任务不能超过 16 个");

  const allowed = new Set(allowedTargets);
  const covered = new Set<string>();
  const ids = new Set<string>();
  const tasks = parsed.tasks.map((item, index): EngineerTaskDraft => {
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const title = typeof item.title === "string" ? item.title.trim() : "";
    const goal = typeof item.goal === "string" ? item.goal.trim() : "";
    if (!/^task-[\w-]+$/.test(id)) throw new ExecError(`第 ${index + 1} 个任务缺少稳定 task-* ID`);
    if (ids.has(id)) throw new ExecError(`工程师任务 ID 重复:${id}`);
    ids.add(id);
    if (!title || !goal) throw new ExecError(`任务 ${id} 缺少标题或目标`);
    const targetFiles = stringList(item.targetFiles ?? item.target_files, `${id}.targetFiles`);
    if (targetFiles.length !== 1) throw new ExecError(`实现任务 ${id} 必须恰好包含一个目标文件`);
    for (const target of targetFiles) {
      if (!allowed.has(target)) throw new ExecError(`任务 ${id} 包含越权目标文件:${target}`);
      if (covered.has(target)) throw new ExecError(`目标文件被重复分配:${target}`);
      covered.add(target);
    }
    return {
      id,
      kind: "implementation",
      title,
      goal,
      targetFiles,
      dependsOn: stringList(item.dependsOn ?? item.depends_on ?? [], `${id}.dependsOn`),
      acceptance: stringList(item.acceptance, `${id}.acceptance`),
    };
  });

  const missing = allowedTargets.filter((target) => !covered.has(target));
  if (missing.length) throw new ExecError(`工程师任务计划遗漏目标文件:${missing.join("、")}`);
  for (const task of tasks) {
    for (const dependency of task.dependsOn) {
      if (dependency === task.id || !ids.has(dependency)) {
        throw new ExecError(`任务 ${task.id} 引用了无效依赖:${dependency}`);
      }
    }
  }
  assertAcyclic(tasks);

  const appTask = tasks.find((task) => task.targetFiles.includes("src/App.tsx"));
  if (appTask && tasks.length > 1) {
    const missingDependencies = tasks.filter((task) => task.id !== appTask.id && !appTask.dependsOn.includes(task.id));
    if (missingDependencies.length) {
      throw new ExecError(`src/App.tsx 集成任务必须依赖全部实现任务,缺少:${missingDependencies.map((task) => task.id).join("、")}`);
    }
    if (tasks.some((task) => task.id !== appTask.id && task.dependsOn.includes(appTask.id))) {
      throw new ExecError("其它实现任务不得反向依赖 src/App.tsx 集成任务");
    }
  }
  return appendIntegrationTask(sortByDependencies(tasks));
}

/** 无 Key 或规划响应不可用时仍可展示确定性任务;LLM 配置下的结构错误由调用方决定是否自纠。 */
export function deterministicEngineerTaskPlan(targets: string[]): EngineerTaskDraft[] {
  const orderedTargets = [...targets].sort((a, b) => {
    if (a === "src/App.tsx") return 1;
    if (b === "src/App.tsx") return -1;
    if (a === "src/types.ts") return -1;
    if (b === "src/types.ts") return 1;
    return a.localeCompare(b);
  });
  const groups = orderedTargets.map((target) => [target]);

  const tasks = groups.map((targetFiles, index): EngineerTaskDraft => {
    const isApp = targetFiles[0] === "src/App.tsx";
    const isTypes = targetFiles[0] === "src/types.ts";
    const fileName = targetFiles[0].split("/").pop() ?? targetFiles[0];
    return {
      id: `task-${index + 1}`,
      kind: "implementation",
      title: isApp ? "组合应用入口" : isTypes ? "建立数据模型与契约" : `实现 ${fileName}`,
      goal: isApp ? "只组合全部功能模块,完成轻量应用入口、状态流与核心交互。" : `依据 PRD 与技术方案仅实现 ${targetFiles[0]},保持模块接口一致。`,
      targetFiles,
      dependsOn: isApp ? groups.slice(0, -1).map((_, depIndex) => `task-${depIndex + 1}`) : index ? [`task-${index}`] : [],
      acceptance: ["单个目标文件通过语法校验", "满足本模块对应的 PRD 功能与架构接口"],
    };
  });
  return appendIntegrationTask(tasks);
}

/** 从持久化快照恢复内存文件集;只应用已完整成功的任务,失败任务的部分输出不会混入。 */
export function replayEngineerTaskFiles(workspace: {
  baseFiles: { path: string; content: string }[];
  completed: { taskId: string; files: { path: string; content: string }[] }[];
}): { path: string; content: string }[] {
  const files = new Map(workspace.baseFiles.map((file) => [file.path, file]));
  for (const task of workspace.completed) {
    for (const file of task.files) files.set(file.path, file);
  }
  return [...files.values()];
}

export function completedEngineerTaskCount(batch: EngineerTaskBatch): number {
  return batch.tasks.filter((task) => task.status === "done").length;
}
