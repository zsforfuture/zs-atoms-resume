/** Next.js 服务端启动钩子:注册自动任务调度器(单进程,幂等) */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { ensureAutoScheduler } = await import("./server/autoScheduler");
    ensureAutoScheduler();
  }
}