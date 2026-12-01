import type { AppSpec } from "../intent";
import type { ComponentFile } from "./scaffold";

/**
 * Todo 应用(React + TSX):增删改查、状态筛选、进度统计、localStorage 持久化。
 * 组件源码遵循 scaffold 约定:仅依赖 react,主题色用 var(--accent) + Tailwind 静态类名。
 */
export function todoTemplate(spec: AppSpec): ComponentFile[] {
  const { appName, tagline } = spec;

  const types = `export interface Task {
  id: string;
  text: string;
  done: boolean;
  createdAt: number;
}

export type Filter = "all" | "active" | "done";
`;

  const app = `import { useEffect, useMemo, useState } from "react";
import Header from "./components/Header";
import TaskComposer from "./components/TaskComposer";
import Stats from "./components/Stats";
import FilterBar from "./components/FilterBar";
import TaskList from "./components/TaskList";
import type { Filter, Task } from "./types";
import { storageKey } from "./storage";

const STORAGE_KEY = storageKey("todo-v1");

function loadTasks(): Task[] {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]") as Task[];
  } catch {
    return [];
  }
}

export default function App() {
  const [tasks, setTasks] = useState<Task[]>(loadTasks);
  const [filter, setFilter] = useState<Filter>("all");

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks));
  }, [tasks]);

  const addTask = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setTasks((prev) => [
      { id: Date.now().toString(36), text: trimmed, done: false, createdAt: Date.now() },
      ...prev,
    ]);
  };

  const toggleTask = (id: string) =>
    setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, done: !t.done } : t)));

  const removeTask = (id: string) => setTasks((prev) => prev.filter((t) => t.id !== id));

  const clearDone = () => setTasks((prev) => prev.filter((t) => !t.done));

  const visible = useMemo(
    () => tasks.filter((t) => (filter === "all" ? true : filter === "done" ? t.done : !t.done)),
    [tasks, filter]
  );

  const doneCount = tasks.filter((t) => t.done).length;

  return (
    <div className="min-h-screen bg-[#f6f7fb] text-[#1a2233]">
      <div
        className="pointer-events-none fixed inset-0"
        style={{
          background:
            "radial-gradient(600px 300px at 15% -5%, color-mix(in srgb, var(--accent) 13%, transparent), transparent), radial-gradient(500px 260px at 90% 0%, color-mix(in srgb, var(--accent) 9%, transparent), transparent)",
        }}
      />
      <div className="relative mx-auto max-w-[640px] px-5 pb-20 pt-14">
        <Header appName=${JSON.stringify(appName)} tagline=${JSON.stringify(tagline)} />
        <TaskComposer onAdd={addTask} />
        <Stats total={tasks.length} done={doneCount} />
        <FilterBar filter={filter} onChange={setFilter} onClearDone={clearDone} hasDone={doneCount > 0} />
        <TaskList tasks={visible} total={tasks.length} onToggle={toggleTask} onRemove={removeTask} />
        <footer className="mt-9 text-center text-xs text-[#8a94a6]">
          本地自动保存 · 由 Atoms Demo 多智能体团队生成
        </footer>
      </div>
    </div>
  );
}
`;

  const header = `interface HeaderProps {
  appName: string;
  tagline: string;
}

export default function Header({ appName, tagline }: HeaderProps) {
  return (
    <header className="mb-8 text-center">
      <div
        className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl text-[26px] text-white"
        style={{ background: "linear-gradient(135deg, var(--accent), color-mix(in srgb, var(--accent) 60%, white))" }}
      >
        ✓
      </div>
      <h1 className="text-3xl font-bold tracking-tight">{appName}</h1>
      <p className="mt-2 text-sm text-[#8a94a6]">{tagline}</p>
    </header>
  );
}
`;

  const composer = `import { useState } from "react";

interface TaskComposerProps {
  onAdd: (text: string) => void;
}

export default function TaskComposer({ onAdd }: TaskComposerProps) {
  const [text, setText] = useState("");

  const submit = () => {
    onAdd(text);
    setText("");
  };

  return (
    <div className="mb-6 flex gap-2.5">
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && submit()}
        placeholder="要做点什么?回车快速添加"
        className="flex-1 rounded-[14px] border border-[#e5e9f0] bg-white px-4 py-4 text-[15px] outline-none transition focus:border-[var(--accent)]"
      />
      <button
        onClick={submit}
        disabled={!text.trim()}
        className="rounded-[14px] bg-[var(--accent)] px-6 text-[15px] font-semibold text-white transition hover:opacity-90 disabled:opacity-40"
      >
        添加
      </button>
    </div>
  );
}
`;

  const stats = `interface StatsProps {
  total: number;
  done: number;
}

export default function Stats({ total, done }: StatsProps) {
  const percent = total === 0 ? 0 : Math.round((done / total) * 100);
  return (
    <div className="mb-5 flex items-center gap-3 text-[13px] text-[#8a94a6]">
      <span className="whitespace-nowrap">
        {done}/{total} 已完成
      </span>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#e8ecf3]">
        <div
          className="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
          style={{ width: percent + "%" }}
        />
      </div>
      <span className="w-9 text-right font-medium text-[var(--accent)]">{percent}%</span>
    </div>
  );
}
`;

  const filterBar = `import type { Filter } from "../types";

interface FilterBarProps {
  filter: Filter;
  onChange: (filter: Filter) => void;
  onClearDone: () => void;
  hasDone: boolean;
}

const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "active", label: "进行中" },
  { key: "done", label: "已完成" },
];

export default function FilterBar({ filter, onChange, onClearDone, hasDone }: FilterBarProps) {
  return (
    <div className="mb-4 flex gap-2">
      {FILTERS.map((f) => (
        <button
          key={f.key}
          onClick={() => onChange(f.key)}
          className={
            "rounded-full border px-3.5 py-1.5 text-[13px] transition " +
            (filter === f.key
              ? "border-[var(--accent)] bg-[var(--accent)] text-white"
              : "border-[#e5e9f0] bg-white text-[#8a94a6] hover:border-[var(--accent)]")
          }
        >
          {f.label}
        </button>
      ))}
      {hasDone && (
        <button onClick={onClearDone} className="ml-auto text-[13px] text-[#8a94a6] hover:text-red-500">
          清除已完成
        </button>
      )}
    </div>
  );
}
`;

  const taskList = `import type { Task } from "../types";

interface TaskListProps {
  tasks: Task[];
  total: number;
  onToggle: (id: string) => void;
  onRemove: (id: string) => void;
}

export default function TaskList({ tasks, total, onToggle, onRemove }: TaskListProps) {
  if (tasks.length === 0) {
    return (
      <div className="py-12 text-center text-sm text-[#8a94a6]">
        <div className="mb-2 text-4xl">{total === 0 ? "🌱" : "🔍"}</div>
        {total === 0 ? "还没有任务,添加第一条,开启高效的一天" : "当前筛选下没有任务"}
      </div>
    );
  }

  return (
    <ul className="flex flex-col gap-2.5">
      {tasks.map((task) => (
        <li
          key={task.id}
          className="flex items-center gap-3 rounded-[14px] border border-[#edf0f5] bg-white px-4 py-3.5 shadow-sm"
        >
          <button
            onClick={() => onToggle(task.id)}
            aria-label={task.done ? "标记为未完成" : "标记为完成"}
            className={
              "flex h-[22px] w-[22px] flex-none items-center justify-center rounded-full border-2 text-[13px] transition " +
              (task.done ? "border-[var(--accent)] bg-[var(--accent)] text-white" : "border-[#d5dce6] text-transparent hover:border-[var(--accent)]")
            }
          >
            ✓
          </button>
          <span
            className={
              "flex-1 break-all text-[15px] " + (task.done ? "text-[#8a94a6] line-through" : "text-[#1a2233]")
            }
          >
            {task.text}
          </span>
          <button
            onClick={() => onRemove(task.id)}
            aria-label="删除任务"
            className="rounded px-1 text-[17px] text-[#c3ccd9] transition hover:bg-red-50 hover:text-red-500"
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  );
}
`;

  return [
    { path: "src/types.ts", content: types },
    { path: "src/components/Header.tsx", content: header },
    { path: "src/components/TaskComposer.tsx", content: composer },
    { path: "src/components/Stats.tsx", content: stats },
    { path: "src/components/FilterBar.tsx", content: filterBar },
    { path: "src/components/TaskList.tsx", content: taskList },
    { path: "src/App.tsx", content: app },
  ];
}