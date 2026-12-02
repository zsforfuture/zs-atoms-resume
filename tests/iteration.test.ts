import test from "node:test";
import assert from "node:assert/strict";
import { buildSpec } from "../server/agents/engine";
import { buildHistoryText } from "../server/agents/context";
import { productNameFromPrd } from "../server/agents/engine/intent";
import { inferLocalScope, inferScopeFromPlan, sanitizeScope } from "../server/agents/machine/supervisor";
import type { ExecutorContext } from "../server/agents/machine/types";
import type { AppFile, Message } from "../lib/types";

/** 仅构造 sanitizeScope 依赖的 files 字段的最小执行上下文 */
function scopeCtx(paths: string[]): ExecutorContext {
  return { files: paths.map((path) => ({ path, content: "" } as AppFile)) } as ExecutorContext;
}

function message(patch: Partial<Message>): Message {
  return {
    id: "m1",
    project_id: "p1",
    role: "user",
    agent_role: null,
    content: "内容",
    created_at: "2024-01-01T00:00:00.000Z",
    ...patch,
  };
}

test("未匹配已知形态的需求归入通用 app,不再默认成 todo(Focus 待办)", () => {
  const base = buildSpec("实现一个俄罗斯方块游戏");
  assert.equal(base.kind, "app");
  assert.equal(base.appName, "俄罗斯方块游戏");
  assert.equal(base.prompt, "实现一个俄罗斯方块游戏");
});

test("「做一个 XX」类指令抽取对象名;未提及名称时回退类型默认名", () => {
  assert.equal(buildSpec("帮我做一个小恐龙跳跃小游戏").appName, "小恐龙跳跃小游戏");
  assert.equal(buildSpec("搞个计算器").appName, "计算器");
  assert.equal(buildSpec("来一款贪吃蛇游戏").appName, "贪吃蛇游戏");
});

test("迭代指令继承形态与名称,不覆盖原始需求", () => {
  const base = buildSpec("实现一个俄罗斯方块游戏");
  const iter = buildSpec("把主色调改成深海蓝", base);
  assert.equal(iter.kind, "app");
  assert.equal(iter.appName, "俄罗斯方块游戏");
  assert.equal(iter.accent, "#3b82f6");
  const local = buildSpec("把主区域背景色调成浅蓝色", base);
  assert.equal(local.accent, base.accent);
  assert.equal(local.accentName, base.accentName);
  const vagueLocal = buildSpec("把背景调的更炫一点儿,加些浅蓝渐变", base);
  assert.equal(vagueLocal.accent, base.accent);
});

test("文件修复指令不覆盖项目名,显式命名仍允许改名", () => {
  const base = buildSpec("实现一个俄罗斯方块游戏");
  const repairing = buildSpec("只修复 src/components/Board.tsx 并重新生成 preview.html", base);
  assert.equal(repairing.appName, "俄罗斯方块游戏");
  const renamed = buildSpec("改名为「方块坠落」", base);
  assert.equal(renamed.appName, "方块坠落");
});

test("PRD 显式产品名覆盖规则引擎临时名称", () => {
  const prd = "## 需求背景\n应用名定为「方块坠落 Blockfall」,支持键盘操作。";
  assert.equal(productNameFromPrd(prd), "方块坠落 Blockfall");
  assert.equal(productNameFromPrd("普通俄罗斯方块需求"), null);
});

test("历史对话按新→旧裁剪保留最近指令,并标记更早省略", () => {
  const chain = [
    message({ content: "实现一个俄罗斯方块游戏" }),
    message({ role: "system", content: "G1 需求确认门已通过" }),
    message({ content: "把主色调改成深海蓝" }),
  ];
  const text = buildHistoryText(chain, 120);
  assert.ok(text.includes("俄罗斯方块游戏"));
  assert.ok(text.includes("深海蓝"));
  assert.ok(text.includes("历史对话"));

  const longChain = Array.from({ length: 12 }, (_, i) => message({ content: `第 ${i} 轮指令内容填充` }));
  const truncated = buildHistoryText(longChain, 200);
  assert.ok(truncated.includes("更早的"));
  assert.ok(truncated.startsWith("历史对话("));
});

test("总管影响范围清洗:增量清单保留明确的新组件、去重并过滤保护文件", () => {
  const ctx = scopeCtx(["src/App.tsx", "src/components/Header.tsx", "src/types.ts"]);
  const scope = sanitizeScope(
    {
      mode: "incremental",
      files: [
        "src/App.tsx",
        "src/App.tsx",
        "src/main.tsx", // 工程壳保护文件,过滤
        "src/storage.ts", // 项目空间存储助手,过滤
        "src/vite-env.d.ts", // 非法扩展名,过滤
        "src/components/Header.tsx",
        "src/components/ColorPicker.tsx",
      ],
      reason: "只改头部样式",
    },
    ctx
  );
  assert.deepEqual(scope, {
    mode: "incremental",
    files: ["src/App.tsx", "src/components/Header.tsx", "src/components/ColorPicker.tsx"],
    reason: "只改头部样式",
  });
});

test("总管影响范围清洗:文件数超上限截断为 12 个", () => {
  const paths = Array.from({ length: 15 }, (_, i) => `src/components/C${i}.tsx`);
  const scope = sanitizeScope({ mode: "incremental", files: paths }, scopeCtx(paths));
  assert.ok(scope);
  assert.equal(scope.mode, "incremental");
  assert.equal(scope.files.length, 12);
});

test("总管影响范围清洗:空清单/非法 mode/非数组 files 一律退化为 null", () => {
  assert.equal(sanitizeScope({ mode: "incremental", files: [] }, scopeCtx(["src/types.ts"])), null);
  // mode 非法 → null
  assert.equal(sanitizeScope({ mode: "tiny", files: ["src/App.tsx"] }, scopeCtx(["src/App.tsx"])), null);
  // files 缺失/非数组 → null
  assert.equal(sanitizeScope({ mode: "incremental" }, scopeCtx(["src/App.tsx"])), null);
  assert.equal(sanitizeScope({ mode: "incremental", files: "src/App.tsx" }, scopeCtx(["src/App.tsx"])), null);
  // 非对象输入 → null
  assert.equal(sanitizeScope(null, scopeCtx(["src/App.tsx"])), null);
  assert.equal(sanitizeScope("incremental", scopeCtx(["src/App.tsx"])), null);
});

test("局部视觉指令确定性定位 App,显式小功能文件优先且整体重构不进入快速路径", () => {
  const ctx = scopeCtx(["src/App.tsx", "src/components/Header.tsx"]);
  ctx.spec = { instruction: "把主色和背景色调成深海蓝" } as ExecutorContext["spec"];
  assert.deepEqual(inferLocalScope(ctx), {
    mode: "incremental",
    files: ["src/App.tsx"],
    reason: "明确的局部样式、文案或文件修改",
  });
  ctx.spec.instruction = "把背景调的更炫一点儿,增加渐变和光效";
  assert.deepEqual(inferLocalScope(ctx)?.files, ["src/App.tsx"]);
  ctx.spec.instruction = "只修改 src/components/Header.tsx,增加一个收起按钮";
  assert.deepEqual(inferLocalScope(ctx)?.files, ["src/components/Header.tsx"]);
  ctx.spec.instruction = "添加一个小功能";
  assert.deepEqual(inferLocalScope(ctx)?.files, ["src/App.tsx"]);
  ctx.spec.instruction = "重构整个应用的颜色系统";
  assert.equal(inferLocalScope(ctx), null);
});

test("总管 JSON scope 缺失时复用计划正文的文件定位,整体调整不误判为增量", () => {
  const ctx = scopeCtx(["src/App.tsx", "src/components/Header.tsx"]);
  ctx.spec = { instruction: "增加一个小功能" } as ExecutorContext["spec"];
  assert.deepEqual(
    inferScopeFromPlan("# 执行计划\n仅修改 src/App.tsx 与 src/components/Header.tsx,不动其他文件。", ctx),
    { mode: "incremental", files: ["src/App.tsx", "src/components/Header.tsx"], reason: "总管计划中明确的目标文件" }
  );
  ctx.spec.instruction = "重新设计整个应用";
  assert.equal(inferScopeFromPlan("# 执行计划\n修改 src/App.tsx。", ctx), null);
});

test("总管影响范围清洗:full 模式保留模式与依据,但不携带文件清单", () => {
  const scope = sanitizeScope(
    { mode: "full", files: ["src/App.tsx"], reason: "整体重构" },
    scopeCtx(["src/App.tsx"])
  );
  assert.deepEqual(scope, { mode: "full", files: [], reason: "整体重构" });
});