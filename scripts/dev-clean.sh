#!/usr/bin/env bash
# npm run dev 的 predev 钩子:启动前清理占用目标端口的旧 next 进程,
# 防止「僵尸 next-server 占住端口导致 Next 自动换端口/新实例异常」。
# - 只清理 next 相关进程,同端口的其他服务不受影响
# - 仅匹配 LISTEN 状态的进程,避免误伤连到该端口的客户端(如浏览器)
# - 端口由 PORT 环境变量控制(与 next dev 一致,默认 3000)
set -u

PORT="${PORT:-3000}"

list_next_listeners() {
  lsof -ti :"$PORT" -sTCP:LISTEN 2>/dev/null || true
}

clean() {
  local pid cmd
  for pid in $(list_next_listeners); do
    cmd=$(ps -p "$pid" -o command= 2>/dev/null || true)
    case "$cmd" in
      *next-server*|*next\ dev*|*next\ start*|*next-dist*)
        echo "[dev-clean] 发现旧 next 进程 $pid 占用端口 $PORT,发送 SIGTERM"
        kill "$pid" 2>/dev/null || true
        ;;
      *)
        echo "[dev-clean] 端口 $PORT 被非 next 进程占用($cmd),跳过清理"
        ;;
    esac
  done

  sleep 1

  # 温柔退出未果则强杀
  for pid in $(list_next_listeners); do
    cmd=$(ps -p "$pid" -o command= 2>/dev/null || true)
    case "$cmd" in
      *next-server*|*next\ dev*|*next\ start*|*next-dist*)
        echo "[dev-clean] 旧进程 $pid 未退出,强制结束"
        kill -9 "$pid" 2>/dev/null || true
        ;;
    esac
  done
}

clean
exit 0