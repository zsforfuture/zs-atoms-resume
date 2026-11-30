import { getAppFileBySlug, getProjectBySlug } from "@/server/repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 生成应用的真实访问入口:/apps/:slug */
export async function GET(_req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  const project = getProjectBySlug(slug);
  if (!project) return new Response("应用不存在", { status: 404 });

  const file = getAppFileBySlug(slug, "preview.html") ?? getAppFileBySlug(slug, "index.html");
  if (!file) {
    return new Response(`应用尚未生成完毕(状态:${project.status}),请稍后刷新`, { status: 202 });
  }
  return new Response(file.content, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-cache",
    },
  });
}
