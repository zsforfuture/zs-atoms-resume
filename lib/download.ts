import { zipSync, strToU8 } from "fflate";
import type { AppFile } from "@/lib/types";

/**
 * 前端打包完整工程为 ZIP 并触发浏览器下载。
 * 纯客户端实现(fflate ~8KB),无需后端参与;下载后 npm install && npm run dev 即可运行。
 */
export function downloadProjectZip(name: string, files: AppFile[]): void {
  const entries: Record<string, Uint8Array> = {};
  for (const f of files) {
    entries[f.path] = strToU8(f.content);
  }
  const zipped = zipSync(entries, { level: 6 });
  const blob = new Blob([zipped.buffer as ArrayBuffer], { type: "application/zip" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name}.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // 延迟回收,确保浏览器已开始下载
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}