"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { AppFile } from "@/lib/types";
import type { SandboxRuntime } from "@/lib/sandbox/webcontainer";

/**
 * 沙箱生命周期状态机:idle → starting → running | error。
 * 懒启动:仅当用户点击「运行」时才 boot,路由离开时自动释放实例。
 */
export type SandboxStatus = "idle" | "starting" | "running" | "error";

const MAX_LOGS = 500;

interface SandboxContextValue {
  status: SandboxStatus;
  logs: string[];
  url: string | null;
  error: string | null;
  /** null=尚未检测;false=环境不支持(非安全上下文/缺少跨域隔离),UI 应引导回退静态预览 */
  supported: boolean | null;
  start: (files: AppFile[]) => Promise<void>;
  stop: () => Promise<void>;
  restart: (files: AppFile[]) => Promise<void>;
  writeFile: (path: string, contents: string) => Promise<void>;
  clearLogs: () => void;
}

const SandboxContext = createContext<SandboxContextValue | null>(null);

export function SandboxProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<SandboxStatus>("idle");
  const [logs, setLogs] = useState<string[]>([]);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [supported, setSupported] = useState<boolean | null>(null);
  const runtimeRef = useRef<SandboxRuntime | null>(null);

  useEffect(() => {
    // 环境探测延迟到客户端执行(SSR 无 window)
    const probe = async () => {
      try {
        const { WebContainersRuntime } = await import("@/lib/sandbox/webcontainer");
        const rt = new WebContainersRuntime();
        runtimeRef.current = rt;
        setSupported(rt.isSupported());
      } catch {
        setSupported(false);
      }
    };
    void probe();
    // 路由离开 / Provider 卸载时释放沙箱(StrictMode 模拟卸载时 runtime 尚未启用,为无害 no-op)
    return () => {
      void runtimeRef.current?.stop();
    };
  }, []);

  const appendLog = useCallback((line: string) => {
    setLogs((prev) => {
      const next = [...prev, line];
      return next.length > MAX_LOGS ? next.slice(-MAX_LOGS) : next;
    });
  }, []);

  const start = useCallback(
    async (files: AppFile[]) => {
      const rt = runtimeRef.current;
      if (!rt) {
        setError("沙箱组件加载失败,请刷新页面重试");
        setStatus("error");
        return;
      }
      if (!rt.isSupported()) {
        setError("当前环境不支持浏览器沙箱(需 HTTPS 或 localhost 且具备跨域隔离),请使用静态预览");
        setStatus("error");
        return;
      }
      setStatus("starting");
      setError(null);
      setUrl(null);
      setLogs([]);
      try {
        await rt.start(files, {
          onLog: appendLog,
          onUrl: (u) => {
            setUrl(u);
            setStatus("running");
            appendLog(`✓ 应用已就绪:${u}`);
          },
        });
        setStatus("running");
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        setError(detail);
        setStatus("error");
        appendLog(`✗ 沙箱运行失败:${detail}`);
      }
    },
    [appendLog]
  );

  const stop = useCallback(async () => {
    await runtimeRef.current?.stop();
    setStatus("idle");
    setUrl(null);
  }, []);

  const restart = useCallback(
    async (files: AppFile[]) => {
      await runtimeRef.current?.stop();
      await start(files);
    },
    [start]
  );

  const writeFile = useCallback(async (path: string, contents: string) => {
    await runtimeRef.current?.writeFile(path, contents).catch(() => {});
  }, []);

  const clearLogs = useCallback(() => setLogs([]), []);

  return (
    <SandboxContext.Provider
      value={{ status, logs, url, error, supported, start, stop, restart, writeFile, clearLogs }}
    >
      {children}
    </SandboxContext.Provider>
  );
}

export function useSandbox(): SandboxContextValue {
  const ctx = useContext(SandboxContext);
  if (!ctx) throw new Error("useSandbox 必须在 SandboxProvider 内使用");
  return ctx;
}