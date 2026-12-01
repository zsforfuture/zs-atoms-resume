import type { AppSpec } from "../intent";
import type { ComponentFile } from "./scaffold";

/**
 * 通用应用模板(LLM 不可用时的确定性回退):需求画布 ——
 * 展示原始需求陈述 + 围绕需求的可交互演示清单(localStorage 持久化)。
 * 仅作降级兜底;LLM 可用时工程师会按真实需求重写全部组件。
 */
export function appTemplate(spec: AppSpec): ComponentFile[] {
  const { appName, tagline } = spec;

  const types = `export interface DemoItem {
  id: string;
  text: string;
  done: boolean;
  createdAt: number;
}
`;

  const app = `import { useEffect, useState } from "react";
import Header from "./components/Header";
import RequirementCard from "./components/RequirementCard";
import DemoChecklist from "./components/DemoChecklist";
import type { DemoItem } from "./types";
import { storageKey } from "./storage";

const STORAGE_KEY = storageKey("canvas-v1");

function loadItems(): DemoItem[] {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]") as DemoItem[];
  } catch {
    return [];
  }
}

export default function App() {
  const [items, setItems] = useState<DemoItem[]>(loadItems);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  }, [items]);

  const addItem = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setItems((prev) => [
      { id: Date.now().toString(36), text: trimmed, done: false, createdAt: Date.now() },
      ...prev,
    ]);
  };

  const toggleItem = (id: string) =>
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, done: !item.done } : item)));

  const removeItem = (id: string) => setItems((prev) => prev.filter((item) => item.id !== id));

  const doneCount = items.filter((item) => item.done).length;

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
        <RequirementCard requirement=${JSON.stringify(spec.prompt)} />
        <DemoChecklist
          items={items}
          doneCount={doneCount}
          onAdd={addItem}
          onToggle={toggleItem}
          onRemove={removeItem}
        />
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
        ✦
      </div>
      <h1 className="text-3xl font-bold tracking-tight">{appName}</h1>
      <p className="mt-2 text-sm text-[#8a94a6]">{tagline}</p>
    </header>
  );
}
`;

  const requirementCard = `interface RequirementCardProps {
  requirement: string;
}

export default function RequirementCard({ requirement }: RequirementCardProps) {
  return (
    <section className="mb-6 rounded-[16px] border border-[#edf0f5] bg-white p-5 shadow-sm">
      <h2 className="mb-2 text-sm font-semibold text-[var(--accent)]">需求陈述</h2>
      <p className="whitespace-pre-wrap break-all text-[15px] leading-relaxed">{requirement}</p>
    </section>
  );
}
`;

  const demoChecklist = `import { useState } from "react";
import type { DemoItem } from "../types";

interface DemoChecklistProps {
  items: DemoItem[];
  doneCount: number;
  onAdd: (text: string) => void;
  onToggle: (id: string) => void;
  onRemove: (id: string) => void;
}

export default function DemoChecklist({ items, doneCount, onAdd, onToggle, onRemove }: DemoChecklistProps) {
  const [text, setText] = useState("");

  const submit = () => {
    onAdd(text);
    setText("");
  };

  return (
    <section>
      <div className="mb-3 flex items-center justify-between text-[13px] text-[#8a94a6]">
        <span className="font-medium text-[#1a2233]">演示清单</span>
        <span>
          {doneCount}/{items.length} 完成
        </span>
      </div>
      <div className="mb-4 flex gap-2.5">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
          placeholder="围绕需求拆分一个演示点,回车添加"
          className="flex-1 rounded-[14px] border border-[#e5e9f0] bg-white px-4 py-3 text-[14px] outline-none transition focus:border-[var(--accent)]"
        />
        <button
          onClick={submit}
          disabled={!text.trim()}
          className="rounded-[14px] bg-[var(--accent)] px-5 text-[14px] font-semibold text-white transition hover:opacity-90 disabled:opacity-40"
        >
          添加
        </button>
      </div>
      {items.length === 0 ? (
        <div className="py-10 text-center text-sm text-[#8a94a6]">
          <div className="mb-2 text-4xl">🎯</div>
          把需求拆成可以验证的小步骤,逐条推进
        </div>
      ) : (
        <ul className="flex flex-col gap-2.5">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex items-center gap-3 rounded-[14px] border border-[#edf0f5] bg-white px-4 py-3.5 shadow-sm"
            >
              <button
                onClick={() => onToggle(item.id)}
                aria-label={item.done ? "标记为未完成" : "标记为完成"}
                className={
                  "flex h-[22px] w-[22px] flex-none items-center justify-center rounded-full border-2 text-[13px] transition " +
                  (item.done
                    ? "border-[var(--accent)] bg-[var(--accent)] text-white"
                    : "border-[#d5dce6] text-transparent hover:border-[var(--accent)]")
                }
              >
                ✓
              </button>
              <span
                className={
                  "flex-1 break-all text-[15px] " + (item.done ? "text-[#8a94a6] line-through" : "text-[#1a2233]")
                }
              >
                {item.text}
              </span>
              <button
                onClick={() => onRemove(item.id)}
                aria-label="删除条目"
                className="rounded px-1 text-[17px] text-[#c3ccd9] transition hover:bg-red-50 hover:text-red-500"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
`;

  return [
    { path: "src/types.ts", content: types },
    { path: "src/components/Header.tsx", content: header },
    { path: "src/components/RequirementCard.tsx", content: requirementCard },
    { path: "src/components/DemoChecklist.tsx", content: demoChecklist },
    { path: "src/App.tsx", content: app },
  ];
}