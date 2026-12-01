import type { AppSpec } from "../intent";
import type { ComponentFile } from "./scaffold";

/**
 * 笔记应用(React + TSX):双栏工作台、增删改、全文搜索、400ms 防抖自动保存、字数统计。
 */
export function notesTemplate(spec: AppSpec): ComponentFile[] {
  const { appName, tagline } = spec;

  const types = `export interface Note {
  id: string;
  title: string;
  body: string;
  updatedAt: number;
}
`;

  const app = `import { useEffect, useMemo, useRef, useState } from "react";
import Sidebar from "./components/Sidebar";
import Editor from "./components/Editor";
import type { Note } from "./types";
import { storageKey } from "./storage";

const STORAGE_KEY = storageKey("notes-v1");

function loadNotes(): Note[] {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]") as Note[];
  } catch {
    return [];
  }
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export default function App() {
  const [notes, setNotes] = useState<Note[]>(loadNotes);
  const [activeId, setActiveId] = useState<string | null>(() => loadNotes()[0]?.id ?? null);
  const [query, setQuery] = useState("");
  const [saveState, setSaveState] = useState<"saved" | "saving">("saved");
  const firstRender = useRef(true);

  // 防抖自动保存:编辑后 400ms 落盘并更新保存状态
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    setSaveState("saving");
    const timer = setTimeout(() => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(notes));
      setSaveState("saved");
    }, 400);
    return () => clearTimeout(timer);
  }, [notes]);

  const active = notes.find((n) => n.id === activeId) ?? null;

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return notes
      .filter((n) => !q || (n.title + n.body).toLowerCase().includes(q))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [notes, query]);

  const createNote = () => {
    const note: Note = { id: Date.now().toString(36), title: "", body: "", updatedAt: Date.now() };
    setNotes((prev) => [note, ...prev]);
    setActiveId(note.id);
  };

  const updateNote = (patch: Partial<Note>) => {
    if (!activeId) return;
    setNotes((prev) => prev.map((n) => (n.id === activeId ? { ...n, ...patch, updatedAt: Date.now() } : n)));
  };

  const removeNote = () => {
    if (!activeId) return;
    setNotes((prev) => {
      const next = prev.filter((n) => n.id !== activeId);
      setActiveId(next[0]?.id ?? null);
      return next;
    });
  };

  return (
    <div className="grid h-screen grid-cols-[300px_1fr] text-[#1a2233] max-md:grid-cols-1">
      <Sidebar
        appName=${JSON.stringify(appName)}
        tagline=${JSON.stringify(tagline)}
        notes={visible}
        activeId={activeId}
        query={query}
        onQueryChange={setQuery}
        onSelect={setActiveId}
        onCreate={createNote}
        formatTime={formatTime}
      />
      <Editor note={active} saveState={saveState} onChange={updateNote} onDelete={removeNote} />
    </div>
  );
}
`;

  const sidebar = `import NoteList from "./NoteList";
import type { Note } from "../types";

interface SidebarProps {
  appName: string;
  tagline: string;
  notes: Note[];
  activeId: string | null;
  query: string;
  onQueryChange: (q: string) => void;
  onSelect: (id: string) => void;
  onCreate: () => void;
  formatTime: (ts: number) => string;
}

export default function Sidebar(props: SidebarProps) {
  const { appName, tagline, query, onQueryChange, onCreate } = props;
  return (
    <aside className="flex flex-col border-r border-[#eceff4] bg-[#f7f8fc] max-md:hidden">
      <div className="px-5 pb-3.5 pt-6">
        <h1 className="flex items-center gap-2 text-xl font-bold">
          <span
            className="inline-block h-3 w-3 rounded"
            style={{ background: "linear-gradient(135deg, var(--accent), color-mix(in srgb, var(--accent) 55%, white))" }}
          />
          {appName}
        </h1>
        <p className="mt-1 text-xs text-[#8a94a6]">{tagline}</p>
      </div>
      <div className="flex gap-2 px-3.5 pb-3">
        <input
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder="搜索笔记…"
          className="flex-1 rounded-[10px] border border-[#eceff4] bg-white px-3 py-2 text-[13px] outline-none focus:border-[var(--accent)]"
        />
        <button
          onClick={onCreate}
          className="rounded-[10px] bg-[var(--accent)] px-3.5 text-[13px] font-semibold text-white transition hover:opacity-90"
        >
          + 新建
        </button>
      </div>
      <NoteList
        notes={props.notes}
        activeId={props.activeId}
        onSelect={props.onSelect}
        formatTime={props.formatTime}
      />
    </aside>
  );
}
`;

  const noteList = `import type { Note } from "../types";

interface NoteListProps {
  notes: Note[];
  activeId: string | null;
  onSelect: (id: string) => void;
  formatTime: (ts: number) => string;
}

export default function NoteList({ notes, activeId, onSelect, formatTime }: NoteListProps) {
  return (
    <div className="flex-1 overflow-y-auto px-2.5 pb-5">
      {notes.length === 0 && <p className="px-3 py-8 text-center text-xs text-[#8a94a6]">没有匹配的笔记</p>}
      {notes.map((note) => (
        <div
          key={note.id}
          onClick={() => onSelect(note.id)}
          className={
            "mb-1 cursor-pointer rounded-xl border px-3.5 py-3 transition " +
            (note.id === activeId
              ? "border-[var(--accent)] bg-white shadow-sm"
              : "border-transparent hover:bg-white")
          }
        >
          <h3 className="truncate text-sm font-semibold">{note.title || "无标题"}</h3>
          <p className="mt-1 truncate text-xs text-[#8a94a6]">{note.body.slice(0, 60) || "暂无内容"}</p>
          <time className="text-[11px] text-[#8a94a6]">{formatTime(note.updatedAt)}</time>
        </div>
      ))}
    </div>
  );
}
`;

  const editor = `import type { Note } from "../types";

interface EditorProps {
  note: Note | null;
  saveState: "saved" | "saving";
  onChange: (patch: Partial<Note>) => void;
  onDelete: () => void;
}

export default function Editor({ note, saveState, onChange, onDelete }: EditorProps) {
  if (!note) {
    return (
      <main className="flex flex-col items-center justify-center gap-3 bg-white text-[#8a94a6]">
        <span className="text-[44px]">📝</span>
        <p className="text-sm">选择一篇笔记,或点击「新建」开始</p>
      </main>
    );
  }

  const words = note.body.replace(/\\s/g, "").length;

  return (
    <main className="flex min-h-0 flex-col bg-white">
      <div className="flex items-center gap-3 border-b border-[#eceff4] px-7 py-4">
        <input
          value={note.title}
          onChange={(e) => onChange({ title: e.target.value })}
          placeholder="无标题"
          maxLength={80}
          className="flex-1 border-none text-lg font-semibold outline-none"
        />
        <span className="text-xs text-[#8a94a6]">{saveState === "saving" ? "保存中…" : "已保存"}</span>
        <button
          onClick={onDelete}
          className="rounded-[10px] border border-[#eceff4] px-3 py-1.5 text-xs text-[#8a94a6] transition hover:border-red-200 hover:bg-red-50 hover:text-red-500"
        >
          删除
        </button>
      </div>
      <textarea
        value={note.body}
        onChange={(e) => onChange({ body: e.target.value })}
        placeholder="开始书写,内容会自动保存…"
        className="flex-1 resize-none border-none px-7 py-5 text-[15px] leading-[1.9] outline-none"
      />
      <div className="flex justify-between border-t border-[#eceff4] px-7 py-2.5 text-xs text-[#8a94a6]">
        <span>{words} 字</span>
        <span>本地自动保存 · Atoms Demo 生成</span>
      </div>
    </main>
  );
}
`;

  return [
    { path: "src/types.ts", content: types },
    { path: "src/components/NoteList.tsx", content: noteList },
    { path: "src/components/Sidebar.tsx", content: sidebar },
    { path: "src/components/Editor.tsx", content: editor },
    { path: "src/App.tsx", content: app },
  ];
}