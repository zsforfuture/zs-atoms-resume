# Atoms Demo

> 一句话，一支 AI 团队：从需求分析、产品设计、技术方案到编码、质检与交付，生成可预览、可编辑、可运行、可下载的前端应用。

Atoms Demo 是一个多智能体驱动的应用生成平台。用户输入自然语言需求或上传需求附件后，由项目总管调度需求分析师、产品经理、架构师、工程师和 QA 工程师，按照受控 SOP 协作，最终交付一套 **React + TypeScript + Vite + Tailwind CSS** 多文件工程，以及与其同源的 `preview.html` 即时预览产物。

本项目不仅关注“生成代码”，也关注生成过程的 **可控、可见、可恢复和可交付**：显式状态机约束执行路径，人工确认门保留关键决策权，SQLite 持久化运行账本与检查点，SSE 展示实时过程，在线 IDE 与 WebContainers 闭环后续修改和调试。

## 核心能力

- **六角色协作**：项目总管、需求分析师、产品经理、架构师、工程师、QA 工程师分工执行。
- **显式状态机**：以有限状态迁移替代不受约束的 Agent 自由循环，支持增量续作和最小文件范围修改。
- **三道人工确认门**：PRD、技术方案、应用交付均可通过或驳回；自动任务可启用自动确认。
- **过程实时可见**：通过 SSE 推送状态、正文、模型思考、重试、回滚、压缩、指标和终态。
- **失败可恢复**：步骤自纠、检查点回滚、进程重启恢复、任务停止与断点续跑。
- **运行预算治理**：统一管理步骤、Token、LLM 调用、工具调用和有效执行时间。
- **双模式应用产物**：完整 Vite 工程用于开发、运行和下载；`preview.html` 用于零构建即时预览。
- **在线 IDE**：目录树、Monaco 编辑、自动保存、文件新建与删除、运行日志和 ZIP 导出。
- **浏览器沙箱**：通过 WebContainers 在浏览器中安装依赖并启动真实 Vite dev server。
- **版本管理**：交付版本与每轮迭代前基线自动入册，支持历史查看和恢复。
- **多模型接入**：内置 DeepSeek、OpenAI、Anthropic 模型目录，Key 仅保存在服务端。
- **无 Key 可体验**：未配置模型时使用确定性规则引擎，仍可跑通完整生成与交付流程。
- **附件与自动任务**：支持文本、Markdown、PDF、DOCX 等需求附件，以及按分钟周期运行的自动任务。

## 技术栈

| 层次 | 技术选型 |
| --- | --- |
| 平台前端 | Next.js 15 App Router、React 19、TypeScript、Tailwind CSS 3 |
| 平台后端 | Next.js Route Handlers、Node.js Runtime |
| Agent 编排 | 自研轻量状态机、角色执行器、结构化交接、Skill 钩子 |
| 模型接入 | OpenAI 兼容协议、Anthropic Messages 协议、流式与非流式兜底 |
| 实时通信 | Server-Sent Events（SSE）+ 进程内 EventEmitter |
| 数据存储 | SQLite（Node.js 内置 `node:sqlite`）、WAL、幂等 Schema 迁移 |
| 生成应用 | React、TypeScript、Vite、Tailwind CSS、localStorage |
| 在线 IDE | Monaco Editor、自写目录树与日志面板 |
| 浏览器运行 | WebContainers、SharedArrayBuffer、COOP/COEP |
| 工程导出 | fflate 浏览器端 ZIP 打包 |
| 部署 | Node.js 22、PM2、rsync/SSH、GitHub Actions |

## 设计哲学

### 1. 自主性必须运行在边界之内

Agent 可以规划、生成、审查和修复，但不能无限执行。所有角色都运行在同一个显式状态机和同一个 Run 预算内，重试、QA 返工、工具调用与上下文压缩不会获得一套可绕过的独立账本。模型也不能自行修改 SOP、审批规则或安全边界。

### 2. 人机协作，而不是全自动黑盒

PRD、技术方案和最终交付是三个关键决策点。用户可以通过、驳回并补充反馈；系统会把反馈带回对应环节重做。自动任务复用同一状态机，只通过 `autoConfirm` 改变确认方式，不另建一套不受控流程。

### 3. 数据库是权威状态，流式内容只是现场视图

生成中的正文和思考先以前端 `LiveStep` 形式展示，不在每个 Token 到达时写数据库。只有步骤通过校验后，Artifact、完整文件集、消息、步骤指标、Handoff、Run 状态和 Checkpoint 才在一个 SQLite 事务中提交；事件在提交后发布。

这避免了“页面显示已生成，但数据库只有半个产物”的不一致，也降低了流式写入放大。进程在供应商已响应、本地尚未提交之间崩溃时，外部调用结果可能无法确定，系统会保守结算为 `interrupted/outcome_unknown`，不承诺外部请求绝不重复。

### 4. 结构化交接与可恢复压缩相结合

上下文工程不是“全量历史”与“一句摘要”的二选一：

- `HandoffPacket` 保存目标、当前状态、下一动作、决策、约束、未决问题、Artifact 引用、文件清单、反馈和消息游标。
- 不同角色只选择所需的上游 Artifact 和完整文件，避免无关上下文挤占窗口。
- 裁剪以段落或完整文件为单位，不把半个代码文件交给模型猜测。
- 达到模型上下文窗口约 80% 时主动压缩，目标约为 60%；系统约束、原始目标和最新指令优先保留。
- 原始 Artifact 与文件仍在权威存储中，省略内容可通过引用回查；模型思考用于展示，不写入结构化交接。

### 5. LLM 优先，确定性工程兜底

未配置 API Key 时，规则引擎按 Todo、Notes、Landing 或通用 App 形态生成确定性产物，保证平台可独立体验。配置模型后，生成失败会进入状态机的重试、回滚或终止路径，不把一次失败静默包装成“模板生成成功”。

工程壳、文件边界、预览组装、语法检查、类型检查和关键安全规则由确定性代码掌握，模型主要负责需求理解、方案与组件实现。

### 6. 交付标准工程，而不是平台私有片段

生成结果是可下载、可独立安装和构建的 Vite 工程。`preview.html` 与组件源码由同一个 `scaffold` 入口组装，避免预览效果与下载代码逐渐偏离。浏览器内手动编辑会保存回 `app_files`，ZIP 导出也基于当前文件集。

### 7. 单阶段保持简单，扩展点保持清晰

当前采用单 Next.js 进程、SQLite、进程内事件总线和自动任务调度器，不引入重型 Agent 编排框架、分布式队列或独立沙箱服务。Repository、模型协议、执行器和沙箱 Runtime 均有明确边界，未来确有多实例或远程运行需求时再演进。

## 总体设计框架

```mermaid
flowchart TB
    subgraph Browser[浏览器]
        UI[项目工作台 / 时间线 / 运行报告]
        IDE[目录树 / Monaco / ZIP 导出]
        Preview[即时预览 iframe]
        WC[WebContainers 沙箱]
    end

    subgraph Next[Next.js 单进程]
        Pages[App Router 页面]
        API[REST API / SSE Route]
        Bus[进程内事件总线]
        Scheduler[自动任务调度器]
        Pipeline[状态机 Runner]
        Executors[六角色执行器 / Skill Hooks]
        Context[上下文选择与压缩]
        LLM[统一 LLM 客户端与预算治理]
        Repo[Repository 事务层]
    end

    subgraph Storage[服务端持久化]
        DB[(SQLite data/atoms.db)]
        FS[data/workspaces/slug 工程镜像]
        Env[.env.local 模型密钥]
    end

    Providers[DeepSeek / OpenAI / Anthropic]

    UI --> Pages
    UI <--> API
    IDE <--> API
    Preview --> Pages
    IDE --> WC
    API --> Pipeline
    Scheduler --> Pipeline
    Pipeline --> Executors
    Executors --> Context
    Executors --> LLM
    LLM --> Providers
    LLM --> Env
    Pipeline --> Repo
    Repo --> DB
    Repo --> FS
    Pipeline --> Bus
    Bus --> API
    API -.SSE.-> UI
```

### 分层职责

| 层 | 主要目录 | 职责 |
| --- | --- | --- |
| 页面与交互层 | `app/`、`components/` | 项目创建、协作时间线、确认门、运行报告、版本历史、预览与 IDE |
| API 与协议层 | `app/api/`、`lib/types.ts` | REST 边界、SSE 协议、运行控制和前后端共享领域模型 |
| Agent 编排层 | `server/agents/machine/` | 状态迁移、执行循环、确认门、重试、回滚、预算、恢复 |
| 角色执行层 | `server/agents/executors/` | 总管、分析、设计、架构、编码、补丁和 QA |
| 生成引擎层 | `server/agents/engine/` | 意图识别、确定性模板、工程脚手架、静态检查与类型检查 |
| 上下文层 | `server/agents/context.ts` | Handoff、角色化选择、历史构建和可恢复压缩 |
| 模型接入层 | `server/llm/`、`lib/models.ts` | 模型目录、选择持久化、协议适配、流式解析和用量统计 |
| 持久化层 | `server/db.ts`、`server/repo.ts` | SQLite Schema、迁移、事务、版本、指标和检查点 |
| 工作区层 | `server/workspace.ts` | 每个项目独立的磁盘工程镜像与路径安全 |
| 沙箱层 | `lib/sandbox/`、`components/ide/` | 文件树转换、WebContainers 生命周期、编辑器与运行日志 |

## Agent 协作流程

```mermaid
flowchart LR
    Start[用户需求 / 增量指令] --> Planning[planning<br/>总管盘点与计划]
    Planning --> Analyzing[analyzing<br/>需求分析与 PRD]
    Analyzing --> G1{G1 PRD 确认}
    G1 -->|通过| Designing[designing<br/>产品与交互设计]
    G1 -->|驳回| Analyzing
    Designing --> Architecting[architecting<br/>组件与数据架构]
    Architecting --> G2{G2 方案确认}
    G2 -->|通过| Coding[coding<br/>逐文件生成 / 最小 diff]
    G2 -->|驳回| Architecting
    Coding --> Reviewing[reviewing<br/>静态检查 + 语义审查]
    Reviewing -->|未通过且有进展| Fixing[fixing<br/>工程师按反馈修复]
    Fixing --> Reviewing
    Reviewing -->|通过| G3{G3 交付确认}
    G3 -->|通过| Delivering[delivering<br/>版本入册与交付]
    G3 -->|驳回| Coding
    Delivering --> Done[done]
```

### 角色分工

| Agent | 角色 | 主要职责 | 典型产物 |
| --- | --- | --- | --- |
| Orion | Supervisor / 项目总管 | 盘点项目状态、制定计划、决定续作环节与影响范围 | 执行计划、`continue_state`、`scope` |
| Aria | Analyst / 需求分析师 | 理解总需求、本轮指令与附件，形成验收目标 | PRD |
| Max | PM / 产品经理 | 规划功能、页面结构、视觉和交互规范 | 设计方案 |
| Atlas | Architect / 架构师 | 设计文件树、组件边界、数据模型与关键机制 | 技术方案 |
| Eva | Engineer / 工程师 | 生成组件、应用最小 diff、修复 QA 问题、重组工程 | 完整文件集与代码 Artifact |
| Quinn | QA / QA 工程师 | 执行静态检查、跨文件类型检查和 LLM 语义审查 | 质量检查报告 |

### 增量续作

每轮运行都保留项目原始需求，最新用户输入作为本轮 `instruction`，历史对话作为辅助上下文。总管根据已生效 Artifact 和文件状态决定从哪个环节继续：

- 全新项目不能越过首个未完成环节。
- 局部样式、文案或小功能修改可直接进入 `coding`。
- `scope.mode=incremental` 时只处理明确列出的 `src/*.ts` 或 `src/*.tsx` 文件。
- 既有文件优先使用统一 diff hunks；补丁协议或校验失败时回退为整文件生成。
- `src/main.tsx`、`src/storage.ts` 和工程构建配置由脚手架控制，不允许模型随意改写。
- 新一轮开始前保存基线版本，交付后保存本轮版本。

## 关键实现细节

### 状态、事务与恢复

- 每次执行器调用都有 `runId:state:attempt` 级别的步骤记录。
- 普通执行或结构校验失败先进行 1 次自纠重试；重试耗尽后最多回滚到上游检查点 1 次。
- QA 返工不采用固定次数硬切断；同一代码与产物指纹重复出现时，以 `no_progress` 终止无进展循环。
- Checkpoint 保存生效 Artifact ID/版本、完整文件集、消息游标和 Handoff 快照。
- 恢复文件采用完整快照替换，删除快照中不存在的文件；消息保持 append-only。
- 回滚与恢复不会清零 Token、调用次数和累计预算。
- Next.js 启动时通过 `instrumentation.ts` 恢复活动 Run，再启动自动任务调度器。
- 等待人工确认会暂停有效执行时间，默认 24 小时未确认自动通过；中断任务默认按 5 分钟 stale 阈值检测恢复。

### 运行预算与可观测性

默认预算来自 `.env.example`：

| 维度 | 默认值 | 当前治理方式 |
| --- | ---: | --- |
| 执行器步骤 | 40 | 默认自适应扩展执行窗口 |
| LLM 请求 | 60 | 默认自适应扩展执行窗口 |
| 总 Token | 300,000 | 请求前预留、响应后对账，默认自适应扩展 |
| 工具调用 | 100 | 固定安全上限 |
| 有效执行时间 | 60 分钟 | 固定安全上限，人工门等待不计入 |

`ATOMS_ADAPTIVE_BUDGET=1` 时，步骤、LLM 次数和 Token 是当前执行窗口：确有需要时自动扩展至少 25%，历史消耗保持累计。设为 `0` 可恢复固定硬预算行为。工具调用、运行时间、重复工具调用和无进展检测始终是安全边界。

单文件空响应只补试当前文件；临时空响应、网络错误、限流或请求超时在阶段内自纠仍失败时，每轮最多自动从最近检查点恢复 2 次。代码结构/语法错误、人工停止、`tool_loop` 和 `no_progress` 不进入该自动恢复通道。

系统按三个层级记录指标：

- **Run**：轮次、状态、预算、累计 Token、工具/LLM/步骤数、执行时间与终止原因。
- **Step**：角色、attempt、模型、Token、时延、思考、Artifact、错误和上下文选择。
- **LLM Call**：Provider、模型、预留 Token、真实或估算用量、TTFT、总时延、状态和错误。

Token 用量区分 `provider`、`estimated`、`mixed` 和 `unavailable`，估算值不等同于精确账单。监控记录不保存 API Key 或完整敏感 Prompt。

### 代码生成与质量门槛

编码阶段采用“逐文件生成 + 确定性组装”：

1. 架构产物确定目标文件与接口边界。
2. 既有文件优先生成最小 diff，新文件或补丁失败时生成完整文件。
3. 每次只接受一个目标文件，过滤非法路径与越权文件。
4. 使用 Babel 对 TS/TSX 做语法校验。
5. `scaffold` 统一补齐 package、Vite/TS 配置、存储助手、样式、README 和 `preview.html`。
6. QA 检查工程配置、根组件、组件化、即时预览、跨文件 TypeScript 类型、本地持久化、项目空间隔离、XSS 防护和主题令牌。
7. 静态检查通过后才进行 LLM 功能覆盖与交互语义审查；失败项回注工程师修复。

生成应用使用 `storageKey()` 为 localStorage 键添加项目 slug 前缀，避免不同项目共享浏览器源时相互覆盖数据。

### 双模式预览与在线 IDE

- **即时预览**：优先加载 `preview.html`，历史项目可回退到 `index.html`；独立访问地址为 `/apps/:slug`。
- **真实运行**：WebContainers mount 当前文件集；检测到 npm 工程后执行依赖安装和 dev 脚本，静态文件则使用沙箱内存中的临时静态服务器。
- **编辑保存**：Monaco 修改经 600ms 防抖保存到服务端，并同步运行中的沙箱文件系统。
- **优雅降级**：Monaco CDN 不可用时回退到 textarea；沙箱不可用时保留即时预览与代码编辑。
- **浏览器前提**：WebContainers 需要 Secure Context、SharedArrayBuffer 及 COOP/COEP。`next.config.mjs` 已配置跨域隔离响应头。
- **资源说明**：即时预览中的 React/Babel 使用 CDN，首次加载需要网络；Tailwind 浏览器构建自托管于 `public/vendor/tailwind.js`。

### Skill 与自动任务

每个 Agent 默认安装一个可验证的 Skill，分别补充执行计划、需求洞察、动效与响应式、性能架构、README 文档和安全扫描。Skill 在执行器成功校验后通过统一 Hook 作用于 Artifact 或文件集，并计入工具调用账本。

自动任务每 30 秒扫描一次到期任务，为每次执行创建独立项目，启用三道门自动确认，并复用同一 Run 状态机与 60 分钟运行预算。运行日志记录关联项目、结果、错误和指标摘要。

## 数据模型与项目空间

SQLite 默认位于 `data/atoms.db`，主要表包括：

| 表 | 作用 |
| --- | --- |
| `projects`、`task_groups` | 项目、原始需求、状态、slug 与分组 |
| `messages`、`artifacts` | 对话时间线和带版本的 PRD、设计、架构、代码、QA 等产物 |
| `app_files`、`app_versions` | 当前完整工程、交付版本与迭代基线 |
| `runs`、`run_steps`、`llm_calls` | Run 账本、步骤指标和物理模型调用指标 |
| `checkpoints` | Artifact、文件、消息游标和 Handoff 的精确恢复快照 |
| `app_settings` | 当前模型、Agent Skill 等设置 |
| `auto_tasks`、`auto_task_logs` | 周期任务定义与执行记录 |

`app_files` 是工程内容的权威存储；`data/workspaces/<slug>/` 是可直接查看和调试的磁盘镜像。镜像跟随数据库目录，写入失败不会替代或破坏数据库主流程。文件 API 会校验相对路径、目录深度、路径字符和单文件大小，阻止路径逃逸。

## 目录结构

```text
.
├── app/                         # Next.js 页面与 API Route Handlers
│   ├── api/                     # 项目、文件、模型、运行、设置、自动任务等 API
│   ├── apps/[slug]/             # 生成应用独立访问入口
│   └── p/[id]/                  # 项目工作台
├── components/                  # 工作台、预览、版本、报告等 UI
│   └── ide/                     # 目录树、Monaco、沙箱 Provider、运行日志
├── lib/                         # 共享类型、模型目录、Skill 注册、下载与沙箱工具
├── server/
│   ├── agents/
│   │   ├── engine/              # 意图、模板、脚手架、QA 检查
│   │   ├── executors/           # 各角色执行器与补丁处理
│   │   └── machine/             # Runner、预算、检查点、回滚与恢复
│   ├── llm/                     # 模型客户端与选择
│   ├── db.ts                    # SQLite Schema 与幂等迁移
│   ├── repo.ts                  # SQL 与事务边界
│   ├── workspace.ts             # 独立项目空间磁盘镜像
│   ├── events.ts                # 进程内 SSE 事件总线
│   └── autoScheduler.ts         # 自动任务调度
├── scripts/
│   ├── deploy/                  # 初始化、部署与 SSH 隧道脚本
│   └── verify-preview.mjs       # 生成产物真实编译与 SSR 验证
├── tests/                       # 状态机、上下文、治理、迁移、补丁等测试
├── docs/                        # 专项设计文档
├── .github/workflows/deploy.yml # main 分支与手动触发的自动部署
└── instrumentation.ts           # 启动恢复与调度器注册
```

## 本地开发

### 环境要求

- Node.js **22.13 或更高版本**（依赖内置 `node:sqlite`）
- npm
- 如需完整 WebContainers 体验，使用支持 SharedArrayBuffer 的现代浏览器，并通过 `localhost` 或 HTTPS 访问

### 启动步骤

```bash
npm ci
cp .env.example .env.local
npm run dev
```

打开 [http://localhost:3000](http://localhost:3000)。

不填写任何 API Key 也可以启动，系统会使用内置规则引擎。需要真实模型生成时，在 `.env.local` 中至少配置一个模型 Key，重启服务后在页面右上角选择已配置的模型。

```bash
# 示例：只配置默认 DeepSeek 模型
DEEPSEEK_API_KEY=your_server_side_key
```

`.env.local` 已被 `.gitignore` 排除，Key 不会通过模型目录 API 下发到浏览器。

### 常用命令

```bash
npm run dev              # 开发服务，启动前清理占用端口的旧 Next 进程
npm run dev:fresh        # 删除 .next 后重新启动开发服务
npm run build            # 生产构建与 TypeScript 检查
npm run start            # 启动生产服务，默认 3000 端口
npm test                 # 运行 tests/*.test.ts
npm run verify:preview   # 真实生成模板、编译内联 TSX 并执行 SSR 验证
```

建议提交前至少执行：

```bash
npm test
npm run verify:preview
npm run build
```

## 环境变量

完整模板见 [`.env.example`](./.env.example)。

| 变量 | 默认值 / 说明 |
| --- | --- |
| `DEEPSEEK_API_KEY` | DeepSeek 模型 Key，默认模型为 `deepseek-reasoner` |
| `OPENAI_API_KEY` | OpenAI 模型 Key |
| `ANTHROPIC_API_KEY` | Anthropic 模型 Key |
| `DEEPSEEK_BASE_URL` | 可选，覆盖 DeepSeek API 地址 |
| `OPENAI_BASE_URL` | 可选，覆盖 OpenAI API 地址 |
| `ANTHROPIC_BASE_URL` | 可选，覆盖 Anthropic API 地址 |
| `ATOMS_DB_PATH` | SQLite 路径，默认 `./data/atoms.db` |
| `ATOMS_ADAPTIVE_BUDGET` | 默认 `1`；设为 `0` 禁用步骤、Token、LLM 次数自适应扩展 |
| `ATOMS_MAX_RUN_STEPS` | 默认 `40` |
| `ATOMS_MAX_LLM_CALLS` | 默认 `60` |
| `ATOMS_MAX_RUN_TOKENS` | 默认 `300000` |
| `ATOMS_MAX_TOOL_CALLS` | 默认 `100` |
| `ATOMS_MAX_RUN_TIME_MS` | 默认 `3600000`，即 60 分钟 |
| `ATOMS_THINKING_BUDGET_TOKENS` | Anthropic extended thinking 预算，默认 `1024` |
| `ATOMS_LLM_IDLE_TIMEOUT_MS` | 流式空闲超时，默认 `15000` |
| `ATOMS_LLM_STREAM_TOTAL_TIMEOUT_MS` | 单次流式总超时，默认 `120000` |
| `ATOMS_LLM_RETRY_BASE_MS` | 临时故障退避基准，默认 `600`，最多补试 1 次 |
| `ATOMS_GATE_TIMEOUT_MS` | 人工门自动通过时间，默认 24 小时 |
| `ATOMS_RUN_STALE_MS` | 中断任务 stale 判定时间，默认 5 分钟 |

## 部署

当前部署目标是 **单台 Linux 服务器 + 单 Next.js 进程 + PM2 + SQLite**。不要用多个 PM2 实例或多台服务器共享本地 SQLite，也不要在服务器同时手动运行 `npm run dev` 与 PM2 生产进程。

无论采用哪种方式，都需保证：

- 服务器 Node.js 版本不低于 22.13。
- 工作目录默认 `/opt/atoms`，PM2 进程名默认 `atoms-demo`，应用端口默认 `3000`。
- 持久保留 `.env.local` 与 `data/`；其中包含模型配置、SQLite 数据库和项目工作区。
- 云安全组/防火墙按需放行 SSH 端口和应用端口。
- 配置模型 Key 或运行参数后，重启 `atoms-demo` 进程使其生效。

### 方式一：使用仓库脚本一键部署

适合从本地 macOS/Linux 环境部署到可通过 SSH 登录的服务器。本地需要 Node.js、npm、SSH 和 rsync；服务器初始化脚本支持 apt 与 dnf 系发行版。

1. 创建部署配置：

   ```bash
   cp scripts/deploy/deploy.env.example scripts/deploy/deploy.env
   ```

2. 编辑 `scripts/deploy/deploy.env`，填写：

   - `SERVER_SSH`：如 `root@服务器公网IP`
   - `SSH_PORT`：SSH 端口，默认 `22`
   - `SSH_KEY`：本地私钥路径
   - `REMOTE_DIR`：默认 `/opt/atoms`
   - `APP_PORT`：默认 `3000`
   - `PM2_NAME`：默认 `atoms-demo`
   - `DEEPSEEK_API_KEY`：可选，仅初始化时写入服务器 `.env.local`

3. 首次初始化服务器：

   ```bash
   bash scripts/deploy/deploy.sh init
   ```

   初始化会安装系统依赖、Node.js 22、PM2，创建部署目录与 `.env.local`。远程用户需要 sudo 权限。

4. 构建并部署：

   ```bash
   bash scripts/deploy/deploy.sh
   ```

   脚本在本地执行 `npm ci` 和 `npm run build`，通过 rsync 上传 `.next`、`public` 与 package 文件，排除服务器 `.env.local`、`data/` 和 `node_modules/`，随后在服务器安装生产依赖并启动或重启 PM2。

5. 可选：按初始化脚本末尾提示配置 PM2 开机自启，并定期备份服务器上的 `data/` 与 `.env.local`。

### 方式二：GitHub Actions 自动部署

工作流位于 [`.github/workflows/deploy.yml`](./.github/workflows/deploy.yml)，在推送 `main` 分支时触发，也支持 `workflow_dispatch` 手动触发。

先在仓库 Settings → Secrets and variables → Actions 中配置：

| Secret | 内容 |
| --- | --- |
| `SERVER_HOST` | 服务器公网 IP 或域名 |
| `SERVER_USER` | SSH 用户，如 `root` |
| `SERVER_SSH_KEY` | 完整 SSH 私钥文本，包含首尾标记与原始换行 |
| `SERVER_SSH_PORT` | 可选，未配置时使用 `22` |

首次使用 Actions 前，服务器仍需通过方式一执行一次初始化，确保 `/opt/atoms`、Node.js 和 PM2 就绪，并配置服务器 `.env.local`。

工作流执行过程：

1. GitHub Runner 安装 Node.js 22、执行 `npm ci` 和 `npm run build`。
2. 在 Runner 上裁剪为生产依赖，将 `.next`、`public`、package 文件和 `node_modules` 打成压缩包。
3. 停止服务器应用并清理旧 `.next` 与 `node_modules`，避免新旧构建混杂。
4. 上传并解压产物，重新启动 `atoms-demo` 并执行 `pm2 save`。

服务器侧不执行 `npm ci`，适合内存较小的实例。清理和重启期间会有短暂服务中断；`data/` 与 `.env.local` 不在清理范围内。

### 方式三：通用 Node.js 部署

不使用仓库脚本时，也可以在目标服务器完成等价流程：

```bash
npm ci
npm run build
npm prune --omit=dev
npm run start
```

生产环境建议使用 PM2 守护：

```bash
pm2 start npm --name atoms-demo -- start
pm2 save
```

请在部署前创建 `.env.local`，并确保 `data/` 位于持久磁盘。更新版本时使用新的完整 `.next` 构建，避免把不同构建版本的文件混合覆盖。

## 公网访问与 WebContainers

直接通过 `http://服务器IP:3000` 访问时，项目管理和即时预览可以使用，但普通公网 HTTP 通常不是 Secure Context，WebContainers 沙箱不可用。这是浏览器安全限制，不是前端运行故障。

有两种完整功能访问方式：

1. **生产推荐：配置域名与 HTTPS**，保留项目已有的 COOP/COEP 响应头。
2. **临时验证：使用 SSH 本地端口转发**：

   ```bash
   bash scripts/deploy/deploy-tunnel.sh
   ```

   然后打开 [http://localhost:3000](http://localhost:3000)。`localhost` 被浏览器视为可信上下文，可恢复沙箱能力。

若即时预览中的第三方脚本加载失败，还需检查网络是否能访问对应 CDN；沙箱不可用不会影响代码编辑、文件保存和 ZIP 下载。

## API 概览

| API | 用途 |
| --- | --- |
| `GET/POST /api/projects` | 项目列表、创建项目并启动 Run |
| `GET/PATCH/DELETE /api/projects/:id` | 项目快照、移动分组与删除 |
| `POST /api/projects/:id/messages` | 发起增量指令或新一轮迭代 |
| `POST /api/projects/:id/decide` | 人工门通过或驳回 |
| `GET /api/projects/:id/events` | 订阅项目 SSE 事件 |
| `GET/POST /api/projects/:id/runs` | 查询运行指标、停止或从检查点恢复 |
| `PUT/POST/DELETE /api/projects/:id/files` | 保存、新建、删除工程文件 |
| `GET/POST /api/projects/:id/versions` | 查询或创建版本 |
| `GET/POST /api/projects/:id/versions/:vid` | 读取历史文件或恢复版本 |
| `GET/POST /api/llm/models` | 查询预置模型与切换当前模型 |
| `POST /api/llm/test` | 测试当前模型连通性 |
| `POST /api/files` | 上传并解析需求附件 |
| `GET/PUT /api/settings` | 查询与保存设置 |
| `GET/POST /api/autotasks` | 自动任务列表与创建 |
| `PATCH/DELETE /api/autotasks/:id` | 更新或删除自动任务 |
| `POST /api/autotasks/:id/run` | 手动执行自动任务 |
| `GET /apps/:slug` | 独立访问生成应用 |

## 当前边界

- 面向单进程、单实例部署；SSE 总线、Run 执行句柄和自动任务调度器均在进程内，不能直接水平扩展为多实例。
- SQLite 与本地工作区需要持久磁盘，不适合无持久文件系统的 Serverless 运行时。
- 生成目标目前是多文件前端应用，不是带数据库和后端服务的任意全栈系统。
- WebContainers 是浏览器运行时，不等同于服务器端 Docker；不受支持的环境会回退到即时预览。
- 当前项目未内置完整的多用户认证与权限体系，公网部署应在网关或基础设施层增加访问控制。
- 模型生成结果仍需人工验收；静态检查、类型检查与 LLM 语义审查不能替代完整浏览器端 E2E 测试。

## 专项文档

- [多 Agent 生产化治理：调研、架构评审与落地契约](./docs/agent-production-readiness.md)
- [在线 IDE 与沙箱运行实施方案](./docs/online-ide-sandbox.md)
- [提交规范](./COMMIT_CONVENTION.md)
- [环境变量模板](./.env.example)
- [部署配置模板](./scripts/deploy/deploy.env.example)
