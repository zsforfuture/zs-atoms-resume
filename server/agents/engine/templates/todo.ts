import type { AppSpec } from "../intent";

/** 精品 Todo 应用模板:增删改查、状态筛选、进度统计、localStorage 持久化 */
export function todoTemplate(spec: AppSpec): string {
  const { appName, tagline, accent } = spec;
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${appName}</title>
<style>
  :root { --accent: ${accent}; --bg: #f6f7fb; --card: #ffffff; --ink: #1a2233; --muted: #8a94a6; }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: -apple-system, "PingFang SC", "Segoe UI", sans-serif; background: var(--bg); color: var(--ink); min-height: 100vh; }
  .glow { position: fixed; inset: 0; pointer-events: none; background:
    radial-gradient(600px 300px at 15% -5%, ${accent}22, transparent),
    radial-gradient(500px 260px at 90% 0%, ${accent}18, transparent); }
  .wrap { position: relative; max-width: 640px; margin: 0 auto; padding: 56px 20px 80px; }
  header { text-align: center; margin-bottom: 32px; }
  .logo { width: 56px; height: 56px; margin: 0 auto 16px; border-radius: 16px; display: flex; align-items: center; justify-content: center;
    background: linear-gradient(135deg, var(--accent), ${accent}99); color: #fff; font-size: 26px; box-shadow: 0 12px 30px ${accent}44; }
  h1 { font-size: 30px; letter-spacing: -0.5px; }
  .tagline { color: var(--muted); margin-top: 8px; font-size: 14px; }
  .composer { display: flex; gap: 10px; margin-bottom: 20px; }
  #input { flex: 1; padding: 16px 18px; font-size: 15px; border: 1px solid #e5e9f0; border-radius: 14px; background: var(--card);
    outline: none; transition: border .2s, box-shadow .2s; }
  #input:focus { border-color: var(--accent); box-shadow: 0 0 0 4px ${accent}1a; }
  #add { padding: 0 22px; border: none; border-radius: 14px; background: var(--accent); color: #fff; font-size: 15px; font-weight: 600;
    cursor: pointer; transition: transform .15s, opacity .2s; }
  #add:hover { opacity: .9; transform: translateY(-1px); }
  .stats { display: flex; align-items: center; gap: 12px; margin-bottom: 18px; font-size: 13px; color: var(--muted); }
  .bar { flex: 1; height: 6px; border-radius: 99px; background: #e8ecf3; overflow: hidden; }
  .bar > div { height: 100%; width: 0; border-radius: 99px; background: linear-gradient(90deg, var(--accent), ${accent}aa); transition: width .4s ease; }
  .filters { display: flex; gap: 8px; margin-bottom: 16px; }
  .filters button { padding: 7px 14px; font-size: 13px; border-radius: 99px; border: 1px solid #e5e9f0; background: var(--card); color: var(--muted); cursor: pointer; }
  .filters button.active { background: var(--accent); border-color: var(--accent); color: #fff; }
  #clear-done { margin-left: auto; border: none; background: none; }
  #clear-done:hover { color: #ef4444; }
  ul { list-style: none; display: flex; flex-direction: column; gap: 10px; }
  li.task { display: flex; align-items: center; gap: 12px; background: var(--card); border: 1px solid #edf0f5; border-radius: 14px;
    padding: 14px 16px; animation: pop .25s ease; }
  @keyframes pop { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
  .check { width: 22px; height: 22px; flex: none; border-radius: 50%; border: 2px solid #d5dce6; cursor: pointer; display: flex;
    align-items: center; justify-content: center; color: transparent; font-size: 13px; transition: all .2s; background: none; }
  .check:hover { border-color: var(--accent); }
  li.done .check { background: var(--accent); border-color: var(--accent); color: #fff; }
  .text { flex: 1; font-size: 15px; word-break: break-all; }
  li.done .text { color: var(--muted); text-decoration: line-through; }
  .del { border: none; background: none; color: #c3ccd9; font-size: 17px; cursor: pointer; padding: 4px; border-radius: 8px; }
  .del:hover { color: #ef4444; background: #fef2f2; }
  .empty { text-align: center; padding: 48px 0; color: var(--muted); font-size: 14px; }
  .empty .icon { font-size: 40px; margin-bottom: 12px; }
  footer { text-align: center; margin-top: 36px; color: var(--muted); font-size: 12px; }
</style>
</head>
<body>
<div class="glow"></div>
<div class="wrap">
  <header>
    <div class="logo">✓</div>
    <h1>${appName}</h1>
    <p class="tagline">${tagline}</p>
  </header>
  <form class="composer" id="form">
    <input id="input" placeholder="添加一个任务,回车保存…" autocomplete="off" maxlength="200">
    <button id="add" type="submit">添加</button>
  </form>
  <div class="stats">
    <span id="stat-text">0 个任务</span>
    <div class="bar"><div id="bar-fill"></div></div>
    <span id="stat-pct">0%</span>
  </div>
  <div class="filters">
    <button data-f="all" class="active">全部</button>
    <button data-f="active">进行中</button>
    <button data-f="done">已完成</button>
    <button id="clear-done">清除已完成</button>
  </div>
  <ul id="list"></ul>
  <div class="empty" id="empty" hidden><div class="icon">🌱</div><p>暂无任务,从添加第一件小事开始吧</p></div>
  <footer>由 Atoms Demo 的 AI 团队生成 · 数据保存在本地浏览器</footer>
</div>
<script>
  const KEY = 'atoms-todo-v1';
  let tasks = [];
  let filter = 'all';
  try { tasks = JSON.parse(localStorage.getItem(KEY)) || []; } catch (e) { tasks = []; }
  const $ = (id) => document.getElementById(id);
  const save = () => localStorage.setItem(KEY, JSON.stringify(tasks));

  function taskNode(t) {
    const li = document.createElement('li');
    li.className = 'task' + (t.done ? ' done' : '');
    li.dataset.id = t.id;
    const check = document.createElement('button');
    check.className = 'check';
    check.dataset.act = 'toggle';
    check.setAttribute('aria-label', '切换完成');
    check.textContent = '✓';
    const span = document.createElement('span');
    span.className = 'text';
    span.textContent = t.text;
    const del = document.createElement('button');
    del.className = 'del';
    del.dataset.act = 'del';
    del.setAttribute('aria-label', '删除');
    del.textContent = '×';
    li.append(check, span, del);
    return li;
  }

  function render() {
    const visible = tasks.filter(t => filter === 'all' || (filter === 'done') === t.done);
    const list = $('list');
    list.textContent = '';
    visible.forEach(t => list.appendChild(taskNode(t)));
    $('empty').hidden = visible.length > 0;
    const done = tasks.filter(t => t.done).length;
    const pct = tasks.length ? Math.round(done / tasks.length * 100) : 0;
    $('stat-text').textContent = tasks.length + ' 个任务 · 完成 ' + done;
    $('stat-pct').textContent = pct + '%';
    $('bar-fill').style.width = pct + '%';
    document.querySelectorAll('.filters [data-f]').forEach(b =>
      b.classList.toggle('active', b.dataset.f === filter));
  }

  $('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('input').value.trim();
    if (!text) return;
    tasks.unshift({ id: Date.now().toString(36), text, done: false, createdAt: Date.now() });
    $('input').value = '';
    save(); render();
  });

  $('list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const id = btn.closest('li').dataset.id;
    const task = tasks.find(t => t.id === id);
    if (!task) return;
    if (btn.dataset.act === 'toggle') task.done = !task.done;
    if (btn.dataset.act === 'del') tasks = tasks.filter(t => t.id !== id);
    save(); render();
  });

  document.querySelectorAll('.filters [data-f]').forEach(b =>
    b.addEventListener('click', () => { filter = b.dataset.f; render(); }));
  $('clear-done').addEventListener('click', () => {
    tasks = tasks.filter(t => !t.done); save(); render();
  });

  render();
</script>
</body>
</html>`;
}
