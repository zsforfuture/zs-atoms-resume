import { NextResponse } from "next/server";
import { createGroup, listGroups, listProjects } from "@/server/repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 历史分组 + 全部项目(前端按 group_id 归类) */
export async function GET() {
  return NextResponse.json({ groups: listGroups(), projects: listProjects() });
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { name?: string };
  const name = body.name?.trim();
  if (!name) return NextResponse.json({ error: "分组名称不能为空" }, { status: 400 });
  if (name.length > 20) return NextResponse.json({ error: "分组名称过长(上限 20 字)" }, { status: 400 });
  return NextResponse.json({ group: createGroup(name) }, { status: 201 });
}