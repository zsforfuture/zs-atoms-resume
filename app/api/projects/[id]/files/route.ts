import { NextResponse } from "next/server";
import { deleteAppFile, getProject, upsertAppFile } from "@/server/repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_FILE_SIZE = 512 * 1024; // 512KB,防大文件撑爆 SQLite

/** 路径校验:归一化后必须仍是项目内相对路径,禁止逃逸与非法字符 */
function sanitizePath(input: string): string | null {
  const path = input.trim().replace(/\\/g, "/");
  if (!path || path.startsWith("/") || path.includes("..") || path.includes("\0")) return null;
  // 不允许隐藏入口:校验后必须以字母数字/中点/下划线开头,且不包含空白控制符
  if (!/^[\w.\-][\w.\-\s/]*$/.test(path)) return null;
  const parts = path.split("/").filter(Boolean);
  if (parts.length === 0 || parts.length > 12 || parts.some((p) => p.length > 80)) return null;
  return parts.join("/");
}

/** 文件内容写入(PUT 存在即覆盖,POST 仅新建,均返回最新文件列表) */
export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const project = getProject(id);
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 });

  const body = (await req.json().catch(() => ({}))) as { path?: string; content?: string };
  const path = body.path !== undefined ? sanitizePath(body.path) : null;
  if (!path) return NextResponse.json({ error: "文件路径不合法" }, { status: 400 });
  if (typeof body.content !== "string") return NextResponse.json({ error: "文件内容不能为空" }, { status: 400 });
  if (body.content.length > MAX_FILE_SIZE) {
    return NextResponse.json({ error: `文件超过 ${MAX_FILE_SIZE / 1024}KB 上限` }, { status: 413 });
  }

  const files = upsertAppFile(id, path, body.content);
  return NextResponse.json({ files, saved: { path, updated_at: files.find((f) => f.path === path)?.updated_at } });
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return PUT(req, ctx);
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const project = getProject(id);
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 });

  const url = new URL(req.url);
  const path = sanitizePath(url.searchParams.get("path") ?? "");
  if (!path) return NextResponse.json({ error: "文件路径不合法" }, { status: 400 });

  const files = deleteAppFile(id, path);
  return NextResponse.json({ files });
}