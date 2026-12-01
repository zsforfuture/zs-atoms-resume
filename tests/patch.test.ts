import test from "node:test";
import assert from "node:assert/strict";
import {
  applyUnifiedHunks,
  looksLikePatch,
  parsePatchResponse,
  PatchError,
  summarizePatch,
} from "../server/agents/executors/patches";

const SOURCE = [
  "export function App() {",
  "  const [todos, setTodos] = useState<Todo[]>([]);",
  "  return (",
  "    <div className=\"p-4\">",
  "      <h1>待办清单</h1>",
  "      <button>新增</button>",
  "    </div>",
  "  );",
  "}",
  "",
].join("\n");

test("looksLikePatch:仅 hunk 头或仅 +/- 行不算 patch 形态", () => {
  assert.equal(looksLikePatch("@@ -1,2 +1,2 @@\n 概览"), false);
  assert.equal(looksLikePatch("-old\n+new"), false);
  assert.equal(looksLikePatch("@@ -1,2 +1,2 @@\n-old line\n+new line"), true);
});

test("applyUnifiedHunks:单 hunk 增删改替换", () => {
  const raw = [
    "@@ -1,3 +1,5 @@",
    " export function App() {",
    "-  const [todos, setTodos] = useState<Todo[]>([]);",
    "+  const [todos, setTodos] = useState<Todo[]>([]);",
    "+  const [done, setDone] = useState<Todo[]>([]);",
    "   return (",
  ].join("\n");
  const parsed = parsePatchResponse(raw, ["src/App.tsx"])!;
  const result = applyUnifiedHunks(SOURCE, parsed.get("src/App.tsx")!.hunks);
  assert.ok(result.includes("const [done, setDone] = useState<Todo[]>([]);"));
  assert.equal((result.match(/const \[todos/g) ?? []).length, 1);
});

test("applyUnifiedHunks:多 hunk 顺序作用于更新后的内容", () => {
  const raw = [
    "@@ -2,1 +2,1 @@",
    "-  const [todos, setTodos] = useState<Todo[]>([]);",
    "+  const [items, setItems] = useState<Todo[]>([]);",
    "@@ -5,2 +5,2 @@",
    "       <h1>待办清单</h1>",
    "-      <button>新增</button>",
    "+      <button onClick={addItem}>新增</button>",
  ].join("\n");
  const parsed = parsePatchResponse(raw, ["src/App.tsx"])!;
  const result = applyUnifiedHunks(SOURCE, parsed.get("src/App.tsx")!.hunks);
  assert.ok(result.includes("const [items, setItems]"));
  assert.ok(result.includes("<button onClick={addItem}>新增</button>"));
  assert.ok(result.includes("<h1>待办清单</h1>"));
});

test("applyUnifiedHunks:纯新增 hunk 按 oldStart 插入,纯删除 hunk 移除行", () => {
  const insert = [
    "@@ -3,1 +3,2 @@",
    "   return (",
    "+    <header>标题栏</header>",
  ].join("\n");
  const del = ["@@ -5,2 +4,0 @@", "-      <h1>待办清单</h1>", "-      <button>新增</button>"].join("\n");
  const parsedInsert = parsePatchResponse(insert, ["src/App.tsx"])!;
  const afterInsert = applyUnifiedHunks(SOURCE, parsedInsert.get("src/App.tsx")!.hunks);
  assert.ok(afterInsert.includes("    <header>标题栏</header>"));

  const parsedDel = parsePatchResponse(del, ["src/App.tsx"])!;
  const afterDelete = applyUnifiedHunks(afterInsert, parsedDel.get("src/App.tsx")!.hunks);
  assert.ok(!afterDelete.includes("<h1>待办清单</h1>"));
  assert.ok(!afterDelete.includes("<button>新增</button>"));
});

test("applyUnifiedHunks:上下文匹配失败报 hunk 序号与摘录", () => {
  const raw = ["@@ -2,1 +2,1 @@", "-  不存在的行", "+  新行"].join("\n");
  const parsed = parsePatchResponse(raw, ["src/App.tsx"])!;
  assert.throws(
    () => applyUnifiedHunks(SOURCE, parsed.get("src/App.tsx")!.hunks),
    (err: unknown) => err instanceof PatchError && /第 1 个 hunk/.test((err as Error).message) && /无法匹配/.test((err as Error).message)
  );
});

test("applyUnifiedHunks:上下文多处重复时报歧义", () => {
  // 「上下文+删除行」序列在文件中出现两处:第一处可匹配,报歧义要求补充更长上下文
  const dup = ["alpha", "beta", "alpha", "beta"].join("\n");
  const raw = ["@@ -1,2 +1,2 @@", " alpha", "-beta", "+beta2"].join("\n");
  const parsed = parsePatchResponse(raw, ["src/App.tsx"])!;
  assert.throws(
    () => applyUnifiedHunks(dup, parsed.get("src/App.tsx")!.hunks),
    (err: unknown) => err instanceof PatchError && /多处重复/.test((err as Error).message)
  );
});

test("parsePatchResponse:带 FILE 标记多文件分片,空行上下文与说明文字被容忍", () => {
  const raw = [
    "以下是最小改动:",
    "--- FILE: src/App.tsx ---",
    "```diff",
    "@@ -5,2 +5,2 @@",
    "       <h1>待办清单</h1>",
    "-      <button>新增</button>",
    "+      <button>新增(优先)</button>",
    "```",
    "--- FILE: src/types.ts ---",
    "```diff",
    "@@ -1,1 +1,2 @@",
    " export interface Todo {",
    "+  done: boolean;",
    "",
    "```",
    "",
  ].join("\n");
  const parsed = parsePatchResponse(raw, ["src/App.tsx", "src/types.ts"])!;
  assert.equal(parsed.size, 2);
  const app = parsed.get("src/App.tsx")!;
  assert.equal(app.hunks.length, 1);
  // 说明文字与围栏不会混入 hunk 行统计
  const result = applyUnifiedHunks(SOURCE, app.hunks);
  assert.ok(result.includes("<button>新增(优先)</button>"));
  const types = parsed.get("src/types.ts")!;
  assert.equal(types.hunks[0].lines.filter((l) => l.type === "addition").length, 1);
});

test("parsePatchResponse:非目标文件路径抛 PatchError", () => {
  const raw = ["--- FILE: src/Other.tsx ---", "```diff", "@@ -1,1 +1,1 @@", "-a", "+b", "```"].join("\n");
  assert.throws(() => parsePatchResponse(raw, ["src/App.tsx"]), (err: unknown) => err instanceof PatchError && /非目标文件/.test((err as Error).message));
});

test("parsePatchResponse:非 patch 形态或无法归属返回 null", () => {
  assert.equal(parsePatchResponse("export function App() {", ["src/App.tsx"]), null);
  // 无 FILE 标记且多目标无法归属
  const raw = ["@@ -1,1 +1,1 @@", "-a", "+b"].join("\n");
  assert.equal(parsePatchResponse(raw, ["src/App.tsx", "src/types.ts"]), null);
});

test("summarizePatch:统计增减行", () => {
  const raw = ["--- FILE: src/App.tsx ---", "```diff", "@@ -4,3 +4,2 @@", " ctx", "-a", "-b", "+c", "```"].join("\n");
  const parsed = parsePatchResponse(raw, ["src/App.tsx"])!;
  assert.equal(summarizePatch("src/App.tsx", parsed.get("src/App.tsx")!.hunks), "src/App.tsx(-2+1 行)");
});