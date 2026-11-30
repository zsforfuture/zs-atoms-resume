import { NextResponse } from "next/server";
import { getSetting, setSetting } from "@/server/repo";
import type { AgentSkillMap, AutoTaskSettings } from "@/lib/types";
import { DEFAULT_AGENT_SKILLS } from "@/lib/skills";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SETTING_KEYS = ["auto_task", "agent_skills"] as const;
type SettingKey = (typeof SETTING_KEYS)[number];

const DEFAULTS: Record<SettingKey, unknown> = {
  auto_task: {
    enabled: false,
    frequency: "daily",
    updated_at: new Date().toISOString(),
  } satisfies AutoTaskSettings,
  /** 开箱默认:每个 Agent 预置一个可验证 Skill */
  agent_skills: structuredClone(DEFAULT_AGENT_SKILLS) satisfies AgentSkillMap,
};

function readSetting<T>(key: SettingKey): T {
  const raw = getSetting(key);
  try {
    return raw ? (JSON.parse(raw) as T) : (structuredClone(DEFAULTS[key]) as T);
  } catch {
    return structuredClone(DEFAULTS[key]) as T;
  }
}

/** 读取指定设置项:GET /api/settings?key=auto_task */
export async function GET(req: Request) {
  const key = new URL(req.url).searchParams.get("key");
  if (!key || !SETTING_KEYS.includes(key as SettingKey)) {
    return NextResponse.json({ error: "未知的设置项" }, { status: 400 });
  }
  return NextResponse.json({ value: readSetting(key as SettingKey) });
}

/** 保存设置项:PUT /api/settings { key, value } */
export async function PUT(req: Request) {
  const body = (await req.json().catch(() => null)) as { key?: string; value?: unknown } | null;
  const key = body?.key;
  if (!key || !SETTING_KEYS.includes(key as SettingKey) || body?.value === undefined) {
    return NextResponse.json({ error: "参数不合法" }, { status: 400 });
  }
  const value = JSON.stringify(body.value);
  if (value.length > 100_000) return NextResponse.json({ error: "配置过大" }, { status: 400 });
  setSetting(key, value);
  return NextResponse.json({ ok: true });
}