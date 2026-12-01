"use client";

import { useEffect, useRef } from "react";
import type { AppFile } from "@/lib/types";
import { useSandbox } from "./SandboxProvider";

/**
 * 沙箱运行日志面板:输出流逐行展示、自动滚底、运行/停止/重启控制。
 * 可折叠(IDE 底部)或常驻(preview tab)。
 */
export default function RunLog({ files }: { files: AppFile[] }) {
  const { status, logs, error, supported, start, stop, restart, clearLogs } = useSandbox();
  const scrollRef = useRef<HTMLDivElement>(null);

  const running = status === "starting" || status === "running";

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [logs]);

  return (
    <div className="flex h-full flex-col border-t border-ink-100 bg-slate-950">
      <div className="flex flex-none items-center gap-2 px-3 py-1.5">
        <span className="text-xs font-semibold text-slate-300">运行日志</span>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] ${
            running ? "bg-amber-500/15 text-amber-400" : status === "error" ? "bg-red-500/15 text-red-400" : "bg-slate-700/60 text-slate-400"
          }`}
        >
          <i className={`h-1.5 w-1.5 rounded-full ${running ? "bg-amber-400 pulse-dot" : status === "error" ? "bg-red-400" : "bg-slate-500"}`} />
          {running ? "运行中" : status === "error" ? "运行失败" : "未运行"}
        </span>
        <div className="ml-auto flex items-center gap-1">
          {running ? (
            <button onClick={() => void stop()} className="rounded-md px-2 py-0.5 text-xs text-slate-300 hover:bg-slate-800">
              ■ 停止
            </button>
          ) : supported === false ? (
            <span className="px-2 py-0.5 text-xs text-slate-500" title="浏览器环境不支持 WebContainers">
              环境不支持沙箱运行
            </span>
          ) : (
            <button
              onClick={() => void (status === "error" ? restart(files) : start(files))}
              className="rounded-md bg-emerald-600 px-2.5 py-0.5 text-xs font-medium text-white hover:bg-emerald-500"
            >
              ▶ 运行
            </button>
          )}
          <button onClick={clearLogs} className="rounded-md px-2 py-0.5 text-xs text-slate-300 hover:bg-slate-800" title="清空日志">
            清空
          </button>
        </div>
      </div>
      <div ref={scrollRef} className="thin-scroll flex-1 space-y-0.5 overflow-y-auto px-3 pb-2 font-mono text-[11px] leading-relaxed text-slate-400">
        {logs.length === 0 && !error && (
          <p className="pt-2 text-slate-600">
            {supported === false
              ? "当前环境不支持浏览器沙箱(需 HTTPS 或 localhost 且具备跨域隔离),请使用「静态预览」查看应用"
              : status === "starting"
                ? "沙箱启动中…"
                : "点击「运行」在浏览器沙箱内启动应用(自动识别 npm 项目或纯静态文件)"}
          </p>
        )}
        {logs.map((line, i) => (
          <p key={i} className={line.startsWith("✗") ? "text-red-400" : line.startsWith("✓") ? "text-emerald-400" : ""}>
            {line}
          </p>
        ))}
        {error && <p className="pt-1 text-red-400">⚠ {error}</p>}
      </div>
    </div>
  );
}