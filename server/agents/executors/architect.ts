import { generateCode, makeArchitecture } from "../engine";
import type { Executor } from "../machine/types";

/** 架构师:输出 File Tree Plan 与技术方案(架构先行:预生成工程文件集以引用其结构) */
export const architectExecutor: Executor = {
  role: "architect",
  async run(ctx) {
    const files = generateCode(ctx.spec);
    const arch = makeArchitecture(ctx.spec, files);
    return {
      artifact: {
        type: "architecture",
        title: `技术方案 · ${ctx.spec.appName}`,
        content: ctx.feedback ? `> 📝 修订意见:${ctx.feedback}\n\n${arch}` : arch,
      },
      summary: `技术方案确定:React + TSX 工程共规划 ${files.length} 个文件,双模式预览,等待确认。`,
    };
  },
};