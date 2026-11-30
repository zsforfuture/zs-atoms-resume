import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Atoms Demo — 一句话,一支 AI 团队",
  description: "多智能体驱动的应用生成平台:输入想法,AI 团队按 SOP 协作,分钟级生成可运行的应用。",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
