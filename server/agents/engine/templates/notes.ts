import type { AppSpec } from "../intent";

/** 精品笔记应用模板:双栏布局、增删改、全文搜索、自动保存、字数统计、localStorage 持久化 */
export function notesTemplate(spec: AppSpec): string {
  const { appName, tagline, accent } = spec;
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${appName}</title>
<style>
  :root { --accent: ${accent}; --ink: #1a2233; --muted: #8a94a6; --line: #eceff4; }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: -apple-system, "PingFang SC", "Segoe UI", sans-serif; color: var(--ink); height: 100vh; overflow: hidden; }
  .app { display: grid; grid-template-columns: 300px 1fr; height: 100vh; }
  aside { background: #f7f8fc; border-right: 1px solid var(--line); display: flex; flex-direction: column; }
  .brand { padding: 22px 20px 14px; }
  .brand h1 { font-size: 20px; display: flex; align-items: center; gap: 8px; }
  .brand .dot { width: 12px; height: 12px; border-radius: 4px; background: linear-gradient(135deg, var(--accent), ${accent}88); }
  .brand p { font-size: 12px; color: var(--muted); margin-top: 4px; }
  .tools { padding: 0 14px 12px; display: flex; gap: 8px; }
  #search { flex: 1; padding: 9px 12px; font-size: 13px; border: 1px solid var(--line); border-radius: 10px; outline: none; background: #fff; }
  #search:focus { border-color: var(--accent); }
  #new { padding: 9px 14px; border: none; border-radius: 10px; background: var(--accent); color: #fff; font-size: 13px; font-weight: 600; cursor: pointer; }
  #new:hover { opacity: .9; }
  #list { flex: 1; overflow-y: auto; padding: 4px 10px 20px; }
  .item { padding: 12px 14px; border-radius: 12px; cursor: pointer; margin-bottom: 4px; border: 1px solid transparent; }
  .item:hover { background: #fff; }
  .item.active { background: #fff; border-color: ${accent}55; box-shadow: 0 4px 14px ${accent}14; }
  .item h3 { font-size: 14px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .item p { font-size: 12px; color: var(--muted); margin-top: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .item time { font-size: 11px; color: var(--muted); }
  main { display: flex; flex-direction: column; background: #fff; }
  .editor-head { display: flex; align-items: center; gap: 12px; padding: 16px 28px; border-bottom: 1px solid var(--line); }
  #title { flex: 1; font-size: 18px; font-weight: 600; border: none; outline: none; }
  #save-state { font-size: 12px; color: var(--muted); }
  #del { border: 1px solid var(--line); background: #fff; color: var(--muted); padding: 7px 12px; border-radius: 10px; font-size: 12px; cursor: pointer; }
  #del:hover { color: #ef4444; border-color: #fecaca; background: #fef2f2; }
  #body { flex: 1; padding: 22px 28px; border: none; outline: none; resize: none; font-size: 15px; line-height: 1.9; font-family: inherit; }
  .editor-foot { padding: 10px 28px; border-top: 1px solid var(--line); font-size: 12px; color: var(--muted); display: flex; justify-content: space-between; }
  .blank { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; color: var(--muted); gap: 12px; }
  .blank .icon { font-size: 44px; }
  @media (max-width: 720px) { .app { grid-template-columns: 1fr; } aside { display: none; } }
</style>
</head>
<body>
<div class="app">
  <aside>
    <div class="brand"><h1><span class="dot"></span>${appName}</h1><p>${tagline}</p></div>
    <div class="tools">
      <input id="search" placeholder="搜索笔记…">
      <button id="new">+ 新建</button>
    </div>
    <div id="list"></div>
  </aside>
  <main>
    <div class="blank" id="blank"><div class="icon">📝</div><p>选择一篇笔记,或点击「新建」开始</p></div>
    <div id="editor" style="display:none;flex:1;flex-direction:column;min-height:0">
      <div class="editor-head">
        <input id="title" placeholder="无标题" maxlength="80">
        <span id="save-state">已保存</span>
        <button id="del">删除</button>
      </div>
      <textarea id="body" placeholder="开始书写,内容会自动保存…"></textarea>
      <div class="editor-foot"><span id="words">0 字</span><span>本地自动保存 · Atoms Demo 生成</span></div>
    </div>
  </main>
</div>
<script>
  const KEY = 'atoms-notes-v1';
  let notes = [];
  try { notes = JSON.parse(localStorage.getItem(KEY)) || []; } catch (e) { notes = []; }
  let activeId = null;
  let query = '';
  let saveTimer = null;
  const $ = (id) => document.getElementById(id);
  const save = () => localStorage.setItem(KEY, JSON.stringify(notes));
  const active = () => notes.find(n => n.id === activeId);
  const fmt = (ts) => new Date(ts).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

  function renderList() {
    const list = $('list');
    list.textContent = '';
    const visible = notes.filter(n => !query || (n.title + n.body).toLowerCase().includes(query));
    visible.sort((a, b) => b.updatedAt - a.updatedAt).forEach(n => {
      const div = document.createElement('div');
      div.className = 'item' + (n.id === activeId ? ' active' : '');
      const h = document.createElement('h3');
      h.textContent = n.title || '无标题';
      const p = document.createElement('p');
      p.textContent = n.body.slice(0, 60) || '暂无内容';
      const time = document.createElement('time');
      time.textContent = fmt(n.updatedAt);
      div.append(h, p, time);
      div.addEventListener('click', () => { activeId = n.id; renderAll(); });
      list.appendChild(div);
    });
  }

  function renderEditor() {
    const n = active();
    $('blank').style.display = n ? 'none' : 'flex';
    $('editor').style.display = n ? 'flex' : 'none';
    if (!n) return;
    if ($('title').value !== n.title) $('title').value = n.title;
    if ($('body').value !== n.body) $('body').value = n.body;
    $('words').textContent = n.body.replace(/\\s/g, '').length + ' 字';
  }

  function renderAll() { renderList(); renderEditor(); }

  function touch(field, value) {
    const n = active();
    if (!n) return;
    n[field] = value;
    n.updatedAt = Date.now();
    $('save-state').textContent = '保存中…';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { save(); $('save-state').textContent = '已保存'; renderList(); }, 400);
    if (field === 'body') $('words').textContent = n.body.replace(/\\s/g, '').length + ' 字';
  }

  $('new').addEventListener('click', () => {
    const n = { id: Date.now().toString(36), title: '', body: '', updatedAt: Date.now() };
    notes.unshift(n);
    activeId = n.id;
    save(); renderAll();
    $('title').focus();
  });
  $('title').addEventListener('input', (e) => touch('title', e.target.value));
  $('body').addEventListener('input', (e) => touch('body', e.target.value));
  $('del').addEventListener('click', () => {
    if (!active()) return;
    notes = notes.filter(n => n.id !== activeId);
    activeId = notes[0] ? notes[0].id : null;
    save(); renderAll();
  });
  $('search').addEventListener('input', (e) => { query = e.target.value.toLowerCase(); renderList(); });

  activeId = notes[0] ? notes[0].id : null;
  renderAll();
</script>
</body>
</html>`;
}
