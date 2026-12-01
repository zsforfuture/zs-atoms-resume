import test from "node:test";
import assert from "node:assert/strict";
import {
  buildHandoffPacket,
  compactMessagesForContext,
  formatHandoff,
  latestActiveArtifact,
  selectDocument,
  selectFileContext,
} from "../server/agents/context";
import { estimateTextTokens } from "../server/llm/client";
import type { AppFile, Artifact, HandoffPacket, Project, Run } from "../lib/types";

function artifact(patch: Partial<Artifact>): Artifact {
  return {
    id: "a1",
    project_id: "p1",
    agent_role: "pm",
    type: "prd",
    title: "PRD",
    content: "正文",
    seq: 1,
    version: 1,
    superseded: 0,
    run_id: "r1",
    created_at: "2024-01-01",
    ...patch,
  };
}

test("只选择最新生效 Artifact,历史与已回退版本不进入上下文", () => {
  const selected = latestActiveArtifact([
    artifact({ id: "old", version: 1, superseded: 1 }),
    artifact({ id: "current", version: 2, superseded: 0 }),
    artifact({ id: "rolled-back", version: 3, superseded: 1 }),
  ], "prd");
  assert.equal(selected?.id, "current");
});

test("文档按段落边界压缩并保留可回查引用", () => {
  const selected = selectDocument(artifact({
    id: "prd-v2",
    version: 2,
    content: "第一段完整保留。\n\n第二段也不切半。\n\n第三段应当省略。",
  }), 12);
  assert.ok(selected.text.includes("[Artifact prd-v2 · prd v2"));
  assert.ok(selected.text.includes("第一段完整保留。"));
  assert.ok(!selected.text.includes("第二段也不切半。"));
  assert.ok(!selected.text.includes("第三段应当省略。"));
  assert.equal(selected.meta.truncated, true);
  assert.ok(selected.text.includes("完整原文见上述 Artifact 引用"));
});

test("文件以完整文件为最小选择单位并保留省略清单", () => {
  const app = { path: "src/App.tsx", content: "export default function App() { return <main>完整应用</main>; }" };
  const other = { path: "src/components/Large.tsx", content: "export default function Large() { return <div>不应截半</div>; }" };
  const appCost = estimateTextTokens(app.content) + estimateTextTokens(app.path) + 8;
  const selected = selectFileContext({
    files: [other, app],
    priorityPaths: [app.path],
    maxTokens: appCost,
  });
  assert.deepEqual(selected.meta.selectedFiles, [app.path]);
  assert.deepEqual(selected.meta.omittedFiles, [other.path]);
  assert.ok(selected.text.includes(app.content));
  assert.ok(!selected.text.includes(other.content));
  assert.ok(selected.text.includes(other.path));
  assert.equal(selected.meta.truncated, true);
});

test("反馈涉及文件优先,handoff 可序列化且 thinking 不回灌", () => {
  const files: Pick<AppFile, "path" | "content">[] = [
    { path: "src/App.tsx", content: "app" },
    { path: "src/components/Feedback.tsx", content: "feedback" },
  ];
  const selected = selectFileContext({
    files,
    priorityPaths: ["src/App.tsx"],
    feedback: "请修改 src/components/Feedback.tsx",
    maxTokens: estimateTextTokens("feedback") + estimateTextTokens("src/components/Feedback.tsx") + 8,
  });
  assert.deepEqual(selected.meta.selectedFiles, ["src/components/Feedback.tsx"]);

  const packet: HandoffPacket = {
    schemaVersion: 1,
    objective: "目标",
    currentState: "coding",
    nextAction: "reviewing",
    decisions: ["保留当前方案"],
    constraints: ["共享预算"],
    pendingIssues: [],
    artifactRefs: [],
    files: [],
    feedback: null,
    messageCursor: 8,
  };
  const rendered = formatHandoff({ ...packet, thinking: "不得进入后续 Prompt" } as HandoffPacket & { thinking: string });
  assert.ok(!rendered.includes("不得进入后续 Prompt"));
  assert.ok(rendered.includes("目标:目标"));
});

test("buildHandoffPacket 保存消息游标、精确 Artifact 引用与文件清单", () => {
  const project: Project = {
    id: "p1",
    name: "项目",
    prompt: "原始目标",
    slug: "p1",
    status: "building",
    engine: "builtin",
    group_id: null,
    created_at: "2024-01-01",
    updated_at: "2024-01-01",
  };
  const run = {
    id: "r1",
    project_id: "p1",
    state: "designing",
    feedback: "修订反馈",
    context_json: null,
  } as Run;
  const files: AppFile[] = [{ project_id: "p1", path: "src/App.tsx", content: "1234", updated_at: "2024-01-01" }];
  const packet = buildHandoffPacket({
    project,
    run,
    artifacts: [artifact({ id: "active", superseded: 0 }), artifact({ id: "old", superseded: 1 })],
    files,
    nextState: "awaiting_confirm",
    messageCursor: 12,
  });
  assert.equal(packet.objective, "原始目标");
  assert.equal(packet.nextAction, "awaiting_confirm");
  assert.equal(packet.messageCursor, 12);
  assert.deepEqual(packet.artifactRefs.map((ref) => ref.id), ["active"]);
  assert.deepEqual(packet.files, [{ path: "src/App.tsx", size: 4 }]);
  assert.deepEqual(packet.pendingIssues, ["修订反馈"]);
});

test("上下文低于 80% 不压缩,达到阈值后保留 Handoff 与最新指令", () => {
  const packet: HandoffPacket = {
    schemaVersion: 1,
    objective: "实现俄罗斯方块",
    currentState: "coding",
    nextAction: "reviewing",
    decisions: ["保留逐文件生成"],
    constraints: ["共享预算"],
    pendingIssues: ["修复碰撞检测"],
    artifactRefs: [{ id: "arch-1", type: "architecture", version: 2, title: "架构" }],
    files: [{ path: "src/App.tsx", size: 100 }],
    feedback: null,
    messageCursor: 9,
  };
  const small = [{ role: "user" as const, content: "短指令" }];
  const untouched = compactMessagesForContext({ messages: small, contextWindow: 1000, handoff: packet });
  assert.equal(untouched.compaction, null);
  assert.equal(untouched.messages, small);

  const result = compactMessagesForContext({
    messages: [
      { role: "system", content: "必须输出合法代码" },
      { role: "user", content: `项目总需求:实现俄罗斯方块\n\n${"历史上下文段落。\n\n".repeat(30)}只输出 src/App.tsx 的完整内容` },
    ],
    contextWindow: 1000,
    handoff: packet,
  });
  assert.ok(result.compaction);
  assert.equal(result.compaction?.threshold, 0.8);
  assert.ok((result.compaction?.afterTokens ?? 0) < (result.compaction?.beforeTokens ?? 0));
  const rendered = result.messages.map((message) => message.content).join("\n");
  assert.ok(rendered.includes("必须输出合法代码"));
  assert.ok(rendered.includes("目标:实现俄罗斯方块"));
  assert.ok(rendered.includes("未决问题:修复碰撞检测"));
  assert.ok(rendered.includes("只输出 src/App.tsx 的完整内容"));
  assert.ok(!rendered.includes("思考正文不得回灌"));
});
