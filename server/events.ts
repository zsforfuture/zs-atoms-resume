import { EventEmitter } from "node:events";
import type { ServerEvent } from "@/lib/types";

/** 进程内事件总线:Agent 流水线发布,SSE 路由订阅(VPS 单进程模型) */

const globalForBus = globalThis as unknown as { __atomsBus?: EventEmitter };

export function getBus(): EventEmitter {
  if (!globalForBus.__atomsBus) {
    const bus = new EventEmitter();
    bus.setMaxListeners(0);
    globalForBus.__atomsBus = bus;
  }
  return globalForBus.__atomsBus;
}

export function publish(projectId: string, event: ServerEvent) {
  getBus().emit(`p:${projectId}`, event);
}

export function subscribe(projectId: string, handler: (event: ServerEvent) => void): () => void {
  const channel = `p:${projectId}`;
  getBus().on(channel, handler);
  return () => getBus().off(channel, handler);
}
