import { NextResponse } from "next/server";
import { publish } from "@/server/events";
import {
  addMessage,
  getAppVersion,
  getProject,
  readAppVersionFiles,
  restoreAppVersion,
  toVersionMeta,
} from "@/server/repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 按版本读取文件全集(浏览历史版本,只读;不经 DB 当前 app_files) */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string; vid: string }> }) {
  const { id, vid } = await ctx.params;
  const project = getProject(id);
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 });
  const version = getAppVersion(vid);
  if (!version || version.project_id !== id) {
    return NextResponse.json({ error: "版本不存在或不属于该项目" }, { status: 404 });
  }
  return NextResponse.json({ version: toVersionMeta(version), files: readAppVersionFiles(vid) });
}

/** 回退到指定版本:守卫运行中状态(restoreAppVersion 内含),恢复后推送 files/message(SSE 已订阅,预览与目录树即时刷新) */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string; vid: string }> }) {
  const { id, vid } = await ctx.params;
  const project = getProject(id);
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 });
  const version = getAppVersion(vid);
  if (!version || version.project_id !== id) {
    return NextResponse.json({ error: "版本不存在或不属于该项目" }, { status: 404 });
  }

  let files;
  try {
    files = restoreAppVersion(id, vid);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "回退失败" }, { status: 409 });
  }
  const message = addMessage(id, "system", `⏪ 已回退到版本「${version.title}」(恢复 ${files.length} 个文件)`);
  publish(id, { kind: "files", files });
  publish(id, { kind: "message", message });
  return NextResponse.json({ files, version });
}