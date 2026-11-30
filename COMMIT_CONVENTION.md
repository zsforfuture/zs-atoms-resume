# 提交信息规范（Commit Convention）

## 格式

```
[姓名][feature/bug] 总结内容
```

## 字段说明

- **姓名**：提交开发者姓名
- **类型**：二选一
  - `feature`：新功能、优化、重构等正向变更
  - `bug`：缺陷修复
- **总结内容**：一句话概括本次改动，建议 50 字以内

## 示例

```
[zhangshuo][feature] 初始化 atoms-resume 项目并关联远程仓库
[zhangshuo][bug] 修复 LLM 接口并发状态下状态丢失问题
```

## 强制执行

仓库内置 `commit-msg` 校验钩子，提交信息不符合上述格式时提交将被拒绝。

首次克隆仓库后执行以下命令安装钩子：

```bash
cp scripts/commit-msg .git/hooks/commit-msg && chmod +x .git/hooks/commit-msg
```