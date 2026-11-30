---
name: commit
description: 按项目提交规范创建 git 提交并可选推送。提交信息格式为 [姓名][feature/bug] 总结内容，由 commit-msg 钩子强制。当用户要求提交代码、提交变更、git commit 或使用 /commit 命令时使用。
---

# 按规范提交代码

## 核心规则

提交信息必须符合：`[姓名][feature/bug] 总结内容`

- 姓名：当前提交开发者，默认 `zhangshuo`
- 类型：`feature`（新功能/优化/重构）或 `bug`（缺陷修复）
- 总结：一句话概括改动，不超过 50 字

## 提交流程

1. 执行 `git status --short` 查看工作区变更
2. 向用户展示变更概要，并按 feature/bug 语义归类
3. 一次提交只含一类变更；同批次混有不同主题时拆分为多个提交
4. `git add <files>` 精确暂存后执行 `git commit -m "[姓名][feature/bug] 总结内容"`
5. 提交成功后询问用户是否推送远程。推送命令：`git push origin main`；若遇到 HTTP2 网络错误，改用 `git -c http.version=HTTP/1.1 push origin main`
6. 本地 commit-msg 钩子会拒绝格式不符的提交信息；提交被拒时按提示修正消息后重试

## 细节

字段说明与示例见项目根目录 [COMMIT_CONVENTION.md](../../../COMMIT_CONVENTION.md)，仅在需要确认格式细节时读取。