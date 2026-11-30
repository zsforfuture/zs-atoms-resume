"use client";

import { useEffect, useRef, useState } from "react";
import type { AgentRole, Artifact } from "@/lib/types";
import { AGENTS } from "@/lib/types";

export default function ArtifactCard({
  artifact,
  streaming,
  thinking,
  thinkingStreaming,
}: {
  artifact: Artifact;
  streaming: boolean;
  /** 思考过程(会话级,默认折叠灰显;未提供则不渲染该区块) */
  thinking?: string;
  thinkingStreaming?: boolean;
}) {
  const agent = AGENTS[artifact.agent_role as AgentRole];
  const [open, setOpen] = useState(artifact.type !== "code");
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const bodyRef = useRef<HTMLPreElement>(null);
  const thinkingRef = useRef<HTMLDivElement>(null);
  const isCode = artifact.type === "code";

  useEffect(() => {
    if (streaming) setOpen(true);
  }, [streaming]);

  useEffect(() => {
    if (isCode && bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [artifact.content, isCode]);

  useEffect(() => {
    if (thinkingOpen && thinkingStreaming && thinkingRef.current) {
      thinkingRef.current.scrollTop = thinkingRef.current.scrollHeight;
    }
  }, [thinking, thinkingOpen, thinkingStreaming]);

  const showThinking = thinking !== undefined && (thinking.length > 0 || thinkingStreaming);

  return (
    <div
      className="fade-up overflow-hidden rounded-2xl border border-ink-300/40 bg-white shadow-sm"
      style={{ borderLeft: `3px solid ${agent?.color ?? "#94a3b8"}` }}
    >
      <div className="flex items-center gap-3 px-4 py-3">
        <span
          className="flex h-9 w-9 flex-none items-center justify-center rounded-xl text-lg"
          style={{ background: `${agent?.color}18` }}
        >
          {agent?.emoji}
        </span>
        <div className="min-w-0">
          <div className="text-sm font-semibold">
            {agent?.name} <span className="font-normal text-ink-500">· {agent?.title}</span>
            {artifact.version > 1 && (
              <span className="ml-1.5 rounded bg-ink-100 px-1.5 py-0.5 text-[10px] font-medium text-ink-500">v{artifact.version}</span>
            )}
          </div>
          <div className="truncate text-xs text-ink-500">{artifact.title}</div>
        </div>
        <span className="ml-auto flex-none text-xs">
          {artifact.superseded ? (
            <span className="text-ink-400">↩️ 已回退</span>
          ) : streaming ? (
            <span className="inline-flex items-center gap-1.5 text-brand-600">
              <i className="pulse-dot h-1.5 w-1.5 rounded-full bg-brand-500" />
              生成中
            </span>
          ) : (
            <span className="text-emerald-600">✓ 已完成</span>
          )}
        </span>
        <button
          onClick={() => setOpen(!open)}
          className="flex-none rounded-lg border border-ink-300/50 px-2.5 py-1 text-xs text-ink-500 hover:border-brand-500 hover:text-brand-600"
        >
          {open ? "收起" : "展开"}
        </button>
      </div>
      {showThinking && (
        <div className="border-t border-ink-100 bg-ink-50/50">
          <button
            onClick={() => setThinkingOpen((v) => !v)}
            className="flex w-full items-center gap-1.5 px-4 py-1.5 text-[11px] text-slate-400 transition hover:text-slate-600"
          >
            <span className="text-[9px]">{thinkingOpen ? "▼" : "▶"}</span>
            <span>💭 思考过程</span>
            {thinkingStreaming ? (
              <span className="inline-flex items-center gap-1 text-slate-300">
                <i className="pulse-dot h-1 w-1 rounded-full bg-slate-400" />
                思考中…
              </span>
            ) : (
              <span className="text-slate-300">({thinking!.length} 字)</span>
            )}
          </button>
          {thinkingOpen && (
            <div
              ref={thinkingRef}
              className="thin-scroll max-h-40 overflow-y-auto whitespace-pre-wrap break-words px-4 pb-2.5 font-mono text-[11px] leading-relaxed text-slate-400"
            >
              {thinking}
            </div>
          )}
        </div>
      )}
      {open && (
        <pre
          ref={bodyRef}
          className={`thin-scroll max-h-72 overflow-auto whitespace-pre-wrap break-words border-t border-ink-100 px-4 py-3 font-mono text-xs leading-relaxed ${
            isCode ? "bg-slate-950 text-slate-200" : "bg-slate-50/60 text-ink-700"
          } ${streaming ? "typing-cursor" : ""}`}
        >
          {artifact.content}
        </pre>
      )}
    </div>
  );
}
