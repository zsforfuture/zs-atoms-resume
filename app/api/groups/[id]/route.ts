import { NextResponse } from "next/server";
import { deleteGroup, getGroup, renameGroup } from "@/server/repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  if (!getGroup(id)) return NextResponse.json({ error: "分组不存在" }, { status: 404 });
  const body = (await req.json().catch(() => ({}))) as { name?: string };
  const name = body.name?.trim();
  if (!name) return NextResponse.json({ error: "分组名称不能为空" }, { status: 400 });
  if (name.length > 20) return NextResponse.json({ error: "分组名称过长(上限 20 字)" }, { status: 400 });
  return NextResponse.json({ group: renameGroup(id, name) });
}

/** 删除分组:组内项目自动移回未分组 */
export async function DELETE(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  if (!getGroup(id)) return NextResponse.json({ error: "分组不存在" }, { status: 404 });
  deleteGroup(id);
  return NextResponse.json({ ok: true });
}