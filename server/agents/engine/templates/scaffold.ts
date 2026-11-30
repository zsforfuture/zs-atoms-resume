import type { AppSpec } from "../intent";

/**
 * 工程脚手架:同一套 TSX 组件源码 → 两种产物形态(仿 Atoms 双模式)。
 *
 * 1. 完整工程:Vite + React + TS + Tailwind,原样输出组件文件,供目录树/下载/沙箱运行
 * 2. preview.html:剥离 import/export 后拼接组件源码,CDN 引入 React 18 UMD +
 *    Babel standalone 浏览器端编译 TSX,iframe 0 构建即时预览
 *
 * 组件源码约定(模板必须遵守):
 * - 仅允许依赖 react 与其他组件文件;hooks 在 preview 版由头部解构 React 提供
 * - 组件间用默认导出/导入;类型集中在 src/types.ts(拼接时置于最前)
 * - 主题色一律用 CSS 变量 var(--accent) + Tailwind 静态类名(如 bg-[var(--accent)]),
 *   禁止动态拼接类名(工程版 Tailwind 构建时扫描无法识别)
 */

export interface ComponentFile {
  path: string;
  content: string;
}

export interface GeneratedFile {
  path: string;
  content: string;
}

/** 剥离模块语法,供 preview.html 单作用域拼接(仅对受控模板源码有效) */
function stripModuleSyntax(code: string): string {
  return code
    .split("\n")
    .filter((line) => !/^\s*import\s/.test(line))
    .join("\n")
    .replace(/^export\s+default\s+function\s+/gm, "function ")
    .replace(/^export\s+(?:async\s+)?(function|const|let|interface|type|class)\s/gm, "$1 ")
    .replace(/^export\s+default\s+\w+;?\s*$/gm, "")
    .replace(/^export\s*\{[^}]*\};?\s*$/gm, "");
}

function pkgJson(spec: AppSpec): string {
  return JSON.stringify(
    {
      name: `atoms-${spec.kind}`,
      private: true,
      version: "0.1.0",
      type: "module",
      scripts: { dev: "vite --host", build: "vite build", preview: "vite preview" },
      dependencies: { react: "^18.3.1", "react-dom": "^18.3.1" },
      devDependencies: {
        "@types/react": "^18.3.12",
        "@types/react-dom": "^18.3.1",
        "@vitejs/plugin-react": "^4.3.4",
        typescript: "^5.7.2",
        vite: "^5.4.11",
        tailwindcss: "^4.0.0",
        "@tailwindcss/vite": "^4.0.0",
      },
    },
    null,
    2
  );
}

const VITE_CONFIG = `import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { host: true, port: 5173 },
});
`;

const TSCONFIG = JSON.stringify(
  {
    compilerOptions: {
      target: "ES2020",
      lib: ["ES2020", "DOM", "DOM.Iterable"],
      module: "ESNext",
      moduleResolution: "bundler",
      jsx: "react-jsx",
      strict: true,
      skipLibCheck: true,
      esModuleInterop: true,
      resolveJsonModule: true,
      isolatedModules: true,
      noEmit: true,
    },
    include: ["src"],
  },
  null,
  2
);

function viteIndexHtml(spec: AppSpec): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${spec.appName}</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`;
}

const MAIN_TSX = `import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";

createRoot(document.getElementById("root")!).render(<App />);
`;

function indexCss(spec: AppSpec): string {
  return `@import "tailwindcss";

:root {
  --accent: ${spec.accent};
}

body {
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif;
  margin: 0;
}
`;
}

/** preview.html:CDN React 18 UMD + Babel 编译内联 TSX,零构建即时预览 */
function previewHtml(spec: AppSpec, components: ComponentFile[]): string {
  const source = components
    .filter((c) => c.path !== "src/main.tsx" && /\.tsx?$/.test(c.path))
    .map((c) => `// ---- ${c.path} ----\n${stripModuleSyntax(c.content)}`)
    .join("\n\n");

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${spec.appName} · 即时预览</title>
<script crossorigin="anonymous" src="https://unpkg.com/react@18.3.1/umd/react.production.min.js"></script>
<script crossorigin="anonymous" src="https://unpkg.com/react-dom@18.3.1/umd/react-dom.production.min.js"></script>
<script crossorigin="anonymous" src="https://unpkg.com/@babel/standalone@7.26.4/babel.min.js"></script>
<!-- Tailwind 浏览器构建自托管(同源加载绕开 COEP 限制);本地 file:// 打开时回退 unpkg(带 CORP 头) -->
<script src="/vendor/tailwind.js" onerror="var s=document.createElement('script');s.crossOrigin='anonymous';s.src='https://unpkg.com/@tailwindcss/browser@4/dist/index.global.js';document.head.appendChild(s);"></script>
<style>:root{--accent:${spec.accent};}body{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Segoe UI",sans-serif;margin:0;}</style>
</head>
<body>
<div id="root"></div>
<script type="text/tsx" id="app-source">
${source}
</script>
<script>
(function () {
  var rootEl = document.getElementById("root");
  function fail(msg) {
    rootEl.textContent = "";
    var pre = document.createElement("pre");
    pre.style.cssText = "padding:24px;color:#b91c1c;font-size:13px;white-space:pre-wrap;";
    pre.textContent = "预览编译失败:" + msg + "\\n\\n可切换到「沙箱运行」或下载工程本地运行。";
    rootEl.appendChild(pre);
  }
  try {
    // React hooks 在编译后的组件代码作用域内可用
    var hooks = ["useState","useEffect","useMemo","useRef","useCallback","Fragment"];
    var destructure = "const {" + hooks.join(",") + "} = React;";
    var src = document.getElementById("app-source").textContent;
    var compiled = Babel.transform(src, { filename: "app.tsx", presets: ["react", "typescript"] }).code;
    var boot = destructure + "\\n" + compiled + "\\nReactDOM.createRoot(document.getElementById('root')).render(React.createElement(App));";
    var el = document.createElement("script");
    el.textContent = boot;
    document.body.appendChild(el);
  } catch (e) {
    fail(e && e.message ? e.message : String(e));
  }
})();
</script>
</body>
</html>`;
}

function readme(spec: AppSpec): string {
  return `# ${spec.appName}

${spec.tagline}

由 Atoms Demo 多智能体团队自动生成(React + TypeScript + Vite + Tailwind CSS)。

## 本地运行

\`\`\`bash
npm install
npm run dev
\`\`\`

## 即时预览(无需安装)

直接用浏览器打开 \`preview.html\`(CDN 加载 React 与 Babel,需联网)。

## 目录结构

- \`src/App.tsx\`:根组件
- \`src/components/\`:UI 组件
- \`src/types.ts\`:共享类型
- \`preview.html\`:单文件即时预览版(与工程同源生成)

## 原始需求

${spec.prompt}
`;
}

/** 组装完整工程 + 即时预览双产物 */
export function scaffold(spec: AppSpec, components: ComponentFile[]): GeneratedFile[] {
  return [
    { path: "package.json", content: pkgJson(spec) },
    { path: "vite.config.ts", content: VITE_CONFIG },
    { path: "tsconfig.json", content: TSCONFIG },
    { path: "index.html", content: viteIndexHtml(spec) },
    { path: "preview.html", content: previewHtml(spec, components) },
    { path: "src/main.tsx", content: MAIN_TSX },
    { path: "src/index.css", content: indexCss(spec) },
    ...components,
    { path: "README.md", content: readme(spec) },
  ];
}