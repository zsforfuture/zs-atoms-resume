"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { AgentRole, AppFile, Artifact, Message, Project, ProjectStatus, ServerEvent } from "@/lib/types";
import { AGENTS } from "@/lib/types";
import ArtifactCard from "./ArtifactCard";
import PreviewPane from "./PreviewPane";
import ModelPicker from "./ModelPicker";

export default function Workspace({
  initialProject,
  initialMessages,
  initialArtifacts,
  initialFiles,
}: {
  initialProject: Project;
  initialMessages: Message[];
  initialArtifacts: Artifact[];
  initialFiles: AppFile[];
}) {
  const [project, setProject] = useState(initialProject);
  const [status, setStatus] = useState<ProjectStatus>(initialProject.status);
  const [messages, setMessages] = useState<Message[]>(initialMessages);
  const [artifacts, setArtifacts] = useState<Artifact[]>(initialArtifacts);
  const [files, setFiles] = useState<AppFile[]>(initialFiles);
  const [currentAgent, setCurrentAgent] = useState<AgentRole | null>(null);
  const [streamingId, setStreamingId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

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
          break;
        case "error":
          setStatus("error");
          setError(event.message);
          break;
      }
    };
    return () => es.close();
  }, [project.id]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages, artifacts]);

  /** 消息与产物按时间合成一条协作时间线 */
  const timeline = useMemo(() => {
    const items = [
      ...messages.map((m) => ({ kind: "message" as const, ts: m.created_at, message: m })),
      ...artifacts.map((a) => ({ kind: "artifact" as const, ts: a.created_at, artifact: a })),
    ];
    return items.sort((a, b) => a.ts.localeCompare(b.ts));
  }, [messages, artifacts]);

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
          <i className={`h-1.5 w-1.5 rounded-full ${status === "ready" ? "bg-emerald-500" : status === "building" ? "bg-amber-500 pulse-dot" : "bg-red-400"}`} />
          {status === "ready" ? "已交付" : status === "building" ? "AI 团队工作中" : "构建失败"}
        </span>
        <span className="ml-auto hidden rounded-full bg-ink-100 px-2.5 py-0.5 font-mono text-xs text-ink-500 sm:inline">
          /apps/{project.slug}
        </span>
        <ModelPicker compact />
      </header>

      <div className="grid flex-1 grid-cols-1 gap-4 overflow-hidden p-4 lg:grid-cols-2">
        {/* 左栏:协作时间线 + 指令输入 */}
        <section className="flex min-h-0 flex-col gap-3">
          <div ref={scrollRef} className="thin-scroll flex-1 space-y-3 overflow-y-auto pr-1">
            {timeline.map((item) => {
              if (item.kind === "artifact") {
                return <ArtifactCard key={item.artifact.id} artifact={item.artifact} streaming={streamingId === item.artifact.id} />;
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
                <div key={m.id} className="fade-up rounded-2xl border border-brand-100 bg-brand-50/60 px-4 py-3 text-sm leading-relaxed text-ink-700">
                  {m.content.split("\n").map((line, i) => (
                    <p key={i} className={line.startsWith("- ") ? "pl-3 text-ink-500" : ""}>
                      {line.replace(/\*\*/g, "")}
                    </p>
                  ))}
                </div>
              );
            })}
            {error && <p className="px-1 text-sm text-red-500">⚠️ {error}</p>}
          </div>

          <div className="flex flex-none items-end gap-2 rounded-2xl border border-ink-300/40 bg-white p-2 shadow-sm">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send();
              }}
              rows={2}
              placeholder={status === "building" ? "AI 团队正在工作,完成后可继续迭代…" : "继续输入指令,迭代你的应用…(如:把主题改成蓝色)"}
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

        {/* 右栏:应用预览 / 代码 / 文档 */}
        <section className="min-h-0">
          <PreviewPane files={files} artifacts={artifacts} status={status} currentAgent={currentAgent} slug={project.slug} />
        </section>
      </div>
    </div>
  );
}
