#!/usr/bin/env bash
# atoms-demo 一键部署:本地构建 -> rsync 上传 -> 服务器重启 PM2
# 用法:
#   ./deploy.sh init   首次部署前,SSH 远程初始化服务器(装 Node/PM2/目录)
#   ./deploy.sh        构建并部署
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
ENV_FILE="$SCRIPT_DIR/deploy.env"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "错误: 缺少配置文件 $ENV_FILE" >&2
  echo "请先复制模板并填写: cp $ENV_FILE.example $ENV_FILE" >&2
  exit 1
fi
# shellcheck disable=SC1090
source "$ENV_FILE"

if [[ -z "${SERVER_SSH:-}" ]]; then
  echo "错误: deploy.env 中 SERVER_SSH 未配置(格式: 用户名@服务器IP)" >&2
  exit 1
fi

SSH_OPTS=(-o StrictHostKeyChecking=accept-new -p "${SSH_PORT:-22}")
[[ -n "${SSH_KEY:-}" ]] && SSH_OPTS+=(-i "$SSH_KEY")

APP_PORT="${APP_PORT:-3000}"
PM2_NAME="${PM2_NAME:-atoms-demo}"
REMOTE_DIR="${REMOTE_DIR:-/opt/atoms}"

# ---------- 子命令 init:通过 SSH 在服务器上执行初始化脚本 ----------
if [[ "${1:-}" == "init" ]]; then
  echo "==> 通过 SSH 在服务器上执行 scripts/deploy/server-init.sh(需 sudo 权限)"
  ssh "${SSH_OPTS[@]}" "$SERVER_SSH" \
    "REMOTE_DIR='$REMOTE_DIR' DEEPSEEK_API_KEY='${DEEPSEEK_API_KEY:-}' bash -s" \
    < "$SCRIPT_DIR/server-init.sh"
  exit 0
fi

# ---------- 常规部署:构建 + 上传 + 重启 ----------
echo "==> [1/4] 本地 Node 版本: $(node -v)"

echo "==> [2/4] 安装依赖并构建"
cd "$PROJECT_ROOT"
npm ci
npm run build

echo "==> [3/4] 上传构建产物到 $SERVER_SSH:$REMOTE_DIR"
ssh "${SSH_OPTS[@]}" "$SERVER_SSH" "mkdir -p '$REMOTE_DIR'"
RSYNC_SSH="ssh"
for opt in "${SSH_OPTS[@]}"; do RSYNC_SSH+=" $(printf %q "$opt")"; done
rsync -az --delete \
  -e "$RSYNC_SSH" \
  --exclude '.env.local' --exclude 'data/' --exclude 'node_modules/' \
  "$PROJECT_ROOT/.next" \
  "$PROJECT_ROOT/public" \
  "$PROJECT_ROOT/package.json" \
  "$PROJECT_ROOT/package-lock.json" \
  "$SERVER_SSH:$REMOTE_DIR/"

echo "==> [4/4] 服务器安装生产依赖并重启 PM2(进程名: $PM2_NAME)"
# 先停 PM2 释放端口 → 清理 PM2 之外的残留进程 → 再启动,防止残留进程占端口导致新实例反复拉起失败
ssh "${SSH_OPTS[@]}" "$SERVER_SSH" \
  "export PATH=\"\$PATH:/usr/local/bin\"; cd '$REMOTE_DIR' && npm ci --omit=dev && \
   (pm2 describe '$PM2_NAME' >/dev/null 2>&1 && pm2 stop '$PM2_NAME' || true) && \
   (command -v fuser >/dev/null 2>&1 && fuser -k -TERM '$APP_PORT'/tcp 2>/dev/null || true) && sleep 1 && \
   (pm2 describe '$PM2_NAME' >/dev/null 2>&1 && pm2 start '$PM2_NAME' --update-env || \
    pm2 start npm --name '$PM2_NAME' -- start) && pm2 save"

echo
echo "部署完成!"
echo "  IP 直连访问:  http://${SERVER_SSH#*@}:$APP_PORT   (安全组放行 $APP_PORT;此方式下在线沙箱预览不可用)"
echo "  完整功能访问:  bash scripts/deploy/deploy-tunnel.sh 后打开 http://localhost:$APP_PORT (沙箱预览可用)"