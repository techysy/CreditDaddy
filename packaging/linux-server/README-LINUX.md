# CreditDaddy Linux 服务器版（1.8.7）

自包含的 Linux 服务器包，**不依赖 npm、不联网安装任何东西**：解压即跑，面板、API、每日签到调度器都在里面。

## 目录结构

```
linux-server/
├── start.sh          启动脚本（前台）
├── stop.sh           停止脚本
├── creditdaddy.service  systemd 单元（开机自启用）
├── README-LINUX.md   本说明
├── bin/creditdaddy.js   CLI + 守护进程入口
├── src/                服务端源码（daemon / 签到调度 / 各产品线客户端）
├── package.json        版本与元信息（运行时零外部依赖，不需要 node_modules）
├── build.json          构建身份（commit / 构建时间，/api/status.build 用）
├── announcements.json  公告兜底数据
├── README.md / CHANGELOG*.md
```

## 环境要求

- **Node.js ≥ 20**（只要求这一个，包内不捆绑运行时，用系统自带的 node）。
  - Debian / Ubuntu：`sudo apt install nodejs`（版本不够时用 NodeSource 源或 nvm 装 20+）
  - CentOS / Rocky：`sudo dnf install nodejs` 或 nvm
- 无需 npm install、无需任何网络依赖。

## 快速开始

```bash
tar xzf creditdaddy-1.8.7-linux-server.tar.gz
cd creditdaddy-1.8.7-linux-server

# 前台启动（Ctrl+C 停止）
./start.sh

# 自定义端口 / 监听地址
./start.sh 20128
./start.sh 20128 0.0.0.0    # 局域网可访问：务必同时配访问密钥
```

启动后打开面板：**http://127.0.0.1:47860**（端口以启动输出为准）。

## 数据目录

默认 `~/.creditdaddy/`（accounts.json / state.json / settings.json / daemon.json / 日志归档）。
用环境变量改位置（迁移或多实例时用）：

```bash
export CREDITDADDY_HOME=/data/creditdaddy   # 建议放独立数据盘
```

## 端口与访问密钥

- 默认端口 **47860**，默认只监听 `127.0.0.1`（本机访问）。
- 要局域网/外网访问：`./start.sh 20128 0.0.0.0`，并设置访问密钥；不设密钥时非本机请求一律拒绝（只监听了不等于开放）：

```bash
export CREDITDADDY_PASSWORD='你的强口令'   # 面板访问密码，与桌面版「面板访问密码」同口径
./start.sh 20128 0.0.0.0
```

## 开机自启（systemd，推荐）

```bash
sudo cp creditdaddy.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now creditdaddy

systemctl status creditdaddy     # 状态
journalctl -u creditdaddy -f     # 日志
sudo systemctl stop creditdaddy  # 停止
```

systemd 单元里的 `WorkingDirectory` / `ExecStart` 指向解压后的包目录，`Environment=CREDITDADDY_HOME` 指向数据目录，按实际安装路径改这三处即可。
单元自带一组进程沙箱选项（`NoNewPrivileges` / `ProtectSystem=full` / `PrivateTmp` 等），单元文件里有逐项说明；建议再取消注释 `User=creditdaddy` 以独立用户运行（先 `useradd` 并 `chown` 数据目录）。

## 账号管理（不依赖面板，命令行也行）

守护进程跑起来后，账号操作建议在面板里做（避免双进程写同一份账号文件）。
没有守护进程时（比如刚部署、还没起服务）可用 CLI 直接管理：

```bash
node bin/creditdaddy.js add <token>          # 添加账号（面板未起时用）
node bin/creditdaddy.js list                 # 查看账号
node bin/creditdaddy.js checkin              # 立即领取（面板未起时用）
node bin/creditdaddy.js export out.json --password 口令   # 导出（与 10router 互通）
node bin/creditdaddy.js import in.json --password 口令    # 导入
node bin/creditdaddy.js help                 # 全部命令
```

> 守护进程在跑时，add / checkin / import 等命令会拒绝执行并提示改用面板——防止两个进程同时写账号文件互相覆盖。

## 升级

1. `./stop.sh` 或 `sudo systemctl stop creditdaddy`
2. 备份数据目录（`cp -r ~/.creditdaddy ~/.creditdaddy.bak`）
3. 用新包替换整个目录，重新执行上面的启动/自启步骤。

## 与桌面版 / fnOS 版的关系

本包是纯服务端：只有守护进程 + Web 面板，没有 Electron 壳、托盘、自动更新（这些只在桌面版里）。数据文件与桌面版、fnOS 版互通，可以同一份 `~/.creditdaddy` 数据在三种形态间迁移。
