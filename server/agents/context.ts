import type {
  AppFile,
  Artifact,
  ArtifactType,
  HandoffPacket,
  MachineState,
  Message,
  Project,
  Run,
  RunScope,
} from "@/lib/types";
import { estimateMessagesTokens, estimateTextTokens } from "../llm/client";
import type { ChatMessage } from "../llm/client";

export interface ContextSelectionMeta {
  selectedArtifacts: string[];
  selectedFiles: string[];
  omittedFiles: string[];
  estimatedTokens: number;
  truncated: boolean;
  reason?: string;
}

export function mergeContextMeta(...items: ContextSelectionMeta[]): ContextSelectionMeta {
  const reasons = items.map((item) => item.reason).filter((reason): reason is string => Boolean(reason));
  return {
    selectedArtifacts: [...new Set(items.flatMap((item) => item.selectedArtifacts))],
    selectedFiles: [...new Set(items.flatMap((item) => item.selectedFiles))],
    omittedFiles: [...new Set(items.flatMap((item) => item.omittedFiles))],
    estimatedTokens: items.reduce((sum, item) => sum + item.estimatedTokens, 0),
    truncated: items.some((item) => item.truncated),
    reason: reasons.length ? reasons.join(";") : undefined,
  };
}

export function contextMetaForText(text: string): ContextSelectionMeta {
  return {
    selectedArtifacts: [],
    selectedFiles: [],
    omittedFiles: [],
    estimatedTokens: estimateTextTokens(text),
    truncated: false,
  };
}

/**
 * 对话历史:按时间倒序选择最近消息(用户 / 系统 / Agent 总结),预算内截断更早内容。
 * 解决「第二轮对话遗忘项目上下文」:每个执行器都能看到原始需求以来的完整对话线索。
 */
export function buildHistoryText(messages: Message[], maxChars = 3000): string {
  const render = (m: Message): string => {
    const when = m.role === "user" ? "👤 用户" : m.role === "agent" ? `🤖 ${m.agent_role ?? "Agent"}` : "📢 系统";
    const body = m.content.replace(/\s+/g, " ").trim();
    return `${when}: ${body.length > 400 ? `${body.slice(0, 400)}…` : body}`;
  };
  const picked: string[] = [];
  let size = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const line = render(messages[i]);
    if (size + line.length + 1 > maxChars) break;
    picked.unshift(line);
    size += line.length + 1;
  }
  if (!picked.length) return "";
  const omitted = messages.length - picked.length;
  if (omitted > 0) picked[0] = `…${picked[0]}`;
  const notice = omitted > 0 ? `(更早的 ${omitted} 条对话已省略)` : "";
  return `历史对话(${messages.length} 条${notice ? `,${notice}` : ""}):\n${picked.join("\n")}`;
}

export function formatRunHandoff(run: Run): string {
  if (!run.context_json) return "";
  try {
    return `\n\n结构化交接(仅状态与引用,不含思考):\n${formatHandoff(JSON.parse(run.context_json) as HandoffPacket)}`;
  } catch {
    return "";
  }
}

export function latestActiveArtifact(artifacts: Artifact[], type: ArtifactType): Artifact | undefined {
  return artifacts.filter((artifact) => artifact.type === type && !artifact.superseded).at(-1);
}

/** 以段落为最小单位裁剪;原文仍可通过 Artifact 引用回查 */
export function selectDocument(
  artifact: Artifact | undefined,
  maxChars: number
): { text: string; meta: ContextSelectionMeta } {
  const empty: ContextSelectionMeta = {
    selectedArtifacts: [],
    selectedFiles: [],
    omittedFiles: [],
    estimatedTokens: 0,
    truncated: false,
  };
  if (!artifact) return { text: "", meta: empty };
  const reference = `[Artifact ${artifact.id} · ${artifact.type} v${artifact.version} · ${artifact.title}]`;
  const paragraphs = artifact.content.split(/\n{2,}/);
  const parts: string[] = [];
  let size = 0;
  let truncated = false;
  for (const paragraph of paragraphs) {
    if (size + paragraph.length + 2 > maxChars) {
      truncated = true;
      break;
    }
    parts.push(paragraph);
    size += paragraph.length + 2;
  }
  if (!parts.length && paragraphs.length) {
    // 单个超长段落不硬切半个文件;保留标题和引用,由后续步骤按需读取原文
    parts.push(paragraphs[0].split("\n")[0]);
    truncated = true;
  }
  const text = `${reference}\n${parts.join("\n\n")}${truncated ? "\n\n[内容已按段落压缩,完整原文见上述 Artifact 引用]" : ""}`;
  return {
    text,
    meta: {
      ...empty,
      selectedArtifacts: [artifact.id],
      estimatedTokens: estimateTextTokens(text),
      truncated,
      reason: truncated ? `document_budget_${maxChars}` : undefined,
    },
  };
}

export function selectFileContext(input: {
  files: Pick<AppFile, "path" | "content">[];
  priorityPaths: string[];
  feedback?: string | null;
  maxTokens: number;
}): { text: string; meta: ContextSelectionMeta } {
  const feedbackPaths = input.feedback
    ? input.files.filter((file) => input.feedback!.includes(file.path)).map((file) => file.path)
    : [];
  const priority = [...new Set([...feedbackPaths, ...input.priorityPaths])];
  const rank = new Map(priority.map((path, index) => [path, index]));
  const ordered = [...input.files].sort((a, b) => {
    const ar = rank.get(a.path) ?? Number.MAX_SAFE_INTEGER;
    const br = rank.get(b.path) ?? Number.MAX_SAFE_INTEGER;
    return ar - br || a.path.localeCompare(b.path);
  });
  const selected: Pick<AppFile, "path" | "content">[] = [];
  const omitted: string[] = [];
  let tokens = 0;
  for (const file of ordered) {
    const cost = estimateTextTokens(file.content) + estimateTextTokens(file.path) + 8;
    const prioritized = rank.has(file.path);
    if ((prioritized || tokens + cost <= input.maxTokens) && tokens + cost <= input.maxTokens) {
      selected.push(file);
      tokens += cost;
    } else {
      omitted.push(file.path);
    }
  }
  const manifest = input.files.map((file) => `- ${file.path} (${file.content.length} 字)`).join("\n");
  const bodies = selected.map((file) => `// ---- ${file.path} ----\n${file.content}`).join("\n\n");
  const text = `文件清单(完整工程可回查):\n${manifest}\n\n选中完整文件:\n${bodies}${
    omitted.length ? `\n\n未注入正文(避免截断半文件):${omitted.join("、")}` : ""
  }`;
  return {
    text,
    meta: {
      selectedArtifacts: [],
      selectedFiles: selected.map((file) => file.path),
      omittedFiles: omitted,
      estimatedTokens: estimateTextTokens(text),
      truncated: omitted.length > 0,
      reason: omitted.length ? `file_token_budget_${input.maxTokens}` : undefined,
    },
  };
}

export function buildHandoffPacket(input: {
  project: Project;
  run: Run;
  artifacts: Artifact[];
  files: AppFile[];
  nextState?: MachineState;
  pendingIssues?: string[];
  messageCursor: number;
  scope?: RunScope | null;
}): HandoffPacket {
  const active = input.artifacts.filter((artifact) => !artifact.superseded);
  return {
    schemaVersion: 1,
    objective: input.project.prompt,
    currentState: input.run.state,
    nextAction: input.nextState ?? input.run.state,
    decisions: active.map((artifact) => `${artifact.type} v${artifact.version}: ${artifact.title}`),
    constraints: ["保持现有 SOP 与确认门", "所有自纠共享 run 硬预算", "思考内容不回灌后续上下文"],
    pendingIssues: input.pendingIssues ?? (input.run.feedback ? [input.run.feedback] : []),
    artifactRefs: active.map((artifact) => ({
      id: artifact.id,
      type: artifact.type,
      version: artifact.version,
      title: artifact.title,
    })),
    files: input.files.map((file) => ({ path: file.path, size: file.content.length })),
    feedback: input.run.feedback,
    messageCursor: input.messageCursor,
    scope: input.scope ?? null,
  };
}

export function formatHandoff(packet: HandoffPacket): string {
  const scopeText = packet.scope
    ? packet.scope.mode === "incremental"
      ? `${packet.scope.files.join("、") || "无"}${packet.scope.reason ? `(${packet.scope.reason})` : ""}`
      : "全量构建"
    : "未判定";
  return [
    `目标:${packet.objective}`,
    `当前状态:${packet.currentState} → 下一动作:${packet.nextAction}`,
    `已确认决策:${packet.decisions.join("；") || "无"}`,
    `约束:${packet.constraints.join("；") || "无"}`,
    `未决问题:${packet.pendingIssues.join("；") || "无"}`,
    `Artifact 引用:${packet.artifactRefs.map((ref) => `${ref.type}#${ref.id}@v${ref.version}`).join("、") || "无"}`,
    `工程文件:${packet.files.map((file) => file.path).join("、") || "无"}`,
    `影响范围:${scopeText}`,
    `反馈:${packet.feedback || "无"}`,
  ].join("\n");
}

export interface ContextCompactionMeta {
  beforeTokens: number;
  afterTokens: number;
  contextWindow: number;
  threshold: number;
}

function summarizeOmittedSection(section: string): string {
  const firstLine = section.split("\n", 1)[0].trim();
  return `${firstLine || "上下文段落"}\n[本段 ${section.length} 字已在自动压缩中省略]`;
}

/** 按完整段落选择;超长段落只保留标题,不截出半文件或半段代码。 */
function compressPromptContent(content: string, maxTokens: number): string {
  if (estimateTextTokens(content) <= maxTokens) return content;
  const sections = content.split(/\n{2,}/);
  if (sections.length === 1) return summarizeOmittedSection(content);
  const selected = new Map<number, string>();
  let used = 0;
  const add = (index: number, required = false) => {
    if (selected.has(index)) return;
    const section = sections[index];
    const cost = estimateTextTokens(section) + 2;
    if (used + cost <= maxTokens) {
      selected.set(index, section);
      used += cost;
      return;
    }
    if (!required) return;
    const summary = summarizeOmittedSection(section);
    const summaryCost = estimateTextTokens(summary) + 2;
    if (used + summaryCost <= maxTokens) {
      selected.set(index, summary);
      used += summaryCost;
    }
  };

  // 最新输出指令和项目总需求优先;其余从最近内容向前选择,避免只保留旧背景。
  add(sections.length - 1, true);
  add(0, true);
  for (let index = sections.length - 2; index > 0; index--) add(index);
  const omitted = sections.length - selected.size;
  const marker = omitted > 0 ? `[自动压缩:省略 ${omitted} 个段落;结构化交接保留目标、决策、约束与引用]` : "";
  return [...selected.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, section]) => section)
    .concat(marker)
    .filter(Boolean)
    .join("\n\n");
}

/**
 * 达到模型上下文窗口 80% 时,在发送前主动压缩一次。
 * 系统消息与最新指令优先,Handoff 作为结构化骨干;不额外调用 LLM,避免递归与预算放大。
 */
export function compactMessagesForContext(input: {
  messages: ChatMessage[];
  contextWindow: number;
  handoff?: HandoffPacket | null;
  threshold?: number;
}): { messages: ChatMessage[]; compaction: ContextCompactionMeta | null } {
  const threshold = input.threshold ?? 0.8;
  const beforeTokens = estimateMessagesTokens(input.messages);
  if (beforeTokens < input.contextWindow * threshold) {
    return { messages: input.messages, compaction: null };
  }

  const handoffText = input.handoff
    ? `上下文已触发自动压缩。以下是权威结构化交接,省略正文可按 Artifact 与文件路径回查:\n${formatHandoff(input.handoff)}`
    : "上下文已触发自动压缩;保留系统约束、原始目标与最新指令。";
  const handoffMessage: ChatMessage = { role: "system", content: handoffText };
  const systems = input.messages.filter((message) => message.role === "system");
  const contentMessages = input.messages.filter((message) => message.role !== "system");
  const targetTokens = Math.max(1, Math.floor(input.contextWindow * 0.6));
  const fixedTokens = estimateMessagesTokens([...systems, handoffMessage]);
  const available = Math.max(contentMessages.length * 128, targetTokens - fixedTokens);
  const weights = contentMessages.map((_, index) => index === contentMessages.length - 1 ? 4 : 1);
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0) || 1;
  let contentIndex = 0;
  const compactedContent = contentMessages.map((message) => {
    const index = contentIndex++;
    const budget = Math.max(128, Math.floor(available * weights[index] / totalWeight));
    return { ...message, content: compressPromptContent(message.content, budget) };
  });
  const messages = [...systems, handoffMessage, ...compactedContent];
  return {
    messages,
    compaction: {
      beforeTokens,
      afterTokens: estimateMessagesTokens(messages),
      contextWindow: input.contextWindow,
      threshold,
    },
  };
}
