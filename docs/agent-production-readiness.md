# 多 Agent 生产化治理：调研、架构评审与落地契约

## 1. 目标与范围

本文针对以下六项需求给出可执行结论：

1. 模型实际返回的思考过程可见、默认折叠、低视觉权重展示。
2. 按轮次、步骤和 LLM 调用统计 Token、工具、时延与错误。
3. 采用适合本项目的上下文工程，而不是盲目追逐单一方案。
4. 步骤、Token、LLM/工具调用和执行时间均有硬上限，触界立即终止并上报。
5. 支持进程中断、预算终止后的安全检查点继续。
6. 过程和结果可观测，自主迭代受固定状态机、预算和人工门约束。

本期保持 Next.js 单进程、SQLite、现有状态机和 SSE，不引入重型 Agent 框架或分布式基础设施。

## 2. 主流生产实践调研

### 2.1 上下文工程不是“摘要”与“交接文档”二选一

| 实践 | 核心做法 | 对本项目的启示 |
| --- | --- | --- |
| Anthropic | Compaction、Structured note-taking、Sub-agent architectures 分别适合长对话、里程碑式任务和隔离探索 | 摘要没有过时；结构化笔记与压缩应组合使用 |
| LangChain | Write / Select / Compress / Isolate；先跟踪 Token，再评估上下文策略是否改善结果 | 先建立指标，按角色选择最小高信号上下文 |
| Manus | 文件系统作为外部上下文；压缩可恢复；稳定前缀；保留失败轨迹；复述目标 | 正文可移出 Prompt，但必须保留 Artifact/文件引用和失败反馈 |

结论：**结构化交接文档是任务状态骨干，不是压缩的替代品。** 完整 Artifact 和文件是外部记忆，角色化选择是主要降 Token 手段，可恢复压缩是超限兜底。

### 2.2 可观测与预算

- OpenAI Agents SDK 按 run 聚合 requests、input/output/total/reasoning/cached Token，可用于成本监控和限制。
- OpenTelemetry GenAI 语义约定统一模型、Token、时延、错误等遥测字段。本期借鉴字段，不接入完整 OTel 平台。
- 生产预算应由父 run 统一持有。重试、QA 返工、压缩、工具和未来子任务不得拥有可绕过父预算的独立额度。
- Token 统计必须区分供应商返回值与本地估算；估算不是精确账单。

### 2.3 持久化与恢复

- LangGraph checkpointer 保存 thread 状态，用于故障恢复和人工介入；内存 checkpoint 不能跨进程恢复。
- 本地产物、文件、状态迁移和指标应在一个事务中提交，事件在提交后发布。
- 本地事务可以做到幂等；若进程在“供应商已计费、本地未落库”之间崩溃，只能标记 `outcome_unknown`，不能承诺外部调用绝不重复。

### 2.4 自主迭代

生产系统通常将自纠、返工、重试、评测和人工门放在有限状态机中。自主迭代不等于无限重试，也不等于 Agent 自动修改自己的 Prompt、预算或审批规则。

## 3. 本项目现状差距

| 领域 | 当前实现 | 风险 |
| --- | --- | --- |
| 思考 | OpenAI 流式已有 `reasoning_content` 解析；Anthropic 未开启 thinking；非流式兜底不完整 | 前端有折叠区也可能长期无数据 |
| Token | LLM 返回模型没有 usage，OpenAI 最终 usage chunk 被跳过 | 无法准确计量和限流 |
| 预算 | 只有内存 `Map` 的 LLM 次数限制 | 重启清零，预算错误还会进入普通重试 |
| 提交 | Artifact、文件、消息、run 状态、checkpoint 分多次写入 | 崩溃可留下部分提交 |
| 恢复 | checkpoint 保存了版本和消息游标，但恢复未完整使用；文件只 upsert | Artifact 和文件集不能精确恢复 |
| 上下文 | 全量读取后使用固定字符 `slice()` | 可能截断半个文件，缺少统一交接结构 |
| 自动任务 | 15 分钟超时只更新日志 | 实际 run 继续消耗资源 |
| UI | 思考只存会话内存；进度条只有阶段与计时 | 刷新丢失，终态不可回看 |

## 4. 资深 Agent 架构师逐项评审

| 提案 | 评审 | 最终处理 |
| --- | --- | --- |
| 交接文档全面替代摘要/压缩 | 不合理 | 结构化交接为主，保留可恢复压缩，原始 Artifact 不删除 |
| 只调 CSS 即可修复思考不可见 | 不合理 | 同时修复 Anthropic 请求、OpenAI 非流式 reasoning 与 usage |
| 所有 Token 都视为精确账单 | 不合理 | 区分 `provider/estimated/mixed/unavailable`，估算显示 `≈` |
| 预算耗尽走普通 `ExecError` | 不合理 | 独立终止错误，禁止重试、回滚和规则引擎降级 |
| 增加“继续”按钮即完成断点续跑 | 不合理 | 先完成事务提交、精确 checkpoint 和持久化反馈/预算 |
| 等待人工确认也消耗执行时间 | 不合理 | 门等待暂停执行预算，保留独立 gate timeout |
| 自主迭代等于自动改 Prompt/无限重试 | 不合理 | 固定状态机、有限 retry/fix/rollback、共享预算、建议仅供人审 |
| 直接迁移 LangGraph 或接入完整观测平台 | 当前不合理 | 复用现有单进程架构，避免与需求无关的迁移风险 |

## 5. 最终运行契约

### 5.1 指标层级

- **Run**：项目内稳定轮次、状态、五类预算、累计 Token、执行时间、终止原因。
- **Step**：`runId:state:attempt` 唯一标识；记录角色、attempt、模型、Token、工具、时延、错误、Artifact、思考与上下文选择。
- **LLM Call**：记录 provider/model、usage 来源、TTFT、总时延、状态与错误，不记录 API Key 或完整敏感 Prompt。

步骤数按执行器 attempt 计数；run_no 是用户发起的轮次，attempt/fix 是内部自纠轮次，二者不得混淆。

### 5.2 默认硬预算

| 维度 | 默认值 | 触界行为 |
| --- | ---: | --- |
| 执行器步骤 attempt | 40 | 不再开始下一步，终止并上报 |
| LLM 请求 | 30 | 不再发起请求，终止并上报 |
| 总 Token | 300,000 | 预检预留、流中可取消、响应后对账 |
| 工具调用 | 50 | 不再执行工具，终止并上报 |
| 有效执行时间 | 15 分钟 | abort 在途请求，禁止迟到提交 |

retry=2、QA fix=3、rollback=2 继续保留，并共享上述预算。人工确认等待不消耗有效执行时间。

### 5.3 工具口径

QA `runChecks` 整体计一次，实际每个 Skill hook 各计一次。普通数据库和文件写入不冒充工具调用；没有工具调用时显示 0。

### 5.4 恢复语义

- checkpoint 保存生效 Artifact ID/版本、完整文件集、消息游标和 handoff 快照。
- 文件恢复为完整替换，删除快照中不存在的文件；消息保持 append-only。
- 预算与 Token 累计单调保留，回滚和恢复不能清零。
- 预算终止后必须显式追加预算才能继续；健康 run 重复 resume 幂等返回，人工门仍走 decide。
- 启动时遗留 running LLM 记录标记 `interrupted/outcome_unknown`。

## 6. 上下文落地策略

每步成功后确定性生成 `HandoffPacket`：目标、当前状态、决策、约束、未决问题、下一动作、Artifact 引用、文件清单、反馈和消息游标。

- PM/架构师只选择最新生效上游 Artifact。
- 工程师优先完整选择 App、反馈文件和架构相关组件，其余只给路径/摘要。
- QA 注入需求、静态检查结果和预算内相关完整文件。
- 以文件或结构化段落为裁剪单位，不再拼接后截断半个文件。
- thinking 只用于展示，不回灌后续 Prompt。
- 当前执行器按 SOP 新建 Prompt，本期不新增通用聊天滑动窗口或 LLM 摘要调用。未来出现长对话循环时，再增加“最近 N 条 + 早期摘要 + 覆盖游标”。

## 7. UI 分层

- **L1**：第 N 轮、步骤/上限、Token/上限、LLM/工具、执行时间/上限；估算值加 `≈`。
- **L2**：每步与每次 LLM 的明细、QA 结果、fallback、截断、恢复和改进建议。
- 思考默认折叠，约 10px、低字重、浅背景、紧凑滚动区；无数据时不渲染。
- 构建完成或终止后保留最终摘要；预算终止展示维度、用量、上限和 checkpoint。

## 8. 验收矩阵

1. OpenAI/Anthropic 流式、非流式、usage 缺失、thinking 缺失和外部取消。
2. 五类预算分别触界，验证零重试、零回滚、零 fallback、零新增请求和零 Artifact 提交。
3. 在 LLM 返回后、事务前后和恢复期间注入故障，验证本地产物幂等。
4. 旧 SQLite 幂等迁移，历史未知指标不伪装为 0。
5. checkpoint 精确恢复 Artifact、文件、handoff 和反馈，预算不回退。
6. mock 正常流式、坏 PRD、自纠、无 Key、自动任务超时和人工门等待。
7. TypeScript、Next build、preview 回归与浏览器视觉检查。

## 9. 明确拒绝的方案

- 为本期需求迁移 LangGraph。
- 只用交接文档并废弃所有压缩。
- 在角色选择之前继续扩大通用滑动窗口与 LLM 摘要。
- 单进程阶段引入 BlobStore、event outbox、分布式 lease。
- 新增多供应商自动路由或扩大子代理并发。
- 每 Token 写数据库或记录完整敏感 Prompt。
- Agent 自动修改 Prompt、预算并无限自我优化。

## 参考资料

- [Anthropic: Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- [LangChain: Context Engineering for Agents](https://blog.langchain.com/context-engineering-for-agents/)
- [Manus: Context Engineering for AI Agents](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)
- [OpenAI Agents SDK: Usage](https://openai.github.io/openai-agents-python/usage/)
- [LangGraph: Persistence](https://docs.langchain.com/oss/python/langgraph/persistence)
- [LangGraph: Checkpointers](https://docs.langchain.com/oss/python/langgraph/checkpointers)
- [OpenTelemetry: GenAI attributes](https://opentelemetry.io/docs/specs/semconv/registry/attributes/gen-ai/)
- [Anthropic: Extended thinking](https://docs.anthropic.com/en/docs/build-with-claude/extended-thinking)
