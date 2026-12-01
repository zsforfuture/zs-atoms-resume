"use client";

import { useMemo, useState } from "react";
import type { AppFile } from "@/lib/types";
import { buildTree, type TreeNode } from "@/lib/sandbox/fs";

/**
 * 零依赖目录树:目录优先字母排序、折叠/展开、选中高亮。
 * 新建/删除为非受控交互(prompt/confirm),确定后回调父级执行 API 并刷新文件列表。
 * readOnly 用于浏览历史版本:隐藏新建/删除入口。
 */
export default function FileTree({
  files,
  selectedPath,
  onSelect,
  onCreate,
  onDelete,
  readOnly = false,
}: {
  files: AppFile[];
  selectedPath: string | null;
  onSelect: (path: string) => void;
  onCreate?: (path: string) => Promise<void>;
  onDelete?: (path: string) => Promise<void>;
  readOnly?: boolean;
}) {
  const tree = useMemo(() => buildTree(files), [files]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const toggle = (path: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const renderNodes = (nodes: TreeNode[], depth: number) => (
    <ul className={depth === 0 ? "" : "ml-3 border-l border-slate-700/40 pl-1.5"}>
      {nodes.map((node) => (
        <li key={node.path}>
          {node.kind === "dir" ? (
            <>
              <div
                onClick={() => toggle(node.path)}
                className="group flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 pr-1 text-xs text-slate-300 hover:bg-slate-800"
              >
                <span className="w-3 text-center text-[10px] text-slate-500">{collapsed.has(node.path) ? "▸" : "▾"}</span>
                <span>{collapsed.has(node.path) ? "📁" : "📂"}</span>
                <span className="truncate font-medium">{node.name}</span>
                {!readOnly && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      const name = window.prompt(`在 ${node.path}/ 下新建文件`, "style.css");
                      if (name?.trim()) void onCreate?.(`${node.path}/${name.trim().replace(/^\/+/, "")}`);
                    }}
                    className="ml-auto hidden rounded px-1 text-slate-500 hover:bg-slate-700 hover:text-white group-hover:inline"
                    title="新建文件"
                  >
                    ＋
                  </button>
                )}
              </div>
              {!collapsed.has(node.path) && renderNodes(node.children ?? [], depth + 1)}
            </>
          ) : (
            <div
              onClick={() => onSelect(node.path)}
              className={`group flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 pr-1 text-xs ${
                selectedPath === node.path ? "bg-brand-600/25 text-brand-200" : "text-slate-300 hover:bg-slate-800"
              }`}
            >
              <span className="w-3 flex-none" />
              <span className="flex-none">{fileIcon(node.name)}</span>
              <span className="truncate">{node.name}</span>
              {!readOnly && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    if (window.confirm(`删除文件 ${node.path}?此操作不可撤销`)) void onDelete?.(node.path);
                  }}
                  className="ml-auto hidden rounded px-1 text-slate-500 hover:bg-red-500/30 hover:text-red-300 group-hover:inline"
                  title="删除文件"
                >
                  ✕
                </button>
              )}
            </div>
          )}
        </li>
      ))}
    </ul>
  );

  return (
    <div className="thin-scroll h-full overflow-y-auto px-2 py-2">
      <div className="mb-1 flex items-center justify-between px-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">文件</span>
        {!readOnly && (
          <button
            onClick={() => {
              const name = window.prompt("新建文件路径(相对项目根)", "src/main.js");
              if (name?.trim()) void onCreate?.(name.trim().replace(/^\/+/, ""));
            }}
            className="rounded px-1 text-xs text-slate-500 hover:bg-slate-800 hover:text-white"
            title="新建文件"
          >
            ＋
          </button>
        )}
      </div>
      {tree.length === 0 ? (
        <p className="px-2 text-xs text-slate-600">应用生成后将在此显示目录</p>
      ) : (
        renderNodes(tree, 0)
      )}
    </div>
  );
}

function fileIcon(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "tsx" || ext === "jsx") return "⚛️";
  if (ext === "ts" || ext === "js" || ext === "mjs") return "⚡";
  if (ext === "html" || ext === "htm") return "🌐";
  if (ext === "css") return "🎨";
  if (ext === "json") return "⚙️";
  if (ext === "md") return "📘";
  if (ext === "svg" || ext === "png" || ext === "jpg" || ext === "jpeg") return "🖼";
  return "📄";
}