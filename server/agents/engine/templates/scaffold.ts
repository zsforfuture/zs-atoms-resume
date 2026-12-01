import type { AppSpec } from "../intent";

/**
 * 工程脚手架:同一套 TSX 组件源码 → 两种产物形态(仿 Atoms 双模式)。
 *
 * 1. 完整工程:Vite + React + TS + Tailwind,原样输出组件文件,供目录树/下载/沙箱运行
 * 2. preview.html:保留各文件模块边界,CDN 引入 React 18 UMD + Babel standalone
 *    浏览器端编译 CommonJS 并按相对路径加载,iframe 0 构建即时预览
 *
 * 组件源码约定(模板必须遵守):
 * - 仅允许依赖 react 与其他组件文件
 * - 组件间用默认导出/导入;共享类型与工具模块使用命名导出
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

/** 防止源码字符串中的 </script> 提前关闭原始文本元素 */
function escapeScriptSource(code: string): string {
  return code.replace(/<\/script/gi, "<\\/script");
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

/** 项目空间存储助手:所有 localStorage 键经 storageKey() 生成,按项目 slug 隔离,跨项目不可见 */
function storageTs(spec: AppSpec): string {
  return `/** 项目空间:${spec.workspace ?? "shared"}(每个项目独立工作区) */
export const WORKSPACE = ${JSON.stringify(spec.workspace ?? "shared")};

/** 统一生成本项目命名空间下的 localStorage 键,禁止写死全局 key */
export function storageKey(name: string): string {
  return "atoms:" + WORKSPACE + ":" + name;
}
`;
}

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

/** preview.html:按文件编译 CommonJS 并解析相对导入,避免不同模块的同名声明互相污染 */
function previewHtml(spec: AppSpec, components: ComponentFile[]): string {
  const modules = [
    ...components.filter((c) => c.path !== "src/main.tsx" && /\.tsx?$/.test(c.path)),
    { path: "src/storage.ts", content: storageTs(spec) },
  ];
  const storageNamespace = `atoms:${spec.workspace ?? "shared"}`;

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
${modules
  .map(
    (module) => `<script type="text/tsx" class="module-source" data-path="${module.path}"${module.path === "src/App.tsx" ? ' id="app-source"' : ""}>
${escapeScriptSource(module.content)}
</script>`
  )
  .join("\n")}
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
    window.__ATOMS_WORKSPACE__ = ${JSON.stringify(spec.workspace ?? "shared")};
    window.__ATOMS_STORAGE_PREFIX__ = ${JSON.stringify(storageNamespace)};
    var sources = {};
    document.querySelectorAll("script.module-source").forEach(function (el) {
      sources[el.getAttribute("data-path")] = el.textContent;
    });
    var cache = {};
    function normalize(path) {
      var parts = [];
      path.split("/").forEach(function (part) {
        if (!part || part === ".") return;
        if (part === "..") parts.pop();
        else parts.push(part);
      });
      return parts.join("/");
    }
    function resolve(from, request) {
      if (request === "react") return request;
      if (request.charAt(0) !== ".") throw new Error("即时预览不支持外部依赖 " + request);
      var parent = from.split("/");
      parent.pop();
      var base = normalize(parent.join("/") + "/" + request);
      var candidates = [base, base + ".ts", base + ".tsx", base + "/index.ts", base + "/index.tsx"];
      for (var i = 0; i < candidates.length; i++) {
        if (sources[candidates[i]]) return candidates[i];
      }
      throw new Error("找不到模块 " + request + "(由 " + from + " 导入)");
    }
    function load(path) {
      if (path === "react") return React;
      if (cache[path]) return cache[path].exports;
      var source = sources[path];
      if (!source) throw new Error("缺少模块 " + path);
      var module = { exports: {} };
      cache[path] = module;
      var compiled = Babel.transform(source, {
        filename: path,
        presets: ["react", "typescript"],
        plugins: ["transform-modules-commonjs"]
      }).code;
      var execute = new Function("require", "module", "exports", "React", compiled + "\\n//# sourceURL=atoms-preview://" + path);
      execute(function (request) { return load(resolve(path, request)); }, module, module.exports, React);
      return module.exports;
    }
    var App = load("src/App.tsx").default;
    if (typeof App !== "function") throw new Error("src/App.tsx 未默认导出根组件");
    ReactDOM.createRoot(rootEl).render(React.createElement(App));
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
    { path: "src/storage.ts", content: storageTs(spec) },
    { path: "src/index.css", content: indexCss(spec) },
    ...components,
    { path: "README.md", content: readme(spec) },
  ];
}