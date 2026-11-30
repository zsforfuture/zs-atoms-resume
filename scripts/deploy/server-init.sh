#!/usr/bin/env bash
# atoms-demo 服务器初始化脚本
# 在服务器上执行,或由本地 scripts/deploy/deploy.sh init 通过 SSH 远程执行
# 完成:系统依赖 -> Node 22 LTS -> npm 镜像 -> PM2 -> 部署目录 -> .env.local
set -euo pipefail

REMOTE_DIR="${REMOTE_DIR:-/opt/atoms}"
APP_PORT="${APP_PORT:-3000}"

echo "==> [1/6] 安装系统依赖 curl/git/rsync"
if command -v apt-get >/dev/null 2>&1; then
  # Debian/Ubuntu 系
  sudo apt update
  sudo apt install -y curl git rsync psmisc
elif command -v dnf >/dev/null 2>&1; then
  # RHEL/CentOS/Alibaba Cloud Linux 系
  sudo dnf install -y curl git rsync psmisc
else
  echo "错误: 无法识别的包管理器(仅支持 apt/dnf 系发行版)" >&2
  exit 1
fi

echo "==> [2/6] 安装 Node.js 22 LTS(node:sqlite 需 >= 22.13)"
if ! command -v node >/dev/null 2>&1; then
  if command -v apt-get >/dev/null 2>&1; then
    # Debian/Ubuntu 系:nodesource deb 仓库
    curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
    sudo apt install -y nodejs
  else
    # RHEL/CentOS/Alibaba Cloud Linux 系:nodesource rpm 仓库
    curl -fsSL https://rpm.nodesource.com/setup_22.x | sudo bash -
    sudo dnf install -y nodejs
  fi
fi
NODE_MAJOR="$(node -v | sed 's/^v\([0-9]*\)\..*/\1/')"
NODE_MINOR="$(node -v | sed 's/^v[0-9]*\.\([0-9]*\)\..*/\1/')"
if [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -lt 13 ]; }; then
  echo "错误: 需要 Node >= 22.13,当前 $(node -v)" >&2
  exit 1
fi
echo "    当前版本: $(node -v)"

echo "==> [3/6] 配置 npm 阿里云镜像(加速依赖安装)"
npm config set registry https://registry.npmmirror.com

echo "==> [4/6] 安装 PM2 进程守护"
sudo npm i -g pm2

echo "==> [5/6] 创建部署目录 $REMOTE_DIR"
sudo mkdir -p "$REMOTE_DIR"
sudo chown -R "$USER":"$(id -gn)" "$REMOTE_DIR"

echo "==> [6/6] 初始化 .env.local"
if [ -n "${DEEPSEEK_API_KEY:-}" ]; then
  printf 'DEEPSEEK_API_KEY=%s\n' "$DEEPSEEK_API_KEY" > "$REMOTE_DIR/.env.local"
  echo "    已写入 DEEPSEEK_API_KEY"
else
  touch "$REMOTE_DIR/.env.local"
  echo "    未提供 Key(留空也可使用内置引擎),可稍后编辑 $REMOTE_DIR/.env.local"
fi

echo
echo "服务器初始化完成,后续步骤:"
echo "  1) 阿里云安全组放行 TCP $APP_PORT(IP 直连)与 22(部署 SSH)"
echo "  2) 本地执行 scripts/deploy/deploy.sh 完成首次构建部署"
echo "  3) 开机自启: sudo env PATH=\"\$PATH\" pm2 startup systemd -u $USER --hp $HOME && pm2 save"