# AGENTS.md

本文件为仓库级 AI 协作规范，Qoder 会自动读取并遵循以下约定。

## 项目概览

- 项目名：atoms-demo —— 多智能体驱动的应用生成平台（全栈）
- 技术栈：Next.js 15（App Router）+ React 19 + TypeScript + Tailwind CSS 3
- 数据存储：SQLite（`data/atoms.db`）

## 目录结构

- `app/`：页面与 API 路由（App Router 约定）
- `components/`：React 组件
- `server/`：服务端逻辑（Agent 引擎、LLM 客户端、数据库访问）
- `lib/`：共享类型与模型定义
- `scripts/`：辅助脚本（含提交钩子）

## 开发命令

- 本地开发：`npm run dev`
- 构建：`npm run build`
- 启动：`npm run start`

## 提交规范

代码提交统一通过 `/commit` 技能执行（仅提交时按需加载）。提交信息格式为 `[姓名][feature/bug] 总结内容`，由仓库内置 commit-msg 钩子强制校验，不规范的提交会被拒绝。

## 文档索引

| 文档/技能 | 内容 | 加载时机 |
| --- | --- | --- |
| `.qoder/skills/commit/`（`/commit`） | AI 专用：提交规范与提交流程 | 仅在要求提交代码时激活，按需加载 |
| [COMMIT_CONVENTION.md](./COMMIT_CONVENTION.md) | 面向人：格式说明、示例与钩子安装命令 | 成员查阅规范或首次安装钩子时阅读 |

## 约定

- 遵循 Next.js App Router 约定：服务端组件为默认，仅在需要交互时使用 `'use client'`
- API 路由放置在 `app/api/` 下，遵循 Route Handler 约定
- 数据库访问集中在 `server/db.ts`，不要在组件中直接操作数据库
- 环境变量配置参考 `.env.example`，密钥类配置不得写入代码或提交到仓库
- 提交信息与文档使用中文