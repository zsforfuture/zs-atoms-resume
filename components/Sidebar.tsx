"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { AgentSkillMap, AutoTask, Project, TaskGroup } from "@/lib/types";
import AutoTaskPanel from "./AutoTaskPanel";
import SkillsPanel from "./SkillsPanel";

type MenuState = { kind: "group" | "project"; id: string } | null;

/** 首页左栏:上=设置区(自动任务/Skills),下=分组历史区 */
export default function Sidebar({
  projects,
  groups,
  onChanged,
}: {
  projects: Project[];
  groups: TaskGroup[];
  onChanged: () => void;
}) {
  const [panel, setPanel] = useState<"auto" | "skills" | null>(null);
  const [autoTaskCount, setAutoTaskCount] = useState(0);
  const [skillCount, setSkillCount] = useState(0);
  const [menu, setMenu] = useState<MenuState>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  /** 读取设置徽标:启用中自动任务数 + 已安装 Skill 总数 */
  const refreshBadges = useCallback(() => {
    Promise.all([fetch("/api/autotasks"), fetch("/api/settings?key=agent_skills")])
      .then(([a, s]) => Promise.all([a.json(), s.json()]))
      .then(([a, s]) => {
        const tasks = (a.tasks ?? []) as AutoTask[];
        setAutoTaskCount(tasks.filter((t) => t.enabled === 1).length);
        const map = (s.value ?? {}) as AgentSkillMap;
        setSkillCount(Object.values(map).reduce((sum, list) => sum + (list?.length ?? 0), 0));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshBadges();
  }, [refreshBadges]);

  const byGroup = useMemo(() => {
    const map = new Map<string, Project[]>();
    for (const p of projects) {
      const key = p.group_id ?? "";
      const list = map.get(key);
      if (list) list.push(p);
      else map.set(key, [p]);
    }
    return map;
  }, [projects]);

  function toggleCollapse(id: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function createGroup() {
    const name = newName.trim();
    if (!name || busy) return;
    setBusy("create");
    try {
      const res = await fetch("/api/groups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        alert(data.error || "创建失败");
        return;
      }
      setNewName("");
      setCreating(false);
      onChanged();
    } finally {
      setBusy(null);
    }
  }

  async function renameGroup(group: TaskGroup) {
    const name = editName.trim();
    if (!name || busy) return;
    setBusy("rename");
    try {
      const res = await fetch(`/api/groups/${group.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        alert(data.error || "重命名失败");
        return;
      }
      setEditingId(null);
      setMenu(null);
      onChanged();
    } finally {
      setBusy(null);
    }
  }

  async function removeGroup(group: TaskGroup) {
    if (!confirm(`删除分组「${group.name}」?组内历史任务将移到未分组。`)) return;
    const res = await fetch(`/api/groups/${group.id}`, { method: "DELETE" });
    if (!res.ok) {
      alert("删除失败");
      return;
    }
    setMenu(null);
    onChanged();
  }

  async function moveProject(project: Project, groupId: string | null) {
    const res = await fetch(`/api/projects/${project.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ group_id: groupId }),
    });
    if (!res.ok) {
      alert("移动失败");
      return;
    }
    setMenu(null);
    onChanged();
  }

  async function removeProject(project: Project) {
    if (!confirm(`删除任务「${project.name}」?关联的产物与文件将一并清除。`)) return;
    const res = await fetch(`/api/projects/${project.id}`, { method: "DELETE" });
    if (!res.ok) {
      alert("删除失败");
      return;
    }
    setMenu(null);
    onChanged();
  }

  const ungrouped = byGroup.get("") ?? [];

  return (
    <aside className="flex h-full w-[272px] flex-none flex-col border-r border-ink-100 bg-white">
      {/* ── 上部分:设置区 ── */}
      <div className="flex flex-col gap-1 px-3 pb-2 pt-4">
        <Link href="/" className="flex items-center gap-2 px-3 pb-3">
          <span className="inline-block h-6 w-6 rounded-lg bg-gradient-to-br from-brand-500 to-brand-700" />
          <span className="font-bold">Atoms</span>
          <span className="text-sm font-normal text-ink-500">Demo</span>
        </Link>

        <button
          onClick={() => setPanel("auto")}
          className="group flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm text-ink-700 transition hover:bg-ink-100"
        >
          <span className="flex h-7 w-7 flex-none items-center justify-center rounded-lg bg-ink-100 text-sm transition group-hover:bg-white">⏱️</span>
          <span>自动任务</span>
          {autoTaskCount > 0 && (
            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-600">{autoTaskCount} 运行中</span>
          )}
          <span className="ml-auto text-xs text-ink-300 transition group-hover:text-ink-500">›</span>
        </button>

        <button
          onClick={() => setPanel("skills")}
          className="group flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm text-ink-700 transition hover:bg-ink-100"
        >
          <span className="flex h-7 w-7 flex-none items-center justify-center rounded-lg bg-ink-100 text-sm transition group-hover:bg-white">🧩</span>
          <span>Skills</span>
          {skillCount > 0 && (
            <span className="rounded-full bg-brand-100 px-2 py-0.5 text-[10px] font-semibold text-brand-700">{skillCount} 个</span>
          )}
          <span className="ml-auto text-xs text-ink-300 transition group-hover:text-ink-500">›</span>
        </button>
      </div>

      <div className="mx-4 border-t border-ink-100" />

      {/* ── 下部分:分组历史区 ── */}
      <div className="flex min-h-0 flex-1 flex-col px-3 pb-3 pt-2">
        <div className="mb-1 flex items-center justify-between px-2">
          <span className="text-xs font-semibold tracking-wide text-ink-500">历史</span>
          {creating ? (
            <input
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") createGroup();
                if (e.key === "Escape") setCreating(false);
              }}
              onBlur={() => {
                if (!newName.trim()) setCreating(false);
                else createGroup();
              }}
              placeholder="分组名称"
              className="w-28 rounded-lg border border-brand-500 bg-white px-2 py-1 text-xs outline-none placeholder:text-ink-300"
            />
          ) : (
            <button
              onClick={() => {
                setCreating(true);
                setNewName("");
              }}
              title="新建分组"
              className="rounded-lg px-1.5 py-0.5 text-sm text-ink-500 transition hover:bg-ink-100 hover:text-brand-600"
            >
              ＋
            </button>
          )}
        </div>

        <div className="thin-scroll min-h-0 flex-1 overflow-y-auto pr-0.5">
          {groups.map((group) => {
            const list = byGroup.get(group.id) ?? [];
            const isCollapsed = collapsed.has(group.id);
            return (
              <section key={group.id} className="mb-1">
                {/* 分组头 */}
                <div className="group relative flex items-center gap-1 rounded-lg px-1.5 py-1.5 transition hover:bg-ink-100/70">
                  {editingId === group.id ? (
                    <input
                      autoFocus
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") renameGroup(group);
                        if (e.key === "Escape") setEditingId(null);
                      }}
                      onBlur={() => setEditingId(null)}
                      className="w-full rounded-md border border-brand-500 px-1.5 py-0.5 text-sm outline-none"
                    />
                  ) : (
                    <>
                      <button
                        onClick={() => toggleCollapse(group.id)}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-sm font-semibold text-ink-900"
                      >
                        <span className="w-3 flex-none text-xs text-ink-500">{isCollapsed ? "▶" : "▼"}</span>
                        <span className="truncate">{group.name}</span>
                        <span className="flex-none text-xs font-normal text-ink-300">{list.length}</span>
                      </button>
                      <button
                        onClick={() =>
                          setMenu(menu?.kind === "group" && menu.id === group.id ? null : { kind: "group", id: group.id })
                        }
                        title="分组操作"
                        className="flex-none rounded-md px-1 text-ink-300 transition hover:bg-ink-300/40 hover:text-ink-700"
                      >
                        ⋯
                      </button>
                      {menu?.kind === "group" && menu.id === group.id && (
                        <GroupMenu
                          onRename={() => {
                            setEditingId(group.id);
                            setEditName(group.name);
                            setMenu(null);
                          }}
                          onDelete={() => removeGroup(group)}
                          onClose={() => setMenu(null)}
                        />
                      )}
                    </>
                  )}
                </div>

                {/* 组内项目 */}
                {!isCollapsed && (
                  <ul className="ml-3 border-l border-ink-100 pl-1.5">
                    {list.map((project) => (
                      <ProjectRow
                        key={project.id}
                        project={project}
                        menuOpen={menu?.kind === "project" && menu.id === project.id}
                        onToggleMenu={() =>
                          setMenu(menu?.kind === "project" && menu.id === project.id ? null : { kind: "project", id: project.id })
                        }
                        onMove={(groupId) => moveProject(project, groupId)}
                        onDelete={() => removeProject(project)}
                        groups={groups}
                        onCloseMenu={() => setMenu(null)}
                      />
                    ))}
                    {list.length === 0 && <li className="px-2.5 py-1 text-xs text-ink-300">暂无任务</li>}
                  </ul>
                )}
              </section>
            );
          })}

          {/* 未分组:与分组头同构,支持折叠,排版对齐 */}
          <section className="mb-1">
            <div className="group relative flex items-center gap-1 rounded-lg px-1.5 py-1.5 transition hover:bg-ink-100/70">
              <button
                onClick={() => toggleCollapse("__ungrouped")}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-sm font-semibold text-ink-900"
              >
                <span className="w-3 flex-none text-xs text-ink-500">{collapsed.has("__ungrouped") ? "▶" : "▼"}</span>
                <span className="truncate">未分组</span>
                <span className="flex-none text-xs font-normal text-ink-300">{ungrouped.length}</span>
              </button>
            </div>
            {!collapsed.has("__ungrouped") && (
              <ul className="ml-3 border-l border-ink-100 pl-1.5">
                {ungrouped.map((project) => (
                  <ProjectRow
                    key={project.id}
                    project={project}
                    menuOpen={menu?.kind === "project" && menu.id === project.id}
                    onToggleMenu={() =>
                      setMenu(menu?.kind === "project" && menu.id === project.id ? null : { kind: "project", id: project.id })
                    }
                    onMove={(groupId) => moveProject(project, groupId)}
                    onDelete={() => removeProject(project)}
                    groups={groups}
                    onCloseMenu={() => setMenu(null)}
                  />
                ))}
                {ungrouped.length === 0 && <li className="px-2.5 py-1 text-xs text-ink-300">暂无任务</li>}
              </ul>
            )}
          </section>

          {projects.length === 0 && (
            <p className="px-3 py-6 text-center text-xs leading-relaxed text-ink-300">
              还没有历史任务
              <br />
              在右侧描述想法,开始第一个任务
            </p>
          )}
        </div>
      </div>

      <AutoTaskPanel open={panel === "auto"} onClose={() => setPanel(null)} onSaved={refreshBadges} />
      <SkillsPanel open={panel === "skills"} onClose={() => setPanel(null)} onSaved={refreshBadges} />
    </aside>
  );
}

// ---------- 子组件 ----------

function GroupMenu({ onRename, onDelete, onClose }: { onRename: () => void; onDelete: () => void; onClose: () => void }) {
  return (
    <>
      <div className="fixed inset-0 z-10" onClick={onClose} />
      <div className="absolute right-0 top-full z-20 mt-0.5 w-28 overflow-hidden rounded-lg border border-ink-300/40 bg-white py-1 shadow-lg">
        <button
          onClick={onRename}
          className="block w-full px-3 py-1.5 text-left text-xs text-ink-700 transition hover:bg-ink-100"
        >
          重命名
        </button>
        <button
          onClick={onDelete}
          className="block w-full px-3 py-1.5 text-left text-xs text-red-500 transition hover:bg-red-50"
        >
          删除分组
        </button>
      </div>
    </>
  );
}

function ProjectRow({
  project,
  menuOpen,
  onToggleMenu,
  onMove,
  onDelete,
  groups,
  onCloseMenu,
}: {
  project: Project;
  menuOpen: boolean;
  onToggleMenu: () => void;
  onMove: (groupId: string | null) => void;
  onDelete: () => void;
  groups: TaskGroup[];
  onCloseMenu: () => void;
}) {
  const statusDot =
    project.status === "ready" ? "bg-emerald-500" : project.status === "building" ? "bg-amber-500 pulse-dot" : "bg-red-400";
  return (
    <li className="group relative flex items-center gap-1 rounded-lg pr-0.5 transition hover:bg-ink-100/70">
      <Link href={`/p/${project.id}`} className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5">
        <span className={`h-1.5 w-1.5 flex-none rounded-full ${statusDot}`} />
        <span className="truncate text-[13px] text-ink-700 transition group-hover:text-ink-900">{project.name}</span>
      </Link>
      <button
        onClick={onToggleMenu}
        title="移动到分组 / 删除"
        className="flex-none rounded-md px-1 text-ink-300 opacity-0 transition hover:bg-ink-300/40 hover:text-ink-700 group-hover:opacity-100"
      >
        ⋯
      </button>
      {menuOpen && (
        <>
          <div className="fixed inset-0 z-10" onClick={onCloseMenu} />
          <div className="absolute right-0 top-full z-20 mt-0.5 w-36 overflow-hidden rounded-lg border border-ink-300/40 bg-white py-1 shadow-lg">
            <p className="px-3 pb-1 pt-1.5 text-[10px] font-semibold text-ink-300">移动到分组</p>
            {groups.map((g) => (
              <button
                key={g.id}
                onClick={() => onMove(g.id)}
                className="block w-full truncate px-3 py-1.5 text-left text-xs text-ink-700 transition hover:bg-ink-100"
              >
                {g.name}
              </button>
            ))}
            {project.group_id !== null && (
              <button
                onClick={() => onMove(null)}
                className="block w-full truncate px-3 py-1.5 text-left text-xs text-ink-700 transition hover:bg-ink-100"
              >
                未分组
              </button>
            )}
            <div className="my-1 border-t border-ink-100" />
            <button
              onClick={onDelete}
              className="block w-full px-3 py-1.5 text-left text-xs text-red-500 transition hover:bg-red-50"
            >
              删除任务
            </button>
          </div>
        </>
      )}
    </li>
  );
}