"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import type { EditorProps, OnMount } from "@monaco-editor/react";
import { loader } from "@monaco-editor/react";
import { monacoLanguage } from "@/lib/sandbox/fs";

/** Monaco 延迟加载:仅客户端渲染,避免首屏拉取编辑器资源 */
const Monaco = dynamic(() => import("@monaco-editor/react").then((m) => m.default), { ssr: false });

type SaveState = "clean" | "dirty" | "saving" | "saved" | "error";

const SAVE_DEBOUNCE_MS = 600;

/**
 * 代码编辑器:Monaco 高亮渲染 + 防抖自动保存 + ⌘/Ctrl+S 立即保存。
 * CDN loader 失败(离线)时回退为 textarea,编辑与保存能力保留。
 * readOnly 用于浏览历史版本:禁用输入与防抖保存,顶部显示「只读」徽标。
 */
export default function CodeEditor({
  path,
  content,
  onSave,
  readOnly = false,
}: {
  path: string;
  content: string;
  onSave: (path: string, content: string) => Promise<void>;
  readOnly?: boolean;
}) {
  const [draft, setDraft] = useState(content);
  const [saveState, setSaveState] = useState<SaveState>("clean");
  const [monacoFailed, setMonacoFailed] = useState(false);
  const draftRef = useRef(content);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 预加载 Monaco(CDN 拉取核心资源),失败标记回退
  useEffect(() => {
    loader
      .init()
      .then(() => setMonacoFailed(false))
      .catch(() => setMonacoFailed(true));
  }, []);

  // 切换文件:重置草稿与状态,取消未触发的旧保存
  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    draftRef.current = content;
    setDraft(content);
    setSaveState("clean");
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps

  // 卸载时冲刷未保存内容(防抖窗口内的最后一次输入);只读模式无编辑,直接跳过
  useEffect(() => {
    return () => {
      if (readOnly) return;
      if (timerRef.current) clearTimeout(timerRef.current);
      if (draftRef.current !== content) void onSave(path, draftRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, readOnly]);

  const doSave = async (value: string) => {
    setSaveState("saving");
    try {
      await onSave(path, value);
      setSaveState("saved");
    } catch {
      setSaveState("error");
    }
  };

  const handleChange = (value?: string) => {
    const v = value ?? "";
    draftRef.current = v;
    setDraft(v);
    if (v === content) {
      setSaveState("clean");
      return;
    }
    setSaveState("dirty");
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      void doSave(draftRef.current);
    }, SAVE_DEBOUNCE_MS);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key.toLowerCase() === "s" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (timerRef.current) clearTimeout(timerRef.current);
      if (draftRef.current !== content) void doSave(draftRef.current);
    }
  };

  const onMount: OnMount = (_editor, monaco) => {
    // Ctrl/Cmd+S 编辑器内快捷键(事件捕获层外的双保险)
    monaco.editor.getEditors()[0]?.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      if (draftRef.current !== content) void doSave(draftRef.current);
    });
  };

  // 兼容旧版本 @monaco-editor/react 的 onMount 签名
  const editorProps: EditorProps = {
    path,
    value: draft,
    language: monacoLanguage(path),
    theme: "vs-dark",
    onChange: readOnly ? undefined : handleChange,
    onMount: onMount as EditorProps["onMount"],
    options: {
      readOnly,
      fontSize: 12,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      wordWrap: "on",
      automaticLayout: true,
      tabSize: 2,
      padding: { top: 8 },
    },
  };

  return (
    <div className="flex h-full flex-col bg-slate-950">
      <div className="flex flex-none items-center gap-2 border-b border-slate-800 px-3 py-1.5">
        <span className="truncate font-mono text-xs text-slate-400" title={path}>
          {path}
        </span>
        <span className="ml-auto flex-none">
          {readOnly ? (
            <span className="rounded-full bg-slate-700/50 px-2 py-0.5 text-[10px] text-slate-400">只读 · 历史版本</span>
          ) : (
            <SaveBadge state={saveState} fallback={monacoFailed} />
          )}
        </span>
      </div>
      <div className="min-h-0 flex-1" onKeyDownCapture={handleKeyDown}>
        {monacoFailed ? (
          <textarea
            value={draft}
            onChange={(e) => handleChange(e.target.value)}
            readOnly={readOnly}
            className="h-full w-full resize-none bg-slate-950 p-3 font-mono text-xs leading-relaxed text-slate-200 outline-none"
            spellCheck={false}
          />
        ) : (
          <Monaco {...editorProps} />
        )}
      </div>
    </div>
  );
}

function SaveBadge({ state, fallback }: { state: SaveState; fallback: boolean }) {
  const map: Record<SaveState, { text: string; cls: string }> = {
    clean: { text: "", cls: "" },
    dirty: { text: "● 未保存", cls: "bg-amber-500/15 text-amber-400" },
    saving: { text: "保存中…", cls: "bg-slate-700/50 text-slate-400" },
    saved: { text: "✓ 已保存", cls: "bg-emerald-500/15 text-emerald-400" },
    error: { text: "⚠ 保存失败", cls: "bg-red-500/15 text-red-400" },
  };
  const badge = map[state];
  return (
    <span className="flex items-center gap-1.5">
      {fallback && <span className="text-[10px] text-slate-600">编辑器降级模式</span>}
      {badge.text && <span className={`rounded-full px-2 py-0.5 text-[10px] ${badge.cls}`}>{badge.text}</span>}
    </span>
  );
}