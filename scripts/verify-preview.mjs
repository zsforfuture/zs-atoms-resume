import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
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

const cases = [
  { kind: "todo", prompt: "生成一个蓝色待办事项应用", template: todoTemplate },
  { kind: "notes", prompt: "生成一个绿色笔记应用", template: notesTemplate },
  { kind: "landing", prompt: "生成一个紫色产品落地页", template: landingTemplate },
];

for (const testCase of cases) {
  const spec = buildSpec(testCase.prompt);
  assert.equal(spec.kind, testCase.kind, `${testCase.kind}: 需求类型识别错误`);

  const files = scaffold(spec, testCase.template(spec));
  const preview = files.find((file) => file.path === "preview.html")?.content;
  assert.ok(preview, `${testCase.kind}: 缺少 preview.html`);
  assert.ok(files.some((file) => file.path === "src/App.tsx"), `${testCase.kind}: 缺少 src/App.tsx`);

  const source = preview.match(/<script type="text\/tsx" id="app-source">([\s\S]*?)<\/script>/)?.[1];
  assert.ok(source, `${testCase.kind}: preview.html 缺少内联 TSX`);

  const compiled = Babel.transform(source, {
    filename: "app.tsx",
    presets: ["react", "typescript"],
  }).code;
  assert.ok(compiled, `${testCase.kind}: Babel 未产出 JavaScript`);

  const reactUrl = pathToFileURL(`${process.cwd()}/node_modules/react/index.js`).href;
  const moduleSource = `import React from ${JSON.stringify(reactUrl)};\nconst { useState, useEffect, useMemo, useRef, useCallback, Fragment } = React;\n${compiled}\nexport default App;`;
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(moduleSource).toString("base64")}`;
  const { default: App } = await import(moduleUrl);
  assert.equal(typeof App, "function", `${testCase.kind}: 编译后缺少 App 根组件`);

  const html = renderToString(React.createElement(App));
  assert.ok(html.length > 100, `${testCase.kind}: SSR 输出异常为空`);
  assert.ok(html.includes(spec.appName), `${testCase.kind}: 渲染结果缺少应用名称`);

  console.log(`✓ ${testCase.kind}: ${files.length} 个文件,TSX 编译通过,SSR ${html.length} 字符`);
}

console.log("全部即时预览产物验证通过。");
