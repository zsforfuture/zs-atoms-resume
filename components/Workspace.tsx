"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type {
  AgentRole,
  AppFile,
  Artifact,
  GateId,
  LiveStep,
  MachineState,
  Message,
  Project,
  ProjectStatus,
  Run,
  ServerEvent,
} from "@/lib/types";
import { AGENTS } from "@/lib/types";
import ArtifactCard from "./ArtifactCard";
import BuildProgress from "./BuildProgress";
import PreviewPane from "./PreviewPane";
import ModelPicker from "./ModelPicker";
import { SandboxProvider } from "./ide/SandboxProvider";

const GATE_LABELS: Record<GateId, string> = {
  prd: "产品需求文档(PRD)",
  architecture: "技术方案",
  delivery: "应用交付",
};

/** 现场流 id 为 `${runId}:${state}:${attempt}`,晚连接(刷新)时按 state 反推角色 */
const STATE_ROLE: Partial<Record<MachineState, AgentRole>> = {
  planning: "supervisor",
  analyzing: "analyst",
  designing: "pm",
  architecting: "architect",
  coding: "engineer",
  fixing: "engineer",
  reviewing: "qa",
  delivering: "supervisor",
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

  /** 现场流:当前正在生成的步骤(step_* 事件驱动,成功后被真实 Artifact 替代) */
  const [liveStep, setLiveStep] = useState<LiveStep | null>(null);
  const liveRef = useRef<LiveStep | null>(null);
  const rafRef = useRef<number | null>(null);
  /** 思考过程挂到最终 artifact id 上(会话级,刷新即失) */
  const [thinkingByArtifact, setThinkingByArtifact] = useState<Record<string, string>>({});
  /** 上一执行态:awaiting_confirm 时用于阶段圆点定位 */
  const [lastExecState, setLastExecState] = useState<MachineState | null>(null);
  const [runStartedAt, setRunStartedAt] = useState<string | null>(initialActiveRun?.created_at ?? null);
  /** 团队动态抽屉(默认收起,新条目亮角标) */
  const [activityOpen, setActivityOpen] = useState(false);
  const [activityUnread, setActivityUnread] = useState(0);
  const activityCountRef = useRef(0);

  /** 确认门:驳回反馈输入 */
  const [rejectOpen, setRejectOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [deciding, setDeciding] = useState(false);

  function pushNotice(kind: Notice["kind"], text: string) {
    const id = Math.random().toString(36).slice(2);
    setNotices((prev) => [...prev.slice(-4), { id, kind, text }]);
  }

  /** token 级 delta 经 rAF 批量 flush,避免高频 setState 反复渲染整个工作区 */
  const flushLive = useCallback(() => {
    rafRef.current = null;
    const cur = liveRef.current;
    setLiveStep(cur ? { ...cur } : null);
  }, []);

  function scheduleLiveFlush() {
    if (rafRef.current == null) rafRef.current = requestAnimationFrame(flushLive);
  }

  /** rAF 遗留帧清理(卸载时取消,防止组件卸载后 setState) */
  useEffect(() => {
    return () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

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
          setRunStartedAt(event.run.created_at);
          liveRef.current = null;
          setLiveStep(null);
          break;
        case "state":
          setMachineState(event.state);
          if (event.state !== "awaiting_confirm" && event.state !== "idle") {
            setLastExecState(event.state);
          }
          break;
        case "gate":
          setGate({ phase: event.phase });
          setRejectOpen(false);
          break;
        case "step_start": {
          const step: LiveStep = {
            id: event.id,
            role: event.role,
            type: event.type,
            title: event.title,
            content: "",
            thinking: "",
          };
          liveRef.current = step;
          setLiveStep(step);
          break;
        }
        case "step_delta": {
          const cur = liveRef.current;
          if (cur && cur.id === event.id) {
            if (event.channel === "text") cur.content += event.delta;
            else cur.thinking += event.delta;
          } else {
            // 晚连接/刷新:错过 step_start,按流 id 反推角色建占位现场卡
            const role = STATE_ROLE[(event.id.split(":")[1] ?? "") as MachineState] ?? "supervisor";
            const step: LiveStep = {
              id: event.id,
              role,
              type: "plan",
              title: "生成中…",
              content: event.channel === "text" ? event.delta : "",
              thinking: event.channel === "thinking" ? event.delta : "",
            };
            liveRef.current = step;
            setLiveStep(step);
            break;
          }
          scheduleLiveFlush();
          break;
        }
        case "step_end": {
          if (event.ok && event.artifact) {
            const thinking = liveRef.current?.thinking ?? "";
            setArtifacts((prev) => (prev.some((a) => a.id === event.artifact!.id) ? prev : [...prev, event.artifact!]));
            if (thinking) setThinkingByArtifact((prev) => ({ ...prev, [event.artifact!.id]: thinking }));
          }
          // 成败皆收卡:失败现场卡淡出(自纠原因由 retry 事件进入动态抽屉)
          liveRef.current = null;
          if (rafRef.current != null) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = null;
          }
          setLiveStep(null);
          break;
        }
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
  }, [messages, artifacts, notices, liveStep]);

  /** 主时间线只保留「用户指令 + 产物」;角色动态与系统消息沉入团队动态抽屉(L2) */
  const timeline = useMemo(() => {
    const items = [
      ...messages
        .filter((m) => m.role === "user")
        .map((m) => ({ kind: "message" as const, ts: m.created_at, message: m })),
      ...artifacts.map((a) => ({ kind: "artifact" as const, ts: a.created_at, artifact: a })),
    ];
    return items.sort((a, b) => a.ts.localeCompare(b.ts));
  }, [messages, artifacts]);

  /** 团队动态 = 角色/系统消息 + retry/rollback/resumed 现场事件 */
  const activityItems = useMemo(() => {
    const msgs = messages
      .filter((m) => m.role !== "user")
      .map((m) => ({ kind: "msg" as const, ts: m.created_at, message: m }))
      .sort((a, b) => a.ts.localeCompare(b.ts));
    const others = notices.map((n) => ({ kind: "notice" as const, ts: "", notice: n }));
    return [...msgs, ...others];
  }, [messages, notices]);

  /** 抽屉收起期间新增条目 → 角标累加;打开即清零 */
  useEffect(() => {
    const prev = activityCountRef.current;
    if (!activityOpen && activityItems.length > prev) {
      setActivityUnread((u) => u + (activityItems.length - prev));
    }
    activityCountRef.current = activityItems.length;
  }, [activityItems.length, activityOpen]);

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
        {/* 左栏:构建进程条 + 协作时间线 + 确认门 + 指令输入 */}
        <section className="flex min-h-0 flex-col gap-3">
          {status === "building" && (
            <BuildProgress
              machineState={machineState}
              prevState={lastExecState}
              currentAgent={currentAgent}
              startedAt={runStartedAt}
              activityOpen={activityOpen}
              activityUnread={activityUnread}
              onToggleActivity={() =>
                setActivityOpen((v) => {
                  if (!v) setActivityUnread(0);
                  return !v;
                })
              }
            />
          )}
          <div ref={scrollRef} className="thin-scroll flex-1 space-y-3 overflow-y-auto pr-1">
            {/* 团队动态抽屉(L2):角色/系统消息 + 现场事件,默认收起 */}
            <div className="overflow-hidden rounded-2xl border border-ink-300/40 bg-white shadow-sm">
              <button
                onClick={() =>
                  setActivityOpen((v) => {
                    if (!v) setActivityUnread(0);
                    return !v;
                  })
                }
                className="flex w-full items-center gap-1.5 px-4 py-2 text-xs font-medium text-ink-500 transition hover:bg-ink-50"
              >
                <span className="text-[9px]">{activityOpen ? "▼" : "▶"}</span>
                团队动态
                <span className="text-ink-300">({activityItems.length})</span>
                {!activityOpen && activityUnread > 0 && <i className="ml-auto h-1.5 w-1.5 rounded-full bg-red-500" />}
              </button>
              {activityOpen && (
                <div className="thin-scroll max-h-48 overflow-y-auto border-t border-ink-100 px-3 py-2">
                  {activityItems.length === 0 && <p className="py-1 text-xs text-ink-300">暂无动态</p>}
                  {activityItems.map((item) =>
                    item.kind === "notice" ? (
                      <div key={item.notice.id} className="flex items-start gap-2 py-1 text-xs leading-relaxed text-ink-500">
                        <i className="mt-1.5 h-1.5 w-1.5 flex-none rounded-full bg-amber-400" />
                        <p className="min-w-0 flex-1 whitespace-pre-wrap break-words">{item.notice.text}</p>
                      </div>
                    ) : (
                      <div key={item.message.id} className="flex items-start gap-2 py-1 text-xs leading-relaxed text-ink-500">
                        <i
                          className="mt-1.5 h-1.5 w-1.5 flex-none rounded-full"
                          style={{
                            background: item.message.agent_role
                              ? AGENTS[item.message.agent_role as AgentRole]?.color ?? "#cbd5e1"
                              : "#cbd5e1",
                          }}
                        />
                        <span className="flex-none">
                          {item.message.agent_role ? AGENTS[item.message.agent_role as AgentRole]?.emoji ?? "📢" : "📢"}
                        </span>
                        <p className="min-w-0 flex-1 whitespace-pre-wrap break-words" title={item.message.content}>
                          {item.message.content}
                        </p>
                      </div>
                    )
                  )}
                </div>
              )}
            </div>

            {timeline.map((item) => {
              if (item.kind === "artifact") {
                return (
                  <ArtifactCard
                    key={item.artifact.id}
                    artifact={item.artifact}
                    streaming={streamingId === item.artifact.id}
                    thinking={thinkingByArtifact[item.artifact.id]}
                  />
                );
              }
              const m = item.message;
              return (
                <div key={m.id} className="fade-up flex justify-end">
                  <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-brand-600 px-4 py-2.5 text-sm text-white shadow-sm">
                    {m.content}
                  </div>
                </div>
              );
            })}
            {liveStep && (
              <ArtifactCard
                key={liveStep.id}
                artifact={{
                  id: liveStep.id,
                  project_id: project.id,
                  agent_role: liveStep.role,
                  type: liveStep.type,
                  title: liveStep.title,
                  content: liveStep.content,
                  seq: 0,
                  created_at: "",
                  version: 1,
                  superseded: 0,
                  run_id: null,
                }}
                streaming
                thinking={liveStep.thinking}
                thinkingStreaming
              />
            )}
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