/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // SQLite 使用 Node 内置 node:sqlite,仅运行于 Node.js runtime
  // pdf-parse(pdfjs)/mammoth 含 worker 与二进制资源,保持 Node 原生加载,不经 webpack 打包
  serverExternalPackages: ["pdf-parse", "pdfjs-dist", "mammoth"],
  // WebContainers 沙箱运行前提:启用 SharedArrayBuffer 所需的跨域隔离
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
