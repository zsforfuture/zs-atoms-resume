# 在线 IDE 与沙箱运行实施方案

> 状态:**已实施**(2026-11-30 完成在线 IDE、Atoms 双模式产物、可展开目录树与 ZIP 下载;生产构建及三套模板真实编译渲染验证通过)
> 目标:在现有多智能体应用生成平台上,补齐「在线查看目录结构、编辑代码、在 Web 上运行、下载完整工程」能力。

## 1. 背景与目标

现有平台(AI 团队按 SOP 生成应用)交付后,右栏仅有只读的 `<pre>` 代码展示与 iframe 静态预览,用户无法查看目录结构、修改代码或运行调试。本方案将右栏 code tab 升级为完整 IDE 面板,并引入浏览器内沙箱运行能力。

## 2. 技术选型

| 能力层 | 选型 | 理由 |
| --- | --- | --- |
| 目录树 | 自写递归组件(~140 行) | 项目零第三方 UI 依赖,文件量小,无需虚拟化 |
| 代码编辑器 | Monaco Editor(`@monaco-editor/react` + CDN loader) | VS Code 内核,业界标准;CDN 离线时降级 textarea |
| Web 运行 | WebContainers(`@webcontainer/api`) | 浏览器 Wasm 内跑真实 Node 环境,服务器零负载,免费;自动识别 npm 项目与纯静态文件 |
| 运行日志 | 自写日志面板 | 满足「看运行输出」需求,交互式终端(xterm)列为后续增强 |
| 布局 | 右栏内嵌 IDE | 协作时间线保留,改动集中、回归风险低 |

### 被否决的备选
- **E2B / 自建 Docker 沙箱**:外部计费服务或运维成本,超出 Demo 范围
- **三栏 IDE 重构**:改动面大;右栏内嵌已满足需求
- **react-arborist / zustand / 组件库**:违背最小依赖原则

## 3. 架构设计

```
┌─ Workspace(时间线) ─┬─ PreviewPane(右栏) ─────────────────────────┐
│  多智能体协作流      │ [应用预览] [代码] [文档]                       │
│                     │  预览:静态 srcDoc ⟷ 沙箱运行(iframe ← url)    │
│                     │  代码:FileTree │ CodeEditor(Monaco)          │
│                     │       └────────┴ RunLog(可折叠日志+运行控制)  │
└─────────────────────┴───────────────────────────────────────────┘
        ▲ SSE 事件                          │ PUT/POST/DELETE
        │                                  ▼
   server/agents/pipeline ──► server/repo ──► SQLite app_files
```

### 数据流
1. **显示**:`app_files` → `AppFile[]` → `buildTree`(目录树 UI)/ `CodeEditor`(Monaco)
2. **编辑**:Monaco onChange → 600ms 防抖 → `PUT /api/projects/:id/files`(落库)→ 同步沙箱 fs(运行中热更)
3. **运行**:点「运行」→ 懒启动沙箱 → `AppFile[] → FileSystemTree`(mount)→ 形态检测:
   - 有 `package.json`(dev/start 脚本)→ `npm install` → `npm run dev`
   - 无 → 注入内置 node:http 静态服务器 → `node server.mjs`
   → `server-ready` 事件 → 预览 URL → iframe 加载

### 关键设计决策
- **懒启动**:仅点击「运行」才 boot 沙箱(单实例内存开销大);路由离开自动 teardown
- **形态自适应**:`detectRunner(files)` 兼容现有单文件 HTML 产物与未来 npm 工程
- **降级链**:沙箱不可用(非安全上下文/缺跨域隔离)→ 提示回退静态预览;Monaco CDN 失败 → textarea
- **可插拔运行时**:`SandboxRuntime` 接口隔离,未来迁移 E2B 只需新实现 + 换 Provider 工厂

## 4. 文件变更清单

### 依赖与配置
| 文件 | 变更 |
| --- | --- |
| `package.json` | 新增 `@webcontainer/api@^1.6`、`@monaco-editor/react@^4.7`、`monaco-editor@^0.58` |
| `next.config.mjs` | 全局响应注入 `Cross-Origin-Embedder-Policy: require-corp` + `Cross-Origin-Opener-Policy: same-origin`(WebContainers 运行前提;现有模板无外链资源,已审计不受影响) |

### 后端
| 文件 | 变更 |
| --- | --- |
| `server/repo.ts` | 新增 `upsertAppFile` / `deleteAppFile`(复用 app_files 主键 upsert) |
| `app/api/projects/[id]/files/route.ts` | 新增:PUT/POST 保存、DELETE 删除;路径校验(禁止 `..` 逃逸、≤512KB、≤12 层、单段 ≤80 字符) |

### 前端新增
| 文件 | 职责 |
| --- | --- |
| `lib/sandbox/fs.ts` | `buildFileSystemTree`(mount 树)、`buildTree`(UI 树)、`detectRunner`、`monacoLanguage` |
| `lib/sandbox/webcontainer.ts` | `SandboxRuntime` 接口 + `WebContainersRuntime`;boot/mount/spawn 日志流/server-ready/静态服务器注入;仅客户端动态 import |
| `lib/api/files.ts` | `saveFile` / `createFile` / `deleteFile` fetch 封装(唯一 API 入口) |
| `components/ide/SandboxProvider.tsx` | Context 状态机 `idle→starting→running|error`;懒启动、dispose、日志截断 500 行 |
| `components/ide/FileTree.tsx` | 目录树:目录优先排序、折叠、选中、新建/删除(非受控 prompt/confirm) |
| `components/ide/CodeEditor.tsx` | Monaco 封装:vs-dark、防抖 600ms 自动保存、⌘/Ctrl+S 立即保存、保存状态角标、CDN 失败回退 textarea、卸载冲刷未保存 |
| `components/ide/RunLog.tsx` | 日志面板:自动滚底、运行/停止/重启、清空 |

### 前端改造
| 文件 | 变更 |
| --- | --- |
| `components/PreviewPane.tsx` | code tab → IDE 面板(目录树 + 编辑器 + 可折叠日志);preview tab 增加「静态预览 / 沙箱运行」分段切换;沙箱模式未就绪时内嵌 RunLog |
| `components/Workspace.tsx` | 右栏以 `SandboxProvider` 包裹;`projectId` 与 `onFilesChange` 传入 PreviewPane |

`lib/types.ts` 与 SSE 协议无需改动(AppFile 已满足)。

## 5. 实施顺序与依赖

1. **M1 依赖与配置**:三依赖安装 + COEP/COOP 头(先行,无依赖)
2. **M2 后端 CRUD**:repo 两函数 + files API(独立)
3. **M3 沙箱核心**:fs.ts → webcontainer.ts → SandboxProvider + RunLog
4. **M4 IDE 组件**:files API 封装、FileTree、CodeEditor(与 M3 可并行)
5. **M5 集成**:PreviewPane + Workspace 改造(依赖 M2-M4)
6. **M6 验证**:构建 + API 端到端 + 手工验收

## 6. 风险与缓解

| 风险 | 缓解 |
| --- | --- |
| COEP/COOP 头影响现有资源加载 | React/Babel 使用带 CORP 的 unpkg 并声明 `crossorigin`;Tailwind 浏览器构建自托管到 `/vendor/tailwind.js`,本地打开 preview.html 时回退 unpkg |
| 非安全上下文(非 localhost 的 HTTP)沙箱 boot 失败 | `isSupported()` 探测 + UI 提示自动回退静态预览(srcDoc 永远可用) |
| Monaco CDN 离线 | `loader.init()` 失败 → textarea 降级,编辑保存能力保留 |
| 迭代发消息重跑 pipeline 覆盖手动编辑 | MVP 记录风险;「迭代上下文纳入 app_files 现状」列为后续增强 |
| WebContainer 内存开销 | 懒启动 + 路由离开 dispose + 同项目 tabs 共享 Provider 实例 |
| 注入的静态服务器污染目录树 | 仅存在于沙箱内存,不落库、不出现在 UI |

## 7. 验收清单

- [x] `npm run build` 无错误(2026-11-30 验证)
- [x] COEP/COOP 响应头生效(dev server 实测)
- [x] 文件保存/非法路径拦截 API 端到端验证(实测 `../evil.js` 被拒)
- [ ] 目录树渲染、点击文件 Monaco 高亮
- [ ] 编辑 → 角标变化 → 刷新内容保留(落库)
- [ ] 点「运行」→ npm install/dev server 日志 → 沙箱 iframe 可交互
- [ ] 无 package.json 项目(现有 todo 模板)自动走静态服务器
- [ ] 停止/重启正常;路由离开沙箱释放

## 8. 后续增强(不在本次范围)

- xterm.js 交互式终端
- 迭代消息上下文纳入用户编辑后的 app_files 现状(涉及 engine 改造)
- E2B 运行时适配器(接口已预留)
- 文件重命名/拖拽移动

## 9. Atoms 对齐迭代(双模式工程化产物)

### 9.1 差距与结论

初版只生成单文件 `index.html`,与 Atoms 的主要差距是:缺少标准 TSX 工程、预览与工程源码不是同一套组件、目录层级与文件类型辨识度不足、不能下载完整项目。此次迭代按 Atoms 的产物思路实现「完整工程 + 即时预览」双模式,而不是只给静态 HTML 打补丁。

### 9.2 为什么生成 React + TSX

- React/TypeScript 在模型训练语料中覆盖广,组件与 Hooks 写法稳定,适合受控模板生成及后续 LLM 增量修改。
- TypeScript 类型可提前暴露数据结构和组件 Props 错误,也为 QA 静态检查提供明确契约。
- 组件内聚,目录结构、架构文档和后续按文件修改都更自然。
- Vite 工程是标准可交付产物,下载后可直接安装、开发、构建和部署。

### 9.3 双模式实现

`server/agents/engine/templates/scaffold.ts` 接收同一套 `ComponentFile[]`,一次生成两类产物:

1. **完整工程**:`package.json`、Vite/TypeScript 配置、`src/main.tsx`、`src/App.tsx`、`src/components/*`、`src/types.ts`、Tailwind 样式与 README;目录树编辑、ZIP 下载和 WebContainers 都使用这套文件。
2. **`preview.html`**:受控剥离组件中的 import/export,按同一作用域拼接;浏览器通过 React 18 UMD + Babel standalone 编译内联 TSX,无需等待 npm install 和 Vite 启动。

Todo、Notes、Landing 三套内置模板均已重写为组件化 TSX。`engine/index.ts` 负责接入脚手架、输出 File Tree Plan 并执行 8 项结构化 QA;`pipeline.ts` 与新状态机 executors 均复用同一生成入口。

### 9.4 目录、下载与预览兼容

- `components/ide/FileTree.tsx`:目录默认展开,点击目录折叠/展开,目录优先排序,并区分 TSX、TS、HTML、CSS、JSON、Markdown 等图标;保留新建和删除。
- `lib/download.ts` + `components/PreviewPane.tsx`:使用 fflate 在浏览器将当前 `app_files` 打成 ZIP,包含最新的在线编辑结果,无后端打包开销。
- `components/PreviewPane.tsx` 与 `app/apps/[slug]/route.ts`:优先使用 `preview.html`,同时回退旧项目的 `index.html`,保证历史产物仍可访问。
- COEP 环境下第三方脚本必须满足跨域资源策略。React/Babel 锁定 unpkg 版本并添加 `crossorigin="anonymous"`;`cdn.tailwindcss.com` 不满足该约束,因此将 Tailwind 浏览器构建自托管为 `public/vendor/tailwind.js`,并提供 `file://` 场景回退。

### 9.5 自动化验证

```bash
npm run verify:preview
npm run build
```

`scripts/verify-preview.mjs` 对三类需求执行真实生成,从 `preview.html` 抽取内联 TSX,使用与预览相同版本的 Babel 7.26.4 编译,再通过 `react-dom/server` 实际渲染根组件;并非只检查关键字符串。

2026-11-30 验证结果:

- Todo:15 个文件,编译与 SSR 通过。
- Notes:13 个文件,编译与 SSR 通过。
- Landing:15 个文件,编译与 SSR 通过。
- Next.js 生产构建与 TypeScript 检查通过。

浏览器中的 Monaco 交互、WebContainers 安装启动、ZIP 实际保存及视觉回归仍需按第 7 节进行手工验收。