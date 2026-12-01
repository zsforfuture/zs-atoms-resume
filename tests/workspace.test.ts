import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const directory = mkdtempSync(path.join(tmpdir(), "atoms-workspace-"));
const dbPath = path.join(directory, "test.db");

// 模拟旧库:默认模型仍是 deepseek-chat,验证升级迁移
const legacy = new DatabaseSync(dbPath);
legacy.exec(`CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)`);
legacy
  .prepare(`INSERT INTO app_settings (key, value, updated_at) VALUES ('selected_model', 'deepseek-chat', ?)`)
  .run(new Date().toISOString());
legacy.close();
process.env.ATOMS_DB_PATH = dbPath;
process.env.DEEPSEEK_API_KEY = "";
process.env.OPENAI_API_KEY = "";
process.env.ANTHROPIC_API_KEY = "";

const { getDb } = await import("../server/db");
const { getSelectedModelId } = await import("../server/llm/selection");
const { DEFAULT_MODEL_ID } = await import("../lib/models");
const { createProject, deleteProject, upsertAppFile, deleteAppFile } = await import("../server/repo");
const { workspaceDir } = await import("../server/workspace");
const { buildSpec, generateCode, runChecks } = await import("../server/agents/engine");
const {
  GENERATED_PACKAGE_DEPENDENCIES,
  GENERATED_PACKAGE_DEV_DEPENDENCIES,
  GENERATED_REACT_CDN_VERSION,
} = await import("../server/agents/engine/runtimeProfile");
const { summarize } = await import("../server/agents/executors/helpers");

after(() => {
  getDb().close();
  const globalForDb = globalThis as Record<string, unknown>;
  delete globalForDb.__atomsDb;
  delete globalForDb.__atomsSchemaV;
  rmSync(directory, { recursive: true, force: true });
});

test("默认模型为 DeepSeek 推理模型,停留在旧默认值的库自动迁移", () => {
  assert.equal(DEFAULT_MODEL_ID, "deepseek-reasoner");
  // 旧库里的 deepseek-chat 被迁移到推理模型
  assert.equal(getSelectedModelId(), "deepseek-reasoner");
  // 无持久化选择时同样回落到推理模型
  getDb().prepare(`DELETE FROM app_settings WHERE key = 'selected_model'`).run();
  assert.equal(getSelectedModelId(), "deepseek-reasoner");
});

test("每个项目拥有独立项目空间,生成产物按项目命名空间隔离", () => {
  const a = createProject("帮我做一个待办清单应用", "builtin");
  const b = createProject("做一个简洁的笔记应用", "builtin");
  assert.notEqual(a.slug, b.slug);
  // 创建即建独立工作区目录
  assert.ok(existsSync(workspaceDir(a.slug)));
  assert.ok(existsSync(workspaceDir(b.slug)));

  const specA = { ...buildSpec(a.prompt), workspace: a.slug };
  const specB = { ...buildSpec(b.prompt), workspace: b.slug };
  const filesA = generateCode(specA);
  const filesB = generateCode(specB);

  const previewA = filesA.find((f) => f.path === "preview.html")!.content;
  const previewB = filesB.find((f) => f.path === "preview.html")!.content;
  assert.ok(previewA.includes(`__ATOMS_WORKSPACE__ = "${a.slug}"`));
  assert.ok(previewB.includes(`__ATOMS_WORKSPACE__ = "${b.slug}"`));
  assert.ok(previewA.includes(`atoms:${a.slug}`));
  assert.ok(!previewA.includes(`atoms:${b.slug}`));

  // 工程内存储助手 + 模板存储键都走项目命名空间
  assert.ok(filesA.some((f) => f.path === "src/storage.ts" && f.content.includes(`"${a.slug}"`)));
  assert.ok(filesA.find((f) => f.path === "src/App.tsx")!.content.includes('storageKey("todo-v1")'));
  assert.ok(filesB.find((f) => f.path === "src/App.tsx")!.content.includes('storageKey("notes-v1")'));

  // QA 新增项目空间隔离检查
  assert.ok(runChecks(specA, filesA).some((c) => c.name === "项目空间隔离" && c.ok));
});

test("生成工程依赖与 QA 运行时契约一致", () => {
  const spec = buildSpec("生成一个蓝色待办事项应用");
  const files = generateCode(spec);
  const pkg = JSON.parse(files.find((file) => file.path === "package.json")!.content);
  const preview = files.find((file) => file.path === "preview.html")!.content;
  const qaReactTypes = JSON.parse(
    readFileSync(path.resolve("node_modules/atoms-react-18-types/package.json"), "utf8")
  );
  assert.deepEqual(pkg.dependencies, GENERATED_PACKAGE_DEPENDENCIES);
  assert.deepEqual(pkg.devDependencies, GENERATED_PACKAGE_DEV_DEPENDENCIES);
  assert.ok(preview.includes(`react@${GENERATED_REACT_CDN_VERSION}/`));
  assert.match(GENERATED_PACKAGE_DEV_DEPENDENCIES["@types/react"], /^\^18\./);
  assert.equal(qaReactTypes.version.split(".")[0], "18");
});

test("QA 对真实 TSX 语法与模块化即时预览执行硬校验", () => {
  const spec = buildSpec("生成一个蓝色待办事项应用");
  const files = generateCode(spec);
  const preview = files.find((file) => file.path === "preview.html")!.content;
  assert.ok(preview.includes('data-path="src/App.tsx"'));
  assert.ok(preview.includes('data-path="src/storage.ts"'));
  assert.ok(preview.includes("transform-modules-commonjs"));
  assert.ok(runChecks(spec, files).every((check) => check.ok));

  const broken = files.map((file) => file.path === "src/App.tsx"
    ? { ...file, content: "export default function App( {" }
    : file);
  const previewCheck = runChecks(spec, broken).find((check) => check.name === "即时预览可用");
  assert.equal(previewCheck?.ok, false);
  assert.match(previewCheck?.detail ?? "", /src\/App\.tsx/);
});

test("QA 捕获语法正确但跨文件导入导出漂移的 TypeScript 错误", () => {
  const spec = buildSpec("生成一个蓝色待办事项应用");
  const files = generateCode(spec);
  const mismatched = files.map((file) => file.path === "src/storage.ts"
    ? { ...file, content: file.content.replace("export function storageKey", "export function projectStorageKey") }
    : file);
  const typeCheck = runChecks(spec, mismatched).find((check) => check.name === "类型安全");
  assert.equal(typeCheck?.ok, false);
  assert.match(typeCheck?.detail ?? "", /src\/App\.tsx/);
  assert.match(typeCheck?.detail ?? "", /storageKey/);
});

test("QA 使用与生成工程一致的 React 18 Ref 类型", () => {
  const spec = buildSpec("生成一个蓝色待办事项应用");
  const files = [
    ...generateCode(spec),
    {
      path: "src/hooks/useReveal.ts",
      content: `import { useRef, type RefObject } from "react";
export interface UseRevealResult<T extends HTMLElement> { ref: RefObject<T>; }
export function useReveal<T extends HTMLElement>(): UseRevealResult<T> {
  return { ref: useRef<T>(null) };
}
`,
    },
  ];
  const typeCheck = runChecks(spec, files).find((check) => check.name === "类型安全");
  assert.equal(typeCheck?.ok, true, typeCheck?.detail);
});

test("IDE 编辑与删除只同步本项目工作区,删除项目清理其工作区", () => {
  const a = createProject("搞个计算器", "builtin");
  const b = createProject("来一款贪吃蛇游戏", "builtin");
  upsertAppFile(a.id, "src/App.tsx", "// project A");
  upsertAppFile(b.id, "src/App.tsx", "// project B");
  assert.equal(readFileSync(path.join(workspaceDir(a.slug), "src/App.tsx"), "utf8"), "// project A");
  assert.equal(readFileSync(path.join(workspaceDir(b.slug), "src/App.tsx"), "utf8"), "// project B");

  deleteAppFile(a.id, "src/App.tsx");
  assert.ok(!existsSync(path.join(workspaceDir(a.slug), "src/App.tsx")));
  assert.ok(existsSync(path.join(workspaceDir(b.slug), "src/App.tsx")));

  deleteProject(a.id);
  assert.ok(!existsSync(workspaceDir(a.slug)));
  assert.ok(existsSync(workspaceDir(b.slug)));
});

test("agent 摘要提取真实产物内容,跳过标题/代码块/JSON", () => {
  const content = "# 产品需求文档:俄罗斯方块\n\n## 需求背景\n做一个可操作的俄罗斯方块,支持旋转与消行。\n\n```ts\nconst x = 1;\n```\n";
  assert.equal(summarize(content), "做一个可操作的俄罗斯方块,支持旋转与消行。");
  assert.equal(summarize('{"passed":true}'), "");
});
