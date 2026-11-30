import { NextResponse } from "next/server";
import { createProvider, listSafeProviders } from "@/server/llm/store";
import { PRESETS } from "@/server/llm/providers";
import type { ProviderKind } from "@/server/llm/providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ providers: listSafeProviders() });
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Partial<{
    name: string;
    kind: ProviderKind;
    base_url: string;
    api_key: string;
    model: string;
  }>;

  const kind = body.kind;
  if (!kind || !["openai", "anthropic", "deepseek", "custom"].includes(kind)) {
    return NextResponse.json({ error: "kind 必须是 openai / anthropic / deepseek / custom" }, { status: 400 });
  }
  if (!body.api_key?.trim()) return NextResponse.json({ error: "api_key 不能为空" }, { status: 400 });

  const preset = kind === "custom" ? null : PRESETS[kind];
  const base_url = (body.base_url || preset?.baseUrl || "").trim();
  const model = (body.model || preset?.model || "").trim();
  if (!base_url || !/^https?:\/\//.test(base_url)) {
    return NextResponse.json({ error: "base_url 必须是合法的 http(s) 地址" }, { status: 400 });
  }
  if (!model) return NextResponse.json({ error: "model 不能为空" }, { status: 400 });

  const name = body.name?.trim() || `${preset?.label ?? "自定义"} · ${model}`;
  const provider = createProvider({ name, kind, base_url, api_key: body.api_key.trim(), model });
  return NextResponse.json({ provider }, { status: 201 });
}
