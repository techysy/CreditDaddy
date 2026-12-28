#!/bin/bash
# CreditDaddy Linux 服务器版启动脚本
# 用法: ./start.sh [端口] [监听地址]
#   ./start.sh                    → 前台启动，端口 47860，监听 127.0.0.1
#   ./start.sh 20128              → 端口 20128
#   ./start.sh 20128 0.0.0.0      → 监听所有网卡（局域网可访问；务必同时配 CREDITDADDY_PASSWORD）
# 默认前台运行（Ctrl+C 退出）；后台运行请用 systemd（见 README-LINUX.md）或 creditdaddy start。

set -euo pipefail

# 脚本所在目录即包根（start.sh 与 bin/ 同级），用 readlink -f 解析软链后的绝对路径，
# 保证从任何工作目录调用都定位到正确的包根。
APP_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
PORT="${1:-${PORT:-47860}}"
HOST="${2:-${HOST:-127.0.0.1}}"

# 数据目录：$CREDITDADDY_HOME，默认 ~/.creditdaddy
export CREDITDADDY_HOME="${CREDITDADDY_HOME:-$HOME/.creditdaddy}"

# Node 版本要求（package.json engines: >=20）。不捆绑运行时，用系统自带的 node。
if ! command -v node >/dev/null 2>&1; then
  echo "✗ 未找到 node。请先安装 Node.js >= 20（Debian/Ubuntu: apt install nodejs；或用 nvm），再运行本脚本。" >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "✗ node 版本 $(node --version) 过低，需要 >= 20。" >&2
  exit 1
fi

if [ "$HOST" = "0.0.0.0" ] && [ -z "${CREDITDADDY_PASSWORD:-}" ]; then
  echo "⚠ 监听 0.0.0.0 且未设置 CREDITDADDY_PASSWORD —— 账号接口与面板仅对本机开放（非本机请求一律拒绝），需要从局域网访问请先设置访问密钥。" >&2
fi

echo "CreditDaddy $(node -p "require('$APP_DIR/package.json').version") 启动中…"
echo "  包目录：$APP_DIR"
echo "  数据目录：$CREDITDADDY_HOME"
echo "  面板：http://$HOST:$PORT"
exec node "$APP_DIR/bin/creditdaddy.js" daemon --port "$PORT" --host "$HOST"
