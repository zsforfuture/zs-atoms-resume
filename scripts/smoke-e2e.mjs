/**
 * 临时冒烟脚本(验证后删除):
 * 1. 将选中模型切到 deepseek-reasoner(触发 mock 的 reasoning_content 思考通道)
 * 2. 创建项目 → SSE 订阅 + 快照轮询:awaiting_confirm 自动 approve
 * 3. 统计 step_* 事件(含 thinking 通道),done 后核对落库 artifact 数量与状态
 */
import { DatabaseSync } from "node:sqlite";

const BASE = process.env.SMOKE_BASE || "http://localhost:3210";
const BAD = process.env.SMOKE_BAD === "1";
const BUILTIN = process.env.SMOKE_BUILTIN === "1";

const DB_PATH = process.env.SMOKE_DB || `${process.cwd()}/data/atoms.smoke.db`;
const db = new DatabaseSync(DB_PATH);
if (!BUILTIN) {
  db.prepare(
    `INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES ('selected_model', ${BAD ? "'deepseek-chat'" : "'deepseek-reasoner'"}, datetime('now'))`
  ).run();
}
db.close();

const res = await fetch(`${BASE}/api/projects`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ prompt: "做一个番茄钟待办清单应用" }),
});
if (!res.ok) throw new Error(`create project failed: ${res.status} ${await res.text()}`);
const { project } = await res.json();
console.log("[smoke] project created:", project.id, "engine:", project.engine);

const counts = {};
const note = (k) => (counts[k] = (counts[k] || 0) + 1);
/** 终态由 SSE 或快照任一通道置位 */
let terminal = null;

async function sseLoop() {
  try {
    const reader = (await fetch(`${BASE}/api/projects/${project.id}/events`)).body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    while (!terminal) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop();
      for (const line of lines) {
        const s = line.trim();
        if (!s.startsWith("data: ")) continue;
        const ev = JSON.parse(s.slice(6));
        note(ev.kind);
        if (ev.kind === "step_delta") note(`delta.${ev.channel}`);
        if (ev.kind === "step_start") console.log("[smoke] step_start", ev.role, ev.type, ev.title);
        if (ev.kind === "step_end") {
          console.log("[smoke] step_end ok=", ev.ok, ev.artifact?.title ?? ev.reason ?? "");
          if (!ev.ok) note("step_end_fail");
        }
        if (ev.kind === "done") terminal = "done";
        if (ev.kind === "error") terminal = "error";
      }
    }
  } catch (err) {
    console.log("[smoke] sse stopped:", String(err));
  }
}

const approved = new Set();
const start = Date.now();
const sse = sseLoop();

while (Date.now() - start < 240_000) {
  const snap = await (await fetch(`${BASE}/api/projects/${project.id}`)).json();
  const status = snap.project?.status;
  if (status === "ready" || status === "error") {
    terminal = terminal ?? (status === "ready" ? "done" : "error");
    break;
  }
  const run = snap.activeRun;
  if (run?.state === "awaiting_confirm" && run.gate && !approved.has(run.gate)) {
    approved.add(run.gate);
    const r = await fetch(`${BASE}/api/projects/${project.id}/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "approve", feedback: "", gate: run.gate }),
    });
    console.log("[smoke] auto-approve gate", run.gate, r.status);
  }
  await new Promise((r2) => setTimeout(r2, 1500));
}
await sse;

console.log("[smoke] TERMINAL:", terminal);
console.log("[smoke] counts:", JSON.stringify(counts));

if (terminal !== "done") process.exit(1);

const dbf = new DatabaseSync(DB_PATH);
const art = dbf
  .prepare(`SELECT type, title, length(content) AS len, superseded FROM artifacts WHERE project_id = ? ORDER BY seq`)
  .all(project.id);
const proj = dbf.prepare(`SELECT status FROM projects WHERE id = ?`).get(project.id);
const run = dbf.prepare(`SELECT status, state FROM runs WHERE project_id = ? ORDER BY created_at DESC LIMIT 1`).get(project.id);
dbf.close();
console.log("[smoke] db project:", JSON.stringify(proj), "run:", JSON.stringify(run));
console.log("[smoke] db artifacts:", JSON.stringify(art, null, 1));

const ok = BUILTIN
  ? proj.status === "ready" && art.length >= 4 && counts["step_end"] >= 4 && counts["delta.text"] > 0
  : BAD
    ? proj.status === "ready" &&
      art.length >= 4 &&
      counts["retry"] >= 1 &&
      counts["step_end_fail"] >= 1 &&
      art.filter((a) => a.type === "prd").length === 1
    : proj.status === "ready" && art.length >= 4 && counts["step_end"] >= 4 && counts["delta.thinking"] > 0;
console.log("[smoke] verdict:", ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);