import { makeDesign } from "../engine";
import type { Executor } from "../machine/types";

/** 产品经理:规划功能与页面,输出设计方案(确定性规则引擎,融合人工修订反馈) */
export const pmExecutor: Executor = {
  role: "pm",
  async run(ctx) {
    const design = makeDesign(ctx.spec);
    return {
      artifact: {
        type: "design",
        title: `设计方案 · ${ctx.spec.appName}`,
        content: ctx.feedback ? `> 📝 修订意见:${ctx.feedback}\n\n${design}` : design,
      },
      summary: `设计方案就绪:主色 ${ctx.spec.accentName},${ctx.spec.features.length} 项 P0 功能已排定。`,
    };
  },
};