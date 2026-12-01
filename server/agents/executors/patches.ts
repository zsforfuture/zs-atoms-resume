/**
 * 最小 diff 编辑协议(纯函数模块,零新增依赖):
 * - 工程师对既有文件让 LLM 输出统一 diff hunks,由本模块解析(parsePatchResponse)并确定性应用(applyUnifiedHunks);
 * - 模型不遵循协议时,looksLikePatch 返回 false / parsePatchResponse 返回 null,调用方回退 legacy 整文件路径;
 * - 应用失败抛 PatchError(含 hunk 序号与定位提示),供工程师自纠重试注入反馈。
 */

export interface PatchHunkLine {
  type: "context" | "removal" | "addition";
  /** 该行内容(不含 - / + / 空格前缀) */
  text: string;
}

export interface PatchHunk {
  /** 原始 hunk 头(如 @@ -12,3 +12,4 @@),仅用于错误提示与纯新增退化定位 */
  header: string;
  oldStart: number;
  newStart: number;
  lines: PatchHunkLine[];
}

export interface FilePatch {
  path: string;
  hunks: PatchHunk[];
}

/** patch 解析/应用失败;调用方转为 ExecError 注入自纠反馈或回退 legacy 整文件路径 */
export class PatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PatchError";
  }
}

/** 注入工程师 prompt 的 diff 格式说明(与 CODE_SYSTEM、per-file 指令拼接使用) */
export const PATCH_GUIDE = `本次对既有文件输出最小改动 diff,严格使用统一 diff hunk 格式:
--- FILE: src/App.tsx ---
\`\`\`diff
@@ -12,3 +12,4 @@
 保留的上下文行
-被删除的行
+替换成的新行
\`\`\`
规则:①每个 hunk 以 @@ 开头,hunk 内 - 表示删除、+ 表示新增、空格前缀为上下文行;②上下文行必须逐字来自当前文件内容,每个 hunk 至少带 1 行上下文用于定位;③只改与本次目标相关的代码段,禁止重写无关片段;④一个文件可包含多个 hunk,按从上到下的顺序排列。`;

/** 判定响应是否成 patch 形态:存在 @@ 行号头,且至少一行 +/- 改动行 */
export function looksLikePatch(content: string): boolean {
  return /^@@\s+-\d+/m.test(content) && /^[+-](?!\+|-)/m.test(content);
}

/** 截断展示匹配失败的上下文(前 3 行、每行 60 字),用于自纠反馈 */
function describeExpected(expected: string[]): string {
  return expected
    .slice(0, 3)
    .map((line) => (line.length > 60 ? `${line.slice(0, 60)}…` : line))
    .join(" \\n ");
}

/** 由 hunk 头解析 oldStart/newStart(1-based;解析失败按 0 处理,不作为硬校验) */
function parseHunkNumbers(header: string): { oldStart: number; newStart: number } {
  const match = header.match(/^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/);
  return match ? { oldStart: Number(match[1]), newStart: Number(match[2]) } : { oldStart: 0, newStart: 0 };
}

/** 把 hunk 原始行拆解为 上下文/删除/新增 三元组;前缀缺失时宽容按上下文处理 */
function buildHunk(header: string, body: string[], index: number): PatchHunk {
  const lines: PatchHunkLine[] = [];
  for (const raw of body) {
    if (raw === "\\ No newline at end of file") continue;
    if (raw.startsWith("-")) lines.push({ type: "removal", text: raw.slice(1) });
    else if (raw.startsWith("+")) lines.push({ type: "addition", text: raw.slice(1) });
    else lines.push({ type: "context", text: raw.startsWith(" ") ? raw.slice(1) : raw });
  }
  if (!lines.length) throw new PatchError(`第 ${index + 1} 个 hunk(${header})没有任何内容行`);
  return { header, ...parseHunkNumbers(header), lines };
}

/** 从一段文本中提取 hunks(代码围栏作为 hunk 终止符,围栏之后的内容忽略,避免混入说明文字) */
function extractHunks(section: string): PatchHunk[] {
  const hunks: PatchHunk[] = [];
  let current: { header: string; body: string[] } | null = null;
  for (const line of section.split("\n")) {
    if (/^```/.test(line)) {
      if (current) {
        hunks.push(buildHunk(current.header, current.body, hunks.length));
        current = null;
      }
      continue;
    }
    if (/^@@\s+-\d+/.test(line.trim())) {
      if (current) hunks.push(buildHunk(current.header, current.body, hunks.length));
      current = { header: line.trim(), body: [] };
      continue;
    }
    current?.body.push(line);
  }
  if (current) hunks.push(buildHunk(current.header, current.body, hunks.length));
  return hunks;
}

/**
 * 解析 LLM 的 patch 响应:
 * - 带 `--- FILE: path ---` 标记 → 按文件分片解析,路径必须属于 targets(否则 PatchError);
 * - 无标记且 targets 唯一 → 整个响应视作该文件的 patch;
 * - 非 patch 形态 / 无法归属 → 返回 null(调用方走 legacy 整文件路径)。
 */
export function parsePatchResponse(raw: string, targets: string[]): Map<string, FilePatch> | null {
  const text = raw.replace(/\r\n/g, "\n");
  if (!looksLikePatch(text)) return null;
  const targetSet = new Set(targets);
  const patches = new Map<string, FilePatch>();

  const marker = /^---\s+FILE:\s*(.+?)\s+---\s*$/gm;
  const matches = [...text.matchAll(marker)];
  if (matches.length) {
    const starts = matches.map((match) => match.index ?? 0);
    // FILE 标记前的说明文字可容忍;含 hunks 则无法归属文件,按协议失败处理
    if (looksLikePatch(text.slice(0, starts[0]))) {
      throw new PatchError("patch 响应在首个 FILE 标记之前存在无法归属的 hunk 内容");
    }
    matches.forEach((match, index) => {
      const path = match[1].trim();
      if (!targetSet.has(path)) throw new PatchError(`patch 响应包含非目标文件 ${path}`);
      const end = index + 1 < starts.length ? starts[index + 1] : text.length;
      // 注意不能用 split(marker):捕获组会插入结果数组导致分片错位,按 index 切片
      const body = text.slice((match.index ?? 0) + match[0].length, end);
      const hunks = extractHunks(body);
      const existing = patches.get(path);
      if (existing) existing.hunks.push(...hunks);
      else patches.set(path, { path, hunks });
    });
    return patches;
  }

  if (targets.length !== 1) return null;
  const hunks = extractHunks(text);
  if (!hunks.length) return null;
  patches.set(targets[0], { path: targets[0], hunks });
  return patches;
}

/**
 * 在 original 上顺序应用 hunks:
 * - 每个 hunk 的「上下文+删除行」序列须在当前(实时更新后)内容上唯一匹配;
 * - 匹配 0 处或 >1 处均抛 PatchError(含 hunk 序号与上下文摘录),交由自纠反馈;
 * - 纯新增 hunk(无上下文)退化为按 oldStart 插入行。
 */
export function applyUnifiedHunks(original: string, hunks: PatchHunk[]): string {
  const hadTrailingNewline = original.endsWith("\n");
  const lines = original.split("\n");
  if (hadTrailingNewline && lines[lines.length - 1] === "") lines.pop();

  for (let index = 0; index < hunks.length; index++) {
    const hunk = hunks[index];
    const expected = hunk.lines.filter((line) => line.type !== "addition").map((line) => line.text);
    const replacement = hunk.lines.filter((line) => line.type !== "removal").map((line) => line.text);

    if (expected.length === 0) {
      const pos = Math.max(0, Math.min(hunk.oldStart - 1, lines.length));
      lines.splice(pos, 0, ...replacement);
      continue;
    }

    let matchedAt = -1;
    for (let i = 0; i + expected.length <= lines.length; i++) {
      let ok = true;
      for (let j = 0; j < expected.length; j++) {
        if (lines[i + j] !== expected[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        matchedAt = i;
        break;
      }
    }
    if (matchedAt < 0) {
      throw new PatchError(
        `第 ${index + 1} 个 hunk(${hunk.header})上下文无法匹配当前文件:${describeExpected(expected)}`
      );
    }
    // 唯一性校验:存在第二处匹配说明上下文过短,需补充更长定位
    for (let i = matchedAt + 1; i + expected.length <= lines.length; i++) {
      let ok = true;
      for (let j = 0; j < expected.length; j++) {
        if (lines[i + j] !== expected[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        throw new PatchError(`第 ${index + 1} 个 hunk(${hunk.header})上下文在多处重复,请补充更长的上下文行定位`);
      }
    }
    lines.splice(matchedAt, expected.length, ...replacement);
  }

  return lines.join("\n") + (hadTrailingNewline ? "\n" : "");
}

/** summary 用:统计单个文件 patch 的增减行,如 src/App.tsx(-3+12 行) */
export function summarizePatch(path: string, hunks: PatchHunk[]): string {
  const removed = hunks.reduce((sum, hunk) => sum + hunk.lines.filter((line) => line.type === "removal").length, 0);
  const added = hunks.reduce((sum, hunk) => sum + hunk.lines.filter((line) => line.type === "addition").length, 0);
  return `${path}(-${removed}+${added} 行)`;
}