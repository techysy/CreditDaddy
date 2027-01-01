<div align="center">

<!-- 反倒卖免费声明：本软件永久免费，付费购买均为倒卖 -->
> **🆓 CreditDaddy 是永久免费开源软件（AGPL-3.0），不售卖、没有付费版。**  
> 唯一官方安装包发布渠道是本仓库的 [GitHub Releases](https://github.com/techysy/CreditDaddy/releases/latest)——如果你在闲鱼、淘宝等任何平台付费购买了本软件，那是倒卖行为，与本项目无关，请立即申请退款并举报卖家。详情、校验与维权指引见 [永久免费开源与反倒卖说明](docs/anti-resale-notice.md)。

<img src="desktop/icon.png" width="92" alt="CreditDaddy">

# CreditDaddy

**AI 编程工具多账号本地管理 · 每日积分自动领取 · 多通道日报与 10Router 协同助手**

支持 Qoder · WorkBuddy / CodeBuddy · QwenWork 千问办公 · ZCode · mirasim · 妙手 · Trae · MiniMax · 讯飞 Loomy · DuMate 百度搭子 · QuWork · AutoClaw 智谱澳龙 · LobsterAI 有道龙虾 · Antigravity 反重力 · 办公小浣熊 · 豆包 · WPS 灵犀 · Meoo 秒悟，以及 Token Harbor / 小米 MiMo / DeepSeek / River AI / ModelScope / LongCat / CrowLLM 网页会话额度监控。

[![Release](https://img.shields.io/github/v/release/techysy/CreditDaddy?label=%E7%89%88%E6%9C%AC&color=2563eb)](https://github.com/techysy/CreditDaddy/releases/latest)
[![CI](https://img.shields.io/github/actions/workflow/status/techysy/CreditDaddy/ci.yml?branch=main&label=CI)](https://github.com/techysy/CreditDaddy/actions/workflows/ci.yml)
[![Downloads](https://img.shields.io/github/downloads/techysy/CreditDaddy/total?label=%E4%B8%8B%E8%BD%BD&color=16a34a)](https://github.com/techysy/CreditDaddy/releases)
[![Platform](https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20fnOS%20%7C%20Docker-6b7280)](#快速安装)
[![Offline npm](https://img.shields.io/badge/%E7%A6%BB%E7%BA%BF%20npm-%20creditdaddy-.tgz-cb3837?logo=npm&logoColor=white)](#方式四离线-npm-包全平台通用)
[![Node](https://img.shields.io/badge/Node.js-%E2%89%A5%2022.5-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![License](https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF-AGPL--3.0-a3552d)](LICENSE)

[界面预览](#界面预览) · [核心亮点](#核心亮点) · [支持清单](#支持站点与渠道速查) · [10Router 集成](#10router-集成) · [快速安装](#快速安装) · [架构](#系统架构) · [HTTP API](#本地-http-api) · [文档](#相关文档与链接) · [致谢](#贡献者致谢) · [咖啡捐赠](#咖啡捐赠)

</div>

> 原名 **QoderDaddy**，v0.3.0 起更名为 CreditDaddy，旧数据目录 `~/.qoderdaddy` 会自动迁移至 `~/.creditdaddy`。  
> 架构参考 [WorkDaddy](https://github.com/babygoton/WorkDaddy)，部分签到能力与 [10Router](https://github.com/techysy/10router) 双向共建。

---

## 界面预览

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dashboard-dark.png">
  <img src="docs/screenshot-dashboard-light.png" width="900" alt="CreditDaddy 仪表盘（悬浮胶囊主题）">
</picture>

<br/>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshot-appearance-glass.png" alt="外观弹窗：9 套主题与跟随系统开关"><br/>
      <sub>毛玻璃主题与外观弹窗（微型预览样张 + 跟随系统开关）</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshot-notify-settings.png" alt="多通道 Webhook 通知与日报设置"><br/>
      <sub>极地蓝主题下的多通道 Webhook 通知与每日日报设置</sub>
    </td>
  </tr>
</table>

<sub>以上界面均由当前面板代码搭配脱敏演示数据渲染，不含任何真实账号、凭据或本机路径。</sub>

</div>

---

## 核心亮点

### 界面与交互
- **悬浮胶囊与 9 套主题**：统一全量 `ap-modal` / `ap-mask` 弹窗视觉与验证码窗外壳，提供亮色、暗色、玻璃浅、玻璃深、狂野派（Neo-Brutalism）、复古暖棕（Gruvbox）、极地蓝（Nord）、紫粉夜（Dracula）及「跟随系统」联动开关；桌面主窗隐藏原生标题栏并按主题透明叠加。
- **高密度工作台**：设置弹窗精简为 3 Tab 紧凑摘要行；账号管理支持表格视图、筛选胶囊与网页会话拖放/键盘排序（最多 9 个独立持久槽）；**顶部产品线标签支持右键快捷隐藏与撤销提示**。
- **公告置顶与多语言**：在线公告与随包公告按 ID 智能合并，支持 `pinOrder` 自定义置顶顺序（确保重要声明与版本动态优先露出）；面板内置简体中文、繁体中文、English、日本語、한국어切换。

### 账号托管与自动领取
- **多种接入方式**：本机客户端安全解密导入、隔离一次性隐私登录窗 OAuth 授权、微信/二维码扫码、短信验证码直登，以及网页会话 Cookie 捕获与就地重探。
- **智能调度与范围控制**：全局自动签到支持自定义**「选择范围」**，按产品线灵活勾选/排除；ZCode 与办公小浣熊拥有各自独立的每日定时计划；无签到动作的纯额度线提供后台定时探活，凭据失效不再静默冻住。
- **风控与状态引导**：Loomy / 小浣熊等触发人机验证时明确提示人工完成并支持刷新自动清除；豆包支持防风控冷却停顿；ZCode 4.0 新版凭据自动识别并做身份级去重（标 `4.0` 标签）；WorkBuddy 5.13+ 目录迁移与 CodeBuddy 国际版入口已适配。
- **本地兼容网关**：保留 MiniMax / Trae 本地 Anthropic 兼容网关（`POST /v1/messages` + `GET /v1/models`）。**ZCode 体验包代理接口与 ZCode → 10Router 推送已于 2026-12-26 正式下架**（规避上游 3012 封号风险），ZCode 的本地账号管理、切换、活动领取、额度查询与用量同步不受影响。

### 通知、备份与安全边界
- **多通道通知与每日日报**：内置零依赖 Webhook 通知引擎，自动识别 **飞书 / Lark、钉钉、企业微信、ntfy 及通用 HTTPS Webhook**，支持每日定时签到日报、异常状态翻转即时提醒与账号名/邮箱脱敏（配置只留本机 `0600` 文件，绝不推送凭据）。
- **WebDAV 自动备份与本地加密**：支持坚果云 / InfiniCloud / 群晖等标准 WebDAV 自动备份与并发安全合并（`withSettings()` 字段级写入），兼容 `10router-oauth-secure-v1` 与本地导出格式互通，口令下限统一收紧至 **8 位**。
- **本机优先安全模型**：默认仅监听 `127.0.0.1`，严格校验 `Host` / `Origin`、面板 CSP 与 `nosniff`；访问密码采用异步 `scrypt` 与 IPv6 `/64` 限流；桌面版 `accounts.json` 使用 **AES-256-GCM 静态加密**（密钥由 safeStorage/DPAPI 绑定当前用户），自更新兜底通道强制核验 SHA-256。完整防线见 [docs/security-model.md](docs/security-model.md)。

---

## 支持站点与渠道速查

### 产品线（独立页签，按真实代码核对）

| 产品线 | 区域 / 形态 | 接入方式 | 签到 / 活动 | 额度 / 切号 | 10Router 推送 |
| --- | --- | --- | --- | --- | --- |
| **Qoder** | 国际 / 国内 | 本机导入、设备码登录 | 每日签到（国际版需 UMID 组件） | 额度包明细 / 切号 | 支持 |
| **WorkBuddy / CodeBuddy** | 国内 / 国际 | 本机导入、浏览器登录 | 国内与国际均支持每日签到 | 积分与资源包 / 热切号 | 支持 |
| **QwenWork 千问办公** | 国内 / 国际 | 本机导入、设备码登录 | 无（纯额度线，后台探活） | 积分余额 / 切号 | 仅推 accessToken |
| **ZCode** | BigModel / Z.ai | 本机导入（含 4.0）、浏览器登录 | 活动领取（独立定时 + 验证码调度） | 额度查询 / 切号 | **已下架**（仅保留用量同步） |
| **mirasim** | 单线 | 本机导入 | 无（纯额度线，后台探活） | 套餐与平台窗口 / 切号 | 不推送 |
| **妙手（CatPaw）** | 仅 Windows | 本机导入 | 无（纯额度线，后台探活） | 套餐与 Credits / 切号 | 不推送 |
| **Trae** | 国内 / 国际 | 本机导入、同机 OAuth 登录 | 国内每日签到；国际无签到 API | 国内额度 / 快照切号 | 支持（含本地网关） |
| **MiniMax** | 国内 / 国际 | 本机导入、设备码登录 | 每日签到 | 免费与购买拆分 | 支持（含本地网关） |
| **讯飞 Loomy** | 2.0 / 旧版 | 本机导入、微信扫码、短信 | 每日签到（需验证时提示客户端完成） | 积分余额 / 切号 | 支持 |
| **DuMate 百度搭子** | 个人版 | 本机导入、二维码扫码、网页登录 | 每日登录赠送积分（含预查） | 积分余额 | 支持 |
| **QuWork** | 单线 | 本机导入 | 每日签到（状态门控） | 积分余额 | 支持 |
| **AutoClaw 智谱澳龙** | 国际 / 国内 | 本机导入、短信直登（国内） | 新版每日签到接口 + 台账兜底 | 积分余额 | 仅推 CD 独占短信小号 |
| **LobsterAI 有道龙虾** | 单线 | 浏览器回调登录 | 每日签到 | 免费/奖励积分池 | 不推送（支持用量同步） |
| **Antigravity 反重力** | 独立 OAuth | Google 官方授权回环回调 | 无（只读额度，后台探活） | 5h / 每周窗口圆环 | **绝不推送**（隔离防封） |
| **办公小浣熊** | 单线 | 网页会话、扫码登录 | 手动/独立定时（需阿里云滑块） | 积分四桶余额 | 不推送 |
| **豆包（Doubao）** | 仅个人账号 | 本机客户端导入 | 每日签到（默认 +200，防风控冷却） | 可用余额 | 不推送 |
| **WPS 灵犀** | 单线 | 网页会话捕获 | 每日签到（+100 灵点，第 7 天 +200） | 灵点余额 | 支持 |
| **Meoo 秒悟** | 单线 | 网页会话捕获 | 每日首登积分触发 | 积分余额与到期明细 | 不推送 |

> **说明**：Trae 与 Antigravity 的浏览器 OAuth 回跳到 `127.0.0.1` 本机回调端口，须在运行 CreditDaddy 的同一台机器上完成授权；远程打开 NAS 网页面板时回跳失败属正常现象，请改用同机桌面版或本机导入。  
> **已下架记录**：码道 CodeArts（2026-10-30，会话短命且强绑定 WAF）、Croli（2026-11-28，上游余额接口长期不可用）、ZCode 体验包本地补全代理接口（2026-12-26，上游禁止代理触发 3012）。

### 网页会话免费额度站点（统一在「网页会话」页管理）

| 站点 | 凭据形态 | 监控口径 |
| --- | --- | --- |
| **Token Harbor** | 会话 Cookie / `/api/me/free-tier` | 免费 allowance 使用百分比与重置倒计时 |
| **小米 MiMo** | 控制台会话 Cookie | UID 归户 + 充值可用余额（CNY） |
| **DeepSeek** | 开放平台 `userToken`（localStorage） | 充值余额与赠送余额（支持负余额提示） |
| **River AI** | WorkOS 会话 Cookie / localStorage | `$25` 免费额度余额（自动续期） |
| **ModelScope 魔搭** | 会话 Cookie | 魔粒余额（今日发放 / 长期拆分） |
| **LongCat 美团** | SSO 会话 Cookie | Token 资源包汇总与逐包明细腿 |
| **CrowLLM** | 浏览器会话（多槽持久化） | 钱包总额与赠送额度（HTML/CDP 嗅探） |

---

## 10Router 集成

在「10Router」页签填写服务地址与虚拟 Key（`sk-…`，仅存本机 `tenrouter.json`）：

- **供应商额度总览**：读取 10Router `GET /api/usage/quotas` 汇总其他渠道额度，不足 10% 自动标红提醒。
- **账号一键推送**：配置 10Router 面板密码后走 **OAuth 通道**（按身份去重原位更新），仅配虚拟 Key 时走 **apikey 通道**。为避免一次性轮换 refreshToken 互杀，千问办公与 AutoClaw 独占小号仅推 accessToken。
- **本机 / 云端用量同步**：支持一键或每小时增量同步 **ZCode、OpenCode、mirasim、小米 MiMo、千问办公（逐次调用）、AutoClaw 2、LobsterAI（只读快照）、妙手（云端按天差量）及本机 10R/9R** 用量至 10Router（SQLite 来源依赖 Node.js ≥ 22.5 内置 `node:sqlite`，1 小时结算窗防重复计账）。
- **外部配额卡推送**：只发送**标量数字与状态说明，凭据永不出载荷**，卡面带 HMAC 签名回调 `refreshUrl` 支持在 10Router 侧就地重推。

---

## 快速安装

所有官方产物均发布在 [**GitHub Releases**](https://github.com/techysy/CreditDaddy/releases/latest) 并附带 SHA-256 校验文件。

| 形态 | 文件 / 镜像 | 适用场景 |
| --- | --- | --- |
| **Windows 桌面版** | `CreditDaddy-Win-Setup-<版本>.exe` | 推荐；托盘常驻、开机自启、内置无痕授权窗、AES-GCM 静态加密 |
| **macOS 桌面版** | `CreditDaddy-Mac-Setup-<版本>-arm64.dmg` / `-x64.dmg` | Apple Silicon / Intel（另有 `Portable-*.zip`）；未签名首次运行请执行 `xattr -cr /Applications/CreditDaddy.app` |
| **飞牛 fnOS 应用包** | `CreditDaddy-FnOS-Window-<版本>-{x86,arm}.fpk` | 推荐桌面窗口版；远程 HTTPS 访问可选标签页版 `CreditDaddy-FnOS-<版本>-{x86,arm}.fpk`（详见 [DEPLOY.md](DEPLOY.md)） |
| **Linux 服务器独立版** | `creditdaddy-<版本>-linux-server.tar.gz` | 免 npm 解压即跑，内置 `start.sh`、`stop.sh` 与带沙箱的 `creditdaddy.service` |
| **离线 npm 包** | `creditdaddy-<版本>.tgz` | 全平台通用（需 Node.js ≥ 22.5），不再执行在线 `npm publish` |
| **Docker 镜像** | `ghcr.io/techysy/creditdaddy:latest` | `linux/amd64` + `linux/arm64` 双架构 |

### 方式一：桌面版 / 飞牛 fnOS
- **Windows / macOS**：下载安装后托盘常驻，默认打开本机面板，右键托盘可一键立即签到。
- **飞牛 fnOS**：应用中心「手动安装」上传 `.fpk`，向导中设置至少 8 位访问密码（自动依赖 `nodejs_v24`）。

### 方式二：Linux 服务器独立版（推荐无图形服务器）
```bash
tar xzf creditdaddy-<版本>-linux-server.tar.gz
cd creditdaddy-<版本>-linux-server
./start.sh                       # 默认监听 127.0.0.1:47860
# 局域网访问请务必设置至少 8 位访问密码：
# CREDITDADDY_PASSWORD='替换为强口令' ./start.sh 47860 0.0.0.0
```
开机自启可直接修改并启用随包提供的 `creditdaddy.service`（已含 `NoNewPrivileges`、`ProtectSystem=full`、`PrivateTmp` 等沙箱选项）。

### 方式三：Docker 容器镜像
```bash
docker run -d --name creditdaddy \
  -p 47860:47860 \
  -v creditdaddy-data:/data \
  -e CREDITDADDY_PASSWORD='替换为强口令' \
  ghcr.io/techysy/creditdaddy:latest
```
仅限本机访问可将端口映射改为 `-p 127.0.0.1:47860:47860`。

### 方式四：离线 npm 包（全平台通用）
要求 **Node.js ≥ 22.5**（纯标准库实现，零外部运行时依赖）：
```bash
npm i -g ./creditdaddy-<版本>.tgz
creditdaddy start    # 后台启动（默认 http://127.0.0.1:47860）
creditdaddy status   # 查看运行状态
creditdaddy stop     # 停止
```

**常用 CLI 命令**：
```bash
creditdaddy scan                                 # 扫描导入本机客户端登录账号
creditdaddy list                                 # 列出托管账号与积分状态
creditdaddy checkin                              # 立即执行全部签到（支持 --cn / --intl / --workbuddy）
creditdaddy export backup.json --password 强口令 # 加密导出（兼容 10Router）
creditdaddy import backup.json --password 强口令 # 导入备份
creditdaddy umid install                         # Linux / fnOS 安装 Qoder 国际版设备身份组件
creditdaddy help                                 # 查看完整帮助
```

---

## 系统架构

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/architecture.svg">
  <img src="docs/architecture-light.svg" width="900" alt="CreditDaddy 系统架构">
</picture>

</div>

---

## 本地 HTTP API

配置面板访问密码（或 `CREDITDADDY_PASSWORD`）后，除签名回调外全部 `/api/*` 请求均须携带 `x-qd-key: <密码>` 请求头（已移除 `?key=` 查询参数传密）。

| 分组 | 方法与路径 | 说明 |
| --- | --- | --- |
| **账号管理** | `GET / POST /api/accounts` · `PATCH / DELETE /api/accounts/:id` | 账号列表、添加、备注修改与删除 |
| **签到与额度** | `POST /api/checkin` · `POST /api/accounts/:id/checkin` · `GET /api/accounts/:id/quota` · `POST /api/accounts/:id/switch` | 全局/单账号签到、额度查询、客户端切号 |
| **登录与扫码** | `POST /api/auth/device/{start,poll,callback}` · `/api/dumate/qr/*` · `/api/xiaohuanxiong/qr/*` · `/api/loomy/{sms,wechat}/*` · `/api/autoclaw-cn/sms/*` | 设备码、OAuth 回调、二维码与短信登录 |
| **本机导入与风控** | `GET /api/local/detect` · `POST /api/local/{scan,import}` · `GET /api/qoder/umid` · `POST /api/qoder/umid/install` | 本机环境探测导入、Linux UMID 组件管理 |
| **活动与计划** | `GET /api/accounts/:id/zcode/plans` · `POST .../zcode/claim` · `GET / PUT /api/zcode/net` · `GET / PUT /api/xiaohuanxiong/plan` | ZCode 与办公小浣熊独立定时及活动领取 |
| **网页会话** | `GET /api/cookie-sites` · `POST /api/cookie-sites/:id/{capture,reprobe}` | 会话站点列表、捕获与就地重探 |
| **通知与备份** | `GET / PUT /api/notify` · `POST /api/notify/{test,send-daily}` · `GET / PUT /api/webdav` · `POST /api/webdav/{test,backup,restore}` · `POST /api/{export,import}` | 多通道 Webhook 通知、日报、WebDAV 与本地加密备份 |
| **10Router 协同** | `GET / PUT / DELETE /api/tenrouter` · `POST .../test` · `GET .../{quotas,health}` · `POST .../{sync,sync-accounts,push-quota}` · `POST /api/quota-refresh` | 10Router 配置、额度、账号/用量同步与 HMAC 签名刷新回调 |
| **本地网关** | `GET / PUT /api/{minimax,trae}-gateway` · `POST /gateway/{minimax,trae}/v1/messages` · `GET /gateway/{minimax,trae}/v1/models` | MiniMax / Trae 本地 Anthropic 兼容网关（`/api/zcode-gateway` 已下架返回 410） |
| **系统与日志** | `GET /api/status` · `GET / PUT /api/settings` · `GET /api/announcements` · `GET /api/logs` · `POST /api/logs/cleanup` · `POST /api/system/restart` | 服务状态、设置、公告、日志与重启 |

---

## 相关文档与链接

- [CHANGELOG.md](CHANGELOG.md)（完整更新日志，另提供 [English](CHANGELOG.en.md) · [日本語](CHANGELOG.ja.md) · [한국어](CHANGELOG.ko.md)）
- [docs/anti-resale-notice.md](docs/anti-resale-notice.md)（永久免费开源与反倒卖说明、SHA-256 校验与维权指引）
- [docs/security-model.md](docs/security-model.md)（存储 / 传输 / 进程 / 输入四层安全模型）
- [DEPLOY.md](DEPLOY.md)（飞牛 fnOS 部署与发版说明）
- [GitHub Issues](https://github.com/techysy/CreditDaddy/issues)（问题反馈、功能建议与倒卖线索举报）

> **声明**：本项目部分能力调用各平台自研或逆向接口，仅供个人多账号本地统筹管理，请遵守各平台服务条款。

---

## 开发测试

```bash
npm test
```

## 相关项目

- [10Router](https://github.com/techysy/10router) — 本地智能 AI 路由网关与用量仪表盘
- [zcode-feishu-bridge](https://github.com/techysy/zcode-feishu-bridge) — ZCode 飞书流式卡片桥接守护进程
- [feige-fry-cards](https://github.com/techysy/feige-fry-cards) — 跨 Agent 战报结果汇总与多渠道路由插件

---

## 交流群

欢迎加入 **CreditDaddy 交流群** 反馈问题与交流使用体验（点击徽章即可一键加群）：

[![加入飞书 CreditDaddy 群](https://img.shields.io/badge/飞书群-CreditDaddy-00D3A7?logo=feishu&logoColor=white)](https://applink.feishu.cn/client/chat/chatter/add_by_link?link_token=481hbb68-39fd-4568-9dfb-9173be3650e6&qr_code=true)

## 贡献者致谢

<p>
  <a href="https://github.com/techysy" title="techysy — 主要维护者"><img src="https://github.com/techysy.png?size=160" width="72" height="72" alt="techysy" /></a>
  <a href="https://github.com/gmplout" title="gmplout — 累计 4 个 issue"><img src="https://github.com/gmplout.png?size=160" width="72" height="72" alt="gmplout" /></a>
  <a href="https://github.com/iMissNan" title="iMissNan — 累计 3 个 issue"><img src="https://github.com/iMissNan.png?size=160" width="72" height="72" alt="iMissNan" /></a>
  <a href="https://github.com/fenixggg" title="fenixggg — 累计 3 个 issue"><img src="https://github.com/fenixggg.png?size=160" width="72" height="72" alt="fenixggg" /></a>
  <a href="https://github.com/muzimu217" title="muzimu217 — 2 个 issue + PR #44"><img src="https://github.com/muzimu217.png?size=160" width="72" height="72" alt="muzimu217" /></a>
  <a href="https://github.com/snower" title="snower — issue #47 + PR #50"><img src="https://github.com/snower.png?size=160" width="72" height="72" alt="snower" /></a>
  <a href="https://github.com/535408248-oss" title="535408248-oss — 累计 2 个 issue"><img src="https://github.com/535408248-oss.png?size=160" width="72" height="72" alt="535408248-oss" /></a>
  <a href="https://github.com/sola237" title="sola237 — 累计 2 个 issue"><img src="https://github.com/sola237.png?size=160" width="72" height="72" alt="sola237" /></a>
  <a href="https://github.com/cantinzing" title="cantinzing — 累计 2 个 issue"><img src="https://github.com/cantinzing.png?size=160" width="72" height="72" alt="cantinzing" /></a>
  <a href="https://github.com/ma3252788" title="ma3252788 — 累计 2 个 issue"><img src="https://github.com/ma3252788.png?size=160" width="72" height="72" alt="ma3252788" /></a>
  <a href="https://github.com/fioew" title="fioew — #1 首个 issue 反馈"><img src="https://github.com/fioew.png?size=160" width="72" height="72" alt="fioew" /></a>
  <a href="https://github.com/JinsFoni" title="JinsFoni — #3 issue 反馈"><img src="https://github.com/JinsFoni.png?size=160" width="72" height="72" alt="JinsFoni" /></a>
  <a href="https://github.com/zeonseoi" title="zeonseoi — #4 issue 反馈"><img src="https://github.com/zeonseoi.png?size=160" width="72" height="72" alt="zeonseoi" /></a>
  <a href="https://github.com/rua-aaa" title="rua-aaa — #5 issue 反馈"><img src="https://github.com/rua-aaa.png?size=160" width="72" height="72" alt="rua-aaa" /></a>
  <a href="https://github.com/Osinglehh" title="Osinglehh — #6 Workbuddy 国际端网址反馈"><img src="https://github.com/Osinglehh.png?size=160" width="72" height="72" alt="Osinglehh" /></a>
  <a href="https://github.com/juyou1" title="juyou1 — #9 Qoder 国际版签到诉求"><img src="https://github.com/juyou1.png?size=160" width="72" height="72" alt="juyou1" /></a>
  <a href="https://github.com/akahoz94" title="akahoz94 — PR #10"><img src="https://github.com/akahoz94.png?size=160" width="72" height="72" alt="akahoz94" /></a>
  <a href="https://github.com/laojichao" title="laojichao — #16 Linux 客户端诉求"><img src="https://github.com/laojichao.png?size=160" width="72" height="72" alt="laojichao" /></a>
  <a href="https://github.com/paynetsang" title="paynetsang — #17 issue 反馈"><img src="https://github.com/paynetsang.png?size=160" width="72" height="72" alt="paynetsang" /></a>
  <a href="https://github.com/AJMstr" title="AJMstr — #25 issue 反馈"><img src="https://github.com/AJMstr.png?size=160" width="72" height="72" alt="AJMstr" /></a>
  <a href="https://github.com/emo3o" title="emo3o — #34 issue 反馈"><img src="https://github.com/emo3o.png?size=160" width="72" height="72" alt="emo3o" /></a>
  <a href="https://github.com/panxuewen0101" title="panxuewen0101 — #39 fnOS 窗口自定义 URL 提案"><img src="https://github.com/panxuewen0101.png?size=160" width="72" height="72" alt="panxuewen0101" /></a>
  <a href="https://github.com/BrethofAI" title="BrethofAI — PR #36"><img src="https://github.com/BrethofAI.png?size=160" width="72" height="72" alt="BrethofAI" /></a>
  <a href="https://github.com/JacksonJiangxh" title="JacksonJiangxh — 群内反馈"><img src="https://github.com/JacksonJiangxh.png?size=160" width="72" height="72" alt="JacksonJiangxh" /></a>
</p>

<sub>名单由 issue 与 PR 的反馈者及协同项目汇总，PR 合入者另见 GitHub Contributors 统计；若有遗漏欢迎提 issue 补充。</sub>

## 咖啡捐赠

感谢请作者喝咖啡的朋友们 ☕ 名单陆续补充中（头像 + 昵称）。

<!-- 捐赠名单模板：照下面格式追加，每位捐赠者一项（头像 + 昵称，可附留言/链接）；头像可用 GitHub 头像或仓库内图片
  <a href="https://github.com/用户名" title="昵称 — 留言"><img src="https://github.com/用户名.png?size=160" width="72" height="72" alt="昵称" /></a>
  <a href="#" title="昵称"><img src="assets/头像文件名.png" width="72" height="72" alt="昵称" /></a>
-->
<p>
  <sub>☕ 虚位以待，欢迎请作者喝一杯咖啡</sub>
</p>

---

## 许可证

**AGPL-3.0**（自 v1.8.1 起；v1.8.0 及更早版本维持 [MIT](https://github.com/techysy/CreditDaddy/blob/v1.8.0/LICENSE)，不可溯及）。与 [10Router](https://github.com/techysy/10router) 同家族同协议，源码完全开放；任何二次利用（包括以网络服务形态对外提供）都须以同协议开源。日常自部署与个人使用不受影响，详见 [LICENSE](LICENSE)。
