#!/usr/bin/env bash
# atoms-demo SSH 隧道访问:把服务器应用端口转发到本地 localhost
# 为什么需要: WebContainer 沙箱依赖 Secure Context(跨域隔离),
# localhost 天生满足,浏览器访问 http://公网IP:端口 时不满足,沙箱预览会不可用
# 用法: ./deploy-tunnel.sh  然后浏览器打开 http://localhost:3000
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$SCRIPT_DIR/deploy.env"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "错误: 缺少配置文件 $ENV_FILE" >&2
  echo "请先复制模板并填写: cp $ENV_FILE.example $ENV_FILE" >&2
  exit 1
fi
# shellcheck disable=SC1090
source "$ENV_FILE"

APP_PORT="${APP_PORT:-3000}"
SSH_OPTS=(-o StrictHostKeyChecking=accept-new -p "${SSH_PORT:-22}")
[[ -n "${SSH_KEY:-}" ]] && SSH_OPTS+=(-i "$SSH_KEY")

echo "隧道已建立: http://localhost:$APP_PORT (沙箱预览可用,Ctrl+C 退出)"
ssh "${SSH_OPTS[@]}" -N -L "${APP_PORT}:127.0.0.1:${APP_PORT}" "$SERVER_SSH"