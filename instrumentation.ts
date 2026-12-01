/** Next.js 服务端启动钩子:先恢复运行账本,再注册自动任务调度器 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { recoverRunsAtStartup } = await import("./server/agents/machine/runner");
    await recoverRunsAtStartup();
    const { ensureAutoScheduler } = await import("./server/autoScheduler");
    ensureAutoScheduler();
  }
}
