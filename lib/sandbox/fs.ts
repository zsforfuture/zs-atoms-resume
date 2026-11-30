import type { AppFile } from "@/lib/types";

/** 沙箱文件系统工具:AppFile[] ↔ WebContainers 挂载树 ↔ 目录树 UI 数据 */

/** WebContainers mount 要求的嵌套文件树 */
export interface FileSystemTree {
  [name: string]: { directory: FileSystemTree } | { file: { contents: string } };
}

/** 目录树 UI 节点(目录优先、字母排序) */
export interface TreeNode {
  name: string;
  path: string;
  kind: "file" | "dir";
  children?: TreeNode[];
}

/** 运行形态:含 package.json 走 npm 脚本,否则走内置静态服务器 */
export type RunnerMode = "dev" | "static";

function insert(tree: FileSystemTree, parts: string[], contents: string) {
  const [head, ...rest] = parts;
  if (rest.length === 0) {
    tree[head] = { file: { contents } };
    return;
  }
  const existing = tree[head];
  const node = existing && "directory" in existing ? existing : { directory: {} };
  // 同名文件与目录冲突时目录优先(异常数据容错)
  if (!("directory" in tree[head])) tree[head] = node;
  insert(node.directory, rest, contents);
}

export function buildFileSystemTree(files: AppFile[]): FileSystemTree {
  const tree: FileSystemTree = {};
  for (const f of files) {
    const parts = f.path.split("/").filter(Boolean);
    if (parts.length) insert(tree, parts, f.content);
  }
  return tree;
}

function insertNode(nodes: TreeNode[], parts: string[], path: string) {
  const [head, ...rest] = parts;
  const rel = path ? `${path}/${head}` : head;
  let node = nodes.find((n) => n.name === head);
  if (!node) {
    node = rest.length ? { name: head, path: rel, kind: "dir", children: [] } : { name: head, path: rel, kind: "file" };
    nodes.push(node);
  }
  if (rest.length) insertNode(node.children!, rest, rel);
}

/** 目录优先、同级字母序的树结构,供 FileTree 渲染 */
export function buildTree(files: AppFile[]): TreeNode[] {
  const roots: TreeNode[] = [];
  for (const f of files) {
    const parts = f.path.split("/").filter(Boolean);
    if (parts.length) insertNode(roots, parts, "");
  }
  const sortRec = (nodes: TreeNode[]) => {
    nodes.sort((a, b) =>
      a.kind !== b.kind ? (a.kind === "dir" ? -1 : 1) : a.name.localeCompare(b.name, "zh-CN", { numeric: true })
    );
    for (const n of nodes) if (n.children) sortRec(n.children);
  };
  sortRec(roots);
  return roots;
}

/** 有 package.json 且声明 dev/start 脚本 → npm 模式;否则静态模式 */
export function detectRunner(files: AppFile[]): RunnerMode {
  const pkg = files.find((f) => f.path === "package.json");
  if (!pkg) return "static";
  try {
    const json = JSON.parse(pkg.content) as { scripts?: Record<string, string> };
    return json.scripts && (json.scripts.dev || json.scripts.start) ? "dev" : "static";
  } catch {
    return "static";
  }
}

const LANG_BY_EXT: Record<string, string> = {
  html: "html",
  htm: "html",
  css: "css",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  ts: "typescript",
  tsx: "typescript",
  json: "json",
  md: "markdown",
  svg: "xml",
  xml: "xml",
  yml: "yaml",
  yaml: "yaml",
};

export function monacoLanguage(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return LANG_BY_EXT[ext] ?? "plaintext";
}