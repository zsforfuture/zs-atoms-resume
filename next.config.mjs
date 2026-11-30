/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // SQLite 使用 Node 内置 node:sqlite,仅运行于 Node.js runtime
  serverExternalPackages: [],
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
