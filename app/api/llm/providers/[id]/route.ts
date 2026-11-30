import { NextResponse } from "next/server";
import { deleteProvider, updateProvider } from "@/server/llm/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as Record<string, string>;
  const provider = updateProvider(id, {
    name: body.name?.trim() || undefined,
    kind: body.kind as never,
    base_url: body.base_url?.trim() || undefined,
    api_key: body.api_key ?? "",
    model: body.model?.trim() || undefined,
  });
  if (!provider) return NextResponse.json({ error: "配置不存在" }, { status: 404 });
  return NextResponse.json({ provider });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!deleteProvider(id)) return NextResponse.json({ error: "配置不存在" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
