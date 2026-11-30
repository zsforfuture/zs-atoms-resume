"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type {
  AgentRole,
  AppFile,
  Artifact,
  GateId,
  MachineState,
  Message,
  Project,
  ProjectStatus,
  Run,
  ServerEvent,
} from "@/lib/types";
import { AGENTS } from "@/lib/types";
import ArtifactCard from "./ArtifactCard";
import PreviewPane from "./PreviewPane";
import ModelPicker from "./ModelPicker";
import { SandboxProvider } from "./ide/SandboxProvider";

const GATE_LABELS: Record<GateId, string> = {
  prd: "产品需求文档(PRD)",
  architecture: "技术方案",
  delivery: "应用交付",
};

interface Notice {
  id: string;
  kind: "retry" | "rollback" | "resumed";
  text: string;
}

export default function Workspace({
  initialProject,
  initialMessages,
  initialArtifacts,
  initialFiles,
  initialActiveRun,
}: {
  initialProject: Project;
  initialMessages: Message[];
  initialArtifacts: Artifact[];
  initialFiles: AppFile[];
  initialActiveRun: Run | null;
}) {
  const [project, setProject] = useState(initialProject);
  const [status, setStatus] = useState<ProjectStatus>(initialProject.status);
  const [messages, setMessages] = useState<Message[]>(initialMessages);
  const [artifacts, setArtifacts] = useState<Artifact[]>(initialArtifacts);
  const [files, setFiles] = useState<AppFile[]>(initialFiles);
  const [currentAgent, setCurrentAgent] = useState<AgentRole | null>(null);
  const [streamingId, setStreamingId] = useState<string | null>(null);
  const [machineState, setMachineState] = useState<MachineState | null>(initialActiveRun?.state ?? null);
  const [gate, setGate] = useState<{ phase: GateId } | null>(
    initialActiveRun?.state === "awaiting_confirm" && initialActiveRun.gate
      ? { phase: initialActiveRun.gate }
      : null
  );
  const [notices, setNotices] = useState<Notice[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

  /** 确认门:驳回反馈输入 */
  const [rejectOpen, setRejectOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [deciding, setDeciding] = useState(false);

  function pushNotice(kind: Notice["kind"], text: string) {
    const id = Math.random().toString(36).slice(2);
    setNotices((prev) => [...prev.slice(-4), { id, kind, text }]);
  }

  useEffect(() => {
    const es = new EventSource(`/api/projects/${project.id}/events`);
    es.onmessage = (e) => {
      const event = JSON.parse(e.data) as ServerEvent;
      switch (event.kind) {
        case "status":
          setStatus(event.status);
          setCurrentAgent(event.currentAgent ?? null);
          break;
        case "message":
          setMessages((prev) => (prev.some((m) => m.id === event.message.id) ? prev : [...prev, event.message]));
          break;
        case "artifact_start":
          setArtifacts((prev) => (prev.some((a) => a.id === event.artifact.id) ? prev : [...prev, event.artifact]));
          setStreamingId(event.artifact.id);
          break;
        case "artifact_delta":
          setArtifacts((prev) =>
            prev.map((a) => (a.id === event.id ? { ...a, content: a.content + event.delta } : a))
          );
          break;
        case "artifact_done":
          setStreamingId((cur) => (cur === event.id ? null : cur));
          break;
        case "files":
          setFiles(event.files);
          break;
        case "done":
          setStatus("ready");
          setCurrentAgent(null);
          setGate(null);
          setMachineState("done");
          break;
        case "error":
          setStatus("error");
          setGate(null);
          setMachineState("error");
          setError(event.message);
          break;
        case "run_start":
          setMachineState(event.run.state);
          break;
        case "state":
          setMachineState(event.state);
          if (event.state !== "awaiting_confirm") setGate((cur) => cur); // 门由 gate/审批响应控制
          break;
        case "gate":
          setGate({ phase: event.phase });
          setRejectOpen(false);
          break;
        case "retry":
          pushNotice("retry", `⚠️ ${AGENTS[event.role].title} 第 ${event.attempt} 次自纠重试:${event.reason}`);
          break;
        case "rollback":
          pushNotice(
            "rollback",
            `🔁 检查点回退:「${event.fromState}」→「${event.toState}」,上游角色将重做。原因:${event.reason}`
          );
          setGate(null);
          break;
        case "resumed":
          pushNotice("resumed", `♻️ ${event.reason ?? "检测到中断任务,已从检查点恢复"}`);
          break;
      }
    };
    return () => es.close();
  }, [project.id]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages, artifacts, notices]);

  /** 消息与产物按时间合成一条协作时间线 */
  const timeline = useMemo(() => {
    const items = [
      ...messages.map((m) => ({ kind: "message" as const, ts: m.created_at, message: m })),
      ...artifacts.map((a) => ({ kind: "artifact" as const, ts: a.created_at, artifact: a })),
    ];
    return items.sort((a, b) => a.ts.localeCompare(b.ts));
  }, [messages, artifacts]);

  const waitingGate = status === "building" && gate !== null;

  async function decide(decision: "approve" | "reject") {
    if (!gate || deciding) return;
    setDeciding(true);
    setError("");
    try {
      const res = await fetch(`/api/projects/${project.id}/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision, feedback, gate: gate.phase }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "决策提交失败");
      setGate(null);
      setRejectOpen(false);
      setFeedback("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "决策提交失败");
    } finally {
      setDeciding(false);
    }
  }

  async function send() {
    const content = input.trim();
    if (!content || sending || status === "building") return;
    setSending(true);
    setError("");
    try {
      const res = await fetch(`/api/projects/${project.id}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "发送失败");
      setMessages((prev) => (prev.some((m) => m.id === data.message.id) ? prev : [...prev, data.message]));
      setStatus("building");
      setInput("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "发送失败");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex h-screen flex-col bg-ink-100/50">
      <header className="flex items-center gap-3 border-b border-ink-300/30 bg-white px-4 py-3">
        <Link href="/" className="flex items-center gap-2 text-sm font-semibold text-ink-500 hover:text-brand-600">
          ← <span className="hidden sm:inline">项目列表</span>
        </Link>
        <span className="text-ink-300">/</span>
        <h1 className="truncate text-sm font-semibold" title={project.prompt}>
          {project.name}
        </h1>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs ${
            status === "ready"
              ? "bg-emerald-50 text-emerald-600"
              : status === "building"
                ? "bg-amber-50 text-amber-600"
                : "bg-red-50 text-red-500"
          }`}
        >
          <i
            className={`h-1.5 w-1.5 rounded-full ${status === "ready" ? "bg-emerald-500" : status === "building" ? "bg-amber-500 pulse-dot" : "bg-red-400"}`}
          />
          {status === "ready"
            ? "已交付"
            : status === "building"
              ? waitingGate
                ? "等待确认"
                : "AI 团队工作中"
              : "构建失败"}
          {waitingGate && gate && <span className="ml-1 opacity-80">· {GATE_LABELS[gate.phase]}</span>}
        </span>
        <span className="ml-auto hidden rounded-full bg-ink-100 px-2.5 py-0.5 font-mono text-xs text-ink-500 sm:inline">
          /apps/{project.slug}
        </span>
        <ModelPicker compact />
      </header>

      <div className="grid flex-1 grid-cols-1 gap-4 overflow-hidden p-4 lg:grid-cols-2">
        {/* 左栏:协作时间线 + 确认门 + 指令输入 */}
        <section className="flex min-h-0 flex-col gap-3">
          <div ref={scrollRef} className="thin-scroll flex-1 space-y-3 overflow-y-auto pr-1">
            {timeline.map((item) => {
              if (item.kind === "artifact") {
                return (
                  <ArtifactCard
                    key={item.artifact.id}
                    artifact={item.artifact}
                    streaming={streamingId === item.artifact.id}
                  />
                );
              }
              const m = item.message;
              if (m.role === "user") {
                return (
                  <div key={m.id} className="fade-up flex justify-end">
                    <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-brand-600 px-4 py-2.5 text-sm text-white shadow-sm">
                      {m.content}
                    </div>
                  </div>
                );
              }
              if (m.role === "agent") {
                const agent = AGENTS[m.agent_role as AgentRole];
                return (
                  <div key={m.id} className="fade-up flex items-start gap-2.5 px-1 text-sm text-ink-700">
                    <span className="mt-0.5 text-base">{agent?.emoji ?? "🤖"}</span>
                    <p className="leading-relaxed">{m.content}</p>
                  </div>
                );
              }
              return (
                <div
                  key={m.id}
                  className="fade-up rounded-2xl border border-brand-100 bg-brand-50/60 px-4 py-3 text-sm leading-relaxed text-ink-700"
                >
                  {m.content.split("\n").map((line, i) => (
                    <p key={i} className={line.startsWith("- ") ? "pl-3 text-ink-500" : ""}>
                      {line.replace(/\*\*/g, "")}
                    </p>
                  ))}
                </div>
              );
            })}
            {notices.map((n) => (
              <div
                key={n.id}
                className={`fade-up rounded-xl border px-3 py-2 text-xs leading-relaxed ${
                  n.kind === "rollback"
                    ? "border-orange-200 bg-orange-50 text-orange-700"
                    : "border-amber-200 bg-amber-50 text-amber-700"
                }`}
              >
                {n.text}
              </div>
            ))}
            {error && <p className="px-1 text-sm text-red-500">⚠️ {error}</p>}
          </div>

          {/* 人工确认门卡片 */}
          {waitingGate && gate && (
            <div className="fade-up flex-none rounded-2xl border border-amber-300 bg-amber-50 p-4 shadow-sm">
              <div className="flex items-start gap-3">
                <span className="text-xl">🛎️</span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-amber-900">
                    等待确认:{GATE_LABELS[gate.phase]}
                  </p>
                  <p className="mt-0.5 text-xs leading-relaxed text-amber-700">
                    团队已完成该环节,确认通过后进入下一阶段;或填写反馈意见驳回重做。也可以直接在下方输入新指令(视为驳回)。
                  </p>
                </div>
              </div>
              {rejectOpen && (
                <textarea
                  value={feedback}
                  onChange={(e) => setFeedback(e.target.value)}
                  rows={2}
                  placeholder="反馈意见:例如「把主题色改成海洋蓝」「目标用户改为团队协作场景」"
                  className="mt-3 w-full resize-none rounded-xl border border-amber-300 bg-white px-3 py-2 text-sm outline-none focus:border-amber-500"
                />
              )}
              <div className="mt-3 flex items-center gap-2">
                <button
                  onClick={() => decide("approve")}
                  disabled={deciding}
                  className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-40"
                >
                  {deciding && !rejectOpen ? "提交中" : "✅ 通过,继续"}
                </button>
                {!rejectOpen ? (
                  <button
                    onClick={() => setRejectOpen(true)}
                    className="rounded-xl border border-amber-400 bg-white px-4 py-2 text-sm font-semibold text-amber-700 transition hover:bg-amber-100"
                  >
                    ↩️ 驳回重做
                  </button>
                ) : (
                  <>
                    <button
                      onClick={() => decide("reject")}
                      disabled={deciding || !feedback.trim()}
                      className="rounded-xl border border-amber-400 bg-white px-4 py-2 text-sm font-semibold text-amber-700 transition hover:bg-amber-100 disabled:opacity-40"
                    >
                      {deciding ? "提交中" : "提交驳回意见"}
                    </button>
                    <button
                      onClick={() => setRejectOpen(false)}
                      className="px-3 py-2 text-sm text-ink-500 hover:text-ink-700"
                    >
                      取消
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          <div className="flex flex-none items-end gap-2 rounded-2xl border border-ink-300/40 bg-white p-2 shadow-sm">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send();
              }}
              rows={2}
              placeholder={
                waitingGate
                  ? "等待确认中,也可直接输入新指令(视为驳回)…"
                  : status === "building"
                    ? "AI 团队正在工作,完成后可继续迭代…"
                    : "继续输入指令,迭代你的应用…(如:把主题改成蓝色)"
              }
              disabled={status === "building"}
              className="flex-1 resize-none rounded-xl px-3 py-2 text-sm outline-none placeholder:text-ink-300 disabled:bg-white"
            />
            <button
              onClick={send}
              disabled={sending || status === "building" || !input.trim()}
              className="rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-40"
            >
              {sending ? "发送中" : "发送"}
            </button>
          </div>
        </section>

        {/* 右栏:应用预览 / IDE 代码编辑 / 文档 */}
        <section className="min-h-0">
          <SandboxProvider>
            <PreviewPane
              files={files}
              artifacts={artifacts}
              status={status}
              currentAgent={currentAgent}
              slug={project.slug}
              projectId={project.id}
              onFilesChange={setFiles}
            />
          </SandboxProvider>
        </section>
      </div>
    </div>
  );
}