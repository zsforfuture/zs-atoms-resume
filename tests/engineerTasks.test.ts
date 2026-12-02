import test from "node:test";
import assert from "node:assert/strict";
import {
  deterministicEngineerTaskPlan,
  parseEngineerTaskPlan,
  replayEngineerTaskFiles,
  sourceFileContract,
} from "../server/agents/executors/engineerTasks";
import { extractComponentPlan } from "../server/agents/executors/architect";

function task(id: string, targetFiles: string[], dependsOn: string[] = []) {
  return {
    id,
    title: `${id} 标题`,
    goal: `${id} 目标`,
    targetFiles,
    dependsOn,
    acceptance: ["目标文件通过校验"],
  };
}

function plan(tasks: ReturnType<typeof task>[]): string {
  return JSON.stringify({ tasks });
}

test("合法任务按依赖排序,并自动追加集成与跨文件类型检查", () => {
  const tasks = parseEngineerTaskPlan(
    plan([
      task("task-1", ["src/types.ts"]),
      task("task-2", ["src/components/Header.tsx"], ["task-1"]),
      task("task-3", ["src/components/Footer.tsx"], ["task-2"]),
      task("task-4", ["src/App.tsx"], ["task-1", "task-2", "task-3"]),
    ]),
    ["src/App.tsx", "src/types.ts", "src/components/Header.tsx", "src/components/Footer.tsx"]
  );

  assert.deepEqual(tasks.map((item) => item.id), ["task-1", "task-2", "task-3", "task-4", "integration"]);
  assert.ok(tasks.filter((item) => item.kind === "implementation").every((item) => item.targetFiles.length === 1));
  assert.equal(tasks.at(-1)?.kind, "integration");
  assert.deepEqual(tasks.at(-1)?.dependsOn, ["task-1", "task-2", "task-3", "task-4"]);
  assert.deepEqual(tasks.at(-1)?.targetFiles, []);
});

test("任务计划拒绝多文件任务、遗漏文件、重复分配和越权路径", () => {
  assert.throws(
    () => parseEngineerTaskPlan(plan([task("task-1", ["src/types.ts", "src/App.tsx"])]), ["src/types.ts", "src/App.tsx"]),
    /必须恰好包含一个目标文件/
  );
  assert.throws(
    () => parseEngineerTaskPlan(plan([task("task-1", ["src/types.ts"])]), ["src/types.ts", "src/App.tsx"]),
    /遗漏目标文件:src\/App\.tsx/
  );
  assert.throws(
    () =>
      parseEngineerTaskPlan(
        plan([task("task-1", ["src/types.ts"]), task("task-2", ["src/types.ts"])]),
        ["src/types.ts"]
      ),
    /重复分配/
  );
  assert.throws(
    () => parseEngineerTaskPlan(plan([task("task-1", ["../secrets.ts"])]), ["src/App.tsx"]),
    /越权目标文件/
  );
});

test("任务计划拒绝循环依赖与不完整的 App 集成依赖", () => {
  assert.throws(
    () =>
      parseEngineerTaskPlan(
        plan([task("task-1", ["src/a.ts"], ["task-2"]), task("task-2", ["src/b.ts"], ["task-1"])]),
        ["src/a.ts", "src/b.ts"]
      ),
    /循环依赖/
  );
  assert.throws(
    () =>
      parseEngineerTaskPlan(
        plan([task("task-1", ["src/types.ts"]), task("task-2", ["src/App.tsx"])]),
        ["src/types.ts", "src/App.tsx"]
      ),
    /必须依赖全部实现任务/
  );
});

test("无 LLM 兜底按契约、组件、App 拆任务,增量单目标只生成一个实现任务", () => {
  const full = deterministicEngineerTaskPlan([
    "src/App.tsx",
    "src/components/Footer.tsx",
    "src/types.ts",
    "src/components/Header.tsx",
  ]);
  assert.deepEqual(full.map((item) => item.targetFiles), [
    ["src/types.ts"],
    ["src/components/Footer.tsx"],
    ["src/components/Header.tsx"],
    ["src/App.tsx"],
    [],
  ]);
  assert.deepEqual(full[3].dependsOn, ["task-1", "task-2", "task-3"]);

  const incremental = deterministicEngineerTaskPlan(["src/components/Header.tsx"]);
  assert.equal(incremental.filter((item) => item.kind === "implementation").length, 1);
  assert.deepEqual(incremental.map((item) => item.id), ["task-1", "integration"]);
});

test("架构文件树兼容 src/ 目录树与完整路径,并过滤平台入口和存储助手", () => {
  const tree = extractComponentPlan(`# 技术方案\n## File Tree Plan\n\`\`\`text\nsrc/\n├── main.tsx\n├── App.tsx\n├── types.ts\n├── storage.ts # 平台提供\n├── hooks/\n│   └── useTodos.ts\n└── components/\n    ├── Header.tsx\n    ├── TodoInput.tsx\n    └── TodoList.tsx\n\`\`\``);
  assert.deepEqual(tree, [
    "src/App.tsx",
    "src/types.ts",
    "src/hooks/useTodos.ts",
    "src/components/Header.tsx",
    "src/components/TodoInput.tsx",
    "src/components/TodoList.tsx",
  ]);
  assert.deepEqual(extractComponentPlan("src/App.tsx\nsrc/App.tsx\nsrc/components/Header.tsx"), [
    "src/App.tsx",
    "src/components/Header.tsx",
  ]);
});

test("组件契约保留 Props 与导出签名,不携带 JSX 实现", () => {
  const contract = sourceFileContract({
    path: "src/components/TodoInput.tsx",
    content: `interface TodoInputProps { value: string; onValueChange: (value: string) => void; onAdd: () => void; }\nexport default function TodoInput(props: TodoInputProps) { return <form>{props.value}<button onClick={props.onAdd}>新增</button></form>; }`,
  });
  assert.ok(contract.includes("interface TodoInputProps"));
  assert.ok(contract.includes("onValueChange: (value: string) => void"));
  assert.ok(contract.includes("export default function TodoInput(props: TodoInputProps)"));
  assert.ok(!contract.includes("<form>"));
});

test("恢复重放仅叠加已完成任务输出,并保留未修改的基础文件", () => {
  const files = replayEngineerTaskFiles({
    baseFiles: [
      { path: "src/App.tsx", content: "old app" },
      { path: "src/Keep.tsx", content: "keep" },
    ],
    completed: [
      { taskId: "task-1", files: [{ path: "src/types.ts", content: "export type Item = string;" }] },
      { taskId: "task-2", files: [{ path: "src/App.tsx", content: "new app" }] },
    ],
  });
  const byPath = new Map(files.map((file) => [file.path, file.content]));
  assert.equal(byPath.get("src/App.tsx"), "new app");
  assert.equal(byPath.get("src/Keep.tsx"), "keep");
  assert.equal(byPath.get("src/types.ts"), "export type Item = string;");
});
