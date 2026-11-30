import { NextResponse } from "next/server";
import { MODEL_CATALOG, toModelView } from "@/lib/models";
import { getSelectedModelId, setSelectedModelId } from "@/server/llm/selection";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 模型目录(预置,不可添加)+ 当前选中项 */
export async function GET() {
  return NextResponse.json({
    models: MODEL_CATALOG.map(toModelView),
    selected: getSelectedModelId(),
  });
}

/** 切换当前模型 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { id?: string };
  try {
    if (!body.id) throw new Error("未知模型");
    setSelectedModelId(body.id);
    return NextResponse.json({ selected: getSelectedModelId() });
  } catch {
    return NextResponse.json({ error: "未知模型" }, { status: 400 });
  }
}
