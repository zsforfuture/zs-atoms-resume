import type { WebContainer } from "@webcontainer/api";
import type { AppFile } from "@/lib/types";
import { buildFileSystemTree, detectRunner } from "./fs";

/**
 * 可插拔沙箱运行时抽象:当前实现为浏览器内 WebContainers,
 * 未来若迁移 E2B 等云端沙箱,只需实现同一接口并替换 Provider 中的工厂。
 * 本文件仅在客户端动态 import,严禁在服务端执行。
 */

export interface SandboxCallbacks {
  /** spawn 输出行流(install/dev server/静态服务器) */
  onLog: (line: string) => void;
  /** server-ready:dev server / 静态服务器就绪的预览 URL */
  onUrl: (url: string) => void;
}

export interface SandboxRuntime {
  readonly name: string;
  /** 环境是否支持(跨域隔离 + 安全上下文 + 浏览器能力) */
  isSupported(): boolean;
  start(files: AppFile[], callbacks: SandboxCallbacks): Promise<void>;
  writeFile(path: string, contents: string): Promise<void>;
  stop(): Promise<void>;
}

/** 最小进程视图,避免强依赖包内导出类型 */
interface RunningProcess {
  exit: Promise<number>;
  kill(): void;
}

/** 无 package.json 场景注入的零依赖静态服务器(node:http) */
const STATIC_SERVER_SCRIPT = `import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".md": "text/plain; charset=utf-8",
};

const PORT = Number(process.env.PORT || 3000);
const server = createServer(async (req, res) => {
  try {
    let rel = normalize(decodeURIComponent(new URL(req.url, "http://localhost").pathname)).replace(/^[/\\\\]+/, "");
    if (!rel || rel === "." || rel.endsWith("/")) rel += "index.html";
    const data = await readFile(join(process.cwd(), rel));
    res.writeHead(200, { "Content-Type": MIME[extname(rel)] ?? "application/octet-stream" });
    res.end(data);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
  }
});

server.listen(PORT, () => console.log("[sandbox] static server ready on port " + PORT));
`;

export class WebContainersRuntime implements SandboxRuntime {
  readonly name = "webcontainer";

  private instance: WebContainer | null = null;
  private serverProc: RunningProcess | null = null;

  isSupported(): boolean {
    if (typeof window === "undefined") return false;
    // 跨域隔离是 WebContainers 启动前提(next.config.mjs 已注入 COEP/COOP)
    if (typeof crossOriginIsolated === "undefined" || !crossOriginIsolated) return false;
    return typeof SharedArrayBuffer !== "undefined";
  }

  async start(files: AppFile[], callbacks: SandboxCallbacks): Promise<void> {
    await this.stop();
    const { WebContainer } = await import("@webcontainer/api");

    callbacks.onLog("正在启动浏览器沙箱…");
    const instance = await WebContainer.boot();
    this.instance = instance;

    callbacks.onLog(`挂载 ${files.length} 个文件…`);
    await instance.mount(buildFileSystemTree(files));

    const handleUrl = (_port: number, url?: string) => {
      callbacks.onUrl(url ?? `http://localhost:${_port}`);
    };
    instance.on("server-ready", handleUrl as (port: number, url: string) => void);

    const mode = detectRunner(files);
    if (mode === "dev") {
      callbacks.onLog("检测到 package.json,安装依赖(npm install)…");
      await this.spawn("npm", ["install"], callbacks);
      callbacks.onLog("启动 dev server(npm run dev)…");
      this.serverProc = await this.spawnProc("npm", ["run", "dev"], callbacks);
    } else {
      callbacks.onLog("无构建配置,注入内置静态服务器…");
      await instance.fs.writeFile("server.mjs", STATIC_SERVER_SCRIPT);
      this.serverProc = await this.spawnProc("node", ["server.mjs"], callbacks);
    }
  }

  async writeFile(path: string, contents: string): Promise<void> {
    if (!this.instance) return;
    await this.instance.fs.writeFile(path, contents);
  }

  async stop(): Promise<void> {
    try {
      this.serverProc?.kill();
    } catch {
      /* 进程可能已退出 */
    }
    this.serverProc = null;
    if (this.instance) {
      try {
        this.instance.teardown();
      } catch {
        /* teardown 幂等,忽略重复释放 */
      }
      this.instance = null;
    }
  }

  /** 等待子进程完全退出(如 npm install),stdout/stderr 逐行转发 */
  private async spawn(cmd: string, args: string[], callbacks: SandboxCallbacks): Promise<void> {
    const proc = await this.spawnProc(cmd, args, callbacks);
    const code = await proc.exit;
    if (code !== 0) throw new Error(`${cmd} ${args.join(" ")} 退出码 ${code}`);
  }

  private async spawnProc(cmd: string, args: string[], callbacks: SandboxCallbacks): Promise<RunningProcess> {
    if (!this.instance) throw new Error("沙箱尚未启动");
    const proc = await this.instance.spawn(cmd, args);
    void proc.output
      .pipeTo(
        new WritableStream<string>({
          write(data) {
            for (const line of data.split("\n")) {
              const t = line.trim();
              if (t) callbacks.onLog(t);
            }
          },
        })
      )
      .catch(() => {});
    return proc;
  }
}