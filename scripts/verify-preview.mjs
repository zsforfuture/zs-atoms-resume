import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Babel from "@babel/standalone";
import React from "react";
import { renderToString } from "react-dom/server";
import { buildSpec } from "../server/agents/engine/intent.ts";
import { scaffold } from "../server/agents/engine/templates/scaffold.ts";
import { todoTemplate } from "../server/agents/engine/templates/todo.ts";
import { notesTemplate } from "../server/agents/engine/templates/notes.ts";
import { landingTemplate } from "../server/agents/engine/templates/landing.ts";

// SSR 会执行 useState 初始化函数;模板读取本地数据时需要浏览器存储的最小替身。
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: () => null,
    setItem: () => {},
  },
});

const cases = process.env.PREVIEW_HTML
  ? [{
      kind: "workspace",
      prompt: "",
      appName: process.env.APP_NAME || "方块坠落 Blockfall",
      preview: readFileSync(process.env.PREVIEW_HTML, "utf8"),
    }]
  : [
      { kind: "todo", prompt: "生成一个蓝色待办事项应用", template: todoTemplate },
      { kind: "notes", prompt: "生成一个绿色笔记应用", template: notesTemplate },
      { kind: "landing", prompt: "生成一个紫色产品落地页", template: landingTemplate },
    ];

for (const testCase of cases) {
  const spec = buildSpec(testCase.prompt);
  if (!testCase.preview) assert.equal(spec.kind, testCase.kind, `${testCase.kind}: 需求类型识别错误`);

  const files = testCase.preview ? [] : scaffold(spec, testCase.template(spec));
  const preview = testCase.preview ?? files.find((file) => file.path === "preview.html")?.content;
  const expectedAppName = testCase.appName ?? spec.appName;
  assert.ok(preview, `${testCase.kind}: 缺少 preview.html`);
  assert.ok(testCase.preview || files.some((file) => file.path === "src/App.tsx"), `${testCase.kind}: 缺少 src/App.tsx`);

  const sources = Object.fromEntries(
    [...preview.matchAll(/<script type="text\/tsx" class="module-source" data-path="([^"]+)"(?: id="app-source")?>([\s\S]*?)<\/script>/g)]
      .map((match) => [match[1], match[2]])
  );
  assert.ok(sources["src/App.tsx"], `${testCase.kind}: preview.html 缺少 App 模块`);

  const cache = {};
  const normalize = (modulePath) => {
    const parts = [];
    for (const part of modulePath.split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") parts.pop();
      else parts.push(part);
    }
    return parts.join("/");
  };
  const load = (modulePath) => {
    if (modulePath === "react") return React;
    if (cache[modulePath]) return cache[modulePath].exports;
    const source = sources[modulePath];
    assert.ok(source, `${testCase.kind}: 缺少依赖模块 ${modulePath}`);
    const module = { exports: {} };
    cache[modulePath] = module;
    const compiled = Babel.transform(source, {
      filename: modulePath,
      presets: ["react", "typescript"],
      plugins: ["transform-modules-commonjs"],
    }).code;
    const require = (request) => {
      if (request === "react") return React;
      assert.ok(request.startsWith("."), `${testCase.kind}: 出现外部依赖 ${request}`);
      const parent = modulePath.split("/").slice(0, -1).join("/");
      const base = normalize(`${parent}/${request}`);
      const resolved = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]
        .find((candidate) => sources[candidate]);
      assert.ok(resolved, `${testCase.kind}: 无法解析 ${modulePath} 导入的 ${request}`);
      return load(resolved);
    };
    new Function("require", "module", "exports", "React", compiled)(require, module, module.exports, React);
    return module.exports;
  };
  const { default: App } = load("src/App.tsx");
  assert.equal(typeof App, "function", `${testCase.kind}: 编译后缺少 App 根组件`);

  const html = renderToString(React.createElement(App));
  assert.ok(html.length > 100, `${testCase.kind}: SSR 输出异常为空`);
  assert.ok(html.includes(expectedAppName), `${testCase.kind}: 渲染结果缺少应用名称`);

  console.log(`✓ ${testCase.kind}: ${testCase.preview ? "磁盘预览" : `${files.length} 个文件`},TSX 编译通过,SSR ${html.length} 字符`);
}

console.log("全部即时预览产物验证通过。");
