import type { AppSpec } from "../intent";
import type { ComponentFile } from "./scaffold";

/**
 * 品牌落地页(React + TSX):导航、Hero、特性矩阵、数据背书、订阅 CTA(localStorage)、页脚。
 */
export function landingTemplate(spec: AppSpec): ComponentFile[] {
  const { appName, tagline } = spec;

  const app = `import Nav from "./components/Nav";
import Hero from "./components/Hero";
import Features from "./components/Features";
import Numbers from "./components/Numbers";
import Subscribe from "./components/Subscribe";
import Footer from "./components/Footer";

export default function App() {
  return (
    <div className="bg-white text-[#101828]">
      <Nav appName=${JSON.stringify(appName)} />
      <Hero appName=${JSON.stringify(appName)} tagline=${JSON.stringify(tagline)} />
      <Features />
      <Numbers />
      <Subscribe />
      <Footer appName=${JSON.stringify(appName)} />
    </div>
  );
}
`;

  const nav = `interface NavProps {
  appName: string;
}

export default function Nav({ appName }: NavProps) {
  return (
    <nav className="sticky top-0 z-10 border-b border-[#f0f2f5] bg-white/80 backdrop-blur-xl">
      <div className="mx-auto flex max-w-[1080px] items-center px-6 py-4">
        <div className="flex items-center gap-2 text-xl font-extrabold">
          <span
            className="inline-block h-[26px] w-[26px] rounded-lg"
            style={{ background: "linear-gradient(135deg, var(--accent), color-mix(in srgb, var(--accent) 50%, white))" }}
          />
          {appName}
        </div>
        <div className="ml-auto flex gap-6 text-sm">
          <a href="#features" className="text-[#667085] transition hover:text-[#101828]">特性</a>
          <a href="#numbers" className="text-[#667085] transition hover:text-[#101828]">数据</a>
          <a href="#cta" className="text-[#667085] transition hover:text-[#101828]">开始使用</a>
        </div>
      </div>
    </nav>
  );
}
`;

  const hero = `interface HeroProps {
  appName: string;
  tagline: string;
}

export default function Hero({ appName, tagline }: HeroProps) {
  return (
    <header
      className="overflow-hidden px-6 pb-[90px] pt-[110px] text-center"
      style={{ background: "radial-gradient(700px 340px at 50% -10%, color-mix(in srgb, var(--accent) 12%, transparent), transparent)" }}
    >
      <span className="mb-6 inline-block rounded-full bg-[var(--accent)]/10 px-3.5 py-1.5 text-[13px] font-semibold text-[var(--accent)]">
        ✦ 由 Atoms Demo 的 AI 团队构建
      </span>
      <h1 className="text-[clamp(34px,6vw,60px)] font-bold leading-[1.15] tracking-tight">
        {appName}
        <br />
        <em className="not-italic text-[var(--accent)]">{tagline}</em>
      </h1>
      <p className="mx-auto mb-9 mt-6 max-w-[560px] text-[17px] leading-[1.8] text-[#667085]">
        从一个简单的想法出发,AI 团队为你完成需求分析、产品设计、架构与编码。这就是下一代软件的构建方式。
      </p>
      <a
        href="#cta"
        className="inline-block rounded-xl bg-[var(--accent)] px-7 py-3 text-[15px] font-semibold text-white shadow-lg transition hover:-translate-y-0.5"
      >
        立即体验 →
      </a>
    </header>
  );
}
`;

  const features = `const FEATURES = [
  { icon: "🤖", title: "多智能体协作", desc: "需求分析师、产品经理、架构师与工程师协同工作,像一支真实的产品团队。" },
  { icon: "⚡", title: "分钟级交付", desc: "标准化作业流程驱动,从需求到可运行应用,以分钟而非周计。" },
  { icon: "🎨", title: "设计即生产力", desc: "每个产物都经过设计规范约束,开箱即用的现代界面与交互。" },
];

export default function Features() {
  return (
    <section id="features" className="mx-auto max-w-[1080px] px-6 py-20">
      <h2 className="mb-3 text-center text-[32px] font-bold tracking-tight">为想法加速</h2>
      <p className="mb-12 text-center text-[#667085]">从灵感到产品,只需要一次对话</p>
      <div className="grid gap-5 [grid-template-columns:repeat(auto-fit,minmax(260px,1fr))]">
        {FEATURES.map((f) => (
          <div
            key={f.title}
            className="rounded-[20px] border border-[#eef1f5] bg-white p-7 transition hover:-translate-y-1 hover:shadow-xl"
          >
            <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--accent)]/10 text-[22px]">
              {f.icon}
            </div>
            <h3 className="mb-2 text-lg font-semibold">{f.title}</h3>
            <p className="text-sm leading-[1.8] text-[#667085]">{f.desc}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
`;

  const numbers = `const NUMBERS = [
  { value: "5", label: "专业 AI 角色" },
  { value: "1", label: "次对话即可开始" },
  { value: "100%", label: "代码可查看" },
  { value: "∞", label: "迭代的可能" },
];

export default function Numbers() {
  return (
    <section id="numbers" className="mx-auto max-w-[1080px] px-6 pb-20">
      <div className="grid gap-5 rounded-3xl bg-[var(--accent)]/5 px-6 py-12 text-center [grid-template-columns:repeat(auto-fit,minmax(160px,1fr))]">
        {NUMBERS.map((n) => (
          <div key={n.label}>
            <b className="block text-[38px] font-bold tracking-tight text-[var(--accent)]">{n.value}</b>
            <span className="text-sm text-[#667085]">{n.label}</span>
          </div>
        ))}
      </div>
    </section>
  );
}
`;

  const subscribe = `import { useState, type FormEvent } from "react";
import { storageKey } from "../storage";

const STORAGE_KEY = storageKey("landing-subs");

export default function Subscribe() {
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = email.trim();
    if (!value) return;
    let list: string[] = [];
    try {
      list = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]") as string[];
    } catch {
      list = [];
    }
    if (!list.includes(value)) list.push(value);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    setMessage("✓ 订阅成功:" + value + "(已保存到本地,共 " + list.length + " 位订阅者)");
    setEmail("");
  };

  return (
    <section id="cta" className="mx-auto max-w-[1080px] px-6 pb-20 text-center">
      <h2 className="mb-3 text-[32px] font-bold tracking-tight">保持关注</h2>
      <p className="text-[#667085]">留下邮箱,获取产品更新(演示:数据仅保存在本地浏览器)</p>
      <form onSubmit={submit} className="mx-auto mt-7 flex max-w-[440px] gap-2.5">
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          className="flex-1 rounded-xl border border-[#e4e7ec] px-4 py-3 text-sm outline-none focus:border-[var(--accent)]"
        />
        <button
          type="submit"
          className="rounded-xl bg-[var(--accent)] px-6 text-[15px] font-semibold text-white transition hover:opacity-90"
        >
          订阅
        </button>
      </form>
      <p className="mt-3.5 min-h-5 text-sm text-[var(--accent)]">{message}</p>
    </section>
  );
}
`;

  const footer = `interface FooterProps {
  appName: string;
}

export default function Footer({ appName }: FooterProps) {
  return (
    <footer className="border-t border-[#f0f2f5] px-6 py-7 text-center text-[13px] text-[#667085]">
      © 2026 {appName} · Generated by Atoms Demo
    </footer>
  );
}
`;

  return [
    { path: "src/components/Nav.tsx", content: nav },
    { path: "src/components/Hero.tsx", content: hero },
    { path: "src/components/Features.tsx", content: features },
    { path: "src/components/Numbers.tsx", content: numbers },
    { path: "src/components/Subscribe.tsx", content: subscribe },
    { path: "src/components/Footer.tsx", content: footer },
    { path: "src/App.tsx", content: app },
  ];
}