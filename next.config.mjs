/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // SQLite 使用 Node 内置 node:sqlite,仅运行于 Node.js runtime
  serverExternalPackages: [],
};

export default nextConfig;
