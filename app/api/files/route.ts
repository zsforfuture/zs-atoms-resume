import { NextResponse } from "next/server";
import { parseAttachment } from "@/server/attachments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const MAX_FILES = 5;

/** 上传并解析任务附件(multipart,字段 files 可多选);不落库,解析文本随任务创建提交 */
export async function POST(req: Request) {
  const form = await req.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "请求格式错误" }, { status: 400 });

  const files = form.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
  if (!files.length) return NextResponse.json({ error: "未收到文件" }, { status: 400 });
  if (files.length > MAX_FILES) return NextResponse.json({ error: `一次最多上传 ${MAX_FILES} 个文件` }, { status: 400 });

  const results = [];
  for (const file of files) {
    if (file.size > MAX_FILE_SIZE) {
      results.push({ name: file.name, size: file.size, error: "文件超过 10MB 上限" });
      continue;
    }
    try {
      const buf = Buffer.from(await file.arrayBuffer());
      results.push(await parseAttachment(file.name, file.type, buf));
    } catch (err) {
      results.push({
        name: file.name,
        size: file.size,
        error: err instanceof Error ? err.message : "解析失败",
      });
    }
  }

  return NextResponse.json({ files: results });
}