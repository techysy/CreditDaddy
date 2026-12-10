#!/bin/bash
# CreditDaddy Linux 服务器版停止脚本
# 通过数据目录里的 daemon.json 记录找到后台实例并优雅停止。
# 用法: ./stop.sh   （找不到实例时输出提示，不报错退出）

set -euo pipefail

APP_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
export CREDITDADDY_HOME="${CREDITDADDY_HOME:-$HOME/.creditdaddy}"

if ! command -v node >/dev/null 2>&1; then
  echo "✗ 未找到 node，无法执行停止逻辑。若实例是手工启动的，请找到对应 node 进程结束它。" >&2
  exit 1
fi

node "$APP_DIR/bin/creditdaddy.js" stop || {
  echo "· 没有检测到正在运行的 CreditDaddy 实例（或状态文件已清理）。"
}
