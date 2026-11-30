import type { AppSpec } from "../intent";

/** 品牌落地页模板:Hero、特性、数据、订阅表单(localStorage)、平滑滚动、响应式 */
export function landingTemplate(spec: AppSpec): string {
  const { appName, tagline, accent } = spec;
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${appName} — ${tagline}</title>
<style>
  :root { --accent: ${accent}; --ink: #101828; --muted: #667085; }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html { scroll-behavior: smooth; }
  body { font-family: -apple-system, "PingFang SC", "Segoe UI", sans-serif; color: var(--ink); background: #fff; }
  nav { position: sticky; top: 0; z-index: 10; backdrop-filter: blur(12px); background: #ffffffcc; border-bottom: 1px solid #f0f2f5; }
  .nav-in { max-width: 1080px; margin: 0 auto; padding: 16px 24px; display: flex; align-items: center; }
  .logo { font-weight: 800; font-size: 20px; display: flex; align-items: center; gap: 8px; }
  .logo span { width: 26px; height: 26px; border-radius: 8px; background: linear-gradient(135deg, var(--accent), ${accent}77); display: inline-block; }
  .nav-links { margin-left: auto; display: flex; gap: 24px; font-size: 14px; }
  .nav-links a { color: var(--muted); text-decoration: none; }
  .nav-links a:hover { color: var(--ink); }
  .btn { display: inline-block; padding: 12px 26px; border-radius: 12px; background: var(--accent); color: #fff; font-weight: 600;
    text-decoration: none; border: none; font-size: 15px; cursor: pointer; box-shadow: 0 10px 24px ${accent}40; transition: transform .15s; }
  .btn:hover { transform: translateY(-2px); }
  .hero { text-align: center; padding: 110px 24px 90px; position: relative; overflow: hidden;
    background: radial-gradient(700px 340px at 50% -10%, ${accent}1f, transparent); }
  .badge { display: inline-block; padding: 6px 14px; border-radius: 99px; background: ${accent}14; color: var(--accent);
    font-size: 13px; font-weight: 600; margin-bottom: 24px; }
  .hero h1 { font-size: clamp(34px, 6vw, 60px); letter-spacing: -1.5px; line-height: 1.15; }
  .hero h1 em { font-style: normal; background: linear-gradient(120deg, var(--accent), ${accent}88);
    -webkit-background-clip: text; background-clip: text; color: transparent; }
  .hero p { max-width: 560px; margin: 22px auto 34px; color: var(--muted); font-size: 17px; line-height: 1.8; }
  section { max-width: 1080px; margin: 0 auto; padding: 80px 24px; }
  .sec-title { text-align: center; font-size: 32px; letter-spacing: -0.5px; margin-bottom: 12px; }
  .sec-sub { text-align: center; color: var(--muted); margin-bottom: 48px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 20px; }
  .card { border: 1px solid #eef1f5; border-radius: 20px; padding: 28px; transition: box-shadow .25s, transform .25s; background: #fff; }
  .card:hover { box-shadow: 0 20px 44px #10182812; transform: translateY(-4px); }
  .card .ic { width: 44px; height: 44px; border-radius: 12px; background: ${accent}14; display: flex; align-items: center;
    justify-content: center; font-size: 22px; margin-bottom: 16px; }
  .card h3 { font-size: 18px; margin-bottom: 8px; }
  .card p { color: var(--muted); font-size: 14px; line-height: 1.8; }
  .numbers { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 20px; text-align: center;
    background: linear-gradient(135deg, ${accent}0f, ${accent}05); border-radius: 24px; padding: 48px 24px; }
  .numbers b { display: block; font-size: 38px; color: var(--accent); letter-spacing: -1px; }
  .numbers span { color: var(--muted); font-size: 14px; }
  .cta { text-align: center; }
  #sub-form { display: flex; gap: 10px; max-width: 440px; margin: 26px auto 0; }
  #sub-form input { flex: 1; padding: 13px 16px; border: 1px solid #e4e7ec; border-radius: 12px; font-size: 14px; outline: none; }
  #sub-form input:focus { border-color: var(--accent); }
  #sub-msg { margin-top: 14px; font-size: 14px; color: var(--accent); min-height: 20px; }
  footer { border-top: 1px solid #f0f2f5; padding: 28px 24px; text-align: center; color: var(--muted); font-size: 13px; }
</style>
</head>
<body>
<nav><div class="nav-in">
  <div class="logo"><span></span>${appName}</div>
  <div class="nav-links"><a href="#features">特性</a><a href="#numbers">数据</a><a href="#cta">开始使用</a></div>
</div></nav>
<header class="hero">
  <div class="badge">✦ 由 Atoms Demo 的 AI 团队构建</div>
  <h1>${appName}<br><em>${tagline}</em></h1>
  <p>从一个简单的想法出发,AI 团队为你完成需求分析、产品设计、架构与编码。这就是下一代软件的构建方式。</p>
  <a class="btn" href="#cta">立即体验 →</a>
</header>
<section id="features">
  <h2 class="sec-title">为想法加速</h2>
  <p class="sec-sub">从灵感到产品,只需要一次对话</p>
  <div class="grid">
    <div class="card"><div class="ic">🤖</div><h3>多智能体协作</h3><p>需求分析师、产品经理、架构师与工程师协同工作,像一支真实的产品团队。</p></div>
    <div class="card"><div class="ic">⚡</div><h3>分钟级交付</h3><p>标准化作业流程驱动,从需求到可运行应用,以分钟而非周计。</p></div>
    <div class="card"><div class="ic">🎨</div><h3>设计即生产力</h3><p>每个产物都经过设计规范约束,开箱即用的现代界面与交互。</p></div>
  </div>
</section>
<section id="numbers">
  <div class="numbers">
    <div><b>5</b><span>专业 AI 角色</span></div>
    <div><b>1</b><span>次对话即可开始</span></div>
    <div><b>100%</b><span>代码可查看</span></div>
    <div><b>∞</b><span>迭代的可能</span></div>
  </div>
</section>
<section id="cta" class="cta">
  <h2 class="sec-title">保持关注</h2>
  <p class="sec-sub">留下邮箱,获取产品更新(演示:数据仅保存在本地浏览器)</p>
  <form id="sub-form"><input id="email" type="email" required placeholder="you@example.com"><button class="btn" type="submit">订阅</button></form>
  <p id="sub-msg"></p>
</section>
<footer>© 2026 ${appName} · Generated by Atoms Demo</footer>
<script>
  document.getElementById('sub-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const email = document.getElementById('email').value.trim();
    if (!email) return;
    let list = [];
    try { list = JSON.parse(localStorage.getItem('atoms-landing-subs')) || []; } catch (err) { list = []; }
    if (!list.includes(email)) list.push(email);
    localStorage.setItem('atoms-landing-subs', JSON.stringify(list));
    document.getElementById('sub-msg').textContent = '✓ 订阅成功:' + email + '(已保存到本地,共 ' + list.length + ' 位订阅者)';
    document.getElementById('email').value = '';
  });
</script>
</body>
</html>`;
}
