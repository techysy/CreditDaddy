# 变更日志

本文件为 CreditDaddy 完整开发与版本变更日志，按版本从上往下排列。

<!--
发版记录格式约定（自 v1.9.0 起）：
1. 每个正式版段落（`## [X.Y.Z] (YYYY-MM-DD)`）顶部放 `<!-- release-summary:start -->` ... `<!-- release-summary:end -->`：
   - 仅包含「1 段核心摘要 + 4~6 个模块聚类（每模块 1~3 条概括要点）」，总长约 1 屏，供 `scripts/extract-release-notes.js` 自动生成精简版 GitHub Release Note。
   - 底部链接、安装表、校验和与 compare 链接由提取脚本统一附加，勿手写重复。
2. 摘要标记下方用 `---` 与 `**完整变更明细**` 分隔，再按「类型（`###`）× 模块（`####`）」分层记录完整事实：
   - 类型：`新增` / `优化` / `修复` / `安全与稳定性` / `下架与变更`
   - 模块（按需选用）：`界面与弹窗` / `账号与显示管理` / `渠道适配` / `同步、备份与公告` / `桌面端、fnOS 与打包` / `发布链路、词典与文档`
   - 同一模块的细碎改动可合并精炼措辞，但保留关键行为变更、issue 号与受影响文件/接口。
3. 四语文件（CHANGELOG.md / CHANGELOG.en.md / CHANGELOG.ja.md / CHANGELOG.ko.md）保持结构一致。
-->

---

## [Unreleased]


<!-- release-summary:start -->
> CreditDaddy 未发布版带来常驻轻量化两项增强（issue #95，@Kallium-cn）：面板新增「回收延时」档位（立即 / 3 / 5 / 10 分钟，默认 10 分钟不变，热生效）与「禁用 GPU 硬件加速」开关（常驻更省内存，实测 GPU 进程 90→21MB；开启后更新窗自动降级为不透明实底卡，1.9.1 的白框防线不回退，重启桌面壳生效）。
>
> *English TL;DR: unreleased work adds two lifetime tweaks from issue #95 — a tray-recycle delay picker (immediate / 3 / 5 / 10 minutes, default unchanged, hot-applied) and a GPU hardware-acceleration toggle (~69 MB saved; the update window auto-downgrades to opaque so the T-620 white-frame fix holds; restart required).*

### 常驻轻量化
- **托盘回收延时可调**：新增「设置 → 通用 → 回收延时」，立即 / 3 / 5 / 10 分钟四档热生效；「立即」档保留登录/扫码子窗保护（有子窗开着该轮不回收）。
- **GPU 硬件加速开关**：开启后桌面壳启动最早期禁用（默认关闭 = 1.9.1 行为不变）；与透明更新窗互斥，禁用时更新窗自动降级为不透明实底卡（T-620 白框防线不回退），重启桌面壳生效。
<!-- release-summary:end -->

---

**完整变更明细**

### 新增

#### 界面与弹窗
- **回收延时下拉（issue #95）**：「设置 → 通用」新增四档（立即 / 3 / 5 / 10 分钟，缺省 10 分钟 = 1.9.1 现状），仅桌面壳显示并跟随「常驻轻量化」开关显隐；change 即 PUT，`settings.json` watcher 热更新，面板正收在托盘时按新延时重新计时；「立即」档保留 `openLoginWindows > 0` 跳过逻辑（登录 / 扫码子窗开着不销毁面板进程，扫码握手保护不变）。
- **GPU 硬件加速开关（issue #95）**：`settings.disableHardwareAcceleration === true` 时桌面壳在 app ready 前禁用硬件加速（启动最早期同步读 settings.json；win32 + 方法存在双守卫；读失败一律按不禁用，默认路径与 1.9.1 行为完全一致）；面板开关仅桌面壳显示，保存时提示「重启桌面壳后生效」。

### 优化

#### 桌面端、fnOS 与打包
- **更新窗实底降级模式**：禁 GPU 时更新窗自动降级为不透明实底卡——`resolveGpuMode` 把「禁用」与「更新窗透明」绑定为同一次判定（互斥不会各改各的），实底模式走系统投影并经 `html.solid` 收掉透明外边距与圆角，T-620 白框防线不回退；实测（Electron 37.10.3）禁用后 GPU 进程仍在（改走软件渲染），私有内存 90→21MB，约省 69MB。

### 安全与稳定性

#### 桌面端、fnOS 与打包
- **档位白名单与不静默归一**：新增 `src/trayRecycle.js` 纯模块承载档位白名单（烂值一律回默认，不崩不漂移）；daemon 端 GET 回归一化后的档位、PUT 白名单外数字直接 400（防止面板显示与实际不符）；`null` 显式清除回默认。
- **回归测试**：新增 `test/tray-recycle.test.js`（白名单通过 / 烂值回默认 / 默认不变 / 互斥判定含 `'true'`、`1` 不触发）；`desktop-tray-lightweight` P1 从「禁止禁 GPU」收紧为「默认不禁用 + 守卫式调用 + 互斥绑定 + solid 传递」，P2/P3/P4 扩展新字段断言；`desktop-update-theme`、`loomyWechat` 同步适配；四语 +11 词条。

## [1.9.1] (2027-01-01)

<!-- release-summary:start -->
> CreditDaddy v1.9.1 带来多通道消息通知、桌面窗口现代化与公告文档阅读三项主要更新：新增飞书 / 钉钉 / 企业微信 / ntfy / 通用 Webhook 推送、每日签到日报与异常翻转提醒；主窗口隐藏原生标题栏并按主题透明叠加，独立更新窗改为透明单层卡片并修复白框；公告可关联独立文档并在弹窗内安全阅读。同时新增全局自动签到范围与公告置顶排序，修复 Antigravity 试用额度虚报、Loomy 待验证状态与 ZCode 空壳账号误判，并将 mirasim 更名为 Mira。
>
> *English TL;DR: v1.9.1 adds multi-channel webhook notifications (Feishu / DingTalk / WeCom / ntfy / generic) with a daily check-in report and anomaly-flip alerts, modernizes the desktop shell (hidden native title bar, transparent single-card update window, white-frame fix), lets announcements open linked documents in a safe in-app reader, adds per-product auto check-in scope and announcement pin ordering, and fixes Antigravity Trial quota, Loomy verification state, ZCode empty-shell accounts and the mirasim → Mira rename.*

### 通知与日报
- **多通道 Webhook 通知**：飞书 / 钉钉 / 企业微信 / ntfy / 通用 JSON 可同时开启、并发推送，单通道失败不影响其余；强制 https、拒绝回环与内嵌口令地址、拦截重定向，地址与密钥一律脱敏回显。
- **每日签到日报与异常翻转提醒**：每日定点推送签到汇总（跨日界、分单位、隐藏产品线过滤）；账号翻转为需验证 / 风控 / 登录失效时即时提醒一次，同态不轰炸，恢复后重置。

### 桌面端窗口
- **主窗口标题栏现代化**：隐藏原生标题栏并按主题叠加控制区，8 套主题 + 跟随系统完整映射且亮暗对比度达标；浏览器模式不受影响。
- **透明单卡更新窗与白框修复（T-620）**：独立更新窗改为透明无外框单层卡片，与主窗遮罩联动防卡死；移除启动早期的全局禁 GPU，修复 Windows 软件光栅化导致的白框。

### 公告与文档阅读
- **公告关联独立文档 + 弹窗内阅读器**：公告可带 `doc` 字段，经 `GET /api/announce-doc`（白名单 + 防路径穿越）取回并在弹窗内安全渲染，先转义再拼装、仅放行 http/https 链接。
- **公告置顶排序**：新增 `pinOrder` 权重，在线源未下发时保留随包顺序。

### 自动签到与渠道修复
- **全局自动签到范围**：可按产品线排除全局自动签到轮，手动领取不受影响，设置随 WebDAV 备份迁移。
- **Antigravity / Loomy / ZCode 渠道修复**：Antigravity Trial 号虚报的 Claude/GPT 额度被过滤且缺桶整格隐藏；Loomy 待人工验证后停止重复重试并在上游已领后自动清除；ZCode 不再把注销残留的空壳凭据判为已登录。
- **mirasim 更名为 Mira**：显示名统一为 Mira，客户端 `Mira.exe` 与旧名均识别，自有账号直连的 Anthropic 官方模型补发 10Router。
<!-- release-summary:end -->

---

**完整变更明细**

### 新增

#### 界面与弹窗
- **多通道 Webhook 通知（`src/notify.js`）**：新增通知模块，支持飞书（官方加签）/ 钉钉 / 企业微信 / ntfy / 通用 JSON Webhook；`PUT /api/notify` 保存配置，`POST /api/notify/test` 单通道测试，`GET /api/notify` 仅回脱敏视图。校验严格拦截非 https、非官方域名、内嵌口令与 SSRF 地址；发送行为拦截 3xx 重定向、业务码非 0 判失败、5xx 重试 1 次并带限流保护；ntfy 中文标题走 RFC 2047 UTF-8 Base64 编码。
- **每日签到日报与异常翻转提醒（`src/notifyReport.js`）**：`runDailyNotifyNow` 按 `dailyTime` 定点推送日报（未到点等待、过点补发一次、同日不重发）；`handleAnomalyFlips` 精准区分 verify / risk / auth 翻转事件，首次发 1 次、同态不轰炸、恢复重置；`POST /api/notify/send-daily` 手动触发。日报载荷零敏感泄露，账号名默认掩码。
- **公告关联文档接口与随包暂存**：`announcements.json` 新增可选 `doc` 字段，`GET /api/announce-doc?name=docs/xxx.md` 白名单 `^docs/[a-z0-9._-]+\.md$` 并解析后落应用根 `docs/` 内；10 分钟内存缓存，`check=1` 阻塞拉在线最新；`stage-bundle` 暂存清单加 `docs/anti-resale-notice.md`，gate 核对产物随包文档。
- **弹窗内 md 阅读器**：带 `doc` 的公告卡片显示「查看详情」，弹窗 body 切换为阅读视图；块级（标题 / 列表 / 引用 / 代码块 / 分割线）与行内（粗体 / 行内代码 / 链接）先拆 token 再 `esc()`，未闭合标记不吞字；加载失败窗内提示 + 重试。
- **全局自动签到范围（`autoCheckinExcludedProducts`）**：`GET/PUT /api/settings` 新增该字段（非数组报 400，合法数组过滤去重落盘）；全局自动轮跳过被排除产品线并返回 `skipped`，手动单领 / 领取全部不受影响；WebDAV 备份 / 恢复保留并清洗该字段。
- **公告置顶排序（`pinOrder`）**：仅接受有限数值，在线源覆盖、随包保留并校验 schema。
- **桌面主窗口标题栏叠加**：`applyMainTitleBarOverlay` 覆盖 8 套具名主题 + auto，亮暗对比度 ≥ 7:1；非 win32/linux、空窗、已销毁、缺方法均有兜底；preload 透出 `titleBarMode`。
- **独立更新窗透明单卡与主题联动**：`update-window.html` 重写为透明无外框单层卡片，覆盖 8 套显式主题并跟随系统深浅；新增 `update:win-theme` / `update:win-open` 通道与 `update-window-open` IPC。

#### 渠道适配
- **ZCode 自动领取结果通知（`dailyClaimPlan.notify`）**：默认关闭、独立开关，不覆盖定时与周计划；结果脱敏、同日指纹去重、全已领静默。

### 优化

#### 界面与弹窗
- **通知 / 签到设置面板与多通道卡片**：优化多通道卡片与通知、签到设置面板，胶囊 tokens 三档圆角与浮起投影同步调整；四语词条同步。
- **产品线标签右键菜单与撤销提示**：产品线标签支持右键菜单，隐藏操作带撤销提示。
- **反重力额度卡缺桶隐藏与套餐徽标（T-619）**：套餐徽章改走 `planLabel` / `isTrial` 双数据路径（额度查询优先、账号字段回补），Trial 试用态虚线描边；上游未下发的桶整格隐藏，真耗尽仍显示 0%。
- **日志状态文案本地化**：`statusLogText` 将英文状态枚举映射为可读词条，避免日志出现「领取失败:failed」。

#### 账号与显示管理
- **mirasim 更名为 Mira**：`PRODUCTS` / `COMPONENTS` / `PROD_META` / `CLIENT_LABEL` / `PROVIDER_LABEL` / `SOURCE_LABEL` / 四语词典 / README / CLI 帮助统一为 Mira；客户端探测、运行探测、终止与打开均认 `Mira.exe`（新名优先）与旧名 `Mirasim.exe`。

### 修复

#### 渠道适配
- **Antigravity Trial 额度虚报**：summary 虚报 Claude/GPT 100% 但 `fetchAvailableModels` 全禁用时仅保留 Gemini；完整付费 Pro/Ultra 保留全部，models 临时失败但 tier 明确 Trial 仍过滤。
- **Loomy 待人工验证闭环**：匹配上游错误码与文案识别「需人工验证」，不误伤普通错误；自动轮停止重复重试，上游 `claimed` 后自动清除；`publicAccount` 透传 `loomyClaim`。
- **River 短期 JWT 误报过期**：持有 WorkOS 续期链或会话 cookie 时 `hasRefreshToken=true`。
- **ZCode 空壳账号误判**：`isLoggedIn` 要求持有非空 OAuth token 或 `zcodejwttoken`，不再凭残留的 identity / linked_bigmodel / project-key-location 判为已登录；存量空壳账号查额度时报错而非误报无套餐。
- **ZCode Start Plan 余额解析**：`balances` 用 `expires_at` 且缺 `period` 时按 `entitlement_id` 继承 daily。

#### 同步、备份与公告
- **Mira 自有账号直连补发 10Router**：`collectMirasim` 直连行按上游分类——viaRelay 中继行、antigravity 直连 Google 官方、provider=anthropic 的 Anthropic 官方型号照发；其余直连（10R 的 glm-* / hy4-* / group/auto-* 等）跳过不双记。

#### 桌面端、fnOS 与打包
- **透明更新窗白框（T-620）**：移除启动早期 `app.disableHardwareAcceleration`（保留音视频服务合并），开启 GPU 合成后圆角与阴影真正透明；两个测试文件加「禁 GPU 必致白框」反向断言。

### 发布链路、词典与文档
- **Release Note 自动提取**：新增 `scripts/extract-release-notes.js`，`build-desktop-win.yml` 改由它从 CHANGELOG 的 `release-summary` 标记生成聚类精简版 Release Note，老版本自动回退完整段落；desktop 与面板的更新日志解析器适配分层结构。
- **README 刷新**：替换脱敏 1.9.x 截图与新版架构图，交流群改为飞书群链接徽章，新增咖啡捐赠名单区块。
- **新增反倒卖独立文档**：`docs/anti-resale-notice.md` 并关联置顶公告。


## [1.9.0] (2026-12-31)

<!-- release-summary:start -->
> CreditDaddy v1.9.0 围绕「全量视觉统一、账号与网页会话体验升级、渠道适配、安全加固与风险接口下架」完成一次大版本收口：全部弹窗统一 `ap-modal` 视觉规范并扩充至 9 套主题，重构设置与账号管理，补齐 LobsterAI 用量导入、DeepSeek 与 CodeBuddy 国际版支持，正式下架高封号风险的 ZCode 体验包代理接口，并落地 2026-12 全量安全审查修复。
>
> *English TL;DR: v1.9.0 unifies all modals with 9 themes, redesigns Settings & Account Manager, adds LobsterAI usage import / DeepSeek balance / CodeBuddy Intl sign-in, fixes Xiaohuanxiong/Doubao/WebDAV issues, completes the 2026-12 security hardening pass, retires the ZCode trial-pack proxy endpoint, and switches npm delivery to offline `.tgz` (Node.js ≥ 22.5).*

### 界面与主题
- **悬浮胶囊与 9 套主题**：统一全量 `ap-mask` / `ap-modal` 弹窗规范与验证码窗外壳，新增 Gruvbox / Nord / Dracula / 玻璃浅深等 9 套主题与「跟随系统」小开关，重绘外观弹窗并优化公告分层与折叠。
- **面板布局收口**：设置弹窗重构为 3 Tab 紧凑摘要行，聚合菜单、总览卡片、工具栏与首次启动组件引导全面精简，清除冗余状态芯片。

### 账号与显示管理
- **账号管理与网页会话**：账号管理升级为紧凑表格、筛选胶囊与 Tab 拆分并修复保存覆盖；网页会话支持拖动/键盘排序、双向联动与 9 槽位扩展；修复隐藏产品线升级后复活与连续手机号登录卡死（issue #93）。
- **客户端生态与 ZCode 4.0**：新增 LobsterAI / Antigravity / 小浣熊探测与打开 IPC，支持 ZCode 4.0 身份级去重与 `4.0` 标签，补齐 CodeBuddy 国际版浏览器登录（issue #92）。

### 渠道与签到适配
- **小浣熊与豆包**：新增小浣熊每日定时签到、跟进上游三处接口改动并根除重复滑块；豆包改读可用余额（issue #90）、补防风控冷却（issue #89）与千分位解析，签到奖励兜底对齐 `+200`。
- **用量与余额扩展**：接入 LobsterAI 本地库用量导入（`SOURCES_VERSION=7`）与 DeepSeek 余额/10Router 推送，完善 Token Harbor 免费额度与 WorkBuddy 国际版签到统计。

### 同步、备份与安全
- **WebDAV 并发修复**：全链路改用 `withSettings()` 字段级合并，防止长上传期间已删口令复活或配置覆盖。
- **2026-12 安全加固**：口令下限提至 8 位、异步 scrypt + 缓存、CSP/nosniff、IPv6 /64 限流、更新校验和强校验、systemd 沙箱及 CI SHA 固定。

### 下架与发布调整
- **风险接口下架**：正式下架 ZCode 体验包本地补全代理接口并移除 ZCode → 10Router 账号推送入口（本地账号管理、切换、领取与额度查询保留）。
- **离线 npm 与公告**：在线 `publish-npm.yml` 替换为离线 `.tgz` 打包校验（需 Node.js ≥ 22.5）；合并在线与随包公告防覆盖，置顶 2027 新年与 1.9.0 公告。
<!-- release-summary:end -->

---

**完整变更明细**

### 新增

#### 界面与弹窗
- **移植 10Router 其余五套主题（1.9.0-test.8）**：外观档位从 4 档扩到 9 档，补齐 Gruvbox（复古暖棕）/ Nord（极地蓝）/ Dracula（紫粉夜）/ 玻璃浅 / 玻璃深；仅移植语义色变量，玻璃双主题带光斑场景层与 `backdrop-filter`，其余主题零滤镜开销；四语词典 +10（3129 keys），视觉守卫补九档断言。
- **「跟随系统」小开关（1.9.0-test.10）**：去掉独立「跟随系统」主题档，改用顶部开关（`qd_follow_system`）；开启后默认组在亮/暗、毛玻璃组在玻璃浅/深间各自跟随系统，4 套预设配色保持固定皮肤；系统深浅变化时实时重算；四语词典 +1（3132 keys）。
- **首次启动组件引导（1.9.0-test.6）**：首次启动弹出一次「选择你要使用的产品线」引导，支持逐项勾选与「恢复默认」，写入 `qd_hidden_components` + `qd_comp_onboarded`（与右上角组件设置同源）；老装机既有偏好不动；四语词典 +4。
- **验证码窗独立页面与统一视觉（1.9.0-test.15）**：阿里云滑块验证窗从白底 `data:` 页迁至 `desktop/captcha-window.html`，沿用面板 tokens 与 8 套主题，通过 `ui:theme` 同步主题（未推过按系统深浅回退，底色同步防闪白）；宽度 460 自适应内容高度；新增 `test/ui-captcha-window-visual.test.js`（7 条）并完成 8 套主题实拍验证。

#### 账号与显示管理
- **网页会话排序与 9 槽位扩展**：网页会话显示管理支持拖动与键盘排序并双向联动；会话槽上限从 6 扩展到 9（默认展示 5 个，可手动添加至 9）。
- **ZCode 4.0 新版凭据 `4.0` 标签（1.9.0-test.25）**：识别 `enc:v2:os`（4.0 OS Keyring 加密）经 `store.zcodeV4` 下发，账号卡 / 待处理 / 领取记录 / 扫描候选统一在渠道徽章旁补 `4.0` 标签（与渠道正交，3.x 不标）。
- **桌面客户端探测与打开 IPC**：新增 `lobsteraiLocal.js`、`antigravityLocal.js`、`xiaohuanxiongLocal.js` 探测模块与桌面壳 `open-*-client` IPC，补齐运行态呼吸灯与打开客户端入口。
- **CodeBuddy 国际版浏览器登录入口（issue #92）**：`workbuddyAuth.js` / `authDevice.js` / `panel.html` 新增 `codebuddy-intl` 登录入口（走 `www.codebuddy.ai`、`platform=ide`，标记 `meta.codebuddyIdeFlavor = 'intl'`）；补回归用例 `test/smoke.test.js`。

#### 渠道适配
- **办公小浣熊每日定时签到（1.9.0-test.1）**：页头新增「每日定时」按钮，到点由桌面端静默验证、必要时弹窗滑块；一天仅触发一次，错过 1 小时内补跑；计划落 `zcode-net.json` 的 `xhxPlan` 段，独立于 ZCode 计划与全局自动签到轮（无验证码通道的 NAS/CLI 环境到点提示去桌面版或手动领取）；新增 `test/xiaohuanxiong-daily-plan.test.js`。
- **LobsterAI 桌面端本地库用量导入（`SOURCES_VERSION=7`）**：`usageSync.js` 新增 `lobsterai` 用量来源（只读快照读取 `lobsterai.sqlite` 的 `cowork_messages`，仅同步 `status='settled'` 且过 1 小时结算窗的官方轮次，按 `traceId` 去重、不碰凭据、积分不冒充美元写入）。
- **DeepSeek 网页会话余额读取与 10Router 推送（1.9.0-test.31 / test.32）**：接入 DeepSeek 开放平台 `userToken` 余额读取与 10Router 推送（兼容负余额、赠送余额为 0 不推 `Bonus` 明细）。
- **Token Harbor 免费额度解析与展示（1.9.0-test.29）**：完善 Token Harbor 免费额度解析与面板展示。

#### 公告与发布链路
- **新增 1.9.0 正式版与 2027 新年快乐公告**：`announcements.json` 顶部新增 `2027-01-01`（`id: 2026-12-31-happy-new-year-2027`）置顶新年快乐公告（保留既有 10 条不变），并补 `1.9.0` 正式版发布公告及微调小浣熊验证描述。
- **离线 npm 包打包校验 CI**：新增 `build-npm-pack.yml`，产出 `creditdaddy-<version>.tgz` 与 `.sha256` 并执行隔离离线安装与冒烟校验。

### 优化

#### 界面与弹窗
- **悬浮胶囊定为唯一风格（1.9.0-test.2 / test.3）**：对齐 10Router iOS 27 悬浮胶囊视觉语言（三档圆角、浮起投影、药丸导航/按钮），随后撤掉外观回退开关、`qd_capsule_ui` 与 `html.capsule-off`（四语各 -2，共 3134 keys），视觉守卫改为反向断言。
- **全量弹窗视觉统一为 `ap-mask` / `ap-modal`（1.9.0-test.20 / test.22 / test.23）**：全部模态弹窗统一迁入 `ap-mask`（4px 毛玻璃 + 主题遮罩色）与 `ap-modal` 规范（清零旧 `.mask` 残留），覆盖九套主题背景/圆角/投影/入场动效。
- **重绘外观弹窗为微型面板预览样张（1.9.0-test.11 / test.12）**：主题选择独立为 `#m-appearance` 弹窗（400px 紧凑比例、高 587px 矮 64px，64px 微型面板预览样张），分组改为 `默认 → 毛玻璃 → 预设配色` 并在组头内置 `28×16` 同步开关；去除底部大「完成」按钮；四语词典各 +1（3133→3134 keys）。
- **公告弹窗排版与自适应折叠（1.9.0-test.23 / test.24）**：优化排版可读性，改为随内容自适应高度并封顶 `min(680px, calc(100vh - 72px))`（仅内容区滚动），默认只展示窗体装得下的条目，底部「更多（N 条）」展开/收起；每次打开重置折叠；四语补词条。
- **设置弹窗 3 Tab 重构与账号管理弹窗改造**：设置弹窗重构为 3 Tab 方案 A（紧凑摘要行 + 5 项新设置 + 二级子弹窗）；账号管理弹窗升级为紧凑清单表格 + 筛选胶囊 + Tab 拆分。
- **聚合菜单重组与毛玻璃升级（1.9.0-test.9 / test.12 / test.24 / test.34）**：收窄至 286px 并加毛玻璃与开窗动效，新增带当前主题徽章的「外观」、「自定义安装目录」、「备份与恢复」直达页签；「关于」区四项（项目主页 / 飞书交流群 / 提交 Issue / 重启）统一 2×2 双列网格（重启独占整行淡红底色）。
- **总览卡片、工具栏与默认主题层次（1.9.0-test.7 / test.19 / test.34~37）**：仪表盘总览 hero 卡片按内容配宽并隐藏顶栏重复调度胶囊，新增「管理显示」入口；重绘方向性导入/导出文档图标与「备份与恢复」图标，调整工具栏导入/导出与备份按钮顺序、收口账号卡片手动排序与重置；默认主题加深 `--shadow-card` / `--shadow-float` 与 `#ece9e3` 画布底色。

#### 账号与显示管理
- **新装机默认展示收紧（1.9.0-test.6 / test.9）**：新装机由 17 项全开先收紧至 5 项，最终按用户拍板定稿为仍支持签到的 8 个组件（WorkBuddy / MiniMax / Loomy / DuMate / LobsterAI / AutoClaw / 网页会话 / 10Router），胶囊导航两排自动换行；点「添加账号」加隐藏线时自动放出。
- **产品线开关模态窗与「网页会话」统一命名（1.9.0-test.30~33）**：产品线显隐开关升级为方案 B 居中模态窗，全局统一「网页会话」文案，补齐 QwenWork 全主题图标；重构网页会话紧凑卡片与显隐管理弹窗，8 站点官方图标同步落盘 `src/assets/providers/`、`src/prodIcons.json`、`src/panel.html`，降低子卡片字色明度、隐藏徽标改灰色。
- **WorkBuddy 筛选器与冗余状态体检（1.9.0-test.2 / test.4 / test.5 / test.35）**：精简 WorkBuddy 筛选器仅保留国内/国际；按「状态灯已表达不重复写文字」清理 Loomy / mirasim / catpaw 横幅重复芯片，订正 6 条过时说明（四语改写 6 条、清 14 条孤立词条，3121 keys）；小浣熊页横幅精简、「推荐活动」移至工具组并补邀请链接（一键复制 + 「仅查看」打开）、每日定时灯改双源即时翻转。

#### 渠道适配
- **豆包轮签防风控停顿冷却（issue #89，1.9.0-test.27 / test.28）**：补齐轮签防风控停顿与冷却机制，风控暂停在签到汇总中单独计数。
- **客户端版本兜底、统计口径与代理状态（1.9.0-test.27~29）**：更新 ZCode / Qoder 客户端版本兜底；WorkBuddy 页头「今日已领」改为合并统计国内与国际版（`workbuddy-intl` 自 1.8.9 已恢复每日签到）；优化全局代理生效状态展示。

### 修复

#### 渠道适配
- **办公小浣熊签到上游三处改动适配与重复滑块根除（1.9.0-test.13）**：① 登录 cookie 兼容 `raccoon_token` 与 `xhx_token` 并直开主域 `/work/home`；② 资格端点迁至 `/api/web/office/v3/setting_info`（HTML 404 不再误判会话失效）；③ `prepare` 语义反转后改由 `setting_info` 预检先行（已领零请求）并打通 `meta.xhxClaim`；④ 错误码表对齐官网 bundle 71697，`1000204` 判「今日已领」不再二次弹滑块，定时单弹/手动可重试一轮；⑤ 验证码窗改按场景复用 `persist:` 分区；⑥ limited 不再误记账、修 `checkinOne` 块内 `r` 的 `ReferenceError`。新增回归 9 条、四语 +10（串行全量 923/923）。
- **豆包可用余额口径与千分位金额解析（issue #90，1.9.0-test.25 / test.26）**：额度改读 `quota_balance/detail` 可用余额；`fetchDoubaoQuotaBalance` 新增 `parseDoubaoAmount` 支持千分位逗号金额字符串（如 `"1,366"`），过滤过期明细并补重探提示兜底（补 `test/doubao.test.js` 用例）。
- **小浣熊提示歧义与按需安装误报（1.9.0-test.7 / test.17）**：失败提示中的「面板」明确为「CreditDaddy 面板的小浣熊页点「立即签到」」并四语 rekey；`open-qwenwork-client` / `open-qoder-client` / `open-trae-client` 与 `openProdClientChoose` 改为中性提示「未检测到该版本客户端」，双线只装一条直接打开已装版（清 7 条孤立词条，3119 keys）。
- **（历史过渡）ZCode 补全网关 4.2.1 指纹与 3012 区分（1.9.0-test.16 / test.18）**：固定 `User-Agent: ZCode/4.2.1` 与双段 system 前缀修复 405 [3012]，补读 `json.msg` 区分客户端指纹被拒与账号级停用并退出轮换（该网关随后在 1.9.0-test.19 正式下架）。

#### 账号与显示管理
- **ZCode 4.0 切旧版身份级去重（1.9.0-test.25）**：解决 4.0 切换后 ID 从数字变 UUID 导致重复条目问题——`zcodeLocal.js` 新增 `zcodeLoginIdentity` / `isSameZcodeLogin`（按渠道 + userId/email/username 认人，不跨渠道误并）；`accounts.js` `mergeInto` 补身份查重并新增启动时幂等 `dedupeZcodeAccounts`（保留老记录 id/备注/领取记录）；`daemon.js` 候选同步按身份判已导入；四语 +3、回归 +4。
- **修复连续手机号直登卡在「登录中…」（issue #93）**：`src/panel.html` 中 Loomy 与 AutoClaw 两条短信直登（`btn-loomy-login` / `btn-ac-login`）按钮复位从 `catch` 移入 `finally`，并在 Loomy 成功后清空 `loomyMsgId` 与倒计时；补回归 `test/loomy.test.js`。
- **修复账号管理保存覆盖与 WorkBuddy 合并边界（issue #92）**：修复账号管理保存时静默覆盖未显示渠道配置的问题；修复 `accounts.js` `refreshExisting`——非 IDE WorkBuddy 重登/重导自动清理旧 `codebuddyIdeFlavor` / `cbIdeSession`，换新 token 无原生快照时清掉过期 `cbIdeSession`。
- **修复手动隐藏产品线升级后复活（1.9.0-test.11）**：移除 test.9 在 `loadAccounts()` 中「有账号就自动放出隐藏组件」的逻辑，完全保留 `qd_hidden_components` 升级后偏好。

#### 界面与弹窗
- **修复弹窗分层错误与公告 3 处逻辑 bug（1.9.0-test.22 / test.23）**：`.ap-modal` 基础规则移至 `.modal` 之后使底色/圆角/投影生效，抬高玻璃主题 `--ap-bg` 至 .92/.94，修复公告弹窗 3 处逻辑问题与会话池弹窗层级问题（1.9.0-test.29）。
- **修复外观开关、总览 KPI 边框与下拉框配色（1.9.0-test.12 / issue #92）**：修复 `qd_follow_system` 首次启动误判关闭及反向点击无反应，头部调色板图标固定；修复 `.dash-panel .kpi` 直角阴影块与狂野派双层边框；原生 `<select>` 补主题配色与毛玻璃实色兜底。

#### 同步、备份与公告
- **修复 WebDAV 自动备份并发覆盖**：`src/webdavBackup.js` 四处写入路径在长上传（最长 180 秒）后统一改用 `withSettings()` 字段级合并，防止「已删自动备份口令复活」或覆盖新配置，并发切换目标 URL 时也不误写新目标的 `lastBackupAt`；补并发回归测试 `test/webdav.test.js`。
- **修复随包公告被在线源吞掉（1.9.0-test.21）**：`src/announcements.js` `mergeFeeds` 改为在线源与随包按 id 并集合并（在线优先、保留随包新增条目与 `pinned` 标记）。
- **修复双线分叉构建导致功能回退（1.9.0-test.26）**：整合误基于旧 `main` 分叉构建的豆包修复（T-464）、ZCode 体验包下架与弹窗/图标改动（T-459）及 ZCode 4.0 去重（T-465）至同一干净分支。

### 安全与稳定性

#### 鉴权与运行时
- **口令下限提至 8 位与异步 scrypt**：面板访问密码 / 导出 / WebDAV 备份口令下限 4 → 8 位（旧 4 位导出包仍可导入，KDF 不变）；鉴权热路径改异步 scrypt + 已验证密钥指纹缓存，避免同步 `scryptSync` 阻塞事件循环。
- **CSP / nosniff 与 IPv6 /64 限流**：面板响应加 `Content-Security-Policy`（脚本仅限自身内联与阿里云验证码 SDK）与 `X-Content-Type-Options: nosniff`（API 同）；密码试错与 10Router 回调限流键按 IPv6 /64 归并。
- **验证码窗 CSP 回归修复（1.9.0-test.17）**：补充放行 `*.alicdn.com` 与 `font-src`/`connect-src` 的 `data:`，解决 test.15 起阿里云滑块 13 处拒载导致必败的问题（复验 0 拒载）。

#### 桌面端、fnOS 与打包
- **fnOS 与 Linux systemd 加固**：fnOS 健康检查把 401 视为存活（免空等 30 秒）、stop/restart 走 pid 文件 + `daemon.json` 兜底、改密码清旧哈希、许可页改为 AGPL-3.0、fpk 内附 LICENSE；Linux systemd 单元补进程沙箱（`NoNewPrivileges` / `ProtectSystem=full` / `PrivateTmp` 等）。
- **自更新校验和强校验与 CI 链路加固**：桌面自更新兜底通道取不到 `SHA256SUMS-desktop.txt` 即放弃安装；桌面与 fpk CI 暂存统一走 `scripts/stage-bundle.js`，GitHub Actions 全量钉到 commit SHA，`src/loomyWechat.test.js` 移入 `test/` 不再随包分发；新增 12 条安全回归测试。

### 下架与变更

#### 渠道适配
- **正式下架 ZCode 体验包本地补全代理接口（1.9.0-test.19 / test.21）**：`/gateway/zcode/v1/messages`、`/gateway/zcode/v1/models` 及旧别名不再注册（404），`/api/zcode-gateway` 恒回 410；移除开关/局域网/IP 白名单、「接口使用中/已停用」徽章、`ZCODE-GW` 日志标签、`zcodePlanCompletion`、`zcodeGatewayLan`、`zcode-free` 及相关词条与 README 旧措辞；保留 ZCode 签到、活动领取、额度查询、用量同步与 10Router `zcode-cn` 同步。
- **移除 ZCode 向 10Router 的账号推送入口**：去掉已下线 ZCode 对 10Router 的账号推送与同步映射，保留本地账号管理、切换、活动领取与额度查询。
- **网页会话页下线小浣熊与豆包奖励口径调整**：网页会话页移除小浣熊卡片（保留独立产品页，1.9.0-test.31 / test.32）；豆包每日签到奖励文案与缺省兜底调整为 `+200` 额度（先于本版上调至 400 的口径现已对齐实际发放，上游返回 `reward_amount` 时以上游为准）。

#### 发布链路、词典与文档
- **切换至离线 npm `.tgz` 与 Node.js ≥ 22.5**：移除在线 `publish-npm.yml`，同步收口 `build-desktop-win.yml`、`release-check.sh`、`DEPLOY.md`、`README.md` 中的旧 `npm publish` / `npm i -g` / `Node ≥ 20` 文案。
- **词典与代码残留清理**：清理四语词典 2 条已下架 ZCode 3012 的占位符不匹配孤儿词条、修复 `test/doubao.test.js` 尾随空格，同步更新 `README.md` 与 `providers.js` 旧说明。

## [1.8.9] (2026-12-24)
- **千问办公用量同步细化到逐次调用**：此前 `qwenwork` 来源读 `qwenwork.db` 的 `session` 汇总表，一个会话只记一行（会话级累计），10Router 里的「请求数」其实是会话数，失败调用也被一律记成 ok。现改读同库 `message` 表的 assistant 轮次（与 MiMo 同构）：一条 assistant 消息 = 一次模型调用，时间戳取本轮完成时刻 `time.completed`，`data.error` 如实记 error，0-token 的失败轮（如余额不足 402）跳过；刚完成 / 缺完成时间的轮次照旧吃 1 小时结算窗等定型。实测本机双线 12 个会话的各轮 token 加总与 `session` 汇总表逐位相等——总量不变，只把粒度从会话细化到逐次调用（本机 12 行 → 45 行）。双线归属（目录段精确匹配）、provider 前缀、cost 照记源值口径不变；`meta` 改带 `qwenworkMessageId` + `qwenworkSessionId` + `variant`。10Router 通用导入接口零改动。新增逐轮对账与未定型跳过回归用例，串行全量 871/871。
- **DuMate 签到补齐版本头与预查，面板补入签到按钮与徽章（1.8.9-test.8）**：上游 `loginBonus` 要求 `dumate-version`、`X-Dumate-Client-Type` 头与 `{ riskContext: {} }`，缺任一均回 410105；此前 CD 的签到请求没有带齐，实测必失败。现在默认版本基线 `1.0.104`，并读本机 `dumate-install.json` 取已装版本号取较大值（避免旧客户端再撞 410105），请求带齐上述两头与 `riskContext`；领取前先只读 GET `loginBonusInfo`，`hasIssued=true` 直接返回「今日已签」，不再重复 POST 撞风控或版本校验。另 `src/panel.html` 的 `CHECKIN_PRODUCTS` 此前漏了 `dumate`，导致账号卡「立即领取」、产品页头部「今日已领」统计与「领取全部」、仪表盘「今日领取」KPI 全不渲染；现已补入。回归用例钉死 `CHECKIN_PRODUCTS` 含 `dumate` 与预查已签时不再发 POST。
- **WorkBuddy 兼容 5.13.0+ 凭据目录迁移，国际版隔离双写并放开签到 UI（1.8.9-test.6 / test.7）**：WorkBuddy 5.13.0+ 把会话从 `%LOCALAPPDATA%\CodeBuddyExtension\Data\Public\auth` 迁到 `${WORKBUDDY_CONFIG_DIR || ~/.workbuddy}/auth`（国际版 `~/.workbuddy-ai/auth`），迁移完成后生成 `.migrated` 标记，此后客户端只读写新目录。现在读写按活动目录自动分流（未迁移回退旧目录，已迁移只写新目录，旧目录同名文件降级为历史会话），`/api/status` 的 `workbuddyClient.running` 也改为读进程快照（覆盖 5.13.2+ 的 `WorkBuddy-app.exe` 与 `WorkBuddyAI-app.exe`）。5.13.2+ 根目录 exe 是多版本启动器 stub，取主密钥与进程探测前先解析 `versions\<activeVersion>\WorkBuddy-app.exe` / `WorkBuddyAI-app.exe`（由 `activation.record` 指向，回退扫 versions 目录），避免拉起非 Electron 假程序。国际版双写改为严格隔离：国际版只写 `workbuddy-desktop-ai.info`、国内版只写 `workbuddy-desktop.info`，绝不跨端覆盖；WorkBuddy AI 5.12.5 实测国际版与国内版同协议每日签到有效，故恢复 `workbuddy-intl` 的签到排程与面板签到按钮/徽章，CodeBuddy IDE 来源账号的「客户端当前」徽章单独显示「IDE 当前」。新增 6 条回归用例（含 5.13 迁移、启动器解析与跨端隔离）。
- **「飞书交流群」菜单图标改用飞书线框 SVG**：右上角菜单里的飞书交流群入口此前用 Lucide 纸飞机图标（`I.send`），现对齐 10Router 侧栏改用自绘飞书线框 SVG 图标（`I.feishu`，基于 IconPark Apache 2.0 `new-lark` 简化为纯描边，跟随 `currentColor`），链接与文案不变。
- **Docker 容器镜像（CI 新增 `docker-publish` 工作流）**：此前各发布渠道只有桌面 exe/dmg、fnOS fpk、Linux 服务器版 tar.gz 与 npm 包，没有容器镜像。现补仓库根 `Dockerfile`（`node:22-alpine` 运行阶段，只带 `bin` + `src` + `package.json` + `announcements.json` + `README.md` 运行期清单，零 npm 依赖，数据目录 `/data` 即 `CREDITDADDY_HOME`，非 root 的 `node` 用户运行，带 `/api/status` 健康检查）与 `.github/workflows/docker-publish.yml`（打 `v*` tag 或手动触发，`docker/build-push-action` 构建 `linux/amd64` + `linux/arm64` 双架构推送 GHCR，tag 版打 `<版本号>` + `latest`，手动触发另出 `sha-<短commit>`；构建身份沿用 `gen-build-info.js`）。README 补「方式四：Docker 容器镜像」。
- **AutoClaw 签到切到新版接口（1.8.9-test.5）**：上游把签到卡换成 VIP 横幅 + 连签 7 格的新样式，状态/领取也换成了 `GET /asset-operation/api/v2/checkin/card`、`POST /asset-operation/api/v2/checkin/claim`（UUID 幂等键）；旧 `task-list` / `task-complete` 在三个域名实测全 404。现在先读新卡：今日已领直接报「今日已签到」并带出积分与连签天数，未领才打新领取端点；只有新端点传输失败才回退旧路径，台账继续作第二层兜底。真机只读复验新端点返回 `claim_status=claimed`、300 积分、连签 2 天，与客户端截图一致。新增 6 条回归用例（含反向可红的路径字面量断言），串行全量 891/891。
- **灵犀最近记录跳转与添加入口修正（1.8.9-test.4）**：仪表盘「最近记录 / 需要处理」里的灵犀账号此前按产品 id 跳到 `#lingxi`，但这里并没有独立产品页/导航按钮，点进去是一片空白；在灵犀页点「添加账号」又会弹出一个空荡荡的「浏览器登录」页签（选项过滤后空了，自动回落到 Qoder 的 `qoder.com/device/selectAccounts` 授权链接），完全不是 WPS 账号的登录方式。现在 cookie 会话签到线（灵犀 / Meoo / 豆包）的所有入口统一跳到「账号会话」`#free` 页；这类线点「添加账号」不再打开添加弹窗，而是直接引导到账号会话页对应站点的「网页版」或「粘贴捕获」，空态文案也同步改掉。新增 1 条面板挂点回归用例，i18n 四语词典补齐。
- **额度线补后台探活，凭据失效不再静默冻住（1.8.9-test.3）**：没有签到动作的产品线（ZCode、千问办公、反重力、mirasim、妙手 CatPaw）此前只在面板打开时才读额度——面板关着就没人看，凭据过期后卡片状态一直停在最后一次结果上（实测有账号的「鉴权失败」挂了一个月，实际凭据早已恢复）。现在后台每 6 小时给这些账号读一次额度，结果落 `meta.lastProbe`（与网页会话站点同一份三态）：凭据失效（401/403）标红并在运行日志写一条提醒，网络抖动或上游异常只标黄、不判死，下一轮自动重试；探活通过即清掉红/黄，重新登录或重新导入后自动恢复。已判死的账号降到 12 小时重试一次，状态没有变化时不重复落盘和记日志，避免刷屏。账号卡新增凭据状态小圆点（红=凭据失效、黄=读取失败待重试，悬停显示原因与时间），面板关过再打开也能看到。有签到动作的产品线仍由签到轮负责，探活轮不重复扫。新增 12 条回归用例，串行全量 887/887。
- **AutoClaw 签到不再误报失败：台账已入账就认「今日已签到」（1.8.9-test.2）**：上一版修好了额度域名，但签到端点 task-complete 在几个域名实测全 404（上游接口变动）。真机查台账发现当天 17:13 已有「每日签到奖励 +300」入账，签到其实成功、只是 CD 不知道。本次两处修复：①台账路径 `ledgers_std` 后错用 `&asset_type` 拼 query（路径无 query，一直 404）改成 `?asset_type`，台账兜底首次真正生效；②「每日签到奖励」(+300 连签加成) 也算当天已签，上游改了入账形状只写这一笔时不再漏判。签到入口先读台账：今天已入账直接报「今日已签到」不再打 404 端点；未入账才尝试签到，失败仍带 HTTP 状态。新增 3 条回归用例钉死 query 形状、连签奖励识别、已签不打端点。
- **AutoClaw 额度读取不再误判「用户未登录」（1.8.9-test.1）**：本机 AutoClaw 客户端 1.20.0 实际走 zhipuai.cn 域名（含加速域），但 CD 此前按 JWT source_id 前缀判国内外后只打 autoglm.ai 一个域名。2026-12-18 实测同一枚 OAuth 家族 token 在 autoglm.ai 被回 code 410000「用户未登录，请重新登录」，在 zhipuai.cn 两个域名却正常返回余额 2123；截图里那句报错就是上游原文，不是账号真失效。现在账号面 GET 遇到 410000/401 这类「此域名不认这枚 token」的错误时自动换到下一候选域名，非此类业务错误照旧抛出不白打；新增两条反向可红用例钉死换域与不换域的边界。另：签到接口 task-complete 在几个域名实测均为 404（上游接口变动），把原来吞成光秃秃「签到失败」的错误改为带 HTTP 状态，便于判断是接口下线而非账号问题。

## [1.8.8] (2026-12-18)
- **办公小浣熊换上官方应用图标（1.8.8-test.5）**：面板导航里的小浣熊此前是一个手画的紫色占位小图标，与其它产品线「用官方图标」的惯例不一致。现在从本机官方客户端（商汤小浣熊 1.3.2）安装目录 `resources/assets/icon.ico` 里取 64×64 那帧（深蓝浣熊头标志）落盘为 `src/assets/providers/xiaohuanxiong.png`，并按仓库既有做法接到三处——导航按钮内联 `data:` 图（顶掉占位 SVG）、`PROD_ICONS` 内联字面量、`src/prodIcons.json`，三处逐字节一致。补回归用例钉死「导航用 `<img>` 而非占位 SVG + 三处同源 + 图标为 64×64」。
- **三条本地 Anthropic 兼容网关补 `GET /v1/models`（issue #82，1.8.8-test.5）**：MiniMax / ZCode / Trae 三条网关此前只有 `POST /v1/messages`，接进 Anthropic 兼容的聚合网关（Agent2API 等）后「获取模型」一律 404（Node 默认的 `Not Found`），上游还误报「Base URL 是否多了或少了 /v1」。现在三条网关各补一条 `GET /gateway/<name>/v1/models`，返回 Anthropic 清单形态 `{"data":[{"id":"…","type":"model","display_name":"…"}],"has_more":false}`：MiniMax 列 `MiniMax-M3.1-Flash` / `DeepSeek-Flash` / `MiniMax-M4`，ZCode 列 `GLM-5.3-Flash`，Trae 列服务端大小写敏感的规范模型名全集（与 `canonicalTraeModel` 同一张表去重）。清单是本地静态能力表：不请求上游、不要求已登录账号，但仍继承该网关的开关（关闭时 503）与 LAN 白名单（本机回环放行、局域网按白名单），与同网关的 `POST /v1/messages` 口径一致。补回归用例钉死「真实 daemon 路由返回清单 / 模型端点只收 GET / 关闭时 503 / 未注册路径仍 404 / 非回环来源受白名单约束」五类。
- **办公小浣熊移出自动签到调度（1.8.8-test.5）**：上游已强制每次签到过人机滑块，定时轮（默认每 2 小时）每轮都会去拉起一次滑块弹窗，既无人值守也完不成。现在 `src/checkin.js` 的签到轮在「自动入口」（定时轮 / 引导轮 / CLI 全量）下跳过 `xiaohuanxiong`，账号卡「立即领取」（单账号）与面板「领取全部」（手动）仍照常触发滑块验证。面板「自动签到」说明同步注明小浣熊除外。
- **修复办公小浣熊每日签到「request_body_error」（1.8.8-test.4）**：用户实测装 1.8.8-test.3 后点「立即领取」必失败，面板红条报 `request_body_error`。对着真账号打真接口逐个 body 形状实测（2026-12-15）才定位：**服务端强制 `captcha_param` 非空**——空串 / 缺字段 / null / 对象一律 HTTP 400 + `code 100000 request_body_error`（"request body empty or json invalid"，把「验证码参数为空」也报成这句通用错）；只有非空串（哪怕是乱码）才过 body 校验进业务校验（`1000201 captcha_invalid` / `1000204` 需验证码 / `1000206` 验证码失败）。而 `src/xiaohuanxiongClient.js` 的旧流程是「先不带验证码直接 claim，被拒再走验证码」——那个「不带验证码」永远撞 400，且错误既不是 `needCaptcha` 也不是 `captchaFail`，于是**静默验证码 provider 从来没被调用过**，每次签到都直接判失败。现在改为：prepare 之后直接取验证码（桌面壳隐藏窗口跑阿里云滑块，sceneId `1pkmy0x3` / prefix `hk1r5l`，与官网前端一致）再 claim；验证码被拒（1000201/1000204/1000206）或 claim_token 过期（1000207）才换新验证码重试一轮；无 provider（NAS/CLI）标「需手动」。同时把 `1000201` 归入 `captchaFail`（原先只认 1000206，验证码被判无效会掉进「其他错误」分支直接失败）。桌面壳验证码窗口标题按 cfg 下发（ZCode 与小浣熊各显示各的）。真机联调实测：静默滑块 → claim → `granted_points 300`、`available_points 4944`（4644 + 300）。补回归用例钉死「claim 一律带非空 captcha_param」「被拒换新验证码重试」「无 provider 不发 claim」三条。
- **办公小浣熊产品页补齐按钮（1.8.8-test.3）**：用户实测装 1.8.8-test.2 后「没看到按钮」——账号已在（积分 4,644），但产品页既没有账号卡上的「立即领取」，也没有显式的扫码登录入口。根因有三处，全已补齐：① `src/panel.html` 的 `CHECKIN_PRODUCTS` 白名单漏了 `xiaohuanxiong`，导致账号卡「立即领取」按钮、产品页头部「今日已领」统计与「领取全部」按钮、仪表盘「今日领取」KPI 全都不渲染（provider 侧 `checkinXiaohuanxiong` 明明已就位）；② `src/daemon.js` 的 `/api/status` 的 `todayByProduct` 缺 `xiaohuanxiong` 键，面板回退 Qoder 的 10 点翻日界，每天 0–10 点徽章与签到落库日界错开、永远翻不成「今日已领」（已按 0 点翻日补齐，与签到轮 `dayKey(now,'xiaohuanxiong')` 同源）；③ 产品页信息条只挂了「推荐活动」，扫码登录仍要绕「添加账号」再切页签——新增「扫码登录」直达按钮（`data-xhx-scan` → `openAdd('xiaohuanxiong')`，直接开扫码面板并起码）。补静态回归用例钉死这三处挂点（`test/xiaohuanxiong.test.js`）。
- **修复办公小浣熊扫码二维码裂图（1.8.8-test.2）**：`src/xhxQrSvg.js` 此前把裸 SVG 源码交给面板 `<img src>`，浏览器按 URL 解析失败，扫码弹窗只剩裂图图标与 "QR" 占位文字、无法扫码。现新增 `qrDataUrl()` 包装成 `data:image/svg+xml;base64,…` 后再下发（内嵌 qrcode-generator 1.4.4 生成逻辑不变），面板 `<img src>` 直接可渲染；回归断言同步改为校验 data URI 前缀与 base64 解出的 SVG 头。
- **修复主窗口关闭时崩溃到托盘（1.8.7-test.27）**：测试机实测报错「Uncaught Exception: Cannot read properties of null (reading 'hide')」——`desktop/main.js` 的 close 处理直接读模块级窗口引用 `win.hide()`，而 `boot()` 尾部的 `createWindow()` 在 `second-instance` 已先建窗时会再建第二个窗口，两窗挂同一套 close/closed 处理；关掉另一窗后其 `closed` 把模块级引用置空，再关剩下的窗即崩溃（屏上留出无法交互的黑窗）。修复：`close`/`closed` 一律作用于本次 `createWindow` 捕获的窗口实例；`closed` 只在销毁的正是当前窗口时才置空；`showWin()` 在 boot 完成前只记录显示请求、boot 尾部凭请求只建一个窗，从源头保证全程单窗。补静态回归用例（恢复旧形态必红）并以仓库自带 Electron 最小探针实测原崩溃场景已消除。
- **CodeBuddy IDE 支持 Linux 凭据切换（1.8.8）**：`src/codebuddyIdeLocal.js` 此前只在 Windows / macOS 上实现了 Chromium Safe Storage 解密（Windows：Local State `os_crypt.encrypted_key` → DPAPI → AES-256-GCM；macOS：Keychain Safe Storage → PBKDF2-HMAC-SHA1(saltysalt, 1003, 16) → AES-128-CBC），Linux 上读不到 Safe Storage 密码，CodeBuddy IDE / CodeBuddy CN 的本机凭据既导不进来也切不回客户端账号。现在补上 Linux 路径：从 libsecret（GNOME Keyring / KWallet）读 `xdg:schema=chrome_libsecret_os_crypt_password_v2` 条目的密码（老版本只有 `application` 属性，两种查询都试，并覆盖大小写 / 连字符候选名），优先用 `secret-tool`，缺失时回退 `python3` + PyGObject；随后按新版 Electron 的迭代次数 1 做 PBKDF2-HMAC-SHA1(saltysalt, 1, 16) → AES-128-CBC（IV 为 16 个空格），密文前缀 `v10` / `v11` 布局相同、写回时保留原前缀。相关错误文案同步补齐四语词典。

## [1.8.7] (2026-12-10)
- **支持 Loomy 2.0 本机导入账号一键切号（1.8.7-test.25）**：`src/loomyLocal.js` 新增 Loomy 2.0 `Partitions/loomy-auth/Network/Cookies` 热读取与加密写回能力（按 Chromium 130+ `v10` AES-256-GCM + `sha256(host_key)` 绑定前缀编解码 `loomy_web_session`），本机导入时自动捕获网页会话并在切换账号时关闭客户端、同步写回 Cookies / `profile.json` / `session.enc` 且清理旧模型与头像缓存；`src/store.js` 仅向面板下发 `hasLoomyWebSession` 布尔标记（绝不外泄 Cookie 明文），`src/tenrouterAccounts.js` 同步至 10Router 时自动剥离 `loomyWebSession`，缺会话的短信直登或旧版账号切入返回 `LOOMY_NEED_WEB_SESSION` 明确引导；微信扫码登录拿到的 `loomy_web_session` 存入账号 `meta.loomyWebSession`，扫码进来的账号同样可一键切入本机客户端；同步四语 i18n 与单元测试。
- **修复 Loomy 微信扫码回调卡在「正在确认微信身份」（1.8.7-test.25）**：根因两层——桌面壳原本把扫码页丢给系统浏览器（opener 断开），改为内置授权窗后发现官网回调页的 `postMessage` 目标 origin 写死成官网自身，发不到本地面板。最终由桌面壳直接拦截授权窗导航到官网回调 URL 的 `code/state`，经 preload IPC 推给面板。取到授权码后**自动登录**（不再要用户点「登录并导入」），完成页改用项目统一的 72×72 内联 SVG 徽章（`src/authCallbackPage.js`），换票失败按官网真实错误码分流（会话过期 / state 不匹配 / 账号操作未完成各说各的话，不再一律回「已失效」），握手 cookie 失败不销毁以便重试，失败原因落运行日志。
- **适配 Loomy 2.0 客户端与每日手动签到（1.8.7-test.24）**：适配 Loomy 2.0（`loomy-desktop-v2`、`authProtocol: workspace`）本机数据目录 `~/.loomy`——`src/loomyLocal.js` 优先读取并 DPAPI 解密 `Cache/official-models/session.enc`（合并 `Cache/auth/profile.json` 昵称/脱敏手机与 `device-id`），同时保留旧版 `Public\Loomy\...\auth-session.json` 回退并屏蔽 2.0 写文件换号；`src/loomyClient.js` 积分查询切换为主走 `https://loomy.xunfei.cn/api/workspace/auth/points-summary`（兼容 V1 `points/records`）、模型列表优先走 `/api/v1/desktop/models`（404 回退 `/models`），并新增 `checkinLoomy` 对接 `POST /api/workspace/points/daily-check-in`（状态门控、+5,000 每日积分、人机安全验证提示）；在 `providers.js`、`checkin.js` 与 `panel.html`（`CHECKIN_PRODUCTS`）接入 Loomy 每日自动/手动签到，同步四语 i18n 词典并补齐 2.0 回归单元测试。

- **统一登录成功页 SVG 样式与 LobsterAI 邀请码快捷复制（1.8.7-test.23）**：新增公共模板 `src/authCallbackPage.js`，将 `lobsteraiAuth.js`（替换原纯文本 `LobsterAI ✓` 页）、`meooAuth.js`、`antigravityAuth.js`、`traeAuth.js` 及桌面壳 `desktop/main.js` 的 `authDonePage` 全部统一为项目现有的 72×72 内联 SVG 圆徽卡片样式（成功绿勾 / 异常琥珀感叹号，支持多语言并补齐回归单测）；同时在「添加账号 → 浏览器登录（LobsterAI）」弹窗内增加专属邀请码（`tjFw3Y`、`k9lGBg`）一键复制按钮及四语词条。

- **仪表盘「有效套餐 + 进度条」统一置顶（1.8.7-test.22）**：将 Antigravity、Loomy、mirasim、ZCode 的「有效套餐 N / M」与绿色 `.meter` 进度条统一调整为卡片首行置顶，与 QwenWork 及每日签到产品卡片保持一致的视觉基线。

- **仪表盘「有效套餐」统一加装进度条（1.8.7-test.21）**：将仪表盘产品卡的「有效套餐 N / M」收口为统一 `activePlanRow` 辅助渲染，为 Antigravity、Loomy、mirasim、ZCode 及通用兜底卡片的「有效套餐」行均补齐与 QwenWork 同款的绿色 `.meter` 进度条。

- **修复仪表盘 Antigravity 卡片错误显示「活动领取」提示**：此前 `prodCardHtml` 的 `else` 兜底分支把所有无签到产品都按 ZCode 渲染，导致主页 `Antigravity` 卡片副标题错显示为「活动领取 / 手动领取，或在标签页开自动…」，且产品页顶部也显示「剩余积分 -」。现为 `antigravity` 增设专属分支（展示「额度体系：5h / 每周窗口百分比」+「有效套餐」）、将 `antigravity` 纳入 `CREDIT_VIEWS`（产品页顶部统一显示「有效套餐」）、把 ZCode 的「活动领取」收口到 `p.id === 'zcode'` 分支，并补齐四语词条与 DOM 桩回归断言。

- **Meoo 积分不再显示「最早 9999-12-31 到期」**：12-07 用户截图里 380***392 账号行挂着这个假到期日——上游 `/api/mc/entitlement/get` 对不过期的积分笔回 `9999-12-31` 占位，源头 `flattenGrants` 把它当真日期带进快照，面板账号行再取「最早一笔」就露出来了。现在源头把 `year≥9000` 的占位日期归一成 `null`（不过期），`quota.parts`、daemon 快照、额度卡都不再带 9999；展示侧对存量 `meta.meooGrants` 快照再挡一层，过滤后没有真实到期日就不显示该细节。

- **备份与反重力整合 + 本地导出/云备份格式互通（1.8.7-test.19）**：整合 `build/1.8.7-test.18`（WebDAV 备份恢复、备份页签本地文件入口、备份净化与跨机状态重绑、口令本机记忆）与 `feat/antigravity-usage-ring`（Antigravity 环形百分比与三态配色、自定义安装目录独立弹窗常驻显示），并摘取 PR #80 的文件格式互通——`src/transfer.js` 的 `OWN_FORMATS` 补入 `creditdaddy-backup` 使本地导入可直接识别备份文件（来源标为 `creditdaddy`），`src/webdavBackup.js` 的 `applyBackup` 兼容 `creditdaddy-accounts` / `qoderdaddy-accounts` 迁移导出文件（仅合并账号，不改设置与状态）。

- **设置弹窗「自定义安装目录」输入框常驻显示修复**：此前 `#cfg-client-dirs-field` 挂有 `hidden` 渐进隐藏，但 `.field { display: flex; }` 优先级高于浏览器原生 `[hidden]` 导致空白。现改由设置面板「配置安装目录」入口打开独立弹窗 `#m-client-dirs` 直接渲染全部 13 条产品目录输入框（保留产品页「未安装」入口点击后定位聚焦）。

- **Antigravity 额度卡环形百分比布局与配色优化**：桶卡改为左右双区 Flex 排版（左侧上下两行展示「模型·周期 + 重置时间」，右侧居中展示「18px SVG 圆环 + 等宽百分比」）；三态配色规则为 ≥70% 绿色（`--ok`）、0%<额度<70% 橙色（`--warn`）、0% 整体置灰，1 小时内临近重置高亮绿色。

- **WebDAV 备份页签补齐本地文件入口与口令本机记忆（1.8.7-test.18）**：设置 →「备份与恢复」页签此前只有 WebDAV 云备份，本地加密文件的导出 / 导入还得绕回仪表盘工具栏；现在页签顶部直接提供「导出到文件 / 从文件导入」，复用同一套导出弹窗与文件选择导入链路。账号导入 / 导出、WebDAV 备份 / 恢复的加密口令现可勾选「记住口令（本机保存，下次自动回填）」，默认勾选，随机密钥混淆后仅存本机 localStorage，不上传、不落日志；未勾选时不保存，清空密码框即不再预填。保留本地主线已合的备份净化（剥 Trae 私钥 / AutoClaw 轮换 RT）与跨机签到状态按新账号 ID 重绑，不回退。四语词条与 CHANGELOG 同步，回归用例覆盖页签入口与四语一致性。

- **Antigravity 重置时间挪桶卡右上角 + 整卡再收紧（test.17）**：12-04 用户反馈「收紧一点，重置时间可以显示在右上角」。桶卡改相对定位，重置行绝对定位到右上角小字（9px、灰字、超宽省略、完整时间进悬停），底部整行省掉；桶卡内边距/行距再压一档（padding 6/8/7→5/8/6、大字 16→15px、水位条 5→4px、桶间距 6→5px、账号卡 padding 10/12→9/11），高度明显下降。四态兜底文案与「每桶必有重置行」不变；DOM 桩钉右上角绝对定位与 15px/4px 收紧口径。

- **Antigravity 额度桶重置行每桶必有，0% 不再空着（test.16）**：12-04 用户截图反馈「0% 拿不到多久重置吗，怎么没眼显示」——.ai 账号只有 Gemini·5h 一个真桶（API 未回重置时间），其余 0% 都是上游没返回该窗口的占位桶，下方全是空白。现在重置行固定渲染、按四种情况兜底：被族零传染的桶显「随每周窗口重置恢复」（恢复时间进悬停）；有 resetAt 显正常倒计时；不限量桶（无 resetAt 且满额）显「不限量」；其余显「暂无重置信息」灰字——绝不留白。四语补 3 词条（随每周窗口重置恢复/暂无重置信息/不限量），DOM 桩钉「每桶必有重置行 + 被传染桶文案」。

- **Antigravity 额度卡三收紧：族零传染 + 大字统一黑 + 卡片瘦身（test.15）**：12-04 用户截图三反馈一次改齐。①每周窗口真 0（数据在、值为 0）时同族（Gemini / Claude·GPT）5h 滚动桶强制显示 0%——每周池耗尽时 5h 有余量也用不了，被传染的桶不再残留自己的重置倒计时（避免「0% · 2 小时后重置」误导），归零原因看同族另一桶的重置时间；缺桶占位（上游没返回）不算真 0、不传染。②百分比大字不再绿/黄/红上色，统一正文黑，颜色只留给水位条三档。③整卡收紧：卡内边距/行距/字号各压一档（大字 21px→16px、水位条 7px→5px、卡 padding 12/14→10/12、桶间距 8→6px），两列布局不变。DOM 桩加 ag-mid 中段档账号钉「大字黑、水位条仍三档」，ag-ai 数据改成截图实况（每周 0 → 5h 传染 0）。

- **Antigravity 账号卡真两列——auto-fill 数学放不下改固定 2 列（test.14）**：test.13 把账号卡最小宽压到 540px 后实测仍是单列——`repeat(auto-fill, minmax(540px,1fr))` 在 1120px 内容区里数学上放不下两张（540×2+gap>可用宽），网格永远塌成一列，用户看到的就是「还是单行」。现在改为 `repeat(2, minmax(0,1fr))` 硬两列并排（≤900px 窄窗降级单列），卡内四桶 2×2 与呼吸灯/Pro/三档配色、缺桶补 0% 全不变；DOM 桩断言钉死硬两列与降级点。

- **Antigravity 账号卡恢复双列（test.13）**：test.12 桶内已是 2×2，但账号卡最小宽 560px 在面板 1120px 内容区里放不下两张（还要算 padding/gap），实测仍是单列竖排。把账号卡最小宽压到 540px，两张卡稳稳并排一行，桶内 2×2 与呼吸灯/Pro/三档配色、缺桶补 0% 全不变。

- **Antigravity 额度卡定稿 2×2 布局（test.12）**：按用户实测反馈改回 2×2——账号卡两列并排（560px 起），每张卡内四个桶也排 2×2，同系列的 5h + 每周同排（Gemini 一行、Claude·GPT 一行）；呼吸灯凭据、Pro 档位牌、绿/黄/红大字与粗条、缺桶补 0% 全部保留。DOM 桩钉账号两列与桶 2×2 规则。

- **Antigravity 账号行补 Pro 档位徽标（test.11）**：官方客户端账号名旁有描边圆角的「Pro」档位牌，CD 照此补上——额度查询首次从 loadCodeAssist 解析出的 tier 已落账号 meta，这次只在 publicAccount 对 antigravity 下发 `agTier`（其余 meta 不外泄），面板按官方样式画描边小徽标，未解析到就不显示。DOM 桩钉 Pro 有/无两态，smoke 用例钉 publicAccount 的产品线门禁。

- **Antigravity 凭据状态改呼吸灯 + 缺桶补 0%（test.10）**：test.9 的「凭据有效 · 自动续期」静态徽标改成面板既有的 `.dot.on.pulse` 呼吸灯小圆点（告警时按主题琥珀/红色脉冲，完整说明进悬停），沿用现有动画不另起样式。额度窗口若上游没返回（截图里 .ai 缺 Claude·GPT·5h），按四个固定窗口槽位补 0% 占位小卡，保持每行四块齐整；DOM 桩加缺桶账号验证 0% 占位与呼吸灯分支，四语补一条占位提示词条。

- **Antigravity 额度卡左列压窄并融入面板视觉语言（test.9）**：test.8 的左侧账号信息占约 1/4，显得头重脚轻。现在账号名 + 凭据状态 pill 收进标题行，邮箱只留一行小字，刷新/删除按钮收窄；省下的宽度全给右侧四个桶卡。桶卡配色改用面板现行的 `--tertiary` / `--warn` / `--ok` / `--err` 变量与既有圆角、字号、间距，暗色模式和狂野派主题自动跟着走，不再另成一套观感。DOM 桩核对左列宽度规则、凭据 pill 与主题变量，四语词典不变。

- **常驻轻量化模式（issue #77）**：托盘常驻时此前 GPU 合成进程、音视频 utility 进程和收进托盘后一直活着的面板渲染进程合计占掉大几百 MB 私有内存。现在桌面壳启动前固定禁用硬件加速并把音视频服务合进主进程（网络服务刻意保持独立，daemon 崩溃隔离不动）；面板收进托盘 10 分钟后自动销毁渲染进程，后台自动领取不受影响，下次点托盘自动重建。新增「设置 → 通用 → 常驻轻量化 → 托盘时回收面板渲染进程」开关（默认开，四语文案齐备），关掉即进程常驻、重开更快；daemon 设置接口即时热生效，NAS/纯浏览器不显示该开关。专项回归 4 用例 + 面板启动桩钉住开关显隐/落盘/重建，网络服务合并被反向断言禁止。

- **Antigravity 同一授权码重复消费不再报 invalid_grant**：浏览器自动回调已经换票、用户又把同一回调粘回来（或反过来）时，Google token 端点第二次必回 400 `invalid_grant`；进程内记下已成功换票的 code，重复到达直接回「已完成登录」终态，不再二次打换票端点，daemon/面板也不再弹红色授权失败。

- **Antigravity 图标换成官方 A 标 + 清理旧失败提示**：导航按钮此前仍是手写紫色星形 SVG，`prodIcons.json` 里新加的官方 A 图标根本没被引用，所以 test.2 之后截图里依然显示占位星；现在导航 `<img>` 直接使用官方图标，并加逐字一致性回归钉住三处资源。另修掉授权弹窗的旧红字残留：重新发起授权或粘贴回调时先清空 `dev-status`，不再把上一次 HTTP 400 的错误挂在成功流程上。本地测试包 1.8.7-test.5。

- **Antigravity 自动回调换票也走代理兜底**：此前只有「粘贴回调」用 `fetchJsonRace`（直连 + 面板代理 / `HTTPS_PROXY`），浏览器自动回调路径却把旧的直连 `postForm` 当默认 `fetchImpl` 传进 `exchangeCode`，代理永不出场——浏览器显示「授权成功」、回调也确实打到本机，但 CD 换票仍报 `fetch failed`，面板账号计数停在 0。现在自动回调、粘贴回调、token 续期三条路径统一走代理兜底；新增一条「直连失败也能换票入库」的回归用例，反向验证去掉修复必红。本地测试包 1.8.7-test.4。

- **Antigravity 额度按独立窗口桶逐行展示**：产品卡此前把 5 小时/每周等多个桶压成一条「剩余 27%」和一条分段条，桶名只在悬停提示里，和 10Router 的分窗口卡对不上。现在反重力卡的每个桶单独一行（名称 + 剩余百分比 + 重置倒计时 + 三档水位条），零余额桶照样显示。

- **Antigravity 图标换官方 A 标 + 额度组合桶修复**：图标改用 10R 现成的 Antigravity 官方蓝紫渐变 A 标（不是 Google G）。额度读不到（「项目 ID 读不到」）按 10R #98 修正：消费级账号 loadCodeAssist 本来就不返回 cloudaicompanionProject，固定用官方共享哨兵 `aicode-consumers` 作为 project，不再误报重登；daily-host 的 quota summary 只回 Claude/GPT 组时，从 `retrieveUserQuota` 把 gemini-* 逐模型桶按最保守剩余聚合成 Gemini Models 5h/每周两行（组合桶，10R 2026-12-01 口径）；额度请求统一走 fetchJsonRace（代理生效）。新增 2 用例钉住组合桶聚合与共享项目，专项 11/11 绿。

- **Antigravity 粘贴回调兜底 + 换票走代理**：浏览器里授权成功但面板报「授权失败: fetch failed」的场景，根因是 CD 直连 `oauth2.googleapis.com` 换票失败（浏览器能通、守护进程直连不通）。现在 Google 换票 / userinfo 统一走 `fetchJsonRace`（面板代理配置或 `HTTPS_PROXY` 生效），并在浏览器登录窗加「粘贴授权回调地址」入口：把浏览器地址栏的 `localhost/callback?code=...&state=...` 整条粘回面板，服务端用同款 redirect_uri 换票并按 uid 去重入库；也支持只粘 code（state 校验在有多条存活会话时生效）。9 个专项用例全绿（含粘贴成功 / state 错配拒绝）。
- **Antigravity 浏览器登录修正**：Google 账号页拒绝 CreditDaddy 内置容器窗的旧版 Chromium 指纹（「系统不再支持您的浏览器」），且持久化会话槽仍是同一容器窗、换槽也无效。此线固定走系统浏览器，隐藏 Google 会话槽选择，并把提示文案改为「系统浏览器打开 / 内置容器窗会被 Google 拒绝」；登录链接二次点击同样强制系统浏览器。
- **Antigravity（反重力）独立登录查额度**：新增独立产品线，面板「添加账号 → 浏览器登录 → Antigravity」走 Google 官方 OAuth 授权码流（复用 10Router 的公开客户端 ID 与 scope，本机回环回调 + state 绑定），只把凭据存进 CreditDaddy 本机账号库；额度读 `retrieveUserQuotaSummary`（daily → sandbox → prod，10R 同款顺序）的 5 小时 / 每周双窗口百分比，summary 不可用时回落逐模型配额，401 自动 refresh 并回写。不签到、不切客户端、**不进 10Router 同步映射**，专门用来查看你自己的号，完全避开 10R 登录测试导致封号的风险。回归 8 用例（授权 URL / 回调 CSRF / 双窗口解析 / 401 续期 / 10R 隔离红线）全绿，四语词典 + 面板冒烟通过。
本版主题:**WebDAV 备份与恢复——账号 / 可迁移设置 / 签到状态一键加密上云,多平台快速导入导出（方案移植自 FlClash 的 DAV 实现）**.
Theme: **WebDAV backup & restore — one-click encrypted off-box backup of accounts / portable settings / check-in state for fast multi-platform import & export (ported from FlClash's DAV implementation)**.

- **WebDAV 备份与恢复**:设置新增「备份与恢复」页签——连接坚果云 / InfiniCloud / 群晖等标准 WebDAV（Basic 认证,服务端 401 回 Digest challenge 时自适应换 Digest MD5）。备份 = 全部账号（含凭据）+ 可迁移设置白名单（locale / autoCheckin / checkinIntervalMin / updateSilentDownload / autoclawInviteDefault）+ 签到状态,打包成加密信封上传远端 `/creditdaddy/<文件名>`;一律复用 transfer.js 的 scrypt + AES-256-GCM 信封（与文件导出同强度）,口令必填、绝不保存、绝不落日志——遗失口令远端备份无法解开。恢复走 parseImport → importAccounts 既有合并逻辑（同 token/uid 去重续期,本地多出的账号不删除）,恢复完成后自动重同步签到调度器（与 PUT /api/settings 同口径）;panelKey / 客户端安装目录 / WebDAV 配置等本机属性不随备份迁移。传输层 src/webdav.js 零依赖（Node 原生 http/https）:OPTIONS 探活 / MKCOL 建目录（405 视为已存在）/ PUT / GET、手动跟随重定向（PUT 保持 PUT）,跨源重定向绝不转发凭据。面板口令不回显（只回 hasPassword）,日志不落口令与 token。回归:新增 test/webdav.test.js 13 用例（传输层认证/重定向/跨源凭据、备份构建、端到端备份恢复合并、daemon 路由校验、面板页签在场、四语词条一致）,全量 745 项通过。

- **AutoClaw 国内版刷新后不再被判成国际号（issue #78）**：国内短信号 access 过期后由 CD 代刷（签到链或额度轮），刷新完就开始稳定报 `[401] Invalid token` 并进 `refresh failed` 循环（用户实测连续 4 天）。根因是上游账号面**出签令牌的家族前缀跟随请求体的 `source_id`**——发 `'agent'` 出 `agentaccess_token`/`agentrefresh_token`（CN 家族），发 `'autoclaw'` 出 `autoclaw*`（intl 家族）；而 CD 判归属区域恰恰按同一前缀认（`agent*` = CN）。此前 `autoclawPost` 与每日签到对所有区域都发常量 `'autoclaw'`，于是 CN 号刷新一次就被铸成 intl 家族 → 判成国际号 → 请求打到国际域 → 该域不认国内令牌 → 401 → 网关重试 3 次后锁号 2 分钟 → 循环。现在 `source_id` 跟随区域：CN 发 `'agent'`、国际发 `'autoclaw'`（解不出区域时按国际兜底，绝不猜成 agent），三处调用点统一（账号面 POST、每日签到 task-complete、邀请码绑定）。2026-12-07 实测同一枚 CN refresh_token、同 host、同 device_id，只换请求体 `source_id` 即可复现两种出签家族。⚠ **已落库的 `autoclaw*` 污染令牌需要重新刷新一次才会回到 `agent*` 家族**（CD 侧等下一轮到期代刷或手动刷新额度即可，10Router 侧同改后同理）。两仓同改（10Router `open-sse/shared/autoclaw/client.js` 同两处）。回归：`test/autoclaw.test.js` +3 例（source_id 纯函数与出签家族自洽 / CN 刷新两跳都发 agent / 国际号维持 autoclaw），签到与绑定两处既有断言按新口径钉，专项 71/71、全量串行 733/733；反向验证把修复改回常量即 4 条用例转红。

## [1.8.6] (2026-11-30)

本版主题:**ZCode 账号接入 10Router 连接同步（三渠道分流：国内 plan JWT → zcode-cn / 国际 coding-plan API key → glm / bigmodel 明确跳过不硬推，凭据罐绝不随载荷出本机）+ AutoClaw 额度卡补齐逐包到期 + AutoClaw 邀请码推荐池填码上线（推荐只对国内版账号）+ npm dual-use 双用途声明随每版必带 + CI 矩阵升 Node 22（quwork/tenrouter 沙盒用例要 node:sqlite）+ 更新静默下载开关（桌面版可选关）+ ZCode OS Keyring 同步 spawn 卡死修复 + 邀请池追加第三码并排除本账号自码**.
Theme: **ZCode accounts joined the 10Router connection sync (three-channel split: CN plan JWT → zcode-cn / international coding-plan API key → glm / bigmodel explicitly skipped, credential jar never leaves this machine) + AutoClaw quota card per-batch expiry + AutoClaw invite-code recommendation pool (CN accounts only) + npm dual-use contentPolicy & DISCLOSURE shipped with every version + CI matrix upgraded to Node 22 + opt-in silent update download (desktop) + the ZCode enc:v2:os keyring synchronous-spawn freeze fixed + invite pool gains a third code with each account's own code excluded from its recommendation**.

- **AutoClaw 邀请推荐池排除本账号自己的码**（2026-11-30 用户截图实锤）：池内三码全部来自维护者自家账号——给某账号开填码弹窗时可能抽中它**自己的码**，用户照抄必被上游拒（自绑必拒 400001）；原预填守卫只挡设置预填，没挡池推荐这条路。现在推荐前先按 acInviteCode 大小写不敏感排除本账号自码（acInviteCode 开过「我的邀请码」弹窗即有值，拿不到时按现状推、预填守卫兜底）。回归用例改钉新形状 + 自码排除双断言，反向验证过（摘守卫必红）。
- **更新静默下载开关（桌面版）**：设置新增 `updateSilentDownload`（默认开，维持现状）。关掉后检测到新版只提示、不再自动下载——更新窗出现「下载并安装」主按钮，点按才触发 `downloadUpdate()`（下载中按钮显示「稍后」而非「取消」：无中断 API，不误导）；壳每次检查前读设置写 `autoUpdater.autoDownload`，改动即时生效无需重启；面板设置→通用开关仅桌面版显示（纯浏览器/NAS 无自更新通道）。回归：`test/desktop-update-silent.test.js` 6 用例（daemon 读写/面板门禁/壳实时读盘/通知不动手/主按钮真下载/兜底按现状；正式定版时补写并反向验证——原提交说明自称带此文件但实际漏提交，出包时抓到）。
- **ZCode enc:v2:os 密钥同步 spawn 卡死修复（2026-11-30 事故）**：`resolveOsKey` 的 PowerShell CredRead 回退此前用 `execFileSync` 同步跑——daemon 在 Electron 壳内，原生 keyring 模块缺失的机器上一触发 ZCode 凭据解密（导入 / 切换 / 状态轮询 / 网关轮换 / 10R 同步）就把主进程冻成「未响应」。现在同步路径**绝不 spawn**：只吃缓存/测试注入/原生模块（`@napi-rs/keyring` 是直调 CredReadW 的微秒级系统调用，不受限），未命中返回 null 并 kick 一发后台预取；PowerShell 读取改 `execFile` 异步版（15s 超时），按 account 合流 + 失败 60s 冷却，绝不在 30s 状态轮询里开出 PowerShell 风暴。预取自带门控：凭据文件里没有 `enc:v2:os` 密文就不碰读取器（纯 v1 老环境/测试零开销）。异步入口统一先 `await prefetchOsKey()` 再走同步判定（zcodeClient 五处、daemon 切换/导入路由、10R 同步分流、网关轮转队列、startScheduler 预热），保证首轮解密就有缓存。**回归**：`test/zcode-4.0.test.js` +4 用例（冷缓存同步返回 null 且读取器零调用、v1-only 门控、指纹不匹配拒用、失败冷却只重试一次），全量 689/689 串行通过。


- **ZCode 账号接入 10Router 连接同步（三渠道分流）**：映射表补 `zcode: 'zcode-cn'`（2026-11-30 接入），同步流程按 `zcodeSyncTarget` 逐账号判渠道——
  - **zai_cn（ZCode 4.0 国内）→ 10R `zcode-cn`**：推 plan JWT（`zcodejwttoken`，与反代网关 claimToken 同源；10R 自家 OAuth 的 accessToken 就是同一枚，T-209 双边互证）。
  - **zai（Z.ai 国际）→ 10R `glm`**：推客户端自存的 coding-plan API key（config 明文键优先、credentials enc 键兜底，组合键形状校验）；浏览器登录快照缺 key 的明说跳过，指引重新本机导入补齐。
  - **bigmodel → 明确跳过记原因**：10R 无对应账号线（glm-cn 纯 apikey 形态），不硬推。
  - **rt 判定**：任何渠道不外推 refresh token（zai_cn 上游不发 rt；zai 的 rt 留在凭据罐，罐整体不出本机）；CD 无自主刷新链路，不需要 AutoClaw 式定时重推——重登/重导入后手动再同步，10R 按 JWT sub / 同 key 原位更新。
  - **安全边界**：同步行 meta 换成只剩 loginProvider 的空壳——加密凭据罐（全部 oauth:* 密文 + config 明文 key）绝不随 transfer 载荷出本机。
  - **面板与文案**：账号管理渠道开关加 ZCode（额度卡不推，10R 连接自身出卡）；同步弹窗提示语与「没有可同步的账号」去掉「zcode 待反代就绪后支持」；i18n 四语尾部插入。
  - 回归：`test/tenrouter.test.js` +5 用例（映射行 / zai_cn 推 JWT 且 rt 与凭据罐不外泄 / zai 推 key 且 config 优先 / 缺 key 跳过不拖垮同轮 / bigmodel 跳过 + 旧快照按凭据键判渠道），全量 685/685；实机池 4 个真实账号分类器全中。
- **npm dual-use 双用途声明随每版必带（161af04d）**：根 package.json 带 `"contentPolicy": {"class": "dual-use"}` + 仓库根 `DISCLOSURE` 文件（英文）且进 `files` 白名单——防 npm 恶意软件扫描误判（1.8.5 publish 曾被拦）。**红线：声明一旦随版本发出，之后版本不得移除，删除需 Trust & Safety 重新过审。**
- **CI 矩阵 Node 20→22（fc9d1360）**：quwork/tenrouter 沙盒用例要 `node:sqlite`（>=22.5），Node 20 已 EOL；版本指纹网关用例改平台无关（b139f9bd）。
- **仓库卫生**：1.8.5 验包脚本参数化收编为 `verify-package.cjs`（c287f0cd）；`desktop/build.json` 补 gitignore + release-check 开头 unset `ELECTRON_RUN_AS_NODE`（95beb87b）。
- **AutoClaw 额度卡补齐逐包到期（「20,486 全绿但 1 万今晚就死」不可见修复）**（2026-11-29 实测）：AutoClaw 官方积分页逐笔带到期（每周限时激励 / 新用户积分发放 / 每日签到各有到期日），但 `agent-assetmgr/api/v2/wallets` 把每类积分抹成一个数、**不带任何到期字段**——CD 与 10Router 的额度卡此前都只能画一条满绿大数，哪笔积分何时作废完全不可见。
  - **新端点接线**（桌面客户端 credits.expiring_batches 同款读法，CN 域 2026-11-29 实测）：`GET /agent-assetmgr/api/v1/points/expiring-instances?biz_app_id=autoclaw&window_seconds=366d&page_size=100` 逐实例返回 `{ balance, expires_at }`，`page_token` 翻页（跟满 3 页）；同日到期并成一格、已过期/零余额剔除、按日升序。桶在场时**替代**分类钱包行（两者切同一笔钱，并列会让明细与分段条数两遍），窗口外（366d 之外）的钱补一条无日期「远期积分」残差行，保证明细恒等于大数；桶读不到则回落分类行（旧形态兜底），绝不拖垮额度卡。面板分段条与 soonest 倒计时（「N 于 MM-DD 到期」）由既有 parts.expiresAt 通道自动呈现，四词典 +3 条（到期积分 / 远期积分 / 远期到期积分）。
  - **签到状态以台账兜底（task 行滞后于自家台账）**：实测台账 01:06 已入账「每日签到」+200 / 「每日签到奖励」+300，而 task-list 的 `daily_signin` 仍 `incomplete`——`fetchAutoclawSigninStatus` 在 done=false 时改查 `GET /agent-assetmgr/api/v1/ledgers_std` 当日 credit 行，`description` 精确等值「每日签到」（连签加成行是另一笔，前缀匹配会双触发）即单向翻正；台账只见历史，无行 ≠ 未签，反向永不成立。自动领取职能零改动。
  - 回归：`test/autoclaw.test.js` +5 用例（同日并格与残差行 / 覆盖全数不出残差 / 读不到回落分类 / 端点失败不拖垮卡 / 台账兜底翻正与连签行不算本体），autoclaw 62/62。
- **AutoClaw 邀请码推荐池填码上线：推荐只对国内版账号**（维护者两码进池，2026-11-29）：
  - **推荐池填入国内版码**（CN5RTLJH / LNMNWWWW / NNS96PMD，2026-11-30 追加第三码分摊消耗）：填邀请码弹窗随机推荐一个、消耗均摊（口径照 Loomy）。⚠ 上游限 15 人、30 天内有效——名额满了要退役换码（参考 Loomy 池 8YZCH5 17/20 将满退役的先例），别让用户绑一个发不出奖的码。推荐行只对 autoclaw-cn（国内版）账号渲染：intl 是独立账号体系，绑 CN 码只会白吃一次失败，intl 保持通用文案无推荐。
  - **预填口径不变**：面板设置 → 通用里保存的「自己的码」（autoclawInviteDefault）仍是预填主力且不受线别门禁，没配预填才走池子推荐；弹窗文案按来源分两支——设置预填走「默认填入预存的邀请码（可在面板设置 → 通用里修改）」、池子推荐走「推荐使用邀请码（复制到下方即可）」，两侧用例原样钉死。
  - 回归：`test/autoclaw.test.js` +1 例（池非空、码 8 位大写字母数字、CN 门禁、推荐文案与 placeholder 双分支）。
  - **顺修预填保存的误报红错**：设置里保存预填码时值已落盘，但回包落进兜底 400「请求未携带任何设置字段」（952e2583 漏了回包分支），面板点「保存」会弹红错——单独保存预填码现在正确回 200。


- **自定义客户端安装目录（通用机制 + 渐进披露）**：客户端装在非常规位置（如 D:\Apps）时全线「本机扫描不到」——「打开客户端」没反应、WorkBuddy 切换被硬拦「未安装」、ZCode 版本指纹失明。新增 settings.clientInstallDirs（产品线 → 安装目录），优先级统一「用户手填 > 注册表自动发现 > 内置候选」，13 线全覆盖（src 侧 detect 家族、桌面壳 12 个 open-*-client、ZCode 网关版本指纹）；daemon 校验目录存在性、保存即刷进程内缓存（detect 全同步只吃缓存）、startScheduler 预热恢复重启。渐进披露（用户口径「自动检测不到再提示才合理」）：设置→通用整块默认隐藏，只有已配置过或点过入口才出现；入口挂在各产品页「客户端：未安装」处与「添加账号」扫描空结果处，点击直达设置并定位该线；列表默认只列「有账号且扫不到」∪ 已配置线，其余收进「显示全部产品线」。回归：`test/clientDirs.test.js` 11 用例（清洗/缓存/候选/校验/loomy 行为代表/trae 变体交叉钉/daemon 静态钉/面板渐进披露钉/壳全覆盖/启动预热），四语词典 +12 条；串行 706/706。

## [1.8.5] (2026-11-27)

本版主题:**四线合一正式版——新增 QuWork 产品线 + AutoClaw（智谱澳龙 / AutoGLM）全量接入（含 2.x 本机收割与用量同步）+ mirasim 额度改现行按笔到期口径 + 千问办公双线接入 10Router 用量同步 + Croli 产品线二次下架（存量账号兼容）+ ZCode 反代客户端指纹对齐 4.0.0 + 邀请 / 活动页内置「仅查看」窗；豆包每日签到风控拦截（710010702）走本机客户端自动化突破并按账号改准话术，签到徽章补进行中态并修掉「未领取」与「已签到」矛盾，点击后界面「闪动」的整页重绘风暴一并修掉；代理链路断连三处进程级守卫收尾（issue #72）；测试实例不再抢用户面板（端口遮蔽修复）；面板「读不到 ≠ 没有」体验修复；公告随包兜底与暂存门禁收口**.
Theme: **Four-line consolidated release — new QuWork product line + AutoClaw (Zhipu / AutoGLM) fully onboarded (including 2.x local harvest and usage sync) + mirasim quota moved to the current per-credit expiry model + QwenWork (both lines) joined the 10Router usage sync + Croli product line retired for the second time (legacy accounts kept compatible) + ZCode reverse-proxy client fingerprint aligned to 4.0.0 + invite / campaign pages now open in a built-in "view-only" window; the Doubao daily check-in risk-control block (710010702) broken through by automating the local client, with its wording re-aimed and counted per account, and the check-in badge given an in-progress state plus a fix for the "not claimed" vs "checked in" contradiction, with the whole-page re-render storm behind the post-click "flickering" eliminated; proxy-disconnect process guards completed (issue #72); test instances no longer hijack the user's panel (port-shadow fix); "unreadable ≠ missing" panel experience fix; bundled announcements fallback and staging gate closed out**.

- **突破豆包桌面端每日签到风控拦截（code 710010702）**：
  - **根因**：豆包服务端对每日首签做了原生客户端签名与行为环境校验（`bdticket.dll` TicketGuard、`metasecml.dll` 与 `bdms` 反作弊遥测），纯 HTTP 模拟请求无论带多少 Headers / Cookies / 设备指纹都会被判风控返回 `code: 710010702`——不是凭据过期，重登也解不开。
  - **做法（`checkinDoubaoViaLocalClient`，新增于 `src/doubaoLocal.js`）**：改走本机 Chromium 调试协议（CDP）在**真实客户端上下文**里点按钮——先探调试端口（默认 `127.0.0.1:19222`）是否已就绪，未就绪则用 `--remote-debugging-port` + 既有 `--user-data-dir` 拉起豆包、轮询至多 15 秒等它起来；随后 `Runtime.evaluate` 定位「立即签到」按钮坐标，`Input.dispatchMouseEvent` 依次发 mouseMoved / mousePressed / mouseReleased 真点一次，再用 `Runtime.evaluate` 复核结果。签名与安全栈全部由官方客户端自己完成，CD 不伪造任何设备身份。
  - **优雅降级（关键取舍）**：`checkinDoubao` 命中 710010702 才探测本机客户端并走自动化；客户端正在前台运行时（此时加不上调试端口）**默认绝不强杀用户正在用的窗口**，只返回可操作指引——在豆包窗口点「立即签到」，或退出客户端后交给 CD 自动调起；确需代劳时须显式传 `allowRestart:true` 才会关客户端重启。自动化失败按阶段如实报错（CDP 调试模式启动超时 / 未找到豆包聊天页面 / 未找到「立即签到」按钮 / 客户端未确认签到结果），成功回执走既有的 `+200 额度` 落库口径。非 Windows 平台与显式 `localFallback:false` 一律不走这条路。
  - **i18n 与回归**：四词典各 +6 条（引导与四种失败态文案）；`test/doubao.test.js` 新增两用例（710010702 → 自动化突破成功回写、客户端在跑 → 返回手动/退出指引而不杀进程），CDP 通道以注入桩 `_setCdpForTests` 隔离，测试绝不拉起真客户端。
- **豆包风控提示二次改版：话术按账号计数、并明确「手点也同一堵墙，别反复试」**（用户实测反馈：「豆包 cdp 好像有时候也不能签到，自己手动点也不能签到」）：上一版的话术把用户推向「打开豆包客户端自己点」这条路，而 710010702 是豆包官方对**该账号**的临时拦截——CD 的 CDP 代点和用户手动点会被一起拦掉；用户照提示点了没反应就判定「CD 坏了」并反复重试，而频繁重试正是加重风控的行为。
  - **话术三要素一次讲清**（`doubaoClient.js` 风控分支组装）：谁在拦（豆包官方临时风控，不是 CreditDaddy 出错、也不是账号失效）/ 手动点也撞同一道墙（不用反复试）/ 现在真正能做的（过几小时或明天再签；要代点就先完全退出豆包含系统托盘）。用户可见文案一律写 CreditDaddy 或「自动代点」，不写「CD」这类内部简称。旧误导句在测试里做**反向断言**（不得再出现）。
  - **CDP 失败分支统一出口 `doubaoCdpFailHint(reason)`**（`doubaoLocal.js`）：九种失败态（平台不支持 / 未装客户端 / 客户端非 CD 拉起 / 调试通道 15 秒未就绪 / 无聊天页 / 握手失败 / 无签到按钮 / 页面未确认 / 页面直接回风控）每条都写成「这一步卡在哪 + 你现在能做什么」；此前只描述现象，用户读完不知道该干什么。新增 `page_risk_blocked`：页面自己回了风控/系统错误时如实归因到官方拦截。风控分支不再用 `process.platform` / `detectDoubao` 预筛（与该函数自身的判据重复，且会让非 Windows、未装客户端的场景丢掉那句可行动说明）。
  - **按账号×天计数落盘**：`state.json:doubaoRiskBlocked = { day, accounts:{账号id: 次数} }`（按北京 0 点翻日，与豆包业务日同源）——多号同时被拦时不把 A 号的次数算到 B 号头上。toast 用短口径 `riskBrief`（「今天已试 N 次…」），完整四句摊在豆包卡片行（3 行截断 + tooltip），徽章风控态改「今日被风控」，长文案靠 `checkin.js` 把 `riskBlocked` / `riskBrief` 落进 `lastResult` 持久化（toast 四秒就没了，用户回头看卡片必须还知道该怎么办）。满 3 次追加「连续几天都这样请拿这个账号找豆包官方渠道反馈」。
  - **i18n 纪律**：服务端话术全部写成函数式 `() => t(...)`，**绝不做模块顶层常量**——daemon 的 `setLocale()` 在这些模块 import 之后才执行，顶层求值会把语言冻在 zh-CN，切了英/日/韩的用户照样读到中文（本次就是这样漏网 17 条，收口时补齐四语并让 `check-i18n` 归零）。多句拼接的分隔符也走 `t('；')` / `t('，')`（词典值内不含全角标点，否则英文界面冒中文分号）。
- **AutoClaw 短信直登不再吃 HTTP 307（登录端点改无尾斜杠 + 307/308 原样重放兜底）**（用户实测：「手机登录」填好手机号与验证码点「登录并导入」，红条报「AutoClaw 账号面返回非 JSON（HTTP 307）」，短信小号这条路整个走不通）：上游改了端点口径（2026-11-27 实测，用空 body 探测，不发短信、不碰任何真号）——`POST /userapi/v1/agent-login/`（带尾斜杠）现在回 **307 + Location: /userapi/v1/agent-login**，不带斜杠直接 200 + 业务 JSON，两者最终响应一致。而 CD 的 `fetchJsonRace` 默认 `redirect:'manual'`（这是有意的：follow 会把 301/302 的 POST 转成 GET 丢掉 body，307 还会把大 body 重放一次），于是「307 + 空 body」直接落进「返回非 JSON」分支。早期记的「少斜杠 404」已过期——现在正好反过来。
  - 端点常量 `AUTOCLAW_PATHS.smsLogin` 改用无尾斜杠形态。全表逐个探过（`refresh` / `agent-login` / `agent-send-code` 无斜杠都是 200），只有这一条带斜杠、没有别的斜杠陷阱。
  - 新增 `fetchPreservingRedirect`，`autoclawPost` 与 `autoclawGet` 都走它：遇 307/308 按规范**同方法同 body** 换 URL 重发，只跟一次（防 Location 自指成环），且只接受**同源**目标——跨域 Location 多半是被劫持或配置错，宁可不重放凭据也要明说「被重定向但目标不可用」，绝不静默把凭据发出去。上游哪天把斜杠口径改回去、或别的端点也开始跳转，都不会再静默失效。
  - 回归：端点形状用例改为断言无尾斜杠并加「绝不能再带尾斜杠」反向断言；新增重放用例（断言重放一次、相对 Location 按原 URL 解析、方法保持 POST、body 逐字节不变含 `device_id`/`source_id`，另钉跨域不跟、自指不成环）。两条在未修复代码上实测必红。i18n 四词典各 +1 条。autoclaw 49/49、全量 651/651、check-i18n 零漏网。
- **点击后界面「闪动」修复（额度批次不再逐账号重绘整页）**（用户实测：经常点按钮 / 卡片 / 组件之后界面就开始闪）。根因不在状态回写，在**重绘范围**：`loadQuotas` 的 worker 每拉完**一个**账号的额度就调一次 `render()`，而 `render` 是整块 `innerHTML` 重建——实测 52 个账号的一轮刷新 = **52 次全页 render / 156 次 innerHTML 重建（约 560ms）**。卡片上的 `.card` / `.icon-btn` / `.seg` 都带 `transition`，元素每次被销毁重建，动画就从头播一遍，连起来看正是「闪动」。
  - **为什么是「点一下」触发、且「经常」**：点击类动作后面跟着 `loadAccounts()`，而 `loadAccounts` 尾部就调 `loadQuotas()`；此外每 2 分钟的额度定时轮、以及从托盘 / 后台切回时的 `visibilitychange` 补刷也各走同一条路——所以不点也会闪，点了必然闪。
  - **改法**：worker 循环内不再重绘，整批 `Promise.all` 收束后统一 `render()` **一次**；被新一轮取代的旧批次不抢着重绘（避免交错渲染）。批次中途不画是可接受的——账号行本就有「读取积分中…」占位，数百毫秒后一次到位。实测同一轮降到 **1 次 render / 3 次重建（约 240ms）**。
  - **顺带核对过没有自激回路**：`render` / `renderProd` / `renderDash` / `cardHtml` 内均不调 `loadQuotas` / `loadAccounts` / `refreshAccountList`，不存在「重绘 → 触发刷新 → 又重绘」的循环；面板也没有 ResizeObserver / MutationObserver。单账号动作后残留的 `.then(render)` 与批次自带的那一次只是多画一遍，不构成风暴，未动。
  - **与下一条签到徽章问题是两回事**：加载态是状态回写问题，闪动是重绘范围问题，分别实锤、分别修——别把两个结论混成一个。
  - 回归：`scripts/panel-boot-smoke.cjs` 新增「一轮 `loadQuotas` 的重绘次数 ≤ 2」断言（包一层计数钉死），在未修复代码上实测必红（30 个账号 → 报 30 次），修复后为 1 次——不是空转断言。实测同一轮 innerHTML 整块重建从 156 次降到 3 次。
- **账号会话签到徽章修复：进行中显性 loading，「未领取」不再与「已签到」矛盾**（用户实测：日志已打出「豆包 就地重探通过（累计 2200 点，签到已签）」，账号行徽章仍挂「未领取」，看着像签到根本不生效）。两条根因分别钉死：
  - **重探读到上游已签必须落进账号状态**：`reprobeCookieAccount` 的豆包分支原先只把 `checked_in_today` 写进日志，账号行 `lastResult` 恒 null、`qoderDailyDone` 也不记，面板 `statusOf` 只能落到兜底「未领取」。现在上游说已签就落 `lastResult={status:'already', amount=上游 reward, streakDays=连续天数}` + 补 `lastCheckin`，并按签到轮同一口径把该账号的业务日写进 `todayDone`。**只在已签时写**——未签不得反填 `failed`，否则一次重探就把真实失败结果冲掉了（回归用例专门钉这条）。
  - **`/api/status` 的 `todayByProduct` 补齐 doubao / quwork**：面板徽章按 `todayDone[id] === todayByProduct[product]` 比对，缺该键时回退 `state.today`（Qoder 的 **10 点**翻日界），而签到轮落库按各 provider 的 **0 点**界——于是每天 0–10 点两处必然错开，即便上游已签、结果也落库了，徽章照样翻不成「今日已领」。这是「文案冲突且不生效」的第二半，与 ① 相互独立。
  - **进行中态显性化**：`statusOf` 在 `state.busy[id]` 期间直接返回「签到中…」（按钮同时转圈），点了 ▶ 到结果返回之前不再挂着静态「未领取」——豆包走本机客户端自动化通道要好几秒，只让按钮动、徽章不动，用户看不出系统在工作，只能干等一条转瞬即逝的 toast。
  - 回归：`test/doubao.test.js` 新增端到端用例（同进程起 daemon + 桩 fetch，绝不真打上游）——重探后账号行落 `already`、`todayDone` 补记、`/api/status` 的 doubao 日界与落库同源、未签时保留原结果；`scripts/panel-boot-smoke.cjs` 新增徽章四态断言（未领取 / 签到中… / 今日已领 / 昨日记录不得挂着已领）。两条用例都在未修复代码上验过必红（`doubao` 19/1、smoke 1 assert），不是空转断言。

- **新增 QuWork 产品线（quwork.cn，人人租 QurWork 桌面端同账号体系）**：协议整段源自 10Router `open-sse/shared/quwork`（quwork-auth@0.1.0 MIT，10R 已实测上线），本机真机交叉验证。单线产品线，无国际/国内之分——
  - **本机收割（只读）**：直读 `%APPDATA%\qurwork-desktop\qurwork-desktop.sqlite` 的 `auth_session` 明文快照（accessToken JWT 30 天 + llmToken sk- + 用户资料），`node:sqlite` 只读直读；客户端运行中锁库时走整库拷贝兜底；账号名（手机号）脱敏显示；设备标识按 uid 确定性派生。`QUWORK_DATA_DIR` 与测试注入钩子隔离真机库（qwenwork 事故同款纪律）。
  - **每日签到**：`/api/user/daily-reward/status|claim` 走 **status 门控三态**——`can_claim` 才领、`claimed=true / can_claim=false` 判已领、`wechat_required` 单独归类给指引，**绝不盲打 claim**（与 10R `quworkClaimDailyReward` 同款纪律）；`/api/user/refresh` 用旧 access 换新（非轮换：真机实测刷新后旧 token 仍有效到自身 exp，双副本各自刷新不互杀）。
  - **邀请码**：`/api/invite/summary` 取自己的码与使用进度，面板账号行「填写 / 我的邀请码」两按钮。
  - **非大陆 IP 一律 405**：阿里云 WAF 拦截，报错人话化并指向出站代理。
  - **10Router 同步**：走 10R 原生 quwork 渠道（registry `authModes:['oauth']`，apikey 通道 400，同 qwenwork 教训——只走面板密码的 transfer 通道建连接）；导出时把 accessToken 复制进 10R 的 `refreshToken` 栏（QuWork 无独立 rt，旧 access 本身就是刷新凭据）；不推额度卡（10R 连接自身出卡）。推理 llmToken 永不进 10R。**同步账号还吃 `accountSync.providers` 白名单**，老配置的非空勾选快照会静默滤掉新渠道（qwenwork 0 连接同款），故渠道清单迁移升到 **v3** 一并并入 quwork。
  - 面板挂点全套（导航 + cnt、VIEWS、PROD_ICONS、PRODUCTS/COMPONENTS、PROV、CHECKIN_PRODUCTS、CLIENT_LABEL、EMPTY_TIP / LOCAL_HINT、账号行两按钮、「我的邀请码」弹窗、desktop `open-quwork-client` IPC），i18n 四词典 +54 条，回归 `test/quwork.test.js` 16 例。
  - ⚠ **发版前收口的一处隐性回归**：AutoClaw 线并入时的冲突处理把 `quwork: 'quwork'` 映射行连同注释整段吞了，而面板仍标 QuWork「可同步」——同步会静默跳过整条产品线且无任何报错（与 croli 当年被渠道白名单挡掉同类）。已按原样恢复，并给映射表补 quwork / croli 显式断言（`src/tenrouterAccounts.js:38`；croli 那条现已随二次下架翻成「必须为 null」）。
- **Croli 产品线二次下架（2026-11-28 用户拍板；期间曾在 1.8.4-test.21 首次下架 → test.28 / 本版一度恢复）**：恢复后仍留不住——上游 `ds.croli.net` 的余额接口频繁 `newapi_unavailable`，凭据完全有效也读不到积分，同日两次「积分读取失败」，用户本机实测反复出现。**下架配方照首次那笔（a7a79ab4），恢复那笔（5de5ba5c）留作对照**，实现整套从提交中摘除：
  - **摘除范围**：`src/croliAuth.js` / `croliClient.js` / `croliLocal.js` 与 `src/assets/providers/croli.png`、`docs/croli-account-switch.md`、`test/croli.test.js`；PRODUCTS 去 croli（`productImpl('croli')` → undefined）、面板导航 / VIEWS / PROD_ICONS / PRODUCTS / COMPONENTS / PROV / CHECKIN_PRODUCTS 挂点、`TENROUTER_PROVIDER_MAP` 的 croli 行与 access-only 同步（`ROTATING_RT_SYNC_PROVIDERS` + 30 分钟自动重推整段 `resyncCroliAccessToken` / `startCroliResyncWatch` 一并删）、用量同步的 croli 第七来源（`token_usage_turn` 账本采集器）。
  - **存量账号兼容（这次最关键的一条，核代码确认成立）**：`constants.js` 的 `productOf` 保留 `croli → croli` 显式分支（`src/constants.js:115`），所以账号库里已有的 croli 记录**不落入兜底 `qoder`、不删数据**，仍按同产品展示；面板把 croli 放进 `RETIRED_PRODUCTS`（账号卡不渲染入口，仪表盘「需要处理 / 最近领取」与额度轮询剔除），额度路由如实回 410、签到轮自动跳过。
  - **老配置不越权清理**：`accountSync.providers` / `sync.sources` 快照里残留的 `'croli'` 一律保留不动（那是用户存过的勾选记录）——映射表与 `SOURCES` 全集里已没有 croli，同步与采集天然跳过；`ACCOUNT_SYNC_MIGRATIONS` 与用量来源迁移行不再把 croli 并入新配置（当前版本 SOURCES_VERSION 6 / ACCOUNT_SYNC_CURRENT_VERSION 4）。
  - **公告与回归**：随包 `announcements.json` 保持 3 条、不挂「Croli 已下架」条，但**把 10Router 联动条里被列为可同步用量来源的 Croli 换成千问办公 / AutoClaw**（`SOURCES` 已无该来源，留着就是公告落后于代码；新增用例逐条比对公告清单与 `SOURCES`，并反向钉「不得出现 croli」）；线上源那份属对外动作、未动（原「不得展示下架公告」的反向断言相应摘除）；`test/croli-retired.test.js` 转为下架态回归（老账号库与老 tenrouter.json 残留 croli 不崩、不落入兜底、410 如实报错、同步安全跳过），`test/tenrouter.test.js` 钉 `mapProviderId('croli') === null`。
- **新增 AutoClaw（智谱澳龙 / AutoGLM 桌面端）产品线**：按 10Router 的双线口径接入（协议单一事实来源 = `10router/open-sse/shared/autoclaw/`，未自造端点）。双 provider 归一到一个产品页：`autoclaw`（国际版，Z.AI 账号，账号面 `autoglm-api.autoglm.ai`）与 `autoclaw-cn`（国内版，+86 短信码账号，账号面 `autoglm-api.zhipuai.cn`）——两套独立账号体系、token 不跨域，归属按凭据 JWT 的 `source_id` 判定（`agent*` = 国内）。
  - **本机导入（只读收割）**：解密 `%APPDATA%\autoclaw\auth.json` 的 Electron safeStorage 凭据（直接复用 `qoderApp.safeStorageCodec` 的 Local State + DPAPI + v10 AES-256-GCM 实现，未另写一份）。只读不写客户端文件。新增 `_setDetectForTests` / `_setCodecForTests` 注入钩子——装了 AutoClaw 的机器跑测试绝不碰真机目录（qwenwork 事故同款护栏）。
  - **每日签到**：走任务面 `POST …/proxy/autoclaw-task-complete`（`task_id: daily_signin`，服务端幂等）。三态映射既有签到口径（checked-in + 积分 + 连签 / already / failed），成功回写 `balanceAfter`（钱包总额）走既有落库；签到业务日按北京时间 0 点翻日（与上游一致）。
  - **额度**：纯积分账面，无总量无重置周期。主行是钱包 `total_balance`，非零分类钱包（奖励/每日/订阅/加油包/其他）作明细，task-list 可读时追加签到状态行。**读不到一律报错，绝不报 0**（10R 同口径）。
  - **凭据纪律（本线最关键的一条）**：refresh token 是单次轮换制，本机 AutoClaw 客户端也在刷同一条链。取值顺序 = 账号库 access 未过期直接用 → 过期则**重读本机 auth.json** 对齐客户端的最新一对（零副作用、不烧 rt）→ 两边都过期才由 CD 代刷（如实提示「桌面端下次刷新会要求重新登录」）。**绝不写回客户端文件**。另有归属校验：客户端换登别的号后不会把 B 的凭据串到 A 的账号行。
  - **10Router 同步（2026-11-26 口径 (a) 定稿）**：只同步 **CD 短信直登出来的独占小号**——那种号桌面客户端根本没登录，rt 只有 CD 一个持有者，所以走 croli 同款「剥 rt 只推 access + 30 分钟自动重推」（`resyncAutoclawAccess` / `startAutoclawResyncWatch`，只读账号库、绝不打上游）。**本机收割来的号一律不同步**（用户在「保持不同步 / 推 access-only / 推完整 rt 对」三选项中拍定第一项，理由至今成立：rt 单次轮换 + 桌面客户端 + CD + 10R 三副本必然互相刷废，比 meoo 那次多一个 CD 管不到的副本）。准入判据集中在 `canSyncAutoclawAccount()`，同步分组循环里硬拦并把原因写进摘要；渠道同步表（`AM_CHANNELS`）列双线但 `pushable:false`（额度卡由 10R 连接自身出卡）。
  - **国内版短信直登（新增 `src/autoclawAuth.js`）**：`agent-send-code` → `agent-login/`（验证码必须按数字发、端点带尾斜杠，与 10R `autoclaw-cn.js` 同源）。**device_id 铁律**：实测本机 `auth.json.deviceId` 与凭据 JWT 的 `device_id` claim 逐字节相同，所以 CD 登录必须自派生（MachineGuid + 固定命名空间）并落库复用——复用本机那条等于同设备登两个号，会挤掉桌面客户端会话。同 uid 已有本机收割账号时**拒绝合并**（否则 uid 查重会把本机号原位改写成「可同步」）。国际版 OAuth 不做：阿里云滑块回执只能浏览器产出，且回调 `localhost:18432` 与桌面客户端抢端口。
  - **邀请码（反解客户端 app.asar 得到真端点，推翻「无 API 口径」预设）**：`fission-v2/status`（自己的码 + 绑定状态 + 剩余名额 + 活动窗口）、`fission-v2/online-activity-info`、`fission-v2/bind`。只读实测本机号拿到自己的码与奖励口径（邀请方 1000 积分 × 限 15 人 × 30 天，被邀请方上游配 0），面板文案照实写、不照抄 Loomy 的「双方 +5000」。⚠ 上游 `bind_inviter_reward_event="bind_and_query"`：读 status 也参与发奖结算，所以只在打开弹窗时读一次，绝不进轮询；`bind` 有副作用且每号仅一次，代码就绪但从未对真上游打过。推荐池 `AUTOCLAW_INVITE_POOL` 首版故意留空（AutoClaw 码形态 8 位带 `CN` 前缀，与 Loomy 6 位不同）。
  - **AutoClaw 2.x 适配（本机收割 + 用量来源 + 打开客户端）**：客户端升到 2.x 后凭据不再落在 `%APPDATA%\autoclaw\auth.json`——新增只读通道 `autoclawDataDirV2()`（`%APPDATA%\AutoClaw-official`）：`device/active-product-account.json` 的 `accountKey`（32–80 位十六进制才认）定位 `accounts/<key>/`，读 `account-profile.json` 取身份、`account-credentials.enc` 用同款 safeStorage codec 解密（`['AutoClaw']` 前缀），`device/device-id.json` 取 deviceId。`detectAutoclaw` / `loadAutoclawLocalCredential` / `currentAutoclawUid` 一律 **2.x 优先**；国内版身份反解为 `official` / 2.6.0（原记 26 渠道 / 2.1.0）。安装探测补 `AutoClaw2.exe` 三处候选目录且排在 1.x 前（同装机器的「打开客户端」不再拉起旧版），进程判定同步认两款 exe。桌面壳的 AutoClaw / 豆包「打开客户端」改复用服务端的 `candidateClientPath()`，不再各写一份候选清单。另修一处 boot 期事故：`desktop/main.js` 的 `load` 原先是 `boot()` 里的局部 const，IPC 处理器看不见 → 点「打开 AutoClaw 客户端」弹 `load is not defined`；提升为模块级 `loadServerModule`。
    - **隔离护栏（踩过一次）**：`AUTOCLAW_DATA_DIR` 一旦设置就视为「显式指定数据目录」，`autoclawDataDirV2()` 直接返回 null、绝不兜底到真实 `%APPDATA%\AutoClaw-official`——否则只设旧覆盖的用例会绕过隔离读到**真机凭据**（1.8.5-test.2 首轮 `npm test` 实锤：断言输出里出现了本机 DPAPI 解出的真 token）。要测 v2 必须显式设 `AUTOCLAW_V2_DATA_DIR`。
    - **用量同步**：新增第八来源 `autoclaw`——读 2.x 的结构化日志 `%APPDATA%\AutoClaw-official\logs\model-token-usage.log`（`AUTOCLAW_USAGE_LOG` 可覆盖），行 provider 写 `autoclaw-<上游>`、endpoint `autoclaw://desktop`；`SOURCES_VERSION` 5→6，老配置的 sources 快照按版本自动并入。transfer 导出侧同时把 autoclaw 系的 `refreshToken` 置空——轮换 rt 只由 CD 持有，导出带 rt 等于再造一个互杀副本。
  - **不做**：扫码/网页会话捕获、面板换号（`switchTo` 固定报错给指引——换号请在客户端登录后重新导入；只读收割下写回会被客户端退出时用内存旧登录覆盖）。
  - 面板挂点全套：导航按钮 + cnt 计数器、VIEWS、PROD_ICONS、PRODUCTS/COMPONENTS、PROV 双线、CHECKIN_PRODUCTS、EMPTY_TIP、LOCAL_HINT、AM_CHANNELS、产品页头部「打开客户端」（含 desktop IPC `open-autoclaw-client`）、账号卡邀请码两按钮、「AutoClaw 手机登录」页签；顶部两段长说明精简为一行摘要 + 「说明」弹窗（用户反馈太啰嗦）；图标三处（导航内联 img / PROD_ICONS / prodIcons.json）与 `src/assets/providers/autoclaw.png` 逐字节一致（官方橙爪取自客户端 app.asar）。i18n 新增 93 条中文词条同步 en/ja/ko/zh-TW（门禁零漏网）。
  - 回归：`test/autoclaw.test.js` 51 项（协议纯函数、签到三态、refresh 的 400002 退路与双 host 判定、额度形状与「读不到不报 0」、临时目录 + 注入 codec 的收割（含 2.x 通道与 `AUTOCLAW_DATA_DIR` 不回退真机）、归属校验、凭据编排三态、邀请码三端点与 normalize（含 `data.status` 包裹层两种形状）、短信两步与 device_id 派生、活动页 URL 拼装只带三个非敏感参数、**两条安全线用例**：本机号绝不进同步集合 / 同 uid 本机号拒绝合并且原行不动、注册挂点全套）。可行性报告见 `docs/autoclaw-login-invite-sync-feasibility.md`。
- **mirasim 账号额度改现行口径（按笔到期，对照 mirasim 设置 › 额度页重做）**：mirasim 已不按「5h 滚动窗口 / 7d 全局上限 / 分模型上限」发放额度，CD 侧此前仍读 `/v1/limits` 老结构，面板显示旧套餐口径，还把 30d 池的占位 `reset_at`（2126 年）算成「36492 天后重置」。
  - **主数据源**改 relay `/v1/credits/activity` 的 `balance.lots`——按笔有效期、先用最早到期的；接口「分」单位 ÷100 显示，逐笔剩余额与到期日与 mirasim 额度页逐位一致。
  - **空间额度**读 `/v2/machines/:nodeId/credit`（nodeId 取自客户端 setting.json 的 cloudAttachState），`me.remaining` 为 null 表示不限。
  - **各智能体单独设定的额度来源**读本机 `collab/person-agent-routes.json`（按 uid，取值仅 local/cloud，与宿主校验口径一致），卡片列出「…等 N 个 单独设了额度来源」。
  - `/v1/limits` 降级为兜底信号：单池时 budget-used 当余额，多窗口只留窗口行；非 5h/7d 窗口不再输出 resetAt（杀掉占位倒计时）。
  - 末笔扣穿后服务端余额为负（真机 -2.27 分）：显示钳到 0，用尽态由 `exhausted` 表达。
  - 「本机账号」数量与用量**无对外接口**（候选路径全 404，宿主只走 websocket 帧），说明文案如实标注读不到；四语文案同步。
- **用量同步两笔修复（mirasim 来源，实测断供已闭环）**：
  - **双写去重吞账（11-18 后该来源一行都发不出去）**：mirasim 自 2026-11-18 起对每次中继调用先写一行 0-token 占位行、随后写同 id 的定型行；`collectMirasim` 原先「先到先得」的 id 去重让占位行占坑（随后被 0-token 过滤拦下）、定型行反被当重复丢弃（实测 usage 文件 relay 181 行、可发 0 行）。改为**同一 id 先合并成代表行（取 token 总量最大者、并列取先到）再走过滤**，时间戳与 10R 行签名以定型行为准；「只同步 viaRelay 行」口径不变。修复后 11 月可发 84 行 / 4367 万 token，8-10 月逐月行数不变（513/5873/5236）；补账靠水位线回看 2 天自动完成，无需手工清理。顺带把测试里 `us.collectMirasim ? … : null` 的静默跳过改为直接断言——本次断供没被拦住就是它。
  - **antigravity 直连纳入同步（口径例外放行）**：「只同步 viaRelay」的前提是直连行的上游就是本机 10Router、10R 已原生记账，而该前提对 antigravity 不成立——它是 mirasim 内置 agent，`agy.exe` 直连 Google 官方（`cloudcode-pa` / `generativelanguage.googleapis.com`），既不走 mirasim 云中继也不走 10R（NAS 与本机实例均无 gemini 通道），两侧零留痕 = 不发即永久漏账（实测 64 行 / 2.4 亿 token，11-09 起仍在涨）。放行判据用 **`provider==='antigravity'`**（不用 agent，避免牵连其他 agent 的直连行）；0-token 过滤与 SETTLE 窗照旧生效。将来若 10R 上了 gemini 通道，那条调用会带上 10R 的 upstreamHost、被 `isSelfHostedUpstream` 先拦下，不会双记。**动这条口径前先问：这笔账在 10R 侧到底有没有留痕。**
- **千问办公（QwenWork）双线接入 10Router 用量同步**（用户提案「千问办公可以支持下」：此前这条双线只有账号同步与额度卡，用量在 10Router 里零留痕）：
  - **账本实锤**：`~/.qwenwork/.harness/flash-cli/qwenwork/qwenwork.db` 与 `~/.qwenworkcn/…/qwenwork.db` 各一份逐轮账本（表 `session`，会话级累计），形状与 OpenCode 的 `session` 逐列同构，故照 `collectOpencode` 同口径实现（读前复制含 `-wal/-shm` 的快照，绝不碰客户端正在写的原文件）。已探明的死路不再重复：`host-agent-responses.db` / `agent.db` / `host-content.db` 全 0 行，`projects/*/*.jsonl` 无 `message.usage`，`logs/runs/*/*.log` 是引擎日志。
  - **单来源 + provider 前缀区分双线**（来源 id `qwenwork`，面板一个勾选框管两条线）：行写 `qwenwork-<providerID>` / `qwenwork-cn-<providerID>`，与 CD 的 provider id `qwenwork` / `qwenwork-cn` 同一口径；`meta.qwenworkLine` 落 `intl` / `cn`，`endpoint` 写 `qwenwork://intl|cn`。之所以必须带归属：两条线的模型池重叠（实测都有 `minimax-m3.1-flash`），不带前缀在 10Router 里就分不开是谁家的量。归属判定按**目录段精确匹配**——`.qwenwork` 是 `.qwenworkcn` 的前缀，靠前缀判会把国际版的量误算进国内版（`qwenworkApp.js` 注册表归属同款坑，已加反向断言钉住）。
  - **与 opencode 的两处口径差异**：① `cost` 有源值照记、不归零（国际版是按量计费，实测 `qwen3.8-flash` 记到 0.00688707）；② 同样吃 1 小时结算窗——会话还在进行时 token 累计会改行签名，10Router 的去重拦不住，同一会话会被记两行。
  - **不做静默为空**：账本读不了 / 没有 `session` 表 / 关键字段不符时按库计数进同步摘要（「跳过 N 个千问办公账本…」），单个坏文件不把双线整源打挂——吸取 ZCode 死表静默为空近一个月无人察觉的教训。
  - **老配置自动并入**：`SOURCES_VERSION` 4→5，历史 `sources` 快照会并入 `qwenwork`（妙手因快照被静默关掉的同款事故），用户手动关掉的来源依旧不复活。
  - **回归与真机核验**：新增 4 个用例（行定型含双线前缀与 cost、双线目录发现含 `QWENWORK_DB` 显式覆盖、结算窗与坏库提示、目录段归属的前缀反向断言），全部走临时目录注入，**测试绝不读用户真实库**。真机只读核验（复制快照后读，原文件零写入）：双线两份库均被发现，3 行定型行正常出账（`qwenwork-alibaba` / `qwenwork-openai-compatible` / `qwenwork-cn-openai-compatible`，cost 0.00688707 保留），2 个进行中会话按结算窗正确扣住。
- **面板邀请 / 活动页可内置「仅查看」窗打开（桌面壳 container 新增 browse 形态）**：AutoClaw / Loomy / DuMate / QuWork 四个邀请码弹窗加「打开活动页」一行，行内写明「仅查看，在里面登录不会保存」；AutoClaw 三个分支（生效 / 不在生效 / 无码）都给入口，分享文案链接随 region 下发、intl 无该配置时退回官方站。活动页 URL 从客户端配置反解（`settings_page.credits.invite_fission.url`），⚠ **模板自带 `autoglm_token`——CD 只拼 `activity_id` / `channel` / `source_location` 三个非敏感参数，绝不带 token / userId**；探不到配置就回 null 不显示入口（不猜 URL）。仅查看窗的边界：标题钉「页面（仅查看）」防 `document.title` 覆盖、**不挂容器 capture / token 嗅探 / cookie 收割**、无痕分区关窗即清，非 http(s) 深链走 scheme 白名单（CD 产品线自有协议）交 `shell.openExternal`，白名单外只提示不代开（有 `search-ms:` / `ms-msdt:` 滥用先例），登录窗行为一字未动。另修 AutoClaw 活动状态误报：上游 `fission-v2/status` 的四块内容实际包在 `data.status` 下（反解笔记漏了这层包裹），`data.activity` 恒 null 导致面板永远显示「活动不在生效期（unknown）」，normalize 改成两种形状都认。
- **ZCode 反代客户端指纹对齐 4.0.0（补全「假成功」与硬拒两条路）**：网关补全请求此前硬编码三段 `3.14.3`（`buildPlanRequest`）。2026-11-28 实测上游 `zcode-plan/anthropic/v1/messages` 的版本闸门对三段版本一律不放行——`3.14.3` = HTTP 200 但只回 `{"code":0,"msg":"","logid"}` 64 字节**空信封**（一个字都不出，客户端报 `StreamNoEventsError`，而网关还把它当「补全成功」原样转发）；三段 `4.0.0` = 405 / code 3012 硬拒（This client is not supported）；**四段 build 版本 `4.0.0.10870`（= 客户端 exe 的 PE ProductVersion）或不发版本头（UA 兜底 `ZCode/unknown`）才出真 SSE**。
  - `zcodeClient.zcodePlanVersion()` 只认 exe 的 PE 四段版本（PowerShell 读 ProductVersion，失败归 null）——注册表 `DisplayVersion` 只有三段，发出去就是 3012，**绝不当指纹源**；探不到就整体不发版本头，让 UA 兜底。
  - `buildPlanRequest` 改异步注入（调用方 `await` 一次、每请求复用缓存），不在事件循环里跑 `reg query`；UA 的 `ai-sdk/anthropic/3.0.81` 段经 4.0 客户端 bundle 反解确认未变，保留。
  - 网关把「200 空信封」识别为**软拒**：短冷却换号重试，不转发假成功、也不误把账号拉黑。billing / 额度链不受影响（那条路的 3001 是缺 `X-Device-Mid`，与版本无关，动态路径本就健康）。
  - 回归：`test/zcode-plan-version.test.js` 5 例（四段 / 三段 / 垃圾值 / 缓存 / 非 Windows）+ `test/zcode-gateway.test.js` 4 例（四段进头 / 探不到不发头 / 空信封换号 / 真 Message 不误伤）；真机端到端（真探测 + 真上游）实测拿到 `message_start → message_stop` 完整流。
- **测试稳定性两笔（别再靠反复重跑碰运气）**：`test/cookiesites.test.js` 的「meoo 保鲜快照」用例原先固定 `sleep(300)` 等 fire-and-forget 的落库队列，在全量并发 / 高负载下偶发不够（1.8.5 打包轮实测挂过两次）——改为有界轮询（5 秒上限、目标达成即返回、超时才按原断言失败）；`bgdaemon` 的 30 秒启动超时同款负载偶挂维持既有结论（在干净 HEAD 上同样会挂，非本轮引入）。
- **代理链路断连不再掀翻守护进程（issue #72，PR #73 + PR #74）**：`src/zcodeClient.js` 的 `fetchViaProxy()` 里「'error' 无人接管 → Node 按 Unhandled 'error' event 直接退出进程」的隐患全部补上——① 流式响应的 `PassThrough`（上游在 body 中途掐断时 `pass.destroy(err)` 抢在调用方读 body 之前发 'error'，1.8.3 线上连崩 3 次、最长停摆 19 小时，10Router 的 zcode/trae/minimax-free 通道全变 `ECONNREFUSED 127.0.0.1:47860`）；② CONNECT 隧道交给 `https.request` 之前的 `tlsSocket`（同一函数内同类窗口，报告者记的 2026-10-05 那次崩的是这里）；③ `connectTunnel()` resolve 出的裸 socket——CONNECT 成功到 TLS 接管之间有个 `await` 让出微任务的空窗，代理此时断链同样掀翻进程（PR #74）。三处都只兜住进程级升级，错误仍照常抛给调用方（这次请求该失败还是失败），语义不变。另（PR #74）：`tlsSocket` 改为 **await 握手完成**——握手失败按普通请求错误尽快抛给调用方（`fetchJsonRace` 照常回退另一条路），握手段从此被外部取消管住：此前 request 尚未创建，signal 与 timeout 都还没接上，黑洞代理能把整条调用链吊死。回归：`test/zcode-proxy-stream.test.js` 用本机假代理确定性复现（写半截 body 后掐断 / CONNECT 后断链 / 隧道内 TLS 正路与自签证书负路 / **握手挂死被 abort 掐断**），跑真实 `fetchViaProxy` 不经 mock、脱网可跑。NAS（fnOS node v24.22.3，与报告者同运行时）实测：1.8.3 真实模块 + 假代理掐断 exit 1 复现线上崩溃栈；只热替换 `zcodeClient.js` 单文件后 exit 0 存活；1.8.3 + 热替换文件起真实 daemon 绑 0.0.0.0，从局域网外部触发线上路径，面板持续响应、pid 未变。感谢 @susheelg1197 投稿与报障。
- **端口遮蔽与 `startDaemon(0)` 抢口修复（「主程序变成了你们的测试环境 / 闪一下」根因）**：两层叠加——① `startDaemon(0)` 的 0 被 `Number(port) || DEFAULT_PORT` 折叠成 47860，测试家族（daemon-listen / cookiesites / announcements / qoder-current-token / quota-refresh / hardening / croli-retired）本意是「交给系统挑空闲端口」，实际每一个都在抢正式安装版的默认端口；修复为 `requested === 0` 时原样把 0 传给 listen（ephemeral）。② Windows 上同端口的 0.0.0.0 通配绑定与 127.0.0.1 精确绑定可共存（实测双向都成功、EADDRINUSE 不触发），回环流量归精确绑定方——正式实例开局域网网关时听 0.0.0.0:47860（真实数据目录），测试实例绑 127.0.0.1:47860（临时目录）不报错却把本机面板流量整个接管（标题栏数据目录变 Temp、账号只剩测试桩）。原有版本自探依赖 `/api/status` 的 version，面板访问密码开启时它回 401 无 version → 防线失明；daemon.json 单实例守护按数据目录找活实例，两边目录不同互看不见。修复：listen 成功后用 netstat 数同端口上其它监听 PID（`foreignListenerPids`，异步 execFile 不冻 Electron 主进程；判据与鉴权无关、不依赖对方应答），有则本机让位换端口，**绝不共端口双活**。回归 `test/daemon-port-shadow.test.js`（5 项，含跨进程遮蔽可复现证明）。
- **面板「读不到 ≠ 没有」体验修复（10Router 配置误以为被删）**：未设置面板访问密码时守护进程 fail-closed——非本机 socket 一律 403、Host 不在本机网卡表（本机 IP 变了还用旧地址开页面）也 403，此时面板所有 `/api/*` 全部失败；过去这些错误被静默吞掉，10Router 页直接渲染成「接入 10Router」引导页、仪表盘 10Router 卡整张消失、导航计数显示 `–`、「配置 10Router」弹窗三字段全空，用户误以为配置被删除（实际 `~/.creditdaddy/tenrouter.json` 完好）。现在：
  - 失败原因分类保留（`accessNote`：访问被拒 denied / 需要密码 key / 网络与服务端 other），`accessNoticeHtml` 统一渲染强提示——明说**数据没有被删除**、附接口原始报错，denied 场景给两条可操作出路（本机 `http://127.0.0.1:47860` 打开；或在「面板设置 → 通用 → 面板访问密码」设密码后点「重新读取」，不必刷新整页）。
  - 10Router 页整块提示（不再出引导页，也不停在额度加载态）、仪表盘卡保留并标「读不到」、导航计数改 `!`、「配置 10Router」与「用量同步」弹窗加读不到说明（含**此处保存会覆盖原配置**的告警）；账号列表 / 账号会话站点 / 面板设置的同类「读失败显示成空态」一并修复（产品页账号列表、账号会话页、免费额度页设置弹窗），并有顶部横幅汇总当前所有读不到的区块。
  - 三处「请先保存 10Router 设置」的动作前置判定收进 `trReadyOrTip()`：读不到时提示改说「当前访问方式读不到（配置并未被删除）」；PUT/DELETE 成功后清除 `tr.loadError`，避免恢复后仍报读不到。
  - i18n：新增 25 条中文词条同步 en/ja/ko/zh-TW（`node scripts/check-i18n.js` 本次新增零漏网）。
  - 回归：`scripts/panel-boot-smoke.cjs` 增加 fail-closed 第二轮（fetch 桩全 403），断言提示到位且**不得**再出现「接入 10Router」引导页/额度加载态/空态，并确认反向探针有效。
- **公告随包兜底与打包暂存门禁收口（1.8.4-test.25「暂无公告」事故闭环）**：
  - **空结果不再覆盖公告缓存**：在线源临时故障（未 push / 全镜像 404）且随包兜底也为空时，面板此前会用空数组落盘、把用户已看到的公告整份冲掉。新增 `persistAnnouncementsFeed`——弹窗与后台静默同步两条路拿到空 items 而本地缓存非空时保留旧缓存、按「缓存模式」渲染并提示「当前显示最近缓存」；缓存与源双空才允许显示「暂无公告」。回归四场景（空源保缓存 / 非空正常覆盖 / 双空才空态 / 后台同步同样不覆盖）。
  - **暂存清单单一事实来源**：`scripts/stage-bundle.js` 接管本地与 CI 共用的拷贝清单（**别手敲 `cp -r`**——test.25 事故就是 runbook 里手敲的清单漏了 `announcements.json`，CI 那行有、本地没有，随包兜底整份丢失）；`npm run dist` / `dist:mac` 已自动调用，另有 `npm run stage --prefix desktop`；先删后拷（避免已删/改名文件残留进包）、自动生成 build.json、暂存后自检。
  - **发版检查新增第 11 项三层门禁**：`scripts/release-check.sh` 逐层核对源树 / 暂存目录 / 打包产物（`desktop/dist/win-unpacked/resources/creditdaddy/`）的 announcements.json，缺任意一层即拦；测试预发布版（`-test.N`）对 fnos manifest 版本号与 CHANGELOG 独立条目按惯例豁免（测试版不产 fpk、改动随正式版归档）。回归 `test/stage-bundle.test.js` 5 项（清单与 CI 一致 / 兜底缺失或非法必报错 / 改了源码忘重暂存能抓到 / 真暂存产出合法目录）。
- **测试期打磨与修复（1.8.4 之后到本版定版之间的改动随本版一并发出）**：
  - **豆包（Doubao）产品线**：本机桌面客户端凭据解密与自动签到额度监控——`%LOCALAPPDATA%\Doubao\User Data` 的 Local State（DPAPI 解出 32 字节 AES-256 主密钥）+ `<Profile>\Network\Cookies`（Chromium v10/v11 AES-256-GCM，明文前 32 字节是 Chrome 130+ 的 Binding 哈希头）；客户端运行时 Chromium NetworkService 施加独占锁，用 **DuplicateHandle 无感热提取**（<50ms，免关客户端）；密钥与明文 Cookie 只在本机流转、不落日志。签到端点迁至 `item/reward/claim` 并处理 `biz_error`；修复登录落地页与签到恢复、按 active `multi_sids` 匹配 uid。
  - **ZCode 4.0 登录体系适配**：`src/zcrypto.js` 新增 `enc:v2:os:<keyFingerprint>:<nonce>.<tag>.<密文>` 格式（ZCode 4.0 全新格式，AES-256-GCM + OS Keyring 主密钥与缓存），兼容 `enc:v2:env` 与旧版 `enc:v1`；渠道徽章区分 `zai_cn` / 已绑智谱，扫描候选回显适配，已有账号继承备注名。
  - **10Router 账号同步渠道清单版本迁移**：`accountSync.providers` 存的是老配置的勾选快照，新增渠道上线次日 10R 侧 0 连接（qwenwork 双线实锤：额度卡正常、只有卡没有连接——白名单过滤后账号一个都进不去）。`ACCOUNT_SYNC_MIGRATIONS` **只进不退**：savedVersion 低于行版本时并入缺失渠道并写回 providersVersion；空清单（从未做过勾选，语义 = 全渠道）不迁移；已到当前版本的配置不再动（用户手动取消的勾选不会被复活）。本版迁移到 **v4**：v2 并入 AutoClaw 双线、v3 并入 QuWork、v4 **只抬版本占位不带新渠道**——目的是让「已到当前版本就不再动」这条不复活规则从 v3 起生效（v2 的教训：autoclaw 映射行曾被合并吞掉，配置快照反而挡住补回来的线）。croli 已从各迁移行摘除，老配置里已写进 providers 的残留 `'croli'` 保留不删（那是用户存过的快照，映射缺失即天然跳过）。
  - **面板细节**：WorkBuddy 页头单排化（该页比其他产品页多一组渠道过滤，总宽超出上限把动作按钮挤下第二排——收紧页头间距体系、统计标签精简、导入/导出收成图标按钮）；豆包账号行去掉重复播放按钮（卡片右上角已有「打开豆包」，账号行只留签到/重探/删除，与其他站点一致）；Google 会话槽收进工作区菜单弹窗；公告弹窗改始终单列、宽度 720 → 480px 适配小窗口（字号同步收一档）；右上角图标按钮顺序改为 公告 → 捐赠 → 主题 → 面板设置（聚合菜单保持最右）。
  - **仪表盘**：账号会话卡统计多站点签到进度。
  - **CI**：`node:sqlite` 相关测试按运行时可用性门控（老 Node 无该内置模块时跳过而非失败）。
- **i18n**：本版累计新增 en/ja/ko/zh-TW 词条——QuWork +54、AutoClaw +93（含 2.x 收割与用量）、mirasim 额度口径与 fail-closed 提示 +25、豆包 CDP 签到通道 +6、豆包签到徽章修复 +2（「签到中…」与「今天已签到（就地重探读自上游）」）、豆包风控话术二次改版 +17、千问办公用量同步 +2、ZCode 4.0 指纹 +1（空信封软拒）、邀请 / 活动页仅查看窗 +11；另随 Croli 二次下架移除 42 条 croli 词条（`productOf` 保留映射、不保留文案）。全部四语同步（同键同位置插入，四文件行号保持对齐）；`node scripts/check-i18n.js` **零漏网**（四语 key 集一致 + 词典外中文扫描双门禁）。⚠ 本版收口时该门禁曾**报红**：豆包新话术的 17 条只改了代码、没进词典，en/ja/ko 用户实际读到的仍是中文——出包前必须以 `check-i18n` 的退出码为准，别以「跑过测试」为准（测试不断言词典覆盖）。
- **自证与验收**：全量 `npm test`（**串行口径 `--test-concurrency=1`**，并行会假红）**651 项全绿**；`scripts/panel-boot-smoke.cjs` 通过（正常态 + fail-closed 全 403 态 + 签到徽章四态 + 额度批次重绘次数）；本轮新增的三处断言（豆包徽章、签到加载态、重绘次数）都在未修复代码上实测必红，确认不是空转断言。test.31 / test.32 测试包已在用户本机真机验收（四线合一、52 账号齐全、官方橙爪图标三处一致），test.3~test.6 分别验收 AutoClaw 2.x、豆包风控话术、Croli 文案与 ZCode 4.0 指纹（ZCode 以包内服务端起独立实例实测拿到完整真流）。

## [1.8.4] (2026-11-24) · 未正式发布，内容并入 1.8.5

本版主题:**反倒卖免费声明三件套（首次启动开屏声明 + 关于分区构建来源 + README 免费横幅）+ 账号会话更名与豆包导入体验优化 + 千问办公产品线收尾**.
Theme: **Anti-resale free-software notice trio (first-launch splash notice + About-section build provenance + README free banner) + account-session rename and Doubao import polish + QwenWork line wrap-up**.

> **发布状态 / 版本号说明**：**不存在可下载的 1.8.4 正式版**——1.8.4 从未打 tag、从未建 GitHub Release、从未 publish 到 npm（npm 上 1.8.x 最新只到 1.8.3）。该号段在本地被 `1.8.4-test.N` 系列测试包长期占用（N 最高到 33），2026-11-24 另有一份名为 `CreditDaddy-Win-Setup-1.8.4.exe` 的本机构建物，但只私发过、未进任何官方渠道。本节所列内容实际是通过 `1.8.4-test.N` 测试包分发验证的，并在 **1.8.5 一并归档正式发版**；在 1.8.5 上线之前，官方渠道上最新的可下载版本仍是 **v1.8.3**。1.8.4 号段此后不再作为正式版启用（2026-11-27 用户拍板按 1.6.5 先例在此说明）。

- **反倒卖免费声明三件套**：闲鱼出现原封搬运官方安装包改名倒卖（5.11 元），本版让买家一眼看到官方免费声明、去退款并举报——
  - **首次启动开屏声明（只弹一次）**：`settings.freeNoticeShown` 落盘控制，「使用前必读」弹窗三段文案（永久免费开源 AGPL-3.0 / 唯一官方渠道 GitHub Releases / 付费购买即倒卖可退款举报）；`/api/status` 下发 `freeNoticeShown`、`PUT /api/settings` 落盘，四语词条（en/ja/ko/zh-TW）随包。
  - **关于分区构建来源**：聚合菜单「关于」脚注常驻免费声明 + 本机构建行（`v{version} · {channel}{dirty} · {commit}`，读随包 build.json）——买家可对照官方 Releases 核对自家安装包来源；npm/源码运行无构建身份时不占位。
  - **README 顶部免费横幅**：置顶声明永久免费、唯一官方渠道、付费购买可退款举报。
- **账号会话更名与豆包导入体验优化**：
  - **全站统一更名**：全站所有面向用户的界面与提示统一将「网页会话」更名为「账号会话」（导航入口、产品卡片、说明文档、错误提示、同步提示等），保留底层协议字段对齐 10Router 兼容性。
  - **豆包卡片操作精简**：豆包卡片撤掉无意义的「网页版」与「粘贴捕获」，直接提供「本机导入」按钮，简化操作路径并支持「打开豆包」快捷启动客户端。
  - **账号会话缓存刷新修复**：修复导入账号后 cookieSites 前端缓存未强制刷新的问题，并在导入与扫描后强制刷新本地站点缓存，实现就地即时回显与重新探测。
- **新增千问办公产品线（qoderwork 同源实锤）**：千问办公与 Qoder 是同一套客户端代码（内部名 `qoderwork`——versions.json、日志 `biz_variant`、asar 内 `qoderRequestTimeoutMs` 三处实锤），按 Qoder 模式全量接入。双 provider：`qwenwork`（国际，gateway.qwenwork.ai）/ `qwenwork-cn`（国内，gateway.qwenwork.cn），协议细节与 10router open-sse 双源互证：
  - **登录三线**：**设备码授权**（Qoder 同款 PKCE + nonce + machine_id；与 Qoder 的差异一处——authUrl 必带 `client_id` + `redirect_uri`，client_id 是 UUID 常量而非产品名字符串，来自真机登录日志；poll 对 202/404/200 空 body 一律视为 pending）；**本机导入**（解密 `%APPDATA%\QwenWorkCN\auth-v2.dat`，Electron safeStorage v10，DPAPI codec 与 Qoder 同构；legacy `auth.dat` 是 SDK 占位符，不作登录依据）；浏览器登录成功即带完整 auth-v2 快照，账号落库即可切换。
  - **账号切换**：整份 auth-v2.dat 快照写回客户端（防丢号：切换前先把本机当前登录回写账号库；force 先关客户端再写，切完自动拉起；快照路径失效时按 Qoder 口径报错指引重新导入，绝不盲写其他位置）。快照校验对齐客户端 `isValidWebIdentityData` 硬校验（loginMethod=browser / refreshStrategy=oauth_web_identity / identityVersion / loginDeviceId 缺一不可，浏览器登录侧由 `buildAuthSnapshot` 补全）。过期语义与 Qoder 不同：**access token（约 7 天）过期才硬拦（staleAuth），refresh_token 过期只 warn**——千问办公的 RT（ory_rt_）单次轮换且约 1 小时寿命，硬拦会把所有闲置快照判死。
  - **RT 轮换自动同步**：/api/status 轮询按 uid 把客户端运行中的最新快照回写账号库（token 变了才写、顶层 token/refreshToken/expiresAt 一并对齐），切换快照不再 1 小时作废。
  - **配额**：`account-context` 一次取全（user / plan / quota / page），个人版积分余额制（total/used 为 null，remaining=剩余积分）；**无签到口径**（asar 里的 `daily-credit-notice/claim` 语义未实锤，暂不接入，CHECKIN_PRODUCTS 不含）。
  - **面板**：仪表盘专属卡片（剩余积分合计 + 有效套餐 + 国内/国际客户端分两行如实显示——两个客户端可能各登各号，不再沿用 find 首个命中的口径）；产品页国际/国内地区筛选；**双主题图标**（浅色=国际白底绿标 / 深色与 brutal=国内绿底白标，CSS 按 data-theme 切显隐，hide 规则必须 !important 压过 `.nav .nav-mark-img` 的 display——test.1 真机两图并排事故）；「打开客户端」双版本弹窗选择（用户双版本同装场景）+ 切换后自动拉起；EMPTY_TIP / LOCAL_HINT / 四语 i18n。
  - **10Router 同步**：`TENROUTER_PROVIDER_MAP` 新增 qwenwork / qwenwork-cn 渠道（10R 原生支持）；`ROTATING_RT_SYNC_PROVIDERS` 同步剥 rt 只推 access（ory_rt_ 单次轮换下两副本必互杀，meoo test.12 口径）；额度卡推送无 10R 原生拉取、无双计风险。
- **自证测试与真机验证**：新增 test/qwenwork-switch.test.js（stale 拦截 / RT 过期 warn / 字段校验 / alreadyActive / buildAuthSnapshot 回环）与 test/qwenwork-detect.test.js（版本子目录布局 / 双版本目录不混淆 / auth.dat 不作登录依据）+ smoke 用例；真机双线 e2e 全通（CN 2.1.0-26111906 / INTL 2.0.0-26111901 的探测、DPAPI 解密、userinfo、配额拉取走 CD 真实代码路径）。
- **自审修复（打包前代码审查 10 项）**：导出白名单补 `qwenwork`（此前「QwenWork（全部）」静默导出全部产品线账号）；设备码轮询 200 空 body / 非 JSON 一律 pending（线上网关实测有 200 空 body，不中止登录）、`expires_at` 数值毫秒先 `normalizeExpiry` 再进快照（原样进 `Date.parse` 判 NaN，设备码登录的账号永远切不进客户端）；切换的运行检测/强杀按 provider 取自家 exe（双客户端各登各号不再互杀）；注册表兜底正则按 installName 构造（`QwenWorkCN 2.1.0` 不再漏检）+ 目录按路径段精确归属（`QwenWork` 是 `QwenWorkCN` 前缀，子串匹配互相误收）；额度卡拉取失败回退 `quotaSnapshot` 保数字、仅鉴权失效（401/403）出文字卡（crowllm 钱包同口径）；quota-refresh 渠道族正则补 `qwenwork-cn|qwenwork|crowllm`（长前缀在前，停推的卡不再被 10R 刷新按钮复活）；biz/团队账号 `remaining:null` 按 `total-used` 兜底（10R 同接口口径，不再 800 积分显示成 0 并误判用尽）；「打开客户端」版本目录按 semver 段 + 数字 build 后缀排序（字典序 2.9.0 会压过 2.10.0，同版本不同 build 判等落回 readdir 顺序）；仪表盘国内/国际客户端行各取各的 signedIn（此前共用全局 OR，未登录的一行误显「未导入的账号」）。
- **面板**：标签栏 logo 直接拖动排序——nav 按钮可拖拽、横向按指针 X 判插入前后（dash 主页签固定），顺序落同一份 `compOrder`（qd_comp_order），仪表盘产品卡 / 组件设置 chips / 标签栏三处同步。
- **ZCode 定时计划按周几排**：每日定时从单一「每天 HH:MM」升级为 7 天各一刻（`dailyPlanWeek[0..6]` = 周一..周日，null = 该日不排，落 zcode-net.json）——周末集成在 WEEKEND BUILD 活动里不用排，周一~四 20:00、周五 22:00 各行各配。老配置迁移为七天同刻行为不变；时钟按周计划扫下一个未来槽位（跨周/跨年），补跑口径不变（1h 钳制唤醒 + due 判定，只在当天有槽时放行）；弹窗七天时间行 + 保存定时、状态徽章/顶栏/仪表盘横幅按同刻分组显示（全周同刻回退「每天 HH:MM」）；四语 i18n。
- **修复 CrowLLM 额度卡赠送额度双倍计算**：余额行的 balanceUsd 已含赠送（paid+earned），赠送拆分行未标 `detailOnly` 被 10R 的加性池再算一遍 → 卡面 219.98 实际只有 109.99（2026-11-23 用户报）。拆分行补 `detailOnly: true` 对齐 longcat 的 summary+detail 模式——卡面大数回到真实钱包余额，赠送额度仍在逐包明细里可见。

## [1.8.3] (2026-11-21)

本版主题:**新增 Croli 独立产品线（本机凭据直读 + 每日签到 + Clerk OAuth PKCE + Google 登录槽 + 邀请体系全链路）+ CrowLLM 钱包中继（会话槽 JWT 静默续期全自动）+ 用量同步新增 croli 来源（Croli IDE 逐轮账本）与 zcode 死表检测 + OAuth 轮换令牌的 access-only 同步策略**.
Theme: **New Croli product line (local credential direct-read + daily check-in + Clerk OAuth PKCE + Google login slot + full invite pipeline) + CrowLLM wallet relay (session-slot JWT silent renewal, fully automatic) + usage sync gains the croli source (Croli IDE per-turn ledger) and zcode dead-table detection + access-only sync policy for rotating OAuth tokens**.

- **新增 Croli 独立产品线**：Croli（croli.net）全链路接入——
  - **登录三线**：本机凭据直读（`%APPDATA%\Croli\auth.json`，官方 sidecar 自动续期）+ **Clerk OAuth PKCE**（Google / GitHub / 邮箱，授权窗默认无痕、槽位可选；换票校验按 RFC 6749 对 token_type 大小写不敏感——Clerk 返回小写 `bearer` 的根因实锤修复）+ Google 登录槽（授权窗持久分区记住上游 Google 会话，扩展四线共享：croli / trae-intl / minimax-global / qoder，右上角统一管理入口）；
  - **每日签到**：`credits/v1/ops/checkin`（+100，连签加成服务端自记）——签到徽标「今日已领 +100 · 连续 N 天」，连签天数双计数修复（首签不再显示「连续 2 天」）、领取徽标按业务日界翻日（26h 窗口翻车修复）；
  - **邀请体系**：邀请码兑换 / 我的邀请码（+2500/+3000 双向奖励、错误码人话化、奖励说明胶囊化、脚注按账号覆盖）+ 面板登录窗落地页五码邀请池随机轮换（同 Loomy/DuMate/M meoo 口径）；
  - **凭据真话化**：续期失败如实标注（凭据状态列）、账号名用 Clerk userinfo 真实身份。
- **新增 CrowLLM 钱包中继（会话槽 JWT 静默续期，B 方案全自动）**：crowllm.com 的钱包端点只认登录签发的 15 分钟 JWT 且无任何服务端续期路径（无 session Cookie、无刷新端点、无令牌生成、密码登录带 Turnstile——全部实测）。CD 以会话槽落地：persist 分区的 GitHub 会话让 SPA 静默重跑 OAuth，CDP 拦 XHR `Authorization` 头摘 JWT → daemon 实时拉 `/api/user/self`（`earned_quota`/`quota` 字段映射对齐真实会话）→ 推 10Router 免费额度页出卡（`余额 (USD)` / `赠送额度 (USD)` 行名对齐 10R 的单位小字约定）；**14 分钟定时重放**让推卡轮永远拿得到活 JWT，面板「网页会话」行的刷新按钮即开窗静默续期；捕获/探活痕迹生命周期闭环（自动重放成功后红点自动翻绿）。
- **用量同步：新增 croli 来源 + zcode 死表检测**——
  - **croli 来源**：读 `%APPDATA%\Croli\croli.db` 的 `token_usage_turn`（Croli IDE 逐轮账本，实测 347M tokens / 1042 轮与面板逐位一致）——provider 固定 `croli`、模型走字段、`turn_key` 库内去重、毫秒级时间戳对齐 10R 导入签名；不经 10R 无重复记账风险。sourcesVersion 4（旧配置快照自动并入新来源）；
  - **zcode 死表检测**：ZCode 0.16.9 起 `model_usage` 零落库（会话移内存事件流），来源静默为空近一个月无人知——最后记录超 7 天时同步摘要显式提示。
- **OAuth 轮换令牌的 access-only 同步策略**：单次使用制 refresh token 的双副本必然互杀（meoo test.12 事故的机制沉淀）——croli 同步只推 accessToken（refreshToken 剥空）、刷新权收敛在 CD、token 变化后 30 分钟自动重推（成败都记基准防轰炸）；机制注释沉淀进同步映射表，判别口诀「rt 可复用才全量同步」。
- **面板布局与性能**：Croli 卡「客户端当前」徽章挪到积分行右侧（累计池无「已用」概念，原「已用 0 / 共 X」死信息位置腾出）、签到徽章不再被挤换行；日志轮与状态轮渲染减负（签名对比跳过重画 + 后台不画）——「卡一下」第一刀。
- **Meoo 登录窗邀请码池（2026-11-20 用户提案）**：网页会话登录窗的落地页随机轮换维护者邀请码（三个 `meoo.com/?inviteCode=…`，同 Loomy/DuMate 邀请码池口径）——新账号经登录窗注册即归因到对应码；老账号登录该参数无副作用。
- **ZCode / Google SSO 系列修复**：「停止运行」只停单次窗口（每日定时计划不再连坐，推翻 11-17 联动）；单次窗口状态灯显性化（手动启用/停止边界）；槽状态语义澄清（「有会话」≠「授权已完成」）；Google 图标归一 Lucide 描边风。
- **i18n**：crollm / croli 线全部用户面文案补齐四语词典（en/zh-TW/ja/ko 各 +31 词条），面板与运行时中文文案零漏网。

## [1.8.2] (2026-11-20)

本版主题:**账号凭据静态加密（AES-256-GCM + safeStorage/DPAPI，回应「凭据收割」误伤讨论）+ 双实例双服务防线 + CLI 系统托盘（与 10Router 对齐）+ 会话池修复定版（连字符站点槽位失效 / 槽位 9→6 / 槽 1 徽章）**.
Theme: **Account-credential at-rest encryption (AES-256-GCM + safeStorage/DPAPI, responding to the "credential harvesting" false-positive discussion) + dual-instance dual-serving guard + CLI system tray (aligned with 10Router) + session-pool fixes finalized (hyphenated site ids / slots 9→6 / slot-1 badge)**.

- **会话徽章对槽 1 也显示（2026-11-19 用户实测「会话 1 没有徽章」）**：daemon 侧老行已归一 cookieSlot=1，面板「>1 才显示」的旧条件让主号所在槽反而没标——会话池显式化后 1 号也是身份，网页会话页与免费额度页两处徽章条件统一改为 ≥1。
- **双实例双服务防线（2026-11-19 用户机器实测事故的结构性修复）**：卸载前机器上共存着 0.9.1 npm 全局 daemon 与 1.8.2-test.1 桌面版——Windows 上 0.0.0.0 通配绑定与 127.0.0.1 精确绑定**共存不触发 EADDRINUSE**，两代版本同时服务同一端口、混写同一数据目录（托盘显示 v0.9.1 而面板显示 test.1 的怪象即此成因）。现 daemon listen 成功后**自探回环**：应答方 version 与自己不一致 = 端口被异版本实例占着，立即换端口重试（受 100 次上限与随机端口回退约束），绝不与其双服务；桌面壳对端口漂移弹通知明示「疑似旧版本实例共存，建议卸载」。E2E 验证：假 0.9.1 占位 → 新 daemon 自动漂移 +1 并以自身版本应答。
- **CLI 系统托盘（npm 安装形态与 10Router 对齐，2026-11-19 用户提案）**：`creditdaddy daemon` 前台跑或 `--tray` 显式开启时挂系统托盘——菜单：打开面板 / **立即领取全部**（直达 /api/checkin）/ 开机自启开关 / 退出。Windows 走 PowerShell NotifyIcon（零二进制、杀软友好，任务栏图标随系统明暗主题切换单色字形），macOS/Linux 懒装 systray2 到数据目录 runtime/（npm 发布包不携带签名 Go 二进制，同款杀软误报防线；装不上时托盘静默降级、daemon 照常）。开机自启三平台落地（Windows 启动目录 VBS 隐藏直启 / macOS LaunchAgent plist 含 launchd 自杀规避 / Linux XDG autostart）。移植自 10Router 同族实现（AGPL-3.0 双向移植免许可记账），CD 侧 ESM 化 + i18n 并入面板四语词典。托盘为增强能力：初始化失败只打一条日志，daemon 不受影响。
- **ZCode 过期资源包不再挂卡（2026-11-19 用户实测「过期了就不应该显示，有时还展示已领取」）**：服务端 balances 不清理过期行（expire_at 已过仍返 remaining=3 亿），全量映射让面板一直展示已失效额度、还能配上旧的「已领取」徽章。现 one_time 包 expire_at 已过即过滤（balances 与 plans 派生两条路径同口径）；周期包的 period_end 是重置点不算过期，不过滤。empty 语义保持「上游无活动」——被过滤时面板显示「无可用额度」而非空卡。回归钉：过期丢弃/未过期保留/周期保留/派生路径同过滤。
- **账号凭据静态加密（纵深防御，2026-11-19 用户立项；回应社区「凭据收割」误伤讨论）**：桌面版下 accounts.json 从「0600 明文」升级为 AES-256-GCM 信封——32B 随机密钥由 safeStorage（Windows=DPAPI 绑当前系统用户）加密存 userData/secret.key，明文只活在内存；壳与同进程 daemon 共享同一份 store.js 模块实例，注入一次全链生效。CLI/NAS 实例无密钥来源：读到密文明示报错指路（不静默清空不丢数据），写侧保持明文现状零回归；历史明文文件兼容读（首次保存时才升级为信封）；.bak 备份随主文件同形态（密文环境不产生第二份明文）；GCM 认证标签守护完整性（篡改必失败）。安全模型诚实口径：本机被攻破 = 一切加密白搭——此增强防的是「文件被拷走」（他人拿到密文 + 无当前用户会话 = 解不开），不是替代系统安全。
- **会话池槽位上限 9 → 6（2026-11-19 用户定版「9 个太多了，6 个合适」）**：面板池渲染/选择器候选/边界归一、daemon capture 端点守卫（slot>6 归 1）、桌面壳 persistKey 白名单与槽号解析（-s[2-6]）双侧同步收紧；已落盘的槽 7-9 行按越界口径自然归 1（与槽 1 原位轮换），无迁移负担。回归钉：全表钉改 2/5/6 边界 + 槽 7 显式归 1 断言。
- **Meoo 秒悟余额「定时刷新」补齐（2026-11-19 用户实测「都是手动领取+手动刷新，没有定时刷新」）**：签到定时轮本就覆盖 meoo（端到端验证：调度轮 → checkinMeoo → 领取/已领 → lastResult + 今日已领徽章全链通），真正的缺口在余额快照——meoo 不推卡（no10rSync，10R 侧自消费出卡）被排除在后台推送循环外，快照只在捕获时与手动刷新两个时点更新，定时轮领到的积分不反映到显示。现对齐灵犀口径补「只拉不推」的快照保鲜段：推送循环里 live 拉权益接口落 quotaSnapshot + grants 明细 + 探活痕迹（dead 低频重试同款），余额随循环节奏（默认 60 分钟）自动保鲜，不再手动刷。回归钉：活号快照更新+探活绿、死号探活红+快照不触碰。
- **会话池「收割后全进会话 1」修复（2026-11-19 用户实测）**：IPC persistKey 白名单正则 `[a-z0-9]+` 不认带连字符的站点 id——`cookie-site-xiaomi-mimo-s2` 被判非法后静默回落 null，登录窗实际开在随机无痕分区、收割 slot 全缺省成 1。MiMo 这类带连字符 id 的站点所有槽都在共用同一个无痕分区，会话 2/3 登录的账号全落会话 1；不带连字符的站点（modelscope 等）才正常。id 段放宽到 `[a-z0-9-]`，并补全表回归钉（每个站点 id 的槽 1/2/5/9 key 必须过 IPC 白名单）。
- **1.8.1 新改动面健壮性收口**（2026-11-19 审计）：
  - 自动领取计划弹窗「每日定时」开关加**在飞护栏**——连拨开关/连点保存只允许一个 PUT，重叠请求响应乱序会把开关从用户手指下拽回旧状态；护栏期间控件禁用，`finally` 必恢复；
  - 「网页版」开登录窗与会话清除两处 **IPC 调用补 try/catch**——调用点不 await，IPC 抛错（应用退出中/窗创建失败）原先是 renderer 未处理 rejection，静默无反馈；
  - 「立即开跑」**空输入防线**——清空时长输入框时 `Number('') = 0` 恰是合法值「一直运行」，会静默开一个永不自停的窗口；周期/时长就地校验，文案与服务端同串；
  - `zcode-tick` 补 **nextRunAt 语义回归钉**（1.8.1 修的「设 20:00 显示 13:03」此前无测试）：未到点→今天目标精确相等、过点未跑→≤1h 补跑、已跑→明天同一时刻、停用→null。全量 473/473。
  - 审计同时确认无需改动：请求体 413 限额与 JSON 防护、`dailyClaimPlan` 读取归一化（坏配置不致 NaN 热循环）、周期/时长服务端钳制、会话收割链路逐层 catch、HTTP 外层兜底。

---

- **领取后余额即时落库（2026-11-20 用户问「这种登录领取的实际完成了吗」）**：meoo 领取返回 balanceAfter 但快照不更新，徽章「今日已领 +2000」与余额「1,990」同框让人怀疑没到账。现签到轮为返回 balanceAfter 的产品随轮落余额快照（meoo），徽章与余额同帧可信。回归钉：领取 +2000 → 快照 1990。

- **收割后列表刷新延迟修复（2026-11-20 用户实测「收割成功了，列表接近 30s 才刷新」）**：收割推送处理器把会话池/免费页的重渲挂在 Promise.allSettled([loadCookieSites, refreshAccountList, loadTrQuotas(true)]) 上，被最慢的 loadTrQuotas(true) 拖住——该接口 force=1 时服务端先内联跑一整轮 pushQuotaCards()（live 拉全部免费站点余额再推卡，几十秒）。现拆链：cookie-site 界面只等 loadCookieSites（亚秒级），账号列表与 10R 额度链并行收尾各刷各的面。

## [1.8.1] (2026-11-18)

本版主题:**许可证随 10Router 转 AGPL-3.0（v1.8.0 及更早维持 MIT 不溯及）+ 网页会话「会话池」Chrome 多 profile 式多登录槽 + ZCode 自动领取每日定时计划与防封号退避 + 守护进程畸形请求防崩**.
Theme: **License follows 10Router to AGPL-3.0 (v1.8.0 and earlier stay MIT, no retroaction) + web-session "session pool" with per-site login slots + ZCode auto-claim daily schedule & ban-safe captcha backoff + daemon hardening against malformed request lines**.

- **许可证变更（issue #69）**：随 10Router 转 **AGPL-3.0-only**，自 1.8.1 起生效；v1.8.0 及更早版本维持 MIT 不溯及。LICENSE 全文与 10Router 逐字一致（同族互认），头部署名 techysy + decolua 传承链；README 架构说明补 AGPL §13 网络服务条款论证（用户经本机网关调用 = 交互，源码获取义务随之触发）；依赖盘点零 GPL 传染、全兼容。
- **网页会话「会话池」**：Chrome 多 profile 式凭证管理——每站点 9 个登录槽（槽 1 = 主账号 Google/GitHub、槽 2-9 = 次要账号），Chromium 分区 `persist:cookie-site-<id>`（槽 1）/ `persist:cookie-site-<id>-sN`（槽 2-9）互不串 Cookie；账号归户键并入槽位（同身份同槽归一行、同身份异槽分行）。「网页版」打开时若某站已有 2 个以上在用会话，先弹会话选择器（Chrome profile 切换同款）再开窗；登录窗标题标注「登录（会话 N · 复用）/（无痕窗口）」；会话池管理支持逐槽打开 / 清除 / 重命名（改名持久化进账号备注）。站点提示文案统一压缩到两行以内（超长截断 + 悬浮全文）。
- **ZCode 自动领取·每日定时计划**：每天 HH:MM 到点自动开跑一轮领取窗口（与手动启用同一条链路，只是到点自动按下那个按钮）；daemon 独立时钟不受自动领取开关影响，进程重启后照走；同业务日去重防重复触发。面板全链路展示「已排 · 下次 <本地时间>」——修复 nextRunAt 此前存的是定时器唤醒时刻（1 小时钳制）且前端直切 UTC 串的问题（用户设 20:00 面板显示 13:03，误读成「没保存上」），现改存真实触发时刻并统一 `fmtTime` 本地化；daemon GET/PUT 直读时钟不再吃 /api/status 的 30 秒缓存，保存后立刻可见实排时刻。
- **ZCode 自动领取·防封号三件套（用户实测「验证码失败还重复尝试」「无法领取还在重复尝试，有封号风险」）**：验证码两轮全拒后指数退避 30 分钟 → 1 小时 → 2 小时 → 6 小时封顶（防高频失败画像触发风控），成功或 1003 即清零；手动领取绕过暂休与退避（用户的手不被挡，手动被静默吞掉比多打一次 claim 更伤信任）；手动停用连每日定时计划一起关（防隔夜复活继续撞接口，daemon 与面板同一请求联动）。
- **ZCode 自动领取弹窗重构（用户实测「还是以为必须『保存并启用』才能保存定时」）**：单次窗口与每日定时拆为两张独立卡片、各自保存；每日定时换现代开关——**开关即保存**（开 = 按当前时间排上计划，关 = 取消计划，失败回显 daemon 侧真实状态），「保存定时」专职改时间；状态徽章「已排 · 下次 … / 未排」进卡片标题行；底部孤零零的「取消」移除（关闭走右上角 ✕），「停用」归位单次窗口卡片并改名「停止运行」（运行中才显示；语义不变：停窗口连计划一起关，toast 明示）；横幅与状态灯 tooltip 在已排定时时改说「每日定时已排：每天 HH:MM 自动开跑（已保存即生效，无需『启用』）」，不再以「未开启」打头。
- **状态灯**：今日全部账号领完 → 黄灯（任务已完成、自动轮实际无事可做的如实表达），tooltip 说明窗口/计划仍挂着、次日刷新后照常。
- **守护进程防崩（10router#114 同款崩溃面移植）**：畸形请求行（`new URL` 抛错的 request line）不再杀进程——解析前 try/catch 回 400，后续正常请求可达。
- **测试**：trae-gateway「401 自动拉黑」用例密封化——装有已登录 Trae 客户端且带 HTTPS_PROXY 的机器上，401 后 `readLiveAuth` 读到本机真凭据重试、fetchJsonRace 代理回退真连 trae.cn 拿回真 200（断言 502 必挂、耗时 12.7s）；现 `TRAE_HOME` 指空目录 + 代理环境变量清除 + 代理路径桩抛错，三路封死后全量套件 **472/472** 全绿。


## [1.8.0] (2026-11-16)

本版主题:**新增 DuMate 百度搭子产品线（本机导入 / 扫码登录 / 硬切换 / 积分额度全链路）+ Meoo 秒悟以网页会话接入（OAuth 独立线试运行一轮后回退——refresh token 单次轮换的跨系统竞争结构性不可行）+ 渠道推送口径收口（渠道列表卡片化）+ 网页会话「最早到期」口径统一 + Loomy 邀请码同步 + Trae Linux/macOS 本机导入与同机多账号签到修复**.
Theme: **New DuMate product line (local import / QR login / hard switch / full points & quota pipeline) + Meoo joins via web-session capture (the OAuth standalone line ran one iteration and was reverted — the cross-system refresh-token rotation race is structurally unviable) + channel push semantics overhauled (card grid) + unified earliest-expiry wording for web-session rows + Loomy invite-code sync + Trae Linux/macOS local import & same-machine multi-account check-in fixes**.

- **新增 DuMate 百度搭子产品线**：百度搭子个人版全链路接入——
  - **登录三线**：本机导入（同 Loomy 客户端凭据收割）+ **扫码登录**（百度 Passport tangram 二维码流程完整移植：getqrcode 取图转 data URI → unicast 长轮询（scanned/confirming）→ qrbdusslogin 换票（u 单次编码 + SDK 参数补齐 + 单引号 JSON 正则兜底）→ 跟随回跳链拿 bce-sessionid，缺失时 wap 快捷登录链兜底；域感知 cookie 罐只留控制台会话与 Passport 集）+ 浏览器登录（个人版入口）；面板「添加账号」新增「扫码登录」tab（仅 DuMate，默认打开）：二维码展示 + 状态机文案 + 重新获取/取消，弹窗关闭自动中止 daemon 侧会话；
  - **积分与额度**：接入真实 quota_overview 接口（按个人版时区与 desktop clientType 查询）——精确计算订阅 / 赠送 / 增购积分与最近到期日，修此前显示固定 100 分；签到走 loginBonus 每日登录赠送；额度条改逐包分段（同 WorkBuddy 多包条，文字行只报最近到期）；quota 派生付费套餐徽章——plan_pro/plan_max/plan_team 取最高档出紫色 PRO/Max/Team 徽章（hover 带到期日），plan_experience 免费体验不出；
  - **本机账号切换**：硬切换写客户端 auth.json active 槽——顶层 cookies 以 AES-256-GCM 同款 iv||tag||ct 布局重加密 + 重写 activeProfileId/activeProviderType，切换前杀壳与全部 Go 服务（main-server/base-proxy/router/opencode/na），1.2s 延时复核防回写；依据：客户端启动 setCookieProvider 后 Go 代理直接消费 auth.json 注入 Cookie，冷状态写文件即完成切换（窗口 Chromium 罐残留旧 Cookie 时界面身份可能仍旧，以控制台 API 实际身份为准）；切完自动重开客户端（Loomy 同构，未安装报 DUMATE_NOT_INSTALLED 409 同口径）；
  - **10Router 同步**：账号管理弹窗渠道表补 DuMate（账号同步链路收口）；渠道行改「仅连接」——额度卡由 10R 连接凭据自身出卡，CD 不重复推卡；
  - 杂项：显示名缩短「DuMate 百度搭子」→「DuMate」（对齐 10R）；产品页 VIEWS 漏注册修复 + 官方图标；README 安全边界补多账号隔离与防关联口径（issue #64）；网页会话页与免费额度页站点池均不再列 DuMate（test.5 实测免费额度页漏网补齐）——浏览器登录线入口迁至自身页「添加账号 → 网页版」tab（无痕窗捕获机制与已捕获账号不变）。
- **新增 Meoo 秒悟产品线（issue #65）**：网页会话 cookie 线仅存活一个迭代即升级为独立产品线（cookieSites meoo 条目与捕获分支摘除），改走 CLI 控制面——
  - **控制面 API 客户端**：`/open/v1/cli-compat/*`（Bearer + `X-Meoo-Client: cli` + CLI-Version 0.5.8）：identity / points / projects / 项目 AK；额度口径 total=totalGranted、used=totalConsumed、remaining=availableBalance，parts 按来源逐包带批次到期日；
  - **OAuth PKCE S256 回环浏览器登录**：官方 CLI 公开客户端同款（authorize/token + 127.0.0.1 回环监听抓授权码，trae 骨架同构）；redirect_uri 按官方 CLI 0.5.8 产物考古修正为 `/oauth/callback`（此前 `/callback` 被授权页拒 invalid_redirect_uri）；回环随机端口 + 回调响应纪律（404/400/200 + no-store）+ token 响应契约校验；新增 refreshMeooToken——签到触发动作升级为强制刷新一次令牌（刷新即登录信号，10R 同款），刷新结果回写账号库，复读用新凭据；
  - **签到增量核验**：无领取端点 = 基线账面 → 身份读触发 → 复读（3×1.5s）→ totalGranted 增量裁决，绝不假装成功（10R meoo-daily-claim 同款算法）；已领过记 already 闭环；
  - **面板与同步**：产品卡 / 导航 / 空态提示接线；添加账号双通道（OAuth 浏览器登录 + 粘贴 meoo_ak_）；10R 同步凭证入 psd.meooControlKey + 项目字段带齐（00cde6b7 接收口径），同步前 best-effort 预解析项目 AK；
  - 图标：CD 导航 / 产品卡与 10Router providers 图标换 meoo.com 现役 favicon（官方品牌资产，128×128 对齐 lingxi/dumate 尺寸惯例）——CD 紫点占位与 10R 288 全出血版退役；
  - OAuth 登录身份读加重试：uid 归户键的首次身份读挂了会回落 openid——同账号下次登录（uid=user_id）合并不了，旧行随令牌轮换失效成 invalid_token 死卡；现重试 3 次仍失败才回落 openid。
  - 10R 不再重复推卡（自消费口径，test.2 实测反馈）：10R 原生支持 meoo 连接、额度由连接凭据自身出卡，CD 的 meoo-free 推送移除（同 DuMate「仅连接」），同账号不再两张同数值卡；顺带修掉推送路径孤儿引用 `MEOO_POINTS_URL` 的 ReferenceError——test.2「额度卡推送失败:MEOO_POINTS_URL is not defined」的根因；
  - 额度条并入紧凑口径（同 DuMate 多包条）：订阅 / 登录 / 邀请三类批次分段逐包展示，文字行只报最近到期 + 已用/共，全量明细进悬浮提示；
  - 签到健壮化：复读窗口放宽到 5 拍 ×2s（发放常滞后于触发）、触发动作重试一拍；复读全失败 = 状态不明记 failed，绝不把「不确定」伪装成 already 闭环。
  - 自动续期（test.5 实测「凭据已失效 invalid_token」反馈）：额度 / 签到路径接上 OAuth 刷新——账面读 401（invalid_token）自动 refresh 一次重试，新凭据经 ctx.onRefresh 回写账号库（「凭据有效 · 自动续期」徽章的兑现处）；签到基线 401 同样先刷新重读再裁决；无 onRefresh 持久化钩子的路径不刷新（防 refresh_token 轮换丢失）；providers meoo 条目补传 ctx。顺带补 PR #66 漏登记的可同步列表报错四语词条。
  - 渠道推送口径收口 + 账号管理弹窗渠道列表卡片化：Meoo 补 pushable:false（meoo-free 推送已移除，主勾是死的）并新增 WPS 灵犀行（pushable:false）——10R #127 起原生 lingxi 渠道（webCookie executor 出卡）+ PR #66 连接同步，CD 的 lingxi-<hash> 灵点卡停推（quotaPushDisabledProviders 恒排除，后台推送 / 免费额度页 webSessionOnly / 单卡刷新 410 三条路径都认）；渠道列表重构为卡片网格（产品图标 + 「额度卡」「连接」双开关 + 「10R 自身出卡」角标），提示语换新口径四语登记；
- **meoo 回退网页会话线（test.13 实测续期不可行的架构决定，issue #65 随之关闭）**：独立产品线撤除——OAuth PKCE 登录、控制面 Key 粘贴、CLI 控制面 API 客户端（meooAuth.js 整体删除 / meooClient 控制面实现 / authDevice FLOWS / 添加账号双通道）整体摘除；meoo 回归 cookieSites 网页会话条目（网页版捕获 / user_id 归户 / entitlement 探测）+ FREE_CHECKIN_SITES 签到线 + 秒悟积分独立单位；10R 同步此前已摘除（rt 轮换竞争），10R 侧用控制面 Key 自行建连；存量 OAuth 账号凭据已失效，请在网页会话页重新捕获。
- **开发基建：面板启动冒烟桩 scripts/panel-boot-smoke.cjs（零依赖 vm 执行桩）**——在无浏览器的沙箱里执行 panel.html 内联脚本：收集 HTML 真实 id 集合（对未知 id 的 $() 查询返回 null，空引用类 bug 启动即抛）、fetch 按 URL mock、启动链全跑通后断言渲染产物（网页会话行的到期口径在内）。本轮已据此抓到渲染层遗漏。test/panel-smoke.test.js 子进程封装入 CI；
- **网页会话行「最早到期」口径补全（WPS 灵犀 / LongCat，与 Meoo 同款）**：灵犀的 lingxiPacks 存储自 #53 起接线断裂——lxSnapshot 声明后从未赋值（恒 null），资源包/到期日从未落库，灵犀行的资源包与到期明细从未显示过；现捕获/重探补上 lxStatus.packs 落库（余额接口本就返回逐包 expireAt）。LongCat 资源包行补「至 <最早到期>」日期（数据本就带 expireAt，只是没渲染）；顺带修掉 LongCat 重探分支里残留的未声明 lxSnapshot 引用——手动「刷新积分」（live=1）必 ReferenceError 502 的隐藏雷；
- **DuMate 扫码登录领取修复（社区 PR #67，by lu8010252）**：扫码链路走完 console.bce.baidu.com/dumate/channel 后会话里只有 BDUSS / bce-sessionid，控制台首页不下发 bce-user-info，而领取接口需要 csrftoken（值 = bce-user-info 原文）——每日领取恒报「Cookie 缺少 bce-user-info」。新增 healDumateCookies()：缺 bce-user-info 时调 /api/dumate/app/token/get，从 Set-Cookie 的 bce-login-accountid 取账户 ID 补齐（一并合并 bce-login-display-name / bce-device-token）；三处接线——扫码登录落库前补齐（入库账号凭据完整）、verify/领取前兜底一次（本机导入 / 网页捕获的存量坏罐同样受益）、签到日志对未返回积分数量的情况不再打印 +undefined；heal 出的完整 Cookie 罐经 refreshContext.persistCookieJar 回写账号库（refreshContext 新持久化钩子），不再每次领取现补。
  - 渠道能力表核实修正（test.7 实测纠偏）：额度卡推送实际覆盖 = tokenharbor / minimax(-global) / 小米 / River / 魔搭 / LongCat / 灵犀——WorkBuddy / Loomy / Qoder / DuMate / Meoo 从来没有 CD 推送分支，主勾是死的。现 WorkBuddy 双线与讯飞 Loomy 改 pushable:false（10R 的 codebuddy-cn / codebuddy-intl / loomy 连接自身出卡）；Token Harbor 改 syncable:false（sk- key 来源，无连接概念）——「连接」开关只在真正可同步的渠道出现，「仅额度卡」「10R 自身出卡」角标如实标注渠道形态；
- **meoo 停止同步 10R（test.12 实测「凭证无法保存」根因）**：CD 与 10R 共享同一 refresh token，任一侧轮换（单次使用）即作废另一侧副本——同步过的账号 CD 端恒 invalid_token。meoo 行从渠道表与同步映射整体摘除；10R 的 meoo 连接由 10R 侧自行管理（扫码 / 控制面 Key），CD 侧重新 OAuth 登录一次即恢复自动续期；
- **用量同步「Masked usage apiKey requires apiKeyHash」修复（test.5 实测：1 个来源整批 400）**：本机 10Router 实例的 usageHistory 行自 10R issue #9 起就是「掩码 apiKey + apiKeyHash」形态，而 10r 来源的 SELECT 漏了 apiKeyHash 列——推给聚合端的行全是掩码 key 无 hash，10R 的 apiKeyIdentity 恒拒。现 SELECT 补列（旧库 PRAGMA 探测回退 NULL）、行转换透传 apiKeyHash、掩码无 hash 的行跳过并计数说明（无法验身份的行不发，单行不良不再拖垮整批）；聚合端接收路由本就支持 hash，无需 10R 侧改动。
- **灵犀账号接入「同步到 10Router」（PR #66，接收端配套 10R #127/#128/#129）**：`TENROUTER_PROVIDER_MAP` 补 `lingxi → lingxi`（CD 的 token 即完整 WPS Cookie 罐，api-key 形态直推 10R 内置 lingxi 渠道）；transfer 行带 `authType:'cookie'`（灵犀/DuMate 同款）——修复 Cookie 罐行此前落成 oauth 形态、10R 的 webCookie executor 读不到凭据的问题（DuMate 同步链路同批修好）；可同步列表报错文案补 DuMate/灵犀；smoke 断言新增。
- **OAuth 回环回调页重绘（test.12 实测「太 AI」反馈）**：Meoo（成功/警告两态）与 Trae（成功页）的回环回调页图标从系统 emoji（✅/⚠️）换为内联 SVG 圆徽（绿底白勾 / 琥珀底白感叹号），整页加白卡片排版（圆角细边框、系统字体、灰阶文字层级）——不再依赖各平台 emoji 字体渲染；文案与响应纪律（状态码 / no-store）不动。
- **Loomy 邀请码**：推荐码弹窗 placeholder 同步当前随机候选码；邀请码池新增 4HT9MF6（随机均摊两个共享码）。
- **Trae 修复**：
  - **本机凭据探测补齐 Linux/macOS（PR #62，Ubuntu 26.04 + Trae CN 2.3.92182 实测）**：detectTrae 的 clientInstalled/clientPath/running 三字段此前硬编码 win32-only——Linux 下 storage.json 能解密却被判「客户端未安装」，面板不给本机导入入口。现 clientPathOf 补 darwin（/Applications/*.app）与 linux（PATH 常见目录 kebab-case bin + .desktop Name 匹配解析 Exec 兜底）；running 走 unixTraePids（Linux 读 /proc/<pid>/exe，macOS pgrep -x）；terminateTrae unix SIGTERM→轮询→SIGKILL；win32 行为零改动；
  - **同机多账号签到 9074 收尾（issue #31）**：① 浏览器登录账号的 OAuth 设备号存 meta.traeDevice.deviceId 但签到只读 meta.deviceId——OAuth 账号永远走派生号，被服务端持续拒 9074；补 fallback 统一两条登录路径；② 同机多账号不再强制派生号（issue #28 旧口径退役）：同机导入的每个账号登录时都向服务端注册过该设备，真机号对所有账号有效——所有账号 attempt=0 走真机号，9074 再降级派生重试（兜底保留）；「设备今日已领」归 already（绿色徽标），不再红色失败。
- **桌面壳退出链兜底（test.11 用户实测「无法关闭程序」）**：此前退出路径（quit → close 放行 → window-all-closed 空处理）依赖优雅销毁——Meoo 授权失败窗 / OAuth 回环 server 等悬着的 handle 会拖住 quit，程序关不掉。现 before-quit 异步强制 destroy 全部窗口（含 authWin）与托盘，1.2s 后仍未退出则 app.exit(0) 硬退——退出不再依赖任何 handle 自然清空。
- **杂项**：桌面构建产物只留安装版（nsis），下线便携版 target（历史 Portable 产物全部清理）；新增 scripts/clean-dist.js 构建门禁——自动清理旧测试包（只保留最新 2 个测试版及所有正式版）；README 补 Trae 浏览器登录「同机授权」说明（回跳 127.0.0.1 本机回调是官方同款机制，NAS / 远程网页面板场景浏览器报无法访问属预期）与功能总览五家更正；测试 466/466 绿（test/dumate.test.js 十例——加密往返 / active 槽 / 幂等 / 陌生账号拒绝 / 付费套餐徽章 + heal 回写用例；test/meoo.test.js 回归网页会话线 12 例；产品线描述四处补齐 DuMate 百度搭子（release-check [14/15] 警告清零））。

## [1.7.2] (2026-11-12)
- **灵犀卡补「立即签到」按钮（issue #53 追加反馈）**：网页会话卡的 WPS 灵犀账号行此前只有「就地重探」，想手动签到没有入口（自动签到轮虽有，但签到时点不可控）。现账号行补 ▶ 按钮：走 `POST /api/accounts/:id/checkin` 代签每日任务，结果文案直接用 daemon 返回的 message（自带「灵点」单位）；已签自动跳过（先查任务状态，绝不盲打 claim）；签到成功后顺带就地重探一次，余额胶囊立即跟上 +100。豆包虽挂了 checkin 实现但定位是纯打开入口（CD 不代签），不在此列。
- **灵犀签到口径三处修正（test.2 实测反馈）**：① 仪表盘「今日领取」KPI 与徽标补入网页会话签到线——`/api/status` 的 `todayByProduct` 补 lingxi 日界（0 点翻日，与产品行同一套 `todayDone` 比对），灵犀卡账号行复用产品行同一套 `statusOf` 徽标（今日已领 / 未领取 / 失败，带时间与消息 tooltip），手动与自动签到结果都落到卡片上，不再只留转瞬即逝的 toast；② 修「+N 虚报」——claim 响应的 `total_claimed_credits` 是**本轮周期累计**（实测连签第 3 天返回 300、余额实动 +100；第七天会虚报成 800），展示口径改取任务状态 `check_in_days[连签天数].reward`（每日 100 / 第七天 200），toast、徽标、daemon 日志三处同步；③ 领取日志单位按产品线（灵犀「灵点」、豆包「额度」），不再一律「Credits」。新增 `test/lingxi.test.js` 六例钉住当天额口径与「已签绝不盲打 claim」。
- **Trae 双通道：直连非沙箱 + v3 换票嵌套契约（同步 10Router 44b2bb27 / #99）**：① 网关会话载荷按模型名分流——普通模型走直连非沙箱通道（`agent_type: chat` + `env: local`，不开云端沙箱容器），显式含 solo/work/agent- 的走 SOLO 沙箱；模型名先过 `canonicalTraeModel` 规范化（服务端严格区分大小写，传错 4001 config empty）；流解析补直连通道的 `content / delta.content / text` 字段链。② 修浏览器登录「授权页成功但换票报 ExchangeToken/DeviceInfo: HTTP 200」——v3 端点真机契约是嵌套 `Result.Token / Result.RefreshToken / Result.RefreshExpireAt`（毫秒），此前按扁平字段读解析成无 token、误判失败降级旧端点吃 10101。新增通道分流 4 例 + 嵌套契约回归 1 例。

- **灵犀多号归户（issue #53 追加反馈，test.4 实测）**：此前捕获硬编码「单例」（tasks/balance 无身份字段、user 端点 404），第二个号捕获必顶掉第一个。身份改取会话罐 `uid` cookie（WPS 账号 uid，实测唯一可靠身份源）：捕获按 uid 哈希归户各行并存；重探回填 identityHash + 行名升级 uid 后缀；10Router 卡 source 改 uid 落位并按 230e2fd 模式一次性清理旧卡；hint 补多号指引（各号分别「网页版 / 粘贴捕获」，同分区换号先「清除已存会话」）。
- **灵犀 uid 显示脱敏（test.5 实测反馈）**：行名与日志统一前 3 后 3（`192****197`，手机号同款口径）；归户哈希 / 账号 uid / 10R source 仍用原始 uid，多号匹配不受影响。
- **仪表盘补网页会话卡并修卡首页（test.6 实测反馈）**：COMPONENTS 里有「网页会话」但产品卡渲染只认 PRODUCTS，网页会话线一直没有仪表盘入口——现出卡：已捕获站点 / 会话总数 / 灵犀签到今日进度，点击直达网页会话页（cookieSites 懒加载后重绘）。首版曾引用 renderDash 局部变量致仪表盘 ReferenceError 卡首页，改调用方传参修复。
- **仪表盘产品卡拖拽排序（test.9 实测反馈）**：bindCardDrag 泛化选择器（含 .prodcard，data-view 兜底），产品卡 / 网页会话卡 / 10Router 卡全部可拖；顺序落 compOrder 持久化，仪表盘卡片、顶部标签栏、组件设置 chips 三处同源同步。
- **Trae 浏览器登录：国内入口放开 + 国际线（test.8/test.9 实测反馈）**：OAuth 授权码 + PKCE 流早已闭环但 tabShown 硬藏入口，已放开；新增 provider `trae-intl` 接国际站 www.trae.ai（同协议同 client_id，app_version 3.6.4、换票白名单 grow-normal 族、单段 v3——对齐 10Router #99 口径）；国际号签到/额度诚实跳过（ug 签到接口只在国内站注册、pay 端点国际网关 404，10R traeCheckin 同口径结论）；10R 连接映射 trae-intl→trae，原 isIntl 护栏收窄为只拦旧标记账号。
- **MiniMax 国际版账户端点走服务端签名 + 307 地区检测（社区 PR #59）**：CN 网络直连 agent.minimax.io 的签到/额度/资料端点被 307 重定向到 CN 域名家族、全部失败且报错形似凭据失效——移植 10Router open-sse 同款实现：账户动作端点统一双签名（yy + x-signature），国际版代理优先；跨域名家族 307/403 报明确的「地区限制——请为国际版配置代理」而非伪装凭据失效。面板浏览器登录下拉过滤改按 prod（修 minimax-global 被前缀切漏掉）。
- **River AI 会话 expiresAt 修复（issue #61，社区报告）**：WorkOS 刷新响应不含 `expires_in` → `expiresAt` 恒 null → 每轮探测先打一发必 401 的 Bearer 再走刷新兑换，每轮白等约 3 秒。新增 `jwtExpiresAt`（JWT payload exp 反推）三处兜底并落盘；`fetchRiverBalance` 本地已知过期（留 60s 时钟容差，防过早刷新消耗单次轮换 refresh 链）直接跳过 Bearer，日志标记 `bearer:过期跳过`。
- **WorkBuddy 弹窗修复（issue #52，社区报告）**：注册表模糊搜索误命中 workbuddy-switch 的 DisplayIcon，把 wb-switch-rust.exe 当客户端缓存；取 master key 时按 Electron 方式 spawn 它——Rust GUI 不消费 `-e` 参数，弹自己的窗口 5 秒被 kill，每轮反复。候选过双闸：文件名黑名单（switch/launcher/uninstall 等）+ 零子进程 Electron 指纹校验（exe 头 2MB 内嵌 'Electron'）；getWorkbuddyMasterKey spawn 前同闸兜底，缓存被污染也不拉假 exe。
- **Qoder 浏览器登录下拉混入 ZCode 修复（test.12 实测反馈）**：PROV 缺 zcode-bigmodel/zcode-zai，provOf 兜底写死 prod:'qoder'——Qoder 页下拉混进 ZCode 两项、ZCode 页反把自己的选项全隐藏。词典补齐 + 兜底改按前缀（workbuddy/zcode/trae/minimax/qoder）准确识别。
- **Loomy 邀请码候选池**：8YZCH5 名额 17/20 将满退役；邀请码弹窗随机预填五个共享码之一（AAYW9D/BD3GGF/HB4ABC/DTAPH5/9S2PB6），开框即见可直接绑定，消耗均摊。
- **单测代理隔离（社区 PR #58）**：fetchJsonRace 的 viaProxy 走 node:http/tls 绕过 globalThis.fetch stub，带 https_proxy 的开发机上真网络漏进「无网络」测试（3/4 挂、单测 6-17s）——两测试文件头部统一摘除代理环境变量；seedQoder 补 id、store 投影改按精确 id 寻址（修多账号串位）。
- **i18n 词典治理**：补两条 MiniMax 构建/语言版错口 intlWarning 词条（d6721c9 遗留裸中文，发版门禁第 15 项阻塞）；删旧 Trae intlWarning 孤儿键；灵犀领取日志模板 {unit} 版四语补齐。
## [1.7.1] (2026-11-07)

- **新增 MiniMax 国际版渠道 `minimax-global`（issue #54）**：与国内版同协议同 client（`mcode-public`，RFC 8628 + S256 PKCE 设备码授权），仅域名不同——`agent.minimax.io` + `account.minimax.io`（端点实证自官方客户端 `@mavis/oauth-core` 的 ACCOUNT_ORIGINS，本机 `~/.minimax/auth/prod/<cn|en>/mcode-public/` 布局互证）。签到 / 额度 / 设备码登录 / 本机导入（双目录收割）/ 本地网关（按账号档位选上游）/ 10Router 连接同步（`minimax-global` 线）全链路打通；面板 MiniMax 页分国际 / 国内版区段（此前 Trae / MiniMax 不分区段的特例删除）；`/api/status` 双线当前 uid（`minimaxCurrentUid` / `minimaxGlobalCurrentUid`）分点亮徽章。
- **MiniMax 双线接入 10Router「连接」同步（issue #55）**：`TENROUTER_PROVIDER_MAP` 补 `minimax → minimax-code`、`minimax-global → minimax-code-global`；账号管理弹窗的 MiniMax 渠道从 `syncable: false` 翻为可同步，OAuth 通道（转移管线 provider 无关）原样适用；10R 侧每账号带 `creditDaddySync` 标记亮「CD Sync」徽章（10R 侧已就绪）；建议签到归属 10Router（其已原生支持 MiniMax 双线每日签到），CD 侧 minimax-free 免费网关线的签到维持 CD 内闭环避免双端重复。
- **新增 WPS 灵犀渠道（issue #53）**：`lingxi.kdocs.cn` 会话 cookie 捕获（任务列表接口即探测）+ 每日自动签到（先查 `daily_check_in` 状态，available 才 POST claim——幂等性提案者未验证，绝不盲打；+100 灵点/天，七天一轮第七天 200）+ 灵点余额展示（独立「灵点」单位，不进剩余积分合计）+ 10Router 灵点余额卡（`lingxi-<hash>` 单值储值卡，与 xiaomi-mimo 同款形状）。凭据约 300+ 天有效期；灵点只能在灵犀界面消费（官方无 API），不做网关 / 对话补全。
- **「接口使用中」徽章加 30 分钟服役窗口（ZCode / MiniMax / Trae 三网关，用户实测反馈）**：徽章判定原本无时间衰减——ZCode 的 `recentAccounts` 只去重封顶、MiniMax/Trae 只看 `lastAccount`，调用过一次的号永久亮着，看不出当前实际谁在服役。现服役记录带时间戳，只亮近 30 分钟内真正服役过的号（与网关 30 分钟会话粘滞 TTL 对齐），tooltip 四语言同步改为「最近 30 分钟内服役过的账号」。
- **产品线命名统一：WorkBuddy 页与全部文案只叫「WorkBuddy」（#54 讨论）**——CodeBuddy IDE 是同一渠道下的一个客户端切换目标（凭据同源），不是独立产品线；导航标签、页头标题、Token 下拉选项、空列表提示、token 粘贴占位符、切换拦截报错、token 校验报错及四语文案全部去掉「/ CodeBuddy」后缀（页内「WorkBuddy / CodeBuddy IDE」过滤段与 CodeBuddy IDE 切换目标名称保留，那是客户端名）。
- **ZCode 活动领取健壮性（网友反馈「无法领取、还是只能客户端」）**：① captchaVerifyParam 一次性语义对齐官方客户端——3007/3001 被拒后自动换新验证码重试一轮（复用旧 param 会触发服务端 F008 重复 certifyId 判定），自动轮询与面板手动领取两条路都补齐；② 修复验证码 fail 事件丢参数——官方 SDK 在 `success+verifyResult=true` / `verifyCode=T006`（terminal pass）时 fail 回调里已带合法 param，桌面壳隐藏窗与面板 runCaptcha 现在直接采信，不再强制人工弹窗；③ 新增 `partial` 结果状态——部分活动领到、部分需验证码时不再整体记「领取失败」，徽章亮「部分领取」且消息同时带上已领名单与待手动数；④ 需手动的提示改为明确引导（面板「活动领取」完成人机验证 → 仍失败则到官方客户端领取——实测未投放账号 claim 恒 3007，属服务端投放前置校验而非验证码失败）；⑤ 激活事件上报对 429 限频退避 3 秒重试一次（自动轮询每 ~2 分钟打一次容易被限）。
- **Loomy「我的邀请码」**：账号卡新增查看本账号专属邀请码的入口（协议自 Loomy 客户端 app.asar 逆向：`GET /api/v1/invitation-codes`）——弹窗列出每个邀请码、使用进度（如 1/20 名额，用完标橙）、一键复制邀请码或分享文案（客户端同款文案）；生产端实测字段为 `{inviteCode, usedCount, maxUses, status}`，与客户端 bundle 的 `{code, usedCount, limit}` 不同，归一化兼容两种形状；列表为空时按客户端同款先 first-login 初始化积分档案再重查。
- **Trae 浏览器 OAuth 登录闭环（refreshToken 的来源）**：面板「添加账号 → 浏览器登录 → Trae 国内版」走官方客户端同款授权码 + PKCE(S256) + 本机回调全流程（协议经 workbuddy-switch / trae-api-proxy 两个独立逆向实现互证）。设备身份自造（每账号独立 deviceId/machineId/EC P-256 密钥对，授权 URL / 换票请求体三处同源防 20403，互不共享防 4017 风控），回调监听三条硬规矩照社区踩坑沉淀（端口跟 `auth_callback_url` 走、探测请求回 200+CORS、拒绝回调先于探测判定），换票主机白名单防 SSRF；回调解析按「剥路径 → 按 `&` 切 → 反复解码 → 首个 `=` 切分」容错二次编码。登录成功后账号带上 refreshToken，10R 侧自动续期随之打通；DeviceProof 刷新链待下一轮（私钥已持久化）。
- **Trae 账号同步对接拆线后的 `trae-cn`（issue #56，真机实测通过后关闭）**：`TENROUTER_PROVIDER_MAP` 新增 `trae → trae-cn`，同步摘要点名跳过原因；国际版 Trae 账号（`meta.isIntl`）加防误推护栏——推到国内端点必吃 20101；JWT-only 载荷（无 refreshToken）经 OAuth 通道导入验证可用，refreshToken 随 OAuth 闭环落地自动带上。额度推送 payload 指名 `trae-cn` 的约定留待将来有 Trae 卡时落。
- **修复面板每 30 秒卡死 4-5 秒（issue #57）**：`/api/status` 轮询里有 7 处同步 `tasklist` 探测（每次 700-900ms）阻塞 Electron 主进程。winProc 新增全量快照探测（10s TTL + 后台异步刷新），轮询路径全部改读共享快照；守卫 / 终止路径（switchTo 拒切、terminate 等待循环、凭据回写判断）按红线保留同步精确探针，防止运行中覆盖凭据。
- **Qoder 切换拒绝过期登录快照（2026-11-07 实测）**：Qoder 设备流 token 约 30 天寿命且实测无续期通道（上游对无签名刷新一律 403 "Request discarded"，10Router 侧同样结论）。此前把过期快照写入客户端后，启动读到死凭据 → 判定无效 → 删登录文件 → 登录页，表现为「切完即被登出」。现 switchTo 写入前校验 `expiresAt`：过期的直接拒绝并说明原因（`QODER_AUTH_STALE`，面板提示重新登录 + 本机导入），临期 24h 内照常切换但带警告。
- **「打开客户端」按版本选择 + Qoder 优先 Launcher**：Trae / Qoder 都有国内、国际两个客户端，此前 Trae 按固定顺序开 exe、Qoder 页压根没有入口。现在 Qoder 页补顶栏「打开客户端」（带运行状态灯）；双版本同装时点按钮弹三键选择（取消 / 国际版 / 国内版），单版本直开不啰嗦；`/api/status` 下发 `cnInstalled` / `intlInstalled` 供面板决策。Qoder 打开优先官方 Launcher（开始菜单同款入口，负责应用 `.qoder-versions` 待生效更新并启动真实当前版本），顶层老 exe 只兜底——修「按钮开的还是 0.2.5 旧版 + 版本警告横幅」；Trae 切号后自动重开按账号档位（`meta.isIntl`）选客户端。
- **全局邮箱 / 手机号匿名**：面板所有名字与身份显示位统一脱敏——邮箱本地段前 2 后 2（`11****91@域名`，本地段 ≤4 字符退只留首字符防整段露出）、手机号前 3 后 3（`138****678`）。覆盖账号卡名字与账号行、仪表盘「客户端当前」、注意列表、10Router 额度卡、排序 chips、切号确认 / 邀请码弹窗、导入候选、会话失效横幅，tooltip 一并掩码堵漏（此前「账号」行悬停即见明文邮箱）；自定义备注名等非邮箱串不受影响，重命名编辑框仍显示真名。

## [1.7.0] (2026-11-06)

本版主题:**新增 CodeBuddy IDE 产品线（双档位凭据收割 / SQLite 加解密 / 多账号切换）+ WorkBuddy 双客户端切号重写（国内/国际独立会话、$wbEncrypted 写盘加密封包、无会话合成兜底）+ ZCode 活动领取改版（marketing/touch 真源 + 激活事件上报、废弃硬编码兜底清单）+ 独立更新窗 + 切号体验（自动拉起客户端 / 导航灰角标 / 国际版徽章全亮）**.
Theme: **New CodeBuddy IDE product line (dual-flavor credential harvesting / SQLite crypto / multi-account switching) + WorkBuddy dual-client switch rewrite (CN/INTL independent sessions, $wbEncrypted sealed write-back, synthesized-session fallback) + ZCode claim rework (marketing/touch as the real source + activation-event reporting, hardcoded fallback list retired) + standalone update window + switching polish (auto-relaunch client, gray nav badges, INTL badges for all four clients)**.

- **新增 CodeBuddy IDE 产品线（issue #51）**：CodeBuddy IDE（国内 CodeBuddy CN / 国际 CodeBuddy）与 WorkBuddy 账号体系同源（token 由同一 realm 签发），额度 / 签到 / 10Router 推送全量复用既有链路；本版补齐它自己那套存储的读写——
  - **凭据收割**：读 `%APPDATA%\(CodeBuddy CN|CodeBuddy)\User\globalStorage\state.vscdb`（SQLite ItemTable 的 `secret://…` 行），Chromium Safe Storage v10 加解密（Windows：Local State `os_crypt.encrypted_key` → DPAPI → AES-256-GCM；macOS：Keychain Safe Storage → PBKDF2 → AES-128-CBC）。全 async、只在显式导入 / 切换时调用（DPAPI 要起子进程，1.6.6 白屏铁律：绝不进 `/api/status` 状态轮询）；
  - **多账号切换**：写前强制备份 `state.vscdb.bak-<时间戳>`；upsert 而非裸 UPDATE（IDE 装了但从未登录时 secret 行不存在，裸 UPDATE 影响 0 行不报错 → 「假成功」）；修复 upsert 键 / 值参数反转（真 secret 行从未被写中的缺陷）；
  - **无原生快照的账号**（token / 10R 导入）动态合成完整 IDE 会话（`buildCodeBuddyIdeSession`，对齐 workbuddy-switch 规范）后写盘，同样可切。
- **WorkBuddy 双客户端切号重写**：
  - 国内 WorkBuddy 与国际 WorkBuddyAI 是两个独立客户端（auth id 不同、会话文件两份、可同时各登录一个号）：`writeWorkbuddySession` 按账号档位写入对应文件（国际档同时落国际与国内两份）；新增 `currentWorkbuddyUids()` 一次读取分档返回国内 / 国际两个当前 uid；
  - `$wbEncrypted` 信封写盘：目标文件为加密模板时，token / refreshToken / 昵称用官方运行时提取的 masterKey 重新封包（keyId 契合原文件），对齐国际客户端连昵称都加密的形态；
  - 缺 `meta.session` 的账号合成完整会话后写盘（`buildWorkbuddySession`：域名按档位、手机号脱敏）——纯 token 导入的账号也能直接切客户端；
  - 自定义安装路径发现（issue #46）：注册表 Uninstall 键 → 进程路径两路兜底，daemon 启动时异步预热；`detectWorkbuddy` 保持同步零子进程（1.6.6 白屏教训）。
- **面板切号体验与徽章**：
  - 修复「选什么都能切到 CodeBuddy IDE」——uiDialog 承诺把 `'alt'` 强转 `true`，切换目标选择逻辑失效；
  - WorkBuddy 页新增「全部 / WorkBuddy / CodeBuddy IDE」客户端过滤段：过滤激活时切号直接定向对应客户端，不再每次弹「选择切换目标」；
  - 切号成功后 800ms 自动拉起对应客户端（ZCode 同款），WorkBuddy / WorkBuddyAI / CodeBuddy CN / CodeBuddy 四个 exe 按档位精确选择；
  - 国际版当前账号徽章修复：`/api/status` 下发四个当前 uid（WorkBuddy 国内 / 国际、CodeBuddy IDE CN / 国际），面板按账号档位对齐点亮；token 刷新后的客户端回写同步也覆盖双端；
  - 导航标签：账号数从主题色大胶囊改为图标右侧灰色小胶囊，激活标签底色改半透明；头部菜单加宽 + flex 分配修复按钮溢出。
- **ZCode 活动领取改版（2026-11-04 真机实测）**：
  - 活动发现改 `marketing/touch` 真源（官方客户端的活动投放数据源，隐藏活动可见），与 `billing/preview` 两路合并；**废弃硬编码兜底清单**（`ZCODE_KNOWN_CLAIM_PLANS` 清空占位）——活动 ID 一换代硬编码必失效（1102 → gb-1104 实测）；
  - 新增激活事件上报（`app_launch` / `app_daily_active`，移植自 zcode-switch claim.rs）：不上报激活事件时 preview 恒空、claim 被当非活跃端拒绝——这正是「只能在官方客户端里领」的根因；
  - 验证码 region 端点（按出口 IP 下发 cn/sgp）强制直连（`directOnly`），避免代理出口把 region 发错导致验证恒失败。
- **独立更新窗**：检查更新 / 下载 / 安装移入独立无边框小窗（`update-window.html` + 白名单 preload），与主窗口完全隔离——主窗口卡死或未加载时更新通道仍可用；顺带修复「取消下载」死按钮（AbortController 此前从未赋值）。
- **10Router 同步标记**：所有经 CreditDaddy 同步的 10R 连接统一携带 `creditDaddySync: true`（apikey 与 OAuth 两通道）；配合 10Router 侧同批改动，CodeBuddy 连接也能亮「CD Sync」来源徽章（qoder 网页会话 `creditDaddyWebSession` 语义不变）。
- 杂项：daemon 新增 `/assets/providers/` 产品图标静态路由与图标资源文件；测试 389/389（新增 codebuddy-ide、workbuddy-custom-path 两套，cookiesites / tenrouter / smoke 断言随同步标记更新）。

---

## [1.6.7] (2026-11-03)

> **1.6.6 撤版说明**：1.6.6 曾于同日早间发布（tag / GitHub Release / npm），因新引入的 WorkBuddy 取钥 `spawnSync` 缺陷导致桌面壳「未响应」白屏（网友实测卡首页），**发布后数小时内整体下架**（GitHub tag + Release 删除、npm 1.6.6 挂 deprecation 指向 1.6.7）。经用户拍板以 **1.6.7 重新发布同一批内容 + 白屏根治修复**——本版即原 1.6.6 的完整替代，请所有 1.6.6 用户升级。

本版主题:**WorkBuddy 5.6+ 加密凭据收割（对标 WorkDaddy 适配：$wbEncrypted 信封解密 / 5.8+ 手机号还原 / 切号加密写盘）+ ZCode GLOBAL BUILD 新活动兜底（3 亿 GLM-5.3-Flash）+ 1.6.5 发布后全量复审修复（v1.6.2..HEAD 35 提交 10 项发现）**.

本版主题:**WorkBuddy 5.6+ 加密凭据收割（对标 WorkDaddy 适配：$wbEncrypted 信封解密 / 5.8+ 手机号还原 / 切号加密写盘）+ ZCode GLOBAL BUILD 新活动兜底（3 亿 GLM-5.3-Flash）+ 1.6.5 发布后全量复审修复（v1.6.2..HEAD 35 提交 10 项发现）**.
Theme: **WorkBuddy 5.6+ encrypted-credential harvesting (WorkDaddy-style: $wbEncrypted envelope decryption / 5.8+ phone recovery / encrypted switch write-back) + ZCode GLOBAL BUILD activity fallback (300M GLM-5.3-Flash) + post-release full review fixes (35 commits, 10 findings)**.

- **【1.6.6 紧急修复】WorkBuddy 取钥改异步——根治桌面壳「未响应」白屏（网友实测卡首页）**：1.6.6 初版的 `getWorkbuddyMasterKey` 用 **`spawnSync`** 起 WorkBuddy Electron 子进程取解密密钥——同步调用把整个 Node 事件循环卡住最长 5 秒，而桌面壳把 daemon 跑在 **Electron 主进程内**：`/api/status`（面板首屏 + 30 秒轮询）→ `currentWorkbuddyUid()` → 加密会话解密 → 同步起 200MB 的客户端进程，主进程消息泵停摆 → Windows 判「未响应」→ 窗口白屏（首屏撞上 60 秒失败退避窗口时必然复现）。现已全链路异步化：取钥改 `spawn`（Promise + 在途去重 + 5s 超时）、`decryptSessionJson` / `sessionToAccount` / `readWorkbuddySessions` / `currentWorkbuddyUid` / `writeWorkbuddySession` 全部 async、`detectWorkbuddy` 的 `signedIn` 改纯文件判定（不再触发解密）；解不开的加密会话如实返回 null 不挂起不崩溃。本机实测 detect 1ms / 收割 3 账号 5ms。376/376 测试（新增「密钥不可用不阻塞」回归）。
- **ZCode 新活动「GLOBAL BUILD」兜底收录与名额满拦截**：
  - 收录 11 月新活动 `zcode-v3-start-plan-1102`（ZCODE GLOBAL BUILD · 300,000,000 GLM-5.3-Flash Token）。服务端已隐蔽该活动（`preview` 不返回），但通过兜底清单可直接调用 `claim` 领取；
  - 实测确认：名额抢光时服务端返回 `1005 今日领取名额已用完（exceed quota limit）`，在客户端内点领取会提示「操作失败，请稍后重试」；已有账号已领过则返回 `1003 该套餐已经领取过`；
- **WorkBuddy 5.6+ 静态加密（$wbEncrypted）信封解密与 5.8+ 手机号还原**：
  - ① **$wbEncrypted 本地解密**：支持 WorkBuddy 5.6+ 的字段级 at-rest 加密（`$wbEncrypted` 信封：内含 AES-256-GCM 密文与 AAD 签名）。调用官方 WorkBuddy Electron 运行时（`ELECTRON_RUN_AS_NODE=1`）提取存储绑定密钥，内存缓存且 60s 失败退避，安全解密 token 等敏感字段，彻底解决 5.6+ 客户端账号完全无法收割的问题；
  - ② **真实手机号还原**：WorkBuddy 5.8+ 会对 `account.phoneNumber` 掩码脱敏（如 `135****6735`），现自动从 access_token 的 JWT payload claims（`preferred_username` / `phone_number` / `mobile`）中提取未脱敏的大陆手机号；
  - ③ **切号写盘加密保护**：若原会话是 `$wbEncrypted` 结构，写回时自动重新封包为加密信封，防止 5.6+ 客户端加载异常；
  - ④ **客户端探测扩展**：补齐 `WorkBuddyAI.exe`、`CodeBuddy CN.exe` 及 macOS 对应候选。测试 375/375。
- **1.6.5 发布后复审修复（对 v1.6.2..HEAD 全部 35 提交 + 跨 #38 边界的 10 项发现逐条复核）**：① **daemon 崩溃路径**——10R 用量同步调度器的 setInterval 回调直读 loadConfig（鲁棒性审计把「读失败回默认值」改成了「读失败抛错」，但没有兜异常），杀软瞬时占用配置文件的 EPERM 会掀翻整个 daemon；现在调度轮 catch 跳过本轮。② **`.bak` 退路毁于一旦**——主文件损坏从 .bak 恢复后，第一次保存把仍损坏的主文件内容写进 .bak；现在主文件 JSON 不可解析时 .bak 不动。③ **Trae 同机多账号设备号回归**——#38 让 attempt=0 一律优先 meta.deviceId，但同机导入的 N 个账号 deviceId 相同：第二个号起天天 9074。新增 traePrimaryIds（每个设备号只认首账号）由签到循环传入，非首账号强制派生号（#28 的分离语义恢复）。④ **面板额度过期覆盖**——loadQuotas 的批次守卫在 await 之前判、恒为真，旧批次的快照仍会盖掉用户刚点的手动 live 刷新；改为 await 之后重判。⑤ **webSessionOnly 推送无视渠道排除**——免费额度页「同步到 10Router」自带 source 清单，绕过了 quotaPushDisabledProviders 过滤，把用户专门取消勾选（10R 已有同源连接）的渠道又推回去；现在同样尊重排除清单。⑥ **Loomy 切换两枚**——目标账号缺 userid 时不再借用旧凭据的 userid（会把新 session 配上别人的身份、徽章亮错卡）；未安装 Loomy 客户端时如实报 LOOMY_NOT_INSTALLED（此前非 Windows/未装环境下 mkdir+假写入+假「成功」，与 WorkBuddy 同款死路）。⑦ **Loomy 积分总额口径**——total=永久+每日剩余 让进度条恒满看不见 used 段；total 改容量口径（永久+每日上限）。⑧ **网关删号残留**——forgetAccount 清了 weights 却没清在途的 weightInflight，慢上游刷新落地后把已删账号的权重写回 Map（正是 2s 封顶要防的黑洞路径）；两个网关都补在途清理。⑨ **macOS qodercli 组件选取（PR #44 跟进）**——目录排序改版本排序（1.2.10 > 1.2.9）；候选项必须 statSync().isFile() 存在才用，坏条目跳过而不是选中即 ENOENT。⑩ 清理：面板站点卡 warn 补渲染、hardSwitch 后死码 LOOMY_RUNNING 从面板强切清单摘除、loomyClient hasAny 死变量与四语字典不可达字面 `\n` 键删除、ja「現在前不可」乱码修正。370/370 测试。

---

## [1.6.5] (正式版，内容曾以 1.6.3 名义出过测试包)

本版主题:**讯飞 Loomy 产品线（短信直登 / 本机凭据导入 / 多账号硬切换 / 积分与邀请码 / 10Router 同步）+ ZCode 隐形活动兜底（WEEKEND BUILD）+ Trae 自动签到修复与 fnOS 统一网关入口（#38 / #39）+ 全量代码审查清零**。
Theme: **iFlytek Loomy product line (SMS direct login / local credential import / multi-account hard switching / points & invite codes / 10Router sync) + ZCode hidden-activity fallback (WEEKEND BUILD) + Trae auto check-in fix and fnOS unified-gateway entry (#38 / #39) + full code review cleared**.

> **发布状态 / 版本号说明**：本版内容曾以 1.6.3 名义分发过本地测试包（2026-10-28，飞书群文件 `CreditDaddy-Win-Setup-1.6.3.exe`）；此前误发到 npm 的 `creditdaddy@1.6.3`（已挂 deprecation）因 npm 同版本号不可重发而**永久作废**——正式发版（tag / GitHub Release / npm）**跳过 1.6.3 / 1.6.4 用 1.6.5**，避免同一版本号在两条渠道指向两个不同的东西（2026-10-29 用户拍板）。

### 🔧 修复

- **免费额度页「同步到 10Router」只推网页会话渠道的额度卡**：此前该按钮先调账号连接同步（把 Qoder / WorkBuddy 等全部账号连接也推上去）再全量推额度卡（连本机凭据线的 minimax-free 都搭车）——网页会话页的「同步」顺手改动了别的东西，用户找不出原因。现职责收拢：本页「同步到 10Router」与「推送设置 → 立即推送」都走 `webSessionOnly` 口径只推 cookie-site 系额度卡（tokenharbor / 小米 MiMo / River / 魔搭 / LongCat）；账号连接同步归 10Router 页「账号管理」弹窗（带渠道开关），10Router 页推送仍是全量。
- **Qoder 网页会话收割后「缺网页会话」徽章即时消失并主动刷新明细**：收割链路是三段异步（登录成功 → 登录窗「关闭」后才收割 Cookie → daemon 绑定），面板此前只靠登录成功后 12s/30s 两个 setTimeout 猜收割时机——猜错徽章就挂着，逐资源包明细要等用户手动刷新才出来（本机实测：16:43:11 登录成功、16:43:16 绑定完成，徽章却等周期轮）。现对齐 cookie-site 捕获的既有事件模式：收割绑定完成（bound>0）时桌面壳推 `qoder-web-session:bound` 事件，面板收到后刷新账号列表并按 **live 口径重查 Qoder 账号额度**（与手动「刷新积分」同款：真探上游重拉逐资源包明细，不是只把徽章藏掉）；非桌面场景（无 preload）仍由周期轮与登录后的两轮轻量补拉兜底。
- **Trae 自动签到每天 9074 失败（issue #38，#31 的真正根因）**：签到用的 `x-device-id` 此前按 uid **确定性派生**，但服务端会把「账号-设备」绑在**登录时注册的那台**上——派生的陌生设备号从导入第二天起被风控持续拒绝（「当前参与用户太多，请稍后再试」），重试轮换其它派生号也全拒；同一时刻在官方客户端手动签到正常。导入首日能成功是风控学习窗口，之后每天失败。现签到设备号**优先原样使用导入时从客户端 `storage.json` 抓到的真机号**（`meta.deviceId`）；无真机号（纯 token 导入）或 9074 重试时才回落派生号轮流尝试，多账号同机时首账号用真机号、其余派生互不抢占。升级后次日起自动签到应恢复正常；若首日仍见 9074 属风控放行窗口，官方客户端手动签一次即可。

### ✨ 新功能

- **fnOS 桌面/APP 走统一网关入口（issue #39，方案 2）**：从公网域名（反向代理 / Cloudflare Tunnel 等 HTTPS 入口）打开 fnOS 桌面图标或飞牛手机 APP 时白屏——窗口按「当前访问主机名」拼 `http://域名:47860`，而 HTTPS 入口只服务 443，该地址不可达（内网 LAN 一切正常）。现 fpk 改走 **fnOS 统一网关**：`ui/config` 的窗口声明 `gatewaySocket`（app.sock）与前缀 `/app/creditdaddy`，manifest 声明 `micro_app`，新增 `gateway-proxy.mjs`（Node 零依赖）把网关转来的请求剥前缀、改写 Host/Origin/Referer 后转发本机 47860——**公网 443 直达，与页面同源，无需用户任何配置**；Anthropic SSE 长流（/gateway/*）流式透传。直连 `http://LAN_IP:47860` 的旧路径完全不受影响；反代代理起不来也不挡主服务。已验证：前缀剥离 / Host+Origin 改写 / SSE 完整流 / POST body 原样（冒烟脚本三路全过）。

### 🛡 稳健性加固（2026-10-29 全量审计）

对全部 25 个运行时文件做了一轮鲁棒性审计（并发/资源泄漏/错误路径/无界增长），落地以下修复：

- **网关补上「优雅断开」观察（三个网关）**：客户端在响应头到达前取消（cc CLI 里 Ctrl+C / 点停止）只触发 `res 'close'`、不触发 `req 'close'`——此前唯一的断开钩子接不到这种断开，整个重试循环照跑：ZCode 空转验证码求解与账号轮换、Trae 照样创建 SOLO 会话真烧额度、MiniMax 白跑。补上 `res 'close'` 钩子后取消即中止。
- **Trae 网关错误响应体不再滞留**：401 / 429 / 事件流失败的响应 body 此前既不读也不取消，每条把连接钉到上游关闭或 ~300s 超时——429 风暴时一次补全泄漏最多 5 条 socket。统一 `cancel()` 丢弃；会话清理 DELETE 也改走 10s 限时通道（裸 fetch 黑洞时吊 5 分钟）。
- **ZCode / MiniMax 网关流中断补 error 帧**：上游中途断流此前只 debug 日志 + 静默 `res.end()`——客户端只见无 `message_stop` 的裸 EOF，报「流意外结束」没头绪。现按 Anthropic 协议补一帧 `event: error` 带原因；客户端主动断开仍静默收尾。
- **Trae / MiniMax 网关的权重查询不再阻塞补全请求**：分流用的「剩余积分」缓存过期后，第一个请求此前会**串行完整等待**每个账号的额度查询（Trae 每号两个 POST、各 15s 上限）——上游黑洞时补全请求先卡 1-2 分钟，客户端还挂着已连接的 SSE。现权重并行获取且单个 **2 秒封顶**：额度接口健康时照常拿到新值精准分流；黑洞时先用旧快照顶上，刷新转后台继续，下一个请求就有新值。并发请求共用同一次刷新（in-flight 去重），不会随请求翻倍打额度接口。
- **经代理的响应流式化**：代理通道此前把整个 body 收完才 resolve——「代理优先」模式下网关补全在整个生成期间一个字节都到不了客户端，首 token 超时必然误报。现改 PassThrough 逐块透传，墙钟上限继续管住流式 body（与直连同口径）。
- **10Router 配置读失败不再被默认值静默覆盖**：`loadConfig` 此前任何读错误（杀软/同步盘瞬时占用、JSON 损坏）都返回默认配置，下一个写请求会把「默认值 + 本轮改动」整份落盘——端点、key、同步水位全没，且 catpaw 用量水位清零导致历史用量整段重发。现仅文件不存在用默认值；损坏走 `.bak` 恢复（保存前自动维护）；其余错误上抛跳过落盘。
- **CLI 变更命令与运行中的 daemon 互斥**：`withAccounts` 串行队列只在单进程内有效——daemon 签到轮刚轮换的 refreshToken 会被 CLI 进程基于旧快照的整份写回冲掉（一次性 refresh 当场作废，凭据链死）。`add / import / checkin / remove / scan` 检测到后台实例运行即拒绝并提示改走面板或先 `stop`。
- **面板轮询与请求生命周期**：30s/10s/5min 轮询加单飞守卫（daemon 卡住时不再无限堆积，恢复后不齐发踩踏）；`api()` 加挂钟超时（默认 2 分钟，全量签到 / 10R 推送等慢操作显式放宽到 5-10 分钟），半开连接不再吊死轮询链；额度批量加载的过期结果不再覆盖新发起的 live 刷新值；免费页站点卡拖拽监听改启动时绑一次（此前每次渲染累积，一次 drop 触发 N 次重排）；设备码登录轮询容忍瞬时失败（连续 5 次才终止，daemon 忙时的 502 不再毁掉整个授权流程）。
- **桌面壳（Electron）**：启动安装器的 `spawn` 补 `error` 事件兜底（杀软隔离安装包时不再 uncaughtException 掀翻主进程）；`shell-open-external` 只放行 https 外链；GitHub 更新检查 15s 超时、安装包下载 60s 空闲掐断（墙钟放行大文件，黑洞不再卡死更新弹窗）；保存密码弹窗改单趟 token 替换（密码里恰好含占位符字面量时不再被改写后入库）；验证码窗口 JSON 注入修正。
- **fnOS 统一网关代理**：压缩响应不再改写 HTML（gzip 解码再替换必然乱码）；客户端断开即销毁上游连接（反复开关页面不再累积挂起的 SSE socket）；`stop` / 卸载对网关代理进程按脚本名兜底清理（pid 文件丢失不再留孤儿进程占着 app.sock）。
- **杂项**：Qoder 暂存网页会话 48h TTL（过期凭据不再永久躺在 settings.json）；面板密码限流与配额刷新回调的按 IP 计数 Map 周期清扫（公网扫描器来源不再只进不出）；catpaw 用量水位清理回溯窗（410 天）外的死账；`atomicWrite` 首写失败清掉半截临时文件；删除账号时同步清三个网关的冷却/权重/粘滞残留（`forgetAccount`）；Qoder 对「200 但非 JSON」响应报明确错误（不再让 SyntaxError 冒充「token 不可用」误导重导凭据）；ZCode 手动领取轮结束时若自动领取已开启则补排调度（此前自动领取会静默死掉）；设置接口不再因签到字段提前返回而漏处理同请求里的密码修改；豆包客户端死代码清理。

### 🗑 撤回：码道 CodeArts 签到（issue #40，产品决策非缺陷）

**结论：本版不提供 CodeArts 签到，该接入线整体撤下。** 详见 issue #40 的三条评论（场景边界 / 实测数据 / 补充观察）。

撤下依据（三条，均为实测）：

- **会话保活不成立**：华为云控制台会话受闲置超时 + WAF 指印（`HWWAFSESID` / `browserCheckResult`）绑定，浏览器里靠 SPA 持续续期，本机无法续。新鲜会话可用（实测签到真实入账 +100），但当日内即失效（网关回登录页）。
- **收割时机不可控**：登录窗关早一拍只能收到 35 条 cookie（完整 47 条），探测同样被拒，且没有可靠信号判断「够不够」——轮询某个特定 cookie 也只是碰运气。
- **形态矛盾**：签到要求「每天固定时刻会话必须有效」，而该会话有效期以小时计。维持它需要用户每天重登一次浏览器——需要用户每天喂一次登录态的自动化，不叫自动化。

叠加新注册华为云账号可能接到推广电话，两条「臭鸡蛋标准」都踩中，故不再迭代实现，直接撤线。

落地：

- `cookieSites.js`（站点配置）、`providers.js`（产品实现）、`constants.js`（注册表三处）、`codeartsClient.js`、`test/codearts.test.js` 全部移除；`checkin.js` 保活监视回退为只盯 Qoder 网页会话；`daemon.js` 采集/重探分支与其身份归户接线一并清理；`panel.html` 余额胶囊分支移除；i18n 四语清掉 17 条死词条。
- `startDaemon()` 加一次性剪枝：`provider === 'codearts'` 的存量账号在启动时移除并逐条记日志（与 `minimax-intl` / `inception` 撤线同款模式）。**必须清**——provider 已不在注册表，`productOf` 会回落到 `qoder`，否则会在 Qoder 页显示成一条点不动、签不了、删不掉的幽灵行。
- 保留 `site.warnHtml` 站点级红字警示字段（本次为码道加的，通用能力：用于「接入该站点有工具之外的代价」这类必须前置告知的场景）。
- 顺手把 `daemon.js` 里决定自动行名的**四层嵌套三元**改成 if 链——撤线时删分支漏了一个括号导致语法错误，那串写法每增删一个站点都要数括号，是结构性隐患。

若日后码道开放长期凭据（AK/SK 或 OAuth refresh）且登录链路稳定，可按既有 `cookieSites` 结构重新接入。

### ✨ 追加（2026-10-31 本地测试包）

- **Loomy 产品线补齐四件套**：① 新手机号**自动注册**——短信直登被拒（未注册）时用同一条验证码走 `/register/phone/submit` 注册后自动重登，账号名优先取讯飞昵称（`/userinfo/query/baseInfo`），有效期按 14 天落库；② **打开客户端**——Loomy 页工具栏新增「打开客户端」（带运行状态灯，桌面版 IPC 拉起 Loomy.exe）；③ **切换账号**——Loomy 账号卡出现切换键：写回 `auth-session.json`，强制切换先退客户端、写完自动拉起（与 ZCode/Trae 同款体验）；④ **积分口径订正**——额度改走客户端真实积分接口：`GET {loomyad.xunfei.cn}/api/v1/points/records?pageNo=1&pageSize=1&recordType=all`（永久积分 = 响应 `balance`、每日赠送积分 = `dailyBalance`，两行展示，单位「积分」），**不再拿模型数量冒充积分**（此前显示「剩余 13」实为模型池大小）。**100002 根因订正**：客户端 `points-config.js` 的默认积分地址 `ossptest.voicecloud.cn/loomy/integration` 是开发/测试环境（会话表与生产独立）——拿生产 session 打它必得 100002「登录已失效」，而认证层 baseInfo 同会话有效，极具迷惑性；拆包实证客户端运行期只连 loomyad.xunfei.cn 不连 ossptest，且生产域上同一 session 的 records 直接返回 `code=000000、balance=10500` 与客户端 UI 一致。积分接口现按客户端协议在 100002 时补调幂等的 `POST /api/v1/points/first-login` 初始化档案后重试一次，仍失败才如实报错，不再给假数字。
- **ZCode「隐形活动」自动兜底（WEEKEND BUILD 领不到的根治）**：服务端偶尔把活动从 `billing/preview` 列表里藏起来（2026-10-30 WEEKEND BUILD 实测 preview 空、claim 按 planId 直接可领免验证码），按「先查列表、空则逐个试已知 planId」兜底——1001/1002（不存在/已结束）静默跳过不留痕、1003 记已领、0 即领取成功；面板手动领取弹窗空态新增「尝试已知活动」按钮走同一兜底。新活动出现时在 `ZCODE_KNOWN_CLAIM_PLANS` 追加一行即可。
- **Loomy 登录反馈收口**：短信发送 / 登录请求加 45s 面板超时（不再无限「登录中…」，失败原因直接上 toast），重复登录同一账号提示「凭据已更新」。
- **Loomy 邀请码入口**：Loomy 账号卡新增「填写邀请码」按钮（礼物图标）——输入邀请码即调客户端同款 `POST {loomyad}/api/v1/points/activation` 绑定，服务端给新号 +5000 永久积分（每号一次）；绑定后自动刷新该卡积分，运行日志记录绑定结果。协议逆向自客户端 points-service（`bindInviteCode` / 激活状态 `GET activation` → `{activated, appliedInvitationCode}`）。
- **审查后两笔补丁（正式版收尾）**：① #42——`dailyConsumedPoints` 存在即直读（哪怕 0），不再被 `||` 链倒推出幻影「已用」（顶层 used 同口径收敛；10Router 侧 open-sse/services/usage/loomy.js 同款跟进对齐，两边各带 =0 回归用例）；② 仪表盘 Loomy 卡补「积分合计」聚合行（此前误挂「活动领取」错位文案且无积分聚合），四语文案收成一行式。
- **Loomy「客户端当前」徽章修复（切换混乱的根因）**：面板徽章按 `a.token` 比对，但账号卡下发的是脱敏视图（`tokenMasked`），`a.token` 恒为空——徽章永远不亮，分不清哪张卡是客户端当前登录，点当前账号切换只会得到「已是该账号」，看起来就像「无法切换」。现在 `/api/status` 新增 `loomyCurrentUid`（读 auth-session.json 的 userid），面板与其它产品线同款按 uid 比对。
- **Loomy 切换改硬切换 + 边界摊牌（外部切号的能力上限）**：实测抓到「切了没生效」的真凶——不只退出清理会回写，**客户端渲染层把界面登录态存在自己的 localStorage（`loomy-auth-session`），启动时反向推给主进程**（实测 CD 写入 187 后 21 秒被客户端重启回写成 131），且渲染层从不从主进程拉取会话（asar 里只有 `setSession/clearSession/onSessionInvalidated`，无 `getSession` 调用）——**像 ZCode/Trae 那样外部注入切号在 Loomy 上原理不可行**（Chromium Local Storage 二进制格式无法安全外部改写）。现在：切换统一硬切换（先关客户端 → 写凭据 → 延时复核防迟到回写）+ **只要真切换就自动拉起客户端**（此前客户端没跑时切完毫无动静）；**凭据文件缺失（如在客户端内退出登录把它清空）不再挡切换**——目标账号的 session/userid/phone 直接从账号库写入（此前会弹「没有可用的登录凭据文件」死路，且失败不落日志）；切换失败现在也写运行日志。面板与日志明确告知边界——CD 侧账号切换/积分/10Router 同步按目标账号生效，客户端界面若仍显示旧账号，需在客户端内「退出登录」后重新登录。
- **Loomy 同步 10Router 恢复**：渠道白名单是 Loomy 上线前保存的（`accountSync.providers` 无 loomy），账号管理弹窗的渠道清单也没给 loomy 行——同步永远过滤掉 loomy 账号。弹窗补「讯飞 Loomy」渠道行；同步载荷为 loomy 补 `authType:'apikey'`（10Router 原生 loomy 连接即 apikey 形态、凭据存 `apiKey` 字段，缺这个字段导入端按 oauth 落库不写 apiKey）。实测：两个 Loomy 账号导入 10Router 成功，重同步幂等命中「更新 2」。面板「同步账号」现在会写运行日志（`10Router 账号同步:{summary}`）——此前同步成功也没有日志落点，无从核对。

### 🌐 其它

- 网页会话站点 label 与产品描述补齐「豆包」；CHANGELOG.en 补 1.6.1 / 1.6.2 英文段（英文面板「更新日志」直接显示英文）。
- **1.6.5 全量代码审查修复（对 9a056a0..HEAD 全 diff 的多代理审查，9 项发现逐条人工复核）**：① loomyClient 三处积分/激活/邀请码接口补 `res.ok` 与非 JSON 校验——上游 5xx/HTML 错误页不再被吞成「绑定成功」或「0 积分」；② 每日上限不再把服务端显式的 0 捏造成 5000，零余额空号恢复 empty 口径（不再有「0/5000 已用 5000」幻影额度）；③ ZCode 隐形活动静默跳过收窄到已知清单兜底项（`known` 标记）——preview 列表里的真实活动返回 1002 仍如实记失败；④ `/api/status` 停发 `loomyCurrentToken`（活跃会话 token 无消费方，暴露面收敛为 uid）；⑤ 硬切换不再把旧账号手机号配进目标账号凭据；⑥ 删除切换路由里不可达的第二个 Loomy 分支及 loomyLocal 死导出（switchTo/killLoomy/launchLoomy/switchLoomyAccount/currentLoomyToken）；⑦ Loomy 全部界面字符串补齐四语翻译（空态/本机导入提示/SMS 登录流/切换警示 15 条）并移除失效键。366/366 测试。

---

## [1.6.2] (2026-10-26)

本版主题:**ZCode 体验包网关分流收口（轮转修复 + 会话粘滞）+ LongCat 包行数字失真修复 + 领取到账时间可见 + 429 退避阶梯与切号/领取反馈收口**。
Theme: ZCode pack gateway dispatch hardening (rotation fix + session stickiness) + LongCat pack-row number fix + claim arrival time surfaced + 429 backoff ladders and switch/claim feedback hardening.

> **Tag 前追加（2026-10-28）**：以下「429 退避阶梯」「WorkBuddy 未装拦截」「领取即时上卡」「10R 渠道开关」四组随本版一并发出（tag 未发过，无独立版本号）。

### 🔧 修复

- **网关 429 冷却从「固定 5 分钟」改为退避阶梯**：三个网关（ZCode / MiniMax / Trae）此前把 429 冷却写死 5 分钟——上游限流窗口通常不止 5 分钟，冷却一到期就立刻又撞 429，同一账号陷入「冷却 → 立刻再被限流」的循环（日志里清一色「冷却 5 分钟」）。现按连续次数走阶梯 **30s → 1min → 2min → 5min → 10min**（第 5 次起封顶 10 分钟不再上涨），成功补全一次即清零计数——偶发撞一次 429 不会累积，只有真被持续限流的号才会拉长。清零点覆盖补全成功（流式 / 非流式）、凭据更新复活、重开网关、领到新额度四处；日志带连续次数（「冷却 10 分钟(连续第 2 次)」），一眼分清偶发与持续限流。
- **Trae 网关事件流阶段 429 此前不进冷却**：Trae 补全是两段式（建会话 → 拉 events 流），会话建好、拉流被 429 拒时只记「事件流 HTTP 429」不计数——该号下一轮会话创建仍从 30 秒档起算继续撞限流。现与建会话阶段同走阶梯。
- **WorkBuddy 未装客户端时切换明确提示安装**：`writeWorkbuddySession()` 此前无条件 mkdir + 写会话文件并返回成功——没装 WorkBuddy / CodeBuddy 客户端的机器点了切换，面板显示「已切换」，但没有任何客户端会应用这份凭据，纯死路。现 `detectWorkbuddy()` 只认客户端 exe（凭据目录不能当依据——CD 自己切换 mkdir 出的空壳目录会误报已安装），未安装时切换接口返回 `WORKBUDDY_NOT_INSTALLED`；面板点切换即 toast 指引、WorkBuddy 页未安装时横幅说明（Token 导入 / 额度 / 领取不受影响，只有切换需要客户端）。
- **ZCode 领取成功后卡片与徽标即时更新**：自动领取（后台轮询）与手动领取两条路径此前只 `loadQuotas()` 不重绘，卡片停在旧样子；且 `statusOf()` 对 ZCode 直接返回空徽标——领取结果在卡片上毫无痕迹。活动额度常带 `effective_at`（当天稍晚到账），在那之前额度行是「待生效」，与旧状态差别用户根本看不出来，只能自己手动点刷新。现三处（自动领取 / 弹窗手动领取 / 单卡刷新）补重绘，ZCode 补「已领取 / 已领过 / 领取失败」徽标。
- **ZCode 体验包网关「多账号轮换」实际没在转——所有请求都堆在第一个号上**：`rotationQueue()` 只把轮转指针 `rrIndex` 归一化到可用账号数范围内，**从不自增**，于是队首恒为账号库里的第一个账号，`handleGateway` 每轮都从它起用；其余账号只在它失败 / 冷却 / 被拉黑时才挨到。现每轮推进一格，请求分摊到各账号；可用集变化时起点取模归位，不越界卡死。同仓 MiniMax 网关用「粘性主力 + 权重排序」能分流，ZCode 这条连指针都没转起来，是它独有的实现缺陷。
- **LongCat 资源包行数字失真（issue #37）**：推给 10Router 的包行把真实数字拼进了 `name` 文本（「317.57 万 / 500 万 · 36%已消耗」），结构化字段却推 `used=0 / total=剩余值 / remainingPercentage=100`——10R 渲染链只认结构化字段，卡面画成满格未用，与 name 文本自相矛盾。现改为**字段即真相**：`used`=已消耗、`total`=包总量、`remainingPercentage`=剩余%，`name` 退回纯文案（获赠资源包 / 资源包），到期日走 `resetAt`；Balance 汇总行同步改推 Σ消耗 / Σ总量，10R 池条据此画出消耗空段（此前 Balance 推剩余值当总量，池条恒满）。
- **ZCode 领取成功但活动未到账时，消息带「HH:MM 到账」**：`claimPlan()` 早就返回了 `startsAt`，但 `zcodeAutoClaim` 拿到后完全没用，`claims` 只记 `plan/via/ok`——到账时间就这么丢了。现场：自动领到「ZCODE GLOBAL BUILD」3 亿 Token，日志明确「已领取（免验证码）」，面板却只显示「待生效 3 亿 · 23:00 到账」，用户无法区分「没领上」还是「要等」。现两条领取路径（免验证码 / 静默验证码）都带出 `startsAt`，仅当到账时间在未来才追加「（HH:MM 到账）」（同日只出时分、跨天出 `M-DD HH:MM`），已生效的不加后缀。

### ✨ 新功能

- **ZCode 体验包网关会话粘滞**：同一会话的多轮对话固定用同一个账号，新会话才轮转（跳号会让上下文承接出现割裂）。会话标识取自调用方 body 的 `metadata.user_id`（宽容解析嵌套 JSON 串 / 顶层 `session_id` / 字符串直给三种形状）；同时 `metadata.user_id` 改为**调用方传了就原样透传、没传才随机生成**——此前每次请求都新生成一个 `session_id`，上游眼里每请求都是新会话，会话连续性本身就是断的。粘滞 TTL 30 分钟，到期让位给轮转；粘住的号被拉黑 / 冷却 / 打标时自动让位，不死粘。调用方没传 `metadata` 时退化为纯轮转（行为安全）。
- **10Router 账号同步渠道开关**：账号管理弹窗新增渠道勾选区（只显示本机有账号的渠道），每渠道两个勾——主勾 = 额度卡推送、「连接」= 账号连接同步。10Router 已单独配了同源渠道（如 minimax-code 连接）时，取消勾选即可去掉 CD 侧重复维护的同名免费卡（`minimax-free-*`）——此前两张卡并存且数字各刷各的。`tenrouter.json` 新增 `accountSync { enabled, providers }`（providers 空 = 不限渠道，向后兼容）与 `quotaPushDisabledProviders[]`；被排除渠道的刷新回调返回 410 不再回源。10R 端已有卡片不会被 CD 主动删除（避免误删手动建的卡），挂 7 天 TTL 自然过期或手动删。
- 面板「接口使用中」徽标在多账号时注明轮转分摊（n 个 ZCode 账号、每请求换一个），避免以为只有一个号在服役；`gatewayStatus` 新增 `stickySessions`。

### 🌐 其它

- `gatewayStatus` 三网关补 `coolingDetail`（剩余秒数 / 文案 / 连续次数）；`cooling` 字段保持字符串数组历史形状不破。新增 `formatDuration.js`：冷却时长可读格式，30s 按秒显示（`Math.round(ms/60000)` 会把 30s 抹成「1 分钟」）。
- 10Router 工具栏按钮顺序调整为 刷新额度 · 用量同步 · 账号管理 · 设置。
- 测试补强：网关轮转 / 会话粘滞各 2–4 条、三网关 429 阶梯逐档断言 + 封顶 + 成功清零、`formatDuration` 边界、`detectWorkbuddy` 判定、渠道白名单过滤 / 排除渠道零推送（关键用例均验证过「摘掉修复即转红」）；logger 归档等待条件从「文件存在」改为「文件有字节」（修 CI 在 Windows / Node 24 上的偶发竞态红——`createWriteStream` 一 new 出来文件就存在，但 `write()` 落盘是异步的）。全量 340 条。
- 补 i18n 词条（冷却阶梯 / WorkBuddy 未安装指引 / 渠道开关 / ZCode 徽标轮转说明）四语同步；`scripts/check-i18n.js` 全量覆盖通过。


---

## [1.6.1] (2026-10-23)

本版主题:**Qoder 双渠道切号收口（判定错位 / 失效报错 / 自动拉起）+ ZCode 活动权益「待生效」展示 + 10Router 账号管理入口**。
Theme: Qoder dual-channel switching hardening (current-account alignment / real-cause errors / auto-relaunch) + ZCode pending-grant display + 10Router account-management entry.

### 🔧 修复

- **Qoder 切号后当前账号判定错位（切换键消失）**：国际 / 国内双渠道来回切，切完面板「客户端当前」对不上实际登录——`/api/status` 的 `qoderCurrent` 原来只按 uid 比对，且结果缓存 60 秒。触发路径实测：客户端会静默刷新 token（旧快照 uid 相同但 token 已换），uid 比对撞上「同 uid 多条记录」时把别的记录误当当前账号——新当前账号不亮角标、切换键显隐全错，用户看到的就是「切完切换键没了」。现改为按 `auth.v1.dat` 解出的 **token 精确对齐账号 id**（uid 兜底），切号成功后立即清缓存；面板 `isClientCurrent()` 按 id 判定。非当前账号的切换按钮不再连带消失。回归：`test/qoder-current-token.test.js`（同步修掉新测试在 CI 全红的两处环境依赖——DPAPI 密钥创建延后到测试体（Linux 无 powershell.exe 不再 ENOENT 崩在 skip 之前）、收尾关日志归档流 + 退避重试兜住 gzip 落盘尾窗）。
- **Qoder 切换凭据失效时提示指向真实原因**：原提示「凭据文件不存在（客户端可能被卸载或换了数据目录）」把最常见的「客户端退出登录后删掉了 `auth.v1.dat`」说成了换目录——照着提示找目录永远找不到。现按探测结果给指引（已安装 → 确认客户端里登录后再「本机导入」；未安装 → 先安装登录），并带上账号名与渠道名，报错能直接照着做。

### ✨ 新功能

- **Qoder 切号后自动拉起客户端**：强制切换会先关掉 Qoder，原来切完停在「请重新打开」——用户得自己翻开始菜单找快捷方式。现与 ZCode / mirasim / 妙手 / Trae 对齐，写完登录后自动启动，并按渠道只开对应的那一份（切国际版不把国内版 Qoder CN 一起打开，反之亦然）。
- **ZCode 未生效活动权益单独显示「待生效」**：活动权益要到 `effective_at` 才进余额（如 ZCode 1024 Dev Day 的 3 亿 + 2 亿），此前显示成「剩余 0 / 5 亿」——像额度丢了，用户以为领取失败。现全部未生效时主行显示「待生效 5 亿 Token · 活动名 · HH:MM 到账」，进度条用虚线（pending-ghost），不再画成零额度实条；部分生效时在剩余行下追加待生效行。后端补 `pendingTotal` / `pendingAt` 与每项权益的 `planName`（未生效权益靠它告诉用户「这是哪个活动发的」）。
- **10Router「Cookie 会话」改为「账号管理」**：账号同步原来藏在「10Router 连接设置」弹窗最底部，找不到；Cookie 会话又单独占一个按钮。现工具栏「账号管理」弹窗内分两块——账号同步（推本机 Qoder / WorkBuddy 为上游连接，带面板密码输入走 OAuth 通道）与网页会话（Token Harbor 等 Cookie 捕获）。设置弹窗里重复的「同步账号到 10R」区块与旧弹窗死代码一并清掉；免费额度页「同步到 10Router」仍一键两路（连接 + 额度卡）。

### 🌐 其它

- 补 i18n 词条（待生效 / 到账 / 即将到账 / 账号管理 / Qoder 启动相关）四语同步；`scripts/check-i18n.js` 全量覆盖通过。

---

## [1.6.0] (2026-10-21)

> **同版重发说明（2026-10-21）**：1.6.0 首发构建（tag 未打，无线上产物）后当日连修六笔（详见 docs/incident-20261021-quota-sync.md），全部并入本版随 tag 一次发出；此前分发的本地测试包（81b02e0 / 5b5aab6 / b6f6dad 等 build）与本 tag 构建并存，以本 tag 产物为准。

本版主题:**Trae 9074 换设备号重试（#31）+ WorkBuddy 国际版「活跃领取」机制下线 + 豆包快捷入口（#32）+ Inception 线整体移除（#35）+ MiniMax 免费额度卡回归 10Router 并带只读签到状态（#33 方案 B）+ 多语化更新日志（en/ja/ko）+ 2026-10-21 六连修复**。
Theme: Trae 9074 device-id rotation retry (#31) + WorkBuddy intl "active-claim" retirement + Doubao quick-open entry (#32) + Inception line removal (#35) + MiniMax free-quota card back on 10Router with read-only check-in status (#33 plan B) + multilingual changelog (en/ja/ko) + the 2026-10-21 six-fix batch.

### 🔧 修复（2026-10-21 六连，详见 docs/incident-20261021-quota-sync.md）

- **mirasim 用量只同步官方中继行**（cf60179）:直连上游的调用（本机 10Router 已原生记账）不再导入——修 10R 用量表同批调用双记（同名模型出 codebuddy-cn 与 mirasim-anthropic 两行）；viaRelay 分界实测零交叉，配套 10R 侧存量重复清理（usageHistory 删 4,066 行 + usageDaily 聚合按备份重写，终态 342 纯官方中继真值）。
- **minimax-free 旧聚合卡升级一次性清理**（230e2fd）:按账号单卡换代后旧 source 无人推也无删除，升级用户旧卡挂满 7 天 TTL 与新卡并存——首轮推送自动 DELETE 旧卡。
- **TraeWork→TRAE 迁移适配**（5b5aab6）:客户端探测顺序新 TRAE CN 优先（SOLO CN 已停发，残留目录陈旧凭据不再首选）+ 国际版客户端（trae.ai）导入时面板明确警示「仅支持国内版」，不再静默导入空额度卡。
- **cookie 收割后账号卡余额即刻刷新**（b6f6dad）:onCookieCaptured 漏拉 quota 缓存，小米等网页会话收割成功后卡面旧数字挂到手动刷新。
- **「免费额度推送设置」改名「额度卡片推送设置」**（bea2acb）:推送范围含订阅/储值线不全是免费；四语词条同步。
- **i18n 死词条全量清理**（8c8683a）:86 条无引用旧文案 ×4 语移除（1783→1699）；两轮核验防误删（转义归一 + 标点归一 + 前缀碎片匹配）。
- **面板主题切换崩溃（白屏）**（d020c19）:捐赠二维码日夜双主题改造时 `applyDonateQrTheme` 定义位置落在 `applyTheme` 调用之后，暗色主题下函数不可达直接 ReferenceError——面板整页白屏。调整定义顺序修复。
- **面板 HTML 缓存错位**（df1d1a6）:重装新版后浏览器仍渲染旧缓存的面板 HTML，用户看到的功能与安装版本对不上（按钮行为错乱、新功能不存在）。`/` 与 `/index.html` 响应加 `Cache-Control: no-cache`。
- **豆包客户端指纹伪装**（2e53bb1）:纯网页 cookie 用裸 UA 打活动接口吃「请求非法」——UA 与 URL 平台参数对齐桌面版 webview 指纹后接口放行。
- **minimax 外配额卡 source 挂靠纠正**（80a98ce）:此前误挂订阅线 minimax-code 同名卡（外部配额与连接卡互相踩），改挂 `minimax-free` 独立卡。

### ✨ 新功能

- **豆包快捷入口（issue #32，随本版收敛为最终形态）**:网页 cookie 的额度读数与签到状态实测残缺（累计恒 0、状态不可信），按用户拍板**收敛为纯「打开豆包」快捷按钮卡**（entryOnly）——无捕获、无探测、无账号行，签到动作归还用户在官方页面完成；CD 不代签。接口形状勘探过程（CDP 实测 / 纯 cookie 鉴权 / 仅个人账号门槛）沉淀在 cookieSites 框架能力里（method/body JSON API 探测先例）。
- **多语化更新日志（en / ja / ko）**（975f62f / ce6558c）:CHANGELOG.en.md / ja.md / ko.md 随包分发；桌面壳「更新日志」弹窗按面板语言优先拉对应语言文件（raw.githubusercontent 按 tag 拉取），缺该语言段落时回落 Releases body（简中主文）；语言路由 en→en、ja→ja、ko→ko，zh 系走主文件。
- **捐赠支持弹窗**（b8c8d8f，随本版首发）:四渠道（爱发电 / 支付宝 / 微信 / GitHub Sponsors）与 10Router 一致，二维码 SVG 日夜双版本（dark 白码衬深底、light 黑码衬白底，背景矩形与码体分离着色修掉黑底黑码）。
- **MiniMax 免费额度卡回归 10Router + 只读签到状态推送（issue #33，方案 B）**:撤掉每轮推送对 minimax-code 卡片的清理（此前 10R 下架 minimax-free 后无挂靠点而停用），恢复推送并在每行配额带 `checkinToday` / `streakDays` 只读字段——凭据不出 CD，10R 只展示（徽章渲染由 10Router#77 消费，旧版 10R 忽略未知字段向前兼容）；**签到动作不进 10R**（只读边界）。新增 `fetchMiniMaxCheckinStatus` 只查不打 claim，失败返 null 不炸推送。免费卡改按账号单卡（6ebcc52，minimax-code 同款单值卡：卡面副标题账号名）。
- **WorkBuddy 临时活动批量领取**（ec95ffa，随本版首发）:新增 `POST /api/workbuddy/claim-activities` 批量领取临时活动（额外补偿 / 首月赠礼），面板一键领全部账号。
- **网页会话探测频率治理**（ec95ffa，随本版首发）:面板 2 分钟轮询不再全量轰上游，`/quota` 默认读缓存快照，仅手动「刷新积分」真探；后台推送循环顺手保鲜快照。

### 🔧 移除

- **WorkBuddy 国际版「活跃领取」机制整体下线**（口径此前已定）:逐日主动打上游对话接口博活跃资格的灰色路径删除（服务端已收紧识别，issue #34 实证「请求非法」）——`checkinWorkbuddyIntl`、签到轮 wbActivity 开关与设置项、面板活跃统计 UI、行为测试与 18 条死词条 ×4 语全部清退；**workbuddy-intl 产品线保留**（登录 / 额度 / 赠送包余量 / 到期提醒 / 10R 推送照常），国内版每日签到不受影响。国际版积分获取引导改用官方网页版定时任务（codebuddy.ai/agents，#34 回复口径）。
- **Inception Labs（Mercury）线整体移除**（issue #35，4c5c704 / ec54138）:Cloudflare 对代理出口 `/api/*` 持续 429，签到与额度轮询反复空打刷 401/429 报错——网页会话线与免费额度卡整体删除，**disabled 站点彻底断探测**（live quota / 重探路由直接 410）、面板整卡隐藏（用户预期是看不见而非置灰）、daemon 启动一次性清理孤儿账号（照 minimax-intl 先例）。
- **「登录捕获」按钮改名「网页版」**（81b02e0）:更贴近用户心智——点它 = 打开该站网页登录；网页会话站点 label 只留品牌名（去掉「免费额度/控制台余额」等后缀，翻译负担与视觉噪音）。

### 🐛 修复

- **Trae 签到 9074 换设备号重试（issue #31 报告者实测路径）**:对照实验证实派生设备号被服务端一律拒 9074、同一时刻真机号可领——重试时**轮换派生设备号**（attempt 递增），退避 3s/8s/15s 叠加换号。⚠️ 派生 salt 变化使 attempt=0 默认指纹一次性全量轮换（旧号已被服务端标记，必要代价）：**升级后首轮签到若仍见 9074 属预期**，重试机制会自动换号，多轮后趋稳。
- **更新日志弹窗体验**（f67c468 随本版首发）:点击即开窗带「加载中…」；在线拉取认「本版主题:」格式（1.5.1 条目此前只剩标题）。


---

## [1.5.1] (2026-10-18)

本版主题:**Trae 签到 9074 风控口径纠正（issue #31）——瞬时限流退避重试,不再误标「本机已领」+ 失败提示带服务端 code + 网络错误聚合双路原因**。无破坏性变更,可直接升级。

> **热更新说明**（同日重发）:首发的 1.5.1 更新日志弹窗有一处展示缺陷（在线拉取不认「本版主题:」新格式致条目只剩标题、且无加载态）,随本版一并修复并**替换全部产物**——同版本号重发,已装首发 1.5.1 的用户点「检查更新」可能提示已是最新,介意者从 Release 重装;exe 功能面（签到/额度/网关）与首发版完全一致,仅弹窗展示不同。

### 🐛 修复

- **「更新日志」弹窗无加载态**:点击后要等在线拉 GitHub Releases API(最长 10s 超时)返回才开窗,期间零反馈形同「点了没反应」。改为点击**立刻开窗**显示「加载中…」,数据到达后填充;在线拉取失败回落随包 CHANGELOG.md,窗口不空白。
- **更新日志在线拉取只剩标题**:desktop 的 release body 解析只认 `>` 引用行当主题行(1.5.0 的发版说明恰是该格式),本版起改用「本版主题:**…**」行内格式后,在线拉到的条目只剩版本号没有主题——只有本地回落解析认得新格式。现在线路径两种格式都认(全角/半角冒号兼容)。配套 i18n 四语补「加载中…」hint 词条。
- **Trae 签到 9074 误判「本机已领」且当天不再重试（issue #31）**:实测 9074 的服务端文案是「当前参与用户太多,请稍后再试」= **瞬时限流**,此前却按 Qoder 设备限领语义归 `limited`——面板徽章挂「本机已领」（黄标误导）、且写入当日签到记忆后当天不再重试,限流明明过一会儿就能过。改为 9074 自动退避重试（3s/8s/15s 共 4 次尝试,过程落运行日志）,重试耗尽归 `failed` 且**不写签到 memo**（下一轮自动签到继续试,当天仍有机会领到）。顺带:业务失败提示统一附服务端 code（`（code 9074）`）,此前 9074 之外的风控码全被 message 吞掉;服务端返回「已经签到」类文案归 `already`（面板显示「今日已领」而非红字失败）。
- **`fetchJsonRace` 双路失败只抛最后一条错误**:直连失败回退代理再失败时,面板只见代理那条（如 `connect ECONNREFUSED 127.0.0.1:3213`）,直连那路的真实死因被掩盖,排查方向直接被带偏（issue #31 附带）。现双路都失败时聚合为 `直连: xxx；代理: yyy` 再抛（在最后一条错误对象上改写 message,保留 `err.code` 与 instanceof,调用方判定不受影响）;单路场景与既有测试断言不受影响。
- **logger 运行时加固**（6035938,原挂账 [Unreleased] 随本版发出）:跨轮换的旧归档流挂了 error 兜底、新建的当前流漏挂——Windows 写盘异步 EBUSY/EPERM 时未捕获 error 事件会掀翻 daemon 进程（概率低但真实）。



- **WSL2 镜像网络端口冲突修复**：WSL2 镜像网络模式把一段端口圈进 Hyper-V `excludedportrange`（实测 47860~47870 落进去），Windows 端 bind 直接 EACCES——应用根本拿不到绑定权限，daemon 起不来。改为启动时用 `netsh` 查系统保留段、从 47860 起挑第一个空闲端口（确定性选择，不漂移，10Router 网关节点 / 书签硬编码端口不断）；bind 重试同时认 EACCES + EADDRINUSE（原来只认后者，落保留段直接放弃）、窗口 10→100 逃出大保留块、整段不可用时回退 OS 随机空闲端口（端口记进 daemon.json）。netsh 不可用时退化为 +1 重试，跨平台不受影响。
- **网页会话探测频率治理**：面板 2 分钟自动轮询曾把五家上游（Token Harbor / 小米 MiMo / River / ModelScope / LongCat）全量 live 轰一遍（日志「就地重探通过」刷屏）。改为 `/api/accounts/:id/quota` 默认读缓存快照零网络，仅 `?live=1`（手动「刷新积分」按钮）才真探上游并回填快照；后台推送循环（默认 60 分钟）live 拉到的余额顺手落库 `meta.quotaSnapshot` 保鲜缓存。上游实际探测频率从「面板开着每 2 分钟」降到「后台每 60 分钟 + 手动」，面板显示与呼吸灯不变。
- **WorkBuddy 临时活动批量领取（额外补偿 / 首月赠礼）**：新增 `POST /api/workbuddy/claim-activities` 用已存 Bearer 凭据批量领取（先查状态、只对 active && !claimed 的发领取请求，幂等多号安全），面板 WorkBuddy 页新增「领取活动」按钮一键领全部账号——免逐个网页点击。端点事实源 = usercenter bundle（`/billing/meter/compensation-status` / `claim-compensation` / `check-gift-claimed` / `claim-gift`），实测 Keycloak Bearer 直接可用（无需网页会话 cookie）。附 `GET /api/workbuddy/activities` 预览可领项。
- 【待发】logger 运行时加固（6035938）已随 1.5.1 发出。

---

## [1.5.0] (2026-10-15)

本版主题：**网页会话捕获全线落地——通用浏览器 cookie 捕获框架（配置驱动）+ Token Harbor / 小米 MiMo / River AI / ModelScope 魔搭 / LongCat 五家接入 + 10Router 额度卡同步（同名认领 / 就地重探 / 手改备注名保护）**。无破坏性变更，可直接升级。

> **发版说明**：原「1.4.1」批次（2026-10-11，通用浏览器 cookie 捕获 / Token Harbor 免费额度首个接入）**无 git tag**——此前误发的 npm 1.4.1 已撤回（挂「已撤回」deprecation），该批次日志整体并入本版随 1.5.0 发布，各清单末尾以「原 1.4.1 批次」标注来源。10Router 侧配套需要 **≥ v1.4.1**（外部配额白名单放行 `isCreditBalance` / `summarizesDetail`、储值卡名条）。

### ✨ 新功能

- **外配额卡「刷新配额」回调接口（与 10Router 联动）**：推卡载荷新增顶层字段 `refreshUrl`——10R 外配额卡的刷新按钮 POST 它即可让 CD **现拉该 source 的最新余额并重推**（`POST /api/quota-refresh?source=…&exp=…&sig=…`，单路 `onlySource` 过滤，签名随每轮推送滚动）。安全模型延续「凭据材料禁止入载荷」：URL 里**无裸令牌**，`sig = HMAC-SHA256(quotaRefreshToken, source+exp)`，密钥只存本机 settings.json；8 天过期（覆盖 10R 快照 7 天 TTL）；触发口自带签名鉴权（不走面板密码门）、单 IP 20 次/分限流、CORS 放行浏览器直连。10R 侧为独立分支 PR（techysy/10router#63：白名单放行 `refreshUrl`（仅 http(s) 标量）+ 外卡按钮回源 + 旧推送无字段降级重读，原有连接卡 refreshProvider 链不动）。
- **网页会话「就地重探」**：账号行新增重探按钮（`POST /api/cookie-sites/:id/reprobe`）——用已存会话 cookie 重跑「身份 + 余额 + 流水拆分」回填行，**免登录窗重捕**（身份解析失败 / 额度过期时一键修复）；ModelScope / MiMo / River / Token Harbor 四线全支持（HTML 探针站点顺带刷新身份与读数），重探后自动推一轮额度卡。
- **ModelScope 魔粒拆分显示（今日/长期）**：卡片把余额拆成「今日发放 X（1 天有效）/ 长期 Y」两腿（发放记录 `transactions` 按 `expire_days<=1 且今日获得` 归今日，长期 = 总额 − 今日吸收消耗误差；官方口径 300 = 200 + 50 + 50），面板胶囊同步显示拆分；拿不到流水回退单值。用户面文案统一官方名「魔粒」。
- **ModelScope 魔方余额接入（CD#25）**：魔搭（modelscope.cn）进「网页会话」捕获线——会话 cookie 读 `GET /openapi/v1/magicubes/balance`（字段 `total_balance`/`available_balance`，卡面取 total 对齐官方「My Magicubes」口径），余额数字推 10Router 储值计数卡（同名认领可挂连接卡）。端点事实源 = 前端 86 chunk 考古：**每日魔方额度为登录自动发放，无签到动作端点**（「Login Reward」入账提示弹层），故不做签到自动化，只做余额可见/推送；身份走 `POST /openapi/v1/auth/check` + 邮箱正则兜底；解析失败时错误信息携带响应字段名（防字段演化盲摸）。配套回归 6 项；测试顺带加固：`fetchJsonRace` 在配代理时会与真实网络竞速，直连调用一律显式注入 `fetchImpl` 消除偶发真网 401 抢跑。
- **「网页会话」账号行改名入口**：此前只有删除按钮，别名无处可改（10R「同名认领」的匹配键落不了地）——账号名现在可点改备注名（与主账号卡同款 `uiPrompt` + `PATCH /api/accounts/:id`），网页会话型账号（river / MiMo / Token Harbor）改完**自动立即推一轮额度卡**，label 随别名更新、同名认领不等下一个推送周期。
- **推卡 label 跟随账号别名（配合 10R「同名认领」）**：River 与小米 MiMo 的 external-quota 推卡 label 改为**账号别名优先**（捕获默认名不变：`River AI (邮箱)` / `Xiaomi MiMo (UID: …)`）——在 CD 改账号别名与 10R 连接同名，余额即挂上该连接卡显示，推送卡自动让位。
- **River AI 免费额度接入（网页会话 localStorage 变体）**：console.river.ai（$25 免费额度）进「网页会话」捕获线。与 Token Harbor / 小米 MiMo 的 cookie 线不同：console API 只认 WorkOS SPA 的 localStorage JWT（`Authorization: Bearer`），`rv_` API key 只能打 api.river.ai 的 OpenAI 兼容面**看不到余额**——desktop 收割升级出 **localStorage 凭据变体**（`site.storageKeys` 同源读 `workos:access-token` / `refresh-token` / `expires-at` / `user`），daemon 用余额 API 调用本身做探测（`GET /api/billing/account` → `balance_usd`）并按邮箱归户。WorkOS 单次轮换刷新链内置**无回调自动原子落盘**（与 MiniMax 同款防护，旧 refresh 刷新即作废、新链当场写盘）；额度卡推 10Router 为储值余额卡（`Balance (USD)`，`isCreditBalance` + `summarizesDetail`，10R 侧外部配额白名单同步放行 `isCreditBalance`）；会话失效降级 message 状态卡。回归测试 7 项（解析 / 余额 / 刷新落盘 / 401 重试 / 载荷标量 / 推送链）。
- **面板一级标签「免费额度」（额度池独立成页）**：Token Harbor 等「凭据只在网页会话」的供应商从 10Router 页签的「Cookie 会话」弹窗升级为独立标签页（`#view-free`，注册进组件显隐/排序体系）——顶部汇总会话总数与供应商数，逐供应商卡片列出已捕获身份、捕获时间，支持逐行删除；「同步到 10Router」「刷新状态」直达操作；10Router 页签的原入口改为直达该标签。捕获成功事件同步刷新新页。
- **接线 10Router 通用额度推送接口（issue #24）与小米 MiMo 控制台充值余额抓取（issue #26）**：
  - 小米 MiMo（issue #26）：在「免费额度」专区接入小米开放平台（`platform.xiaomimimo.com`）控制台会话捕获，登录后自动请求 `userProfile` 提取账号 UID 与昵称归户，并请求 `balance` 提取实时充值可用余额；通过外部配额规范（source: `xiaomi-mimo-{userId}`）推送至 10Router 配额追踪器显示单值余额卡（`provider: "xiaomi-mimo"`，与 10R 品牌图标及筛选精准对齐）；
  - Token Harbor（issue #24）：捕获时从隐藏窗探针 HTML 抽取读数存 `meta.quotaSnapshot`，出行并带重置倒计时（超期自动降级 message 状态卡）；
  - MiniMax Code（issue #24）：免费线算力币读数，弥补 10Router `minimax-free` 路由卡自身无法查配额的盲区；
  - 零凭据安全纪律：出口强校验（`assertScalarOnly`），只发标量数字，凭据永不出载荷；随后台调度自动推送 + 免费额度页一键推送。单元测试 15 项全绿。
- **10Router 额度主动刷新 + 推送设置归入「免费额度」页**：
  - 主动拉取：在 10Router 页点击「刷新额度」时，由过去的纯读取变为**先主动向 10Router 推送一次 CD 最新解析好的额度卡，再拉取全量额度**（即点即显最新数字，不再单向干等后台被动轮询）；
  - 设置归位：推送频率与开关归入「免费额度」主页面工具栏的「推送设置」专用弹窗（`#m-free-settings`，支持 15 / 30 / 60 / 120 / 240 分钟，并可一键立即推送），符合用户在管理免费资产时的直觉心智；10Router 页的弹窗恢复纯粹的用量同步定位。
- **网页会话链路自愈闭环（探活心跳 + 死会话低频重试 + 陈粮标注）**：后台每轮额度推送本就 live 拉全部账号——探活结果却丢在推送循环里，面板呼吸灯要等用户手点才更新、死会话永久躺平不重试。三条闭环：① **推送循环回写探活痕迹**——live 结果（成功/401/网络失败）顺手落 `meta.lastProbe`（fire-and-forget 串行队列，不阻塞推送；10R 回调路径 `noProbeMark` 防自环），呼吸灯从此有后台心跳；② **死会话低频重试**——`lastProbe.status==='dead'` 的账号 6 小时内跳过 live 拉取（照常推状态卡，少打上游），过 6 小时再试一次——网站恢复/误判自愈时自动复活；单卡回调（用户显式刷新）不跳过必须真试；③ **快照陈粮标注**——快照回退（非 live）且距今 >24h 时，卡面 plan 副标题带「（数据 M-DD HH:mm）」，四家储值站（MiMo/River/ModelScope/LongCat）同款，避免把三个月前的余额当好粮挂卡面。回归 3 项（回写+noProbeMark 不覆盖 / dead 跳过+单卡不跳过 / ageTag 三态）。
- **LongCat（美团）Token 资源包接入（issue #29）**：第 5 个网页会话站点（纯只读——资源包为购买/赠送发放，无签到动作端点）。凭据 = longcat.chat 会话 cookie（美团账号体系 SSO），cookie 直连打平台 API（fetch wrapper 只加 Content-Type + x-requested-with，无 Bearer/CSRF——chunk 考古 + 登录态实测；未登录 401「用户未登录」归会话失效）。数据端点 `POST /api/pay/quota/metering/token-packs/summary`（currentLot + otherLots 全部 ACTIVE 包；`/commercial/entitlements/token-packs/list` 实测空分页壳不采用）；身份打 `GET /api/v1/user-current`（`{code:0,data:{userId,uid,name}}` 双标识——userId 为 LongCat 侧、uid 为美团侧，都留档；fail-soft，解析不出走无身份单例不阻断捕获）。卡面 = Balance 汇总行（全部 ACTIVE 包 remaining 之和，储值口径 isCreditBalance + summarizesDetail）+ **逐包 detailOnly 明细腿**（每包一行带面值/赠送徽注/到期日/已消耗百分比，按 consumeOrder 排序——官方消耗顺序：购买包未动时优先烧赠送包），行带 `giftPack` 标志（10R 白名单已放行，quota key 正则同步放宽到 CJK——官方包名「赠送资源包」就是 key）；全部包耗尽 → message 状态卡；快照兜底带陈粮标注。推 10Router 只带 token 数字，会话 cookie 只存本机。回归 8 项（summary 解析 / 探测三结局 / 身份双标识 / 卡面形状 / giftPack / authInvalid 降级 / 陈粮标注 / onlySource 推送链）。
- **Trae 多账号签到（issue #28）——每号独立设备码**：本机导入的 N 个 Trae 账号共用同一台物理客户端的 `meta.deviceId`，签到请求 `x-device-id` 全同 → 服务端按设备限每日一领，第二个账号起吃 9074（社区 TraeTools 的「设备码切换」本质就是给每号换设备码）。改为 `x-device-id` 按 uid 确定性派生（每号独立、稳定恒定、纯数字合规），不再采用客户端自报值——纯请求头改动，不碰 Trae 客户端与本机登录态快照。回归断言：多账号同 stored 设备号时派生结果互异且稳定。
- **网页会话账号行探活灯（三色呼吸灯）+ 重探失败落运行日志**：账号行呼吸灯原是**恒绿**（写死 `dot on`）——会话已死的行看不出任何异常。重探结果现落 `meta.lastProbe`（GET /api/cookie-sites 回显），面板按它渲染三态：**绿=上次重探通过 / 黄=探测失败（网络或结构变化，旧数字仍挂着）/ 红=会话失效（401/403，需重新登录捕获）**，悬停 tooltip 带失败原因与时间。重探的每行失败同时落 `COOKIE-SITE` 运行日志（原先失败只 toast 一闪，日志时间线无迹可查）；探活痕迹写入 await 串行队列排空，避免跟调用方的直写文件竞态。

**原「1.4.1」批次（2026-10-11 · 无 git tag，日志并入本版）：**

- **通用浏览器 cookie 捕获（配置驱动，issue #23）——首个接入方：Token Harbor 免费额度**：`src/cookieSites.js` 站点配置表（登录页 URL / 收割域 / 探测规则），桌面壳无痕登录窗关闭时按站点通用收割全量 cookie（plain string 形状），daemon `POST /api/cookie-sites/:id/capture` 带 agent 探测（401/403 → 拒绝、缺配额标记 → 重试、网络异常 → 502，探测走 `fetchJsonRace` 跟随全局代理——Token Harbor 对大陆/港澳有封锁）。入库按 provider 单例合并（重复捕获原位更新），同步进 `TENROUTER_PROVIDER_MAP` 并经 `buildConnPayload` 按既有 `providerSpecificData.creditDaddyWebSession.cookie` 形状推给 10Router（与 qoder 老形状并存，零兼容回归）。面板 10Router 页签加「登录捕获」行（已捕获时间 / 未捕获提示；无桌面桥时按钮禁用并注明需桌面版无痕窗）；捕获成功经 preload 事件回落，自动刷新行与额度。回归测试 6 项（拼串去重 / 探测四结局 / 载荷形状 / 页签隔离 / daemon 全链路 / 单例合并）。上线形态经复查调整为：10Router 页签 actions 收拢为「Cookie 会话」入口按钮 → 弹窗逐供应商列出（与后续供应商扩展对位）。

### 🐛 修复

- **Qoder 网页会话无法在 CD 侧更新（10R 卡「网页会话已失效」的账号走「浏览器登录」刷新 = 死路）**：`attachPendingWebSession` 旧守卫「账号已有 `qoderWebSession` 就 return false」——重新登录收割的新 cookie 被 pending 暂存后**永远挂不上**（暂存项成死信），会话过期的账号无论重登多少次都带着旧 cookie。E2E 复现钉死：已有旧会话 + 重新授权（token 轮换）→ cookie 仍是 `OLDCOOKIE`。修复：新收割的会话**无条件替换**旧会话（刷新语义，与 cookie-site 捕获的原位更新对齐），暂存项消费后清空。回归 1 项（替换 + capturedAt 刷新 + 暂存不残留）。
- **产品页「刷新积分」对网页会话账号无效（502 且呼吸灯不动，重探后才变绿）**：cookie-site 五家（Token Harbor / MiMo / River / ModelScope / LongCat）不在 `PRODUCTS` 能力表里——`/api/accounts/:id/quota` 端点 `productImpl(...)` 拿 `undefined` 直接崩 502，既不拉新余额也不写探活痕迹（lastProbe），呼吸灯只有点「重探」才会变。修复：重探的「live 拉 + 回填 + lastProbe」逻辑抽成共享函数 `reprobeCookieAccount`，`/quota` 端点对 `meta.cookieSiteId` 账号改走它（响应归一成统一 quota 结构：API 站 total=余额、HTML 探针站 remaining=100−used），产品页「刷新积分」按钮从此对五家全部可用且呼吸灯同步刷新。回归 1 项（HTTP 栈全链：quota 200 + lastProbe.ok + 快照回填）。
- **重探/推送失败时 10R 卡面是「瞎」的（死会话挂旧数字）+ 重探触发全量推送**：① 三个储值卡 builder（MiMo / River / ModelScope）在 live 拉取失败时一律回退旧快照数字——会话已死的账号照样把旧余额推上 10R，且每轮推送都刷新 `pushedAt` 连 7 天快照 TTL 都不会过期，10R 侧永远看不出失效。现区分两类失败：**auth 失效（401/403）不再回退旧快照**，推 message 状态卡「会话失效，请重新登录捕获」（River 的刷新兑换链各通道失败结论同样透传）；**网络抖动 / 5xx 仍保留旧数字**（瞬时故障不该清空卡面）。② 就地重探结尾的额度卡同步原是**全量**（tokenharbor + 全部 MiMo/River/ModelScope 每账号 live 拉一遍），现 `pushQuotaCards` 支持 `onlySources` 数组，重探只推涉及的 source（失败行也纳入——失败恰说明会话可能已死，要把状态卡推上去）；单卡回调的 `onlySource` 过滤同样先于 live 拉取生效，别路 source 不打上游（river 侧不再白烧 WorkOS 单次轮换）。回归 3 项：auth 失效降级 message 且不带旧数字、网络失败保留快照、`onlySource` 数组多路过滤。
- **「刷新配额」回调浏览器直连被跨站闸误杀（全量审查逮到的回归）**：`/api/quota-refresh` 本是 HMAC 自鉴权、设计上供 10R 卡片按钮**浏览器直连**（Origin 必然是 10R 站点），却被入口的 `rejectForeignRequest` 跨站检查提前 403——POST 进不到签名校验，OPTIONS 预检同死，按钮点了只回落「重读快照」。修复：该路径豁免 Origin 同源检查（防伪交给签名 + 单 IP 限流），Host 闸照常（防 DNS 重绑定）；其余 API 路径跨站照拒。另修 `runQuotaPush` 单卡回调（`onlySource`）原会在过滤前 live 拉取**别路**供应商余额（river 侧还可能白烧一次 WorkOS 单次轮换）——source 判定提前到拉取之前。回归：外站 Origin 的 POST/OPTIONS 走通 daemon HTTP 栈、其他 API 跨站仍 403、单卡回调不打别路上游。
- **手改备注名被自动名冲掉（刷新/重探/重捕后回退）**：改名保护原只靠 `meta.renamed` 标记——但**历史改名（旧包改的名）没有标记**，捕获/重探的自动命名照旧覆盖。加第二道闸：`isAutoGeneratedName` 自动名家族判定（站点默认名[+身份后缀] / `Xiaomi MiMo (UID: …)` / `River AI (…)` / `ModelScope (…)`），名字不在家族里 = 用户手改备注名，任何路径都不动；清空名则回填自动名（恢复自动命名的出口）。五处写名点（捕获归户 + 四条重探线）统一走双闸守卫，回归 3 场景（新改名 / 历史无标记改名 / 空名回填）。
- **ModelScope 身份未解析（卡名停在「会话」）+ 拆分全算今日（今日 300 · 长期 0）**：三根因——① 身份端点打错前缀：`/openapi/v1/users/login/info` 与 `auth/check` 实测 404，真身在 **`/api/v1/users/login/info`（Name）+ `/api/v1/users/info`（email / email_extra）**（前端 axios `baseURL:${host}/api`），两条互补合并；② 身份响应信封是**大写** `{Code,Message,Success,Data}`（前端 `accountInfo:(await Yi())?.Data`），解析只认小写 `data` 白搭；③ 流水有效期字段是 **`expire_days`**（前端行渲染 `e.expire_days>1 ? 有效期{days}天 : …`），代码认的 `days` 恒 undefined 折算成 0 天把全部 EARN 吞进今日——现按 `expire_days<=1 且今日获得` 归今日，缺失/0/90 天归长期。另修：行名更新原只认 `msSession.id`（邮箱身份解析出也不改名），且捕获/重探会覆盖用户手改的备注名（10R 同名认领键）——现身份任一字段（id/email/name）即更新行名，且 `meta.renamed`（PATCH 改名入口留痕）保护手改名永不被自动名覆盖。
- **全局代理的启动日志仍标「ZCode 出口」（历史遗留命名）**：代理/出口早已是全局（Qoder / ZCode / cookie 探测等全部出口都走它，面板设置也已正名「网络出口（全局）」），但 `/api/zcode-gateway` 保存时的 DAEMON 日志模板还挂着 ZCode 名头。日志改为「网络出口（全局）:{route},ZCode 自动领取:{claim},代理 {proxy}」（自动领取确属 ZCode 功能，保留归属），两处过时注释与四语词条同步正名。
- **River 捕获失败（WorkOS 会话通道判错）**：实测 console SPA 的 WorkOS token 只存**内存 Map**（localStorage 空、cookie 里没有 token 本体）——初版按 localStorage 键收割必空，daemon 拿不到凭据静默 400；二轮（cookie 授予兑换）又因按 URL 过滤收割漏掉 Path 域会话 cookie，被 WorkOS 拒 `Missing refresh token.`。修复：① **CDP 截获 `/user_management/authenticate` 响应体**（access + refresh + user 的唯一可靠出口）→ 以 storage 同形键进收割管道；② cookie 收割改 **`cookies.get({})` 全量**（Path 域 cookie 不再被过滤），盘点日志带 cookie 名单（只记名不记值）；③ 余额探测三通道递进——cookie 直连（不混发失效 Bearer）→ Bearer → refresh 兑换，各通道失败原因进日志，兑换新链单次轮换即时落盘；④ 静默分支全量补日志。
- **「网页会话」卡片账号行沉底**：站点卡 `justify-content:space-between` 在网格行被最高卡撑高后把单行账号推到卡底（MiMo 单会话卡尤甚）——改 `flex-start` 顶部对齐。
- **小米 MiMo 外部卡逐包明细首行是汇总句（同一数值印两遍）**：汇总行「现金余额：¥ 0.00 · 赠送余额：¥ 32.88 (CNY)」漏进逐包明细当首行，与「赠送余额」行各印一遍 32.88/32.88。修复：① Balance 汇总行标 `summarizesDetail`（10R `isSummaryRow` 将其从逐包明细丢掉，只出大数字 + 副标题）；② 现金 / 赠送两腿对位出行（0 腿也出，逐包明细两行 = 副标题两腿），`detailOnly` 不进汇总池不扰动单值沉淀。需 10Router v1.4.1 侧配套（外部配额白名单放行 `summarizesDetail`、储值卡名条保留），旧版 10R 上汇总行仍会漏进明细。
- **「网页会话」页卡片恒「加载中」**：`renderFreePool` 里 Token Harbor 重置倒计时调用了从未定义的 `shortDuration`，命中即 `ReferenceError` 打断整段卡片渲染——顶部汇总数字先写已就位（会话总数 / 供应商数可见），卡片体永远停在占位符。改用面板既有 `relReset`（「3 天 4 小时 后重置」同款文案）。
- **MiniMax / WorkBuddy / mirasim 单次轮换 refreshToken 内存丢失导致「1 天后必作废」根因修复**：MiniMax accessToken 寿命仅 1 小时，每次刷新服务端执行单次轮换（Single-Use Rotation），旧 refreshToken 立即在服务端失效。若后台轻量调用（如额度卡推送、离线探测等）未显式传 `onRefresh` 回调，新 refreshToken 仅更新在内存中，未持久化写入磁盘；下一次调用重新从磁盘读出已作废的旧凭据，服务端当场报 `invalid_grant: this refresh token can no longer be used` 并被熔断守卫拉黑（用户误以为“refreshToken 寿命只有 1 天”）。修复：① `refreshAccountToken` / `workbuddy` / `mirasim` 客户端内部增加**无条件自动原子持久化兜底**（只要账号有 ID，换到新凭据立即写入 `accounts.json`，绝不依赖上层是否传回调）；② `minimaxGateway` 401 重试统一收拢到 `refreshAccountToken`（享受并发互斥与自动落盘，根除并发请求打烂刷新链）；③ `tenrouter.pushQuotaCards` 显式包裹 `refreshContext`。回归测试覆盖无回调自动持久化。
- **MiniMax 网关 402 余额不足被误归「上游错误」、无冷却导致刷屏重试**：免费额度耗尽时上游回 `402 insufficient_balance (1008)`，此前落到兜底分支——日志只显示「上游错误×2」，且账号不进冷却，每个请求都把已空号全部重打一遍（10-12 用户报告刷屏）。现在 402（或响应含 `insufficient_balance`/余额不足）明确归类**额度耗尽**：账号冷却 30 分钟（对齐 ZCode 网关口径，远长于 429 的 5 分钟——额度耗尽不会分钟级恢复），摘要显示「额度耗尽×N」，冷却期内直接 503 提示「N 个临时冷却中」不再打下游。回归测试 2 项（双空号冷却 + 混合号只冷却空号）。

**原「1.4.1」批次（2026-10-11 · 无 git tag，日志并入本版）：**

- **Token Harbor 捕获被「假空壳」误拒（首版探测头缺失）**：探测 dashboard 裸发 `undici` 默认 UA，边缘节点直接喂 HTML 空壳——`Free allowance` 标记不在壳内，登录明明成功也报「登录未完成」。探测头按 10Router `services/usage/tokenharbor.js` 同款浏览器形补齐（Chrome UA / Accept-Language / Referer / Upgrade-Insecure-Requests）；会话过期被挡回登录页与「页面结构变化」分开归类（前者 = 会话失效，与 10R 的 AUTH_EXPIRED 对齐）。
- **捕获失败时面板弹窗无回显**：此前仅托盘气泡提示。现在桌面壳把服务端拒绝原因（401/422/502 分级的具体文案）转发为面板事件，弹窗 toast 落详情；弹窗保持打开可立刻重试。
- **Token Harbor 同步落点挂错卡（监控卡 ≠ 钱包卡）**：初版把会话同步到 `tokenharbor`(sk- 钱包卡走 /v1 transport，cookie 当运输 key 必败）；issue #23 点名的是 `tokenharbor-free`（注册表 freeTier，只做额度监控不走路由）。同步映射收口 `tokenharbor → 'tokenharbor-free'`。已知限制：apikey 通道同名连接 409 只「已存在」不覆盖，重新捕获的 cookie 轮换需 10Router 侧允许「冲突原位更新」或在 CD 走连接编辑接口（10R 注释的既有约定，另行处理）。
- **Token Harbor 探测假阴根因修正——探测改走「同会话隐藏 Chromium 窗口」**：Node fetch 即使补齐浏览器头也只拿到风控挑战/客户端渲染空壳，`Free allowance` 根本不在文本里，登录明明成功也判会话无效。桌面壳在无痕收割后**用同一隐私会话再开隐藏窗** 加载 dashboard（轮询配额标记最短 500ms/最长 20s），把浏览器视角 HTML 随 `probeHtml` 上探——探测与真实浏览器完全同视角；CLI/非桌面环境回退原 Node 探测。探针未中时把页面前 120 字写进 `COOKIE-SITE` 日志便于区分挑战页/登录壳/结构变化（调试态）。
- **弹窗「已捕获」状态永不更新（状态数据源用错）**：行状判定依赖脱敏视图 `state.accounts.meta`——`publicAccount` 根本不返回 meta，行恒为「未捕获」。改为直接消费 daemon `/api/cookie-sites` 返回的 `capturedAt`，与捕获落盘是同一份真相。
- **Cookie 会话捕获按「身份归户」多账号轮换**：初版把免费站会话按单例合并（异身份覆盖旧行但悲剧免费账号轮换的初衷）——身份从浏览器探针 HTML 里抽取（零新请求），归户键 `(siteId, identityHash)`：同身份=凭证轮换原位更新，异身份=新行（每行独立 connName 带身份，10R 收成多卡同一供应商下多连接），无身份→单例。弹窗按账号列行（每行身份+捕获时间）。
- **Cookie 会话捕获按钮点不动（初版接线缺陷）：**入口按钮的委托分支从未真正写进 tr-panel 的点击链（编辑过程里的静默落空），整行区块拔掉重做——改为 actions 里的「Cookie 会话」按钮开弹窗（`m-cookie`），捕获按钮走弹窗内独立委托（`data-capture-site`），入口走 `data-tr="cookie-sites"` 既有链路。CDP 实拍：入口点击开弹窗、浏览器态捕获禁用注明需桌面、桥在场点捕获直达 `openAuthWindow(loginUrl)`。

## [1.4.0] (2026-10-10)

本版主题：**面板与运行日志多语言（5 语）+ 面板设置全面重构 + MiniMax / WorkBuddy 凭据健壮化 + 发版前安全加固**。新增 ⚠️ 升级注意（含两项行为变更），其余为向后兼容增量。

> **发布备注**：本 tag 经历了三次前移，以**确保 v1.4.0 的线上产物始终是修复后的代码**——①并入「密码关闭漏清哈希修复 + #21 构建身份」（f4c024c → 03ce630)；②并入「面板密码门 z 序死锁修复」（→ d5597c4)；③并入「密码区按钮死键修复（监听漏搬）」（→ 本段所属提交）。期间曾**错误地发布过 v1.4.1 并已撤回**（release/tag 已删）。**npm 侧**:`1.4.0` 为首版内容（不可同版本重发，已挂 deprecation),`1.4.1` 挂「已撤回」deprecation，为避免带病包被默认安装,**npm `latest` 已回退到 `1.3.2`**——npm 用户要 1.4.0 修复内容请走 GitHub Releases,修复随下一个版本号上 npm。

### ⚠️ 升级注意（先看这里）

- **LAN 白名单通配规则收严（行为变更）**：网关局域网白名单的 `*` 通配此前是裸前缀匹配，`192.168.31.1*` 会把 `.100-.199` 整段一起放行。本版起**通配段必须以 `.` 结尾**（`192.168.31.*`）或写精确 IP——已有前缀写法的白名单升级后不再匹配，请改成点段尾写法。
- **面板 fail-closed（行为变更）**：监听 `0.0.0.0`（网关开局域网、fnOS / NAS 部署）但**未设面板访问密码**时，面板 `/api/*` 与首页一律 403（此前仅 Host 校验 + 一行警告）。**升级后从局域网访问需要先在「面板设置 → 通用 → 面板访问密码」设密码**；本机桌面端与托盘操作不受影响。
- **面板访问密码 scrypt 化（不可回滚迁移）**：密码改为 `panelKeyHash = scrypt:<salt>:<hash>` 落盘，首次启动自动把旧的明文 `panelKey` 迁移为哈希并清除明文。凡在 `settings.json` 里直接读过 `panelKey` 的第三方流程需改用面板接口；面板本身的照常。
- **MiniMax 网关「一主一备」行为变更**：两个账号从逐请求交替改为**粘性主力选型**（详见修复）——看到主力固定且一段时间不切换，属预期行为而非异常。
- **发行产物改名**：统一加平台段（`CreditDaddy-Win-Setup-1.4.0.exe`、`CreditDaddy-Mac-Setup-<ver>-<arch>.dmg`、`CreditDaddy-FnOS(-Window)-<ver>-<arch>.fpk`），下载路径变化；应用内更新代码兼容新旧名，不受影响。

### ✨ 新功能

- **面板与运行日志五语国际化（简 / 繁 / EN / 日 / 韩）**
  - 词条以中文原文为 key 兜底（缺词条回原文，永不空白），五套词条随包分发；「外观」下方新增语言分组，聚合菜单与面板设置两处入口共用同一切换逻辑。
  - 日志改为 `logger.info(tag, key, args)` 存 key + 参数，`getLogs()` 按当前语言实时重渲染——切换语言后历史日志一并换语，不用重跑任务。
  - `scripts/gen-i18n-zhtw.js` 用 opencc-js 自动生成繁体词条，不靠人工维护两套。
- **i18n 词典漏网清零（+289 词条 ×4 语）**：机读全量扫描（`scripts/check-i18n.js`，注释/正则/转义感知的字面量提取）覆盖 src 运行时与面板的全部中文用户面字符串——日志模板、API 错误消息、额度/套餐/窗口/单位标签、密码门与切号确认、空态与 loading 文案、网关地址块、迁移/同步/设备身份全部入典四语；面板 toast 统一过 `T()`，任何词典内服务端错误消息自动随语言切换；额度行渲染点接 `T()`（plan / bottleneckLabel / q.name / unit / pack 名）。zh-TW 继续 opencc-js 转写。`scripts/release-check.sh` 挂为第 15 项硬门禁（有漏词条即失败）。
- **构建身份注入与「同版本新构建」更新识别（#21）**：打包产物（桌面 exe/dmg、npm 包、fnOS fpk）随包 `build.json`（version / commit / builtAt / channel）；`/api/status` 暴露 `build`，面板品牌区与托盘 tooltip 显示短哈希；release 附 `build-info.json` 资产，应用内更新在 **semver 相等时做平局裁决**——线上同版本但 commit 不同且构建更晚（同 tag 重推修复包）时提醒「检测到同版本新构建」，本地 dev / dirty / 无元数据一律回退纯 semver 旧行为。CI 三 workflow 已接线生成，npm 经 `prepack` 写入。
- **桌面壳（托盘 / 本机弹窗 / 通知）随面板语言切换（+79 词条 ×4 语）**：桌面 main 进程与内置 daemon 共用同一个 `src/i18n.js` 模块实例——托盘菜单、气泡与系统通知、「保存/更新密码」询问窗、面板密码验证窗、「已保存的密码」管理窗、右键菜单（复制/粘贴/全选/填充密码）、验证码与登录子窗标题、客户端探测错误等全部接入词典；面板切语言经 `settings.json` watcher 400ms 内即时重建托盘。「妙手」英译同时在 en/ja/ko 统一为官方名 **CatPaw**（去 Miaoshou/妙手 混用），桌面壳字符串同步纳入 `check-i18n.js` 默认门禁（豁免只剩 CLI 与解析锚点等非 UI 串）。
- **日志结构化归档与历史查询**：每条日志除 `.log` 外双写 `daemon-YYYY-MM-DD.jsonl`（`{at, level, tag, msg, key, args}`；gzip、7 天保留期同处）。面板「运行日志」新增「加载历史」按钮：`GET /api/logs?history=1` 突破环形缓冲 300 条上限、按当前语言实时重渲染当日历史。
- **直接导入 workbuddy-switch 备份（`wb-switch-accounts-*.json`）**：按 JWT issuer 自动识别国内/国际版（无需 provider 字段），从 `auth_raw` / `profile_raw` 还原完整会话结构（`meta.session`），导入后即可在面板一键切号到对应客户端。
- **面板设置全面重构（贴近按钮的下拉弹出层）**
  - 从全屏遮罩居中弹窗改为贴近齿轮下拉展开（`.setpop`，与聚合菜单同一视觉语言）；撤掉与菜单重复的项，「通用 / 组件与排序」两页签，默认回到通用。
  - **通用页新增**：全局自动签到开关与频率（1/2/4/8 小时，PUT 后守护立即重调度）；WorkBuddy 国际版活跃请求开关（关闭时定时轮与手动领取跳过全部 `workbuddy-intl` 账号，服务端过滤）；日志显示方式（默认展开/收起，本机记忆）；面板访问密码（设置 / 修改 / 关闭）。
  - **组件与排序**：组件显隐改点按整体切换（高亮 = 显示、置灰 = 隐藏）+ 拖拽重排（不再 ↑↓ 按钮）；排序提示语同步去掉箭头。
- **首次加载态**：面板首屏等待守护进程数据时显示居中的加载卡片（静态 HTML 立即可见），数据到达或 9 秒兜底后淡出；守护不可达时收起来并报错而非永久卡住。
- **语言切换加载态**：点语言分段立刻亮出「正在切换语言…」遮罩卡片，落盘与整页刷新期间常亮；失败收起、原语言保留。
- **头部主题按钮**：亮 ↔ 暗一键反转（每次点击必有视觉反馈），「跟随系统」不进按钮循环（菜单里走三态分段控件），按钮图标/提示按实际生效的亮暗显示。

### 🛡️ 安全与健壮化

- **刷新并发互斥与失效链熔断推广（`src/refreshGuard.js`）**：`minimaxClient` 原生的 in-flight dedupe + refreshToken 指纹熔断抽为公共守卫，workbuddy / mirasim 接入同一模式——面板额度查询与签到轮同链抢刷触发 `12153` / `invalid_grant` 的误杀从根消失。
- **跨进程单实例守护（ALREADY_RUNNING）**：启动前经 `daemon.json` pid + `/api/status` 探活（加一拍重试，防启动途中的瞬时假阴），有活实例拒绝起第二份。runtime 写入推广到前台 / 后台 / 桌面三种启动方式——两个实例共用 dataDir 时 accounts / state / settings 的跨进程覆盖被拆除。
- **面板访问密码三重加固**：scrypt 哈希落盘（见升级注意）；**连错 10 次锁 5 分钟**（按源 IP 退避）；桌面壳寄主改走 `getSessionKey()`（进程随机钥，重启失效）与 `verifyPanelPassword()`（走 scrypt 比较）——hash 模式下桌面壳内凭证不再依赖明文存在。
- **LAN 白名单通配规则收严**：三个网关所有 `e.endsWith('*')` 的通配必须承载点段尾（`192.168.31.*`）；不再支持裸前缀写法（见升级注意的行为变更行）。
- **Trae 网关事件流与额度权重**：事件流接入 `fetchJsonRace`（连接段 15 秒限时 + 出站代理统一），不再裸 `fetch` 无超时；quota 权重缓存改为 10 分钟 TTL + 失败保留旧快照。
- **fetchJsonRace 默认 `redirect: 'manual'`**：301/302 不再把 POST 转 GET 丢 body、307 不再原样重放凭据头的新地址（涉及三个网关的大 body 请求）。
- **Trae 网关 stop_reason**：流式与非流式 EOF / 断流 / reader 抛错统一报 `interrupted`，不再伪装 `end_turn`——客户端不再把截断的字当完整答案。
- **tenrouter.json 配置落盘走 store.atomicWrite**（Windows 杀软瞬时占文件直接 EPERM 的坑改掉）；`saveConfig` 改为 async，`withConfig` 串行加 await。
- **settings / state 损坏 JSON 读侧回退同目录 `.bak`**（断电半写不再让守护起不来），仍失败才以原错误上抛（不静默重置）。
- **ZCode 1005（名额已满）消费 `err.nextAt`**：以服务端 `plan.ends_at` 把该账号挂进跳过窗口（进程内缓存 + `account.meta.zcodeClaimNextAt` 双轨），自动轮询在该时间点前不再空打。
- **代理漏网收口（审计 M2）**：Qoder openapi（userinfo / quota / 活动列表 / 领取 / PAT→jobToken）与 WorkBuddy（billing / 国际版活跃探测 / token 刷新）统一走 `fetchJsonRace`——配置出口代理后这些请求也终于走代理（直连优先，报错才走代理兜底），**不带 `preferProxy: true` 的调用域**，行为跟设置了代理的机器不会变。`authDevice / qoderUmid / zcodeAuth / workbuddyAuth` 的认证流程继续保留直连（避免代理改 auth 路径的可变面）。

### 🐛 修复

- **MiniMax 本机导入与浏览器登录共用凭据链、互相作废（`invalid_grant`）**：`meta.authRecordKey` 既是「绑定本机客户端凭证链」的开关，又在账号合并浅合并时被嫁接给别的账号。现在本机导入不再写 `authRecordKey`，对齐前按 uid 归属自检（uid 不符直接跳过），刷新合并按 source 回收（非 `local-app` 一律清掉）。
- **MiniMax「客户端当前」登出后不消失**：`records` 为空时一律返回 null（不再回落 uid 缓存），缓存只在 record 仍存在且缺 `subject`/`accountId` 时启用。
- **MiniMax 网关「一主一备」逐请求交替刷屏**：SWRR 在两个账号积分接近时逐请求换人，主/备交替刷满运行日志。改为**粘性主力选型**：按剩余积分选主力并保持，仅当另一账号领先超过 10%（且绝对差超过 50 分）或主力拉黑/冷却才切换；幅度抖动不翻主力。
- **MiniMax 凭据链失效后的刷新风暴**：某条 refreshToken 被服务端作废后面板每 2 分钟一轮额度查询持续自动刷新——曾一晚打 400+ 次 `invalid_grant`。改链级熔断（失效链指纹在凭据更新前不再重试）。
- **WorkBuddy 本机导入不做服务端校验（过期凭据直进库，越用越坏）**：入库前用 refreshToken 打一次官方刷新接口——401 / `12153` / `invalid_grant` 直接 409 拒绝入库并提示重新登录，其他失败返回 502，过期凭据不再污染账号库（思路对齐 workbuddy-switch 的 `ensure_fresh_token` 与 `refresh_account_token`）。
- **面板样式三重修**:
  - 额度进度条 / 主题分段控件冲突（`.seg` 类名被两个组件同时使用）：主题控件塌成绿条、水位条只画一半——分段控件独立用 `.mode-seg`、`.seg` 归还水位条。
  - 设置弹出层与遮罩弹窗打开顺序错位（`m-changelog` 等浮在设置弹出层上）：`openModal` 打开任何遮罩弹窗前自动收起设置弹出层。点组件 chip 置灰会把设置弹出层一起关掉（重建的 `comp-menu` 把被点节点摘出 DOM，document 的点外关闭判定落空）→ 加了 `e.target.isConnected` 守卫：目标已被重渲染摘走的点击不算点外面。
  - 面板设置字体层级反了（提示与标签同字号 12px）→ 统一为三层：弹窗标题 14px/700 → 字段标签 12.5px/650 → 说明文字 11px/1.65 灰，`.comp-menu-title` 对齐字段标签；相邻段落于 `.sort-hint` 与 `.hint` 同字号灰。
- **语言切换点了不切换（`PUT /api/settings {locale}` 的 400 陷阱）**：面板语言没落盘前 `{locale}` 误入访问密码分支返 400，面板 `api()` 抛错导致加载态收起却不刷新——看上去就是「语言切换没反应」。分流按字段走密码分支，纯语言更新直接 200。
- **主题按钮图标不联动**：按钮点击走 `applyThemeMode → renderThemeMode`，但 `renderThemeButton()` 只在菜单分段点击路径手动补调——头部路径漏掉。现在 `renderThemeMode()` 是唯一同步点（分段高亮 + 头部图标一起更新）。
- **日志翻译各层残余中文** ——
  - 签到汇总（`签到汇总：成功 A（+B Credits）、已领 C、无活动 D、失败 E`）与 10Router 同步汇总、ZCode 引「条 Cookie」、WorkBuddy 次元申请等从运行期拼出的整句，走 key+args 翻译。
  - 复合标签 `[WorkBuddy 国内版] / [Qoder 国际版]`：整串不可能进词典，用 `localizeEmbedded` 按 `PROVIDER_LABEL` 词表子串替换；`ATTEMPT_BUCKETS` 的 7 个失败摘要桶（验证码被拒 / 账号拉黑 / 额度耗尽 等）同模式。
  - 带数字的既有消息（`今日已签（连签 11 天）`、`今日第 1 天已签到（400 + 0 积分）`）永不整串匹配——还原成模板再翻译（`ARG_PATTERNS`，`{n}/{d}/{a}/{b}` 占位符）。
- **仪表盘 KPI「活跃 x / y」硬编码**：`' · 活跃 '` 内嵌中文，走 `T(' · 活跃 {n} / {m}', ...)`。
- **品牌区版本行可读性**：头部「v1.4.0 · 数据目录 …」行高 1.3 → 1.55，长 Windows 路径允许任意位置折行（此前反斜杠折行贴在一起）。
- **Trae 网关提示去掉过期模型名录（#19）**：面板里写死的「Doubao-Seed / GLM-5.1 / Kimi-K2.6 / DeepSeek-V4 等 12 款模型」与 TRAE 2.3.87413 官方目录严重脱节；改为透传口径「官方目录持续更新，网关透传任意合法模型 ID——如 GLM-5.3 / DeepSeek-V4.1-Flash / MiMo-V2.6 / Kimi-K3」。模型目录归 **10Router** registry（`traeGateway.js` 对 `model` 原文透传、零校验）——CreditDaddy#19 → 10Router#54 已落地（`10router@cc108143`）。
- **聚合菜单「检查更新」在所有环境显示**：此前该项 `display:none` 藏在 markup 里且只在桌面版有条件恢复——结果任何环境都看不到。现在始终显示：桌面版照旧走应用内更新；纯浏览器打开面板时（无 updater 桥）点开给出承接「在浏览器里打开的面板没有本机更新通道——请从 GitHub Releases 下载最新安装包安装」+「打开 Releases」按钮，不再空藏入口（词条 ×4）。
- **MiniMax 网关「请求详情」调试日志不随语言切换**：该条日志走了 key+args 归档但四份词典都漏了对应词条——英文面板下整条中文原文。补词条 ×4；同批新增的全量扫描（`scripts/check-i18n.js`）确认其余网关日志词条无遗漏。
- **Trae SOLO 介绍段英文态显示中文（隐性死键）**：词典里存的是「含 `<code>/<b>` 标签的整段」做 key，而 `applyDictFromServer` 的文本节点行走的是**逐节点精确匹配**——标签把段落切成 4 个节点，整段键永远打不中。改按文本节点键（前缀节点新词条，后三段原有词条继续命中），旧死键清理。
- **面板访问密码「关闭」永不生效**：`PUT {disable:true}` 只清了明文 `panelKey`，漏清 scrypt 哈希——重读设置又把模式拉回 hash，关闭按钮点了没反应，还误报「部署环境强制注入」。现在两种形态一起清；环境变量（fnOS 向导）部署仍按设计保持开启。回归测试随 `test/hardening.test.js` 入库（关后无密码直连 /api/settings 200）。
- **后台启动「启动超时（30s）」误报（探针超时贴边，`bgdaemon` 3 例全红的根因）**：`/api/status` 单次响应含 DPAPI 解密（Qoder 登录）与本机客户端探测，本机稳态耗时 ~1.9s、冷首击 ~4s；`probeStatus` 2 秒超时与之贴边，机器一忙探针永远超时 → `waitReady` 30 秒全部作废、误杀刚起的实例。探针超时放宽到 8 秒（回环地址，上限仍受 `READY_TIMEOUT 30s` 约束）。
- **「妙手」英译在词典值里不统一（Miaoshou / CatPaw 混用）**：en/ja/ko 词条值统一为产品英文名 **CatPaw**（键不变，源中文仍为「妙手」）；10Router 测试连接错误消息接 `T()`。

- **设了面板访问密码 → 面板永远转圈（1.4.0 首版回归，重切二次修复）**：首屏加载卡 `#boot-busy`（z-95）把密码输入框（`.mask` z-50）整个盖住——首次 API 401 促发的密码门「弹了但看不见」，loading 永远等不到数据。密码门触发时主动收掉加载卡（401 = 守护可达的明确信号），对话框统一提到 z-96。headless 实拍回归：密码框可见可输入。
- **设置里「修改密码 / 关闭」按钮点了没反应（密码区搬通用页的重构遗漏）**：密码区从「组件与排序」搬进「通用」页签时，点击监听仍绑在旧宿主 `#comp-menu` 上——按钮渲染在兄弟容器 `#sec-block`，事件根本到不了监听（此前用 API 层 curl 验证，漏了面板接线这层）。监听改委托到 `#sec-block` 自身；E2E 实点回归：进门 → 点修改密码弹「输入新密码」→ 点关闭弹确认框。
- **logger 归档测试跨零点必挂（测试侧）**：用例拿 `toISOString()`（UTC）拼归档文件名，logger 按本地时间命名——UTC+8 的 00:00–08:00 窗口文件名错位一天；改用本地日期拼 + 轮询断言。

### 📖 文档

- **README 明确 npm CLI 是全平台安装方式（#17）**：下载表加「全平台（安装包）· `npm i -g creditdaddy`」一行并在顶部加 npm 徽章；补 Node.js 在 Linux 的安装说明、「方式三」全平台通用指引、Linux 各功能可用性对照表（Qoder UMID 组件 / 妙手仅 Windows / 客户端切号仅 Windows / 用量同步需 Node 22.5+）、systemd user service 后台常驻与开机自启示例。
- **README / DEPLOY 下载表统一命名**：产品一改 CreditDaddy-Win/Mac/FnOS 命名列子，与 CI 及 npm 的指引口径一致。
- **产品线平台边界注明**：Qoder 段标注 npm 全局安装的 UMID 安装路径；妙手段标注桌面客户端仅 Windows（非 Windows 平台自动隐藏入口）。

## [1.3.3] (2026-10-08)

本版主题:**Qoder 国际版网页会话收割竞态修复 + 主界面聚合下拉菜单与面板设置分页签重构**。无破坏性变更,可直接升级。

### ✨ 新功能

- **主界面聚合下拉菜单**：顶栏最右侧新增菜单入口（检查更新 / 更新日志 / 主题 / 重启 / 建议反馈 / 捐赠），Lucide 线性图标与全局设计语言统一；下拉紧贴按钮右对齐展开（非居中弹窗），点击外部 / ESC / 滚动自动收起。检查更新与重启从面板设置弹窗聚合进来（网页面板无 updater 时自动隐藏检查更新项）；主题收敛为**单条菜单项点击循环：跟随系统 → 亮色 → 暗色**（跟随系统 = 清掉手动选择，matchMedia 实时跟跑；菜单保持展开可连点观感切换）；建议反馈直达 GitHub issue 模板选择页（🐞 Bug 反馈 / ✨ 功能建议 / 🔒 安全问题三套表单模板，与 10Router 仓库同一套结构，含版本 / 安装渠道 / 平台必填字段，空白 issue 入口关闭）；更新日志从「弹窗里再开弹窗」改为菜单直达的独立小窗（解析随包 CHANGELOG.md 的最近版本主题 + 板块标题，兜底跳 GitHub Releases），捐赠经系统浏览器打开。

### 🐛 修复

- **Qoder 网页会话收割竞态（长期「缺网页会话」的根因）**：登录窗关闭时「读 Cookie」与「清无痕存储」并发赛跑，清存储抢先就抹掉 Cookie，收割永远为空且完全静默。现在**先等收割完成再清存储**。
  - **全链路诊断日志**：收割（两域分别上报 Cookie 条数）、探测未通过、绑定结果全部进运行日志——「缺网页会话」从此可定位。实测确认 `qoder.com` 探测接口国内直连可达（401 正常拒绝），窗口侧才是断点。
  - **登录窗显式代理**：浏览器登录打开 `qoder.com` 时，若配置了出口代理则给无痕 session 显式设置代理；未配置则维持跟随系统代理的默认行为。
  - **徽章提示**：国际版账号的「缺网页会话 / 网页会话过期」tooltip 补充出口代理配置说明。
- **检查更新误报「发现新版本」**：electron-updater 的 `update-available` 与手动检查只比较 `!== 当前版本`，本地版本比发布通道更新（如 1.3.3 本地构建 vs 线上 1.3.2）时误报——现在一律要求**严格更新**才提示。
- **关闭登录子窗连带隐藏主窗（桌面版）**：Windows 对带 owner 的子窗（尤其最大化过的授权窗）关闭时会向主窗发出连带关闭/最小化，面板凭空消失。现在子窗关闭瞬间主窗收到的 close 一律按级联处理并自动恢复可见性；用户主动收进托盘不受影响。
- **托盘「更新日志」重复注册 IPC handler**：每次点菜单都 `ipcMain.handle` 一次，第二次起抛「second handler」错误——改为一次性注册 + 广播打开。
- **10Router 额度与上游对不齐（「剩 100%」问题）**：额度行只要带 `remainingPercentage` 就优先显示百分比，而上游这个字段是四舍五入值——`3.99 / 4` 被显示成「剩 100%」，与 10Router 自己面板的数字口径对不上。现在**绝对量优先**：有 `total` 就显示「剩 x / y」，只有真正的百分比窗口（Antigravity 这类限时额度）才走百分比口径；供应商汇总卡的跨连接归并同修。
- `fetchJsonRace` 新增 `preferProxy` 选项：按 IP 识别地区的域名需要「代理优先」语义——直连即使返回 403 风控页也算「成功响应」，默认的先直连顺序永远不会轮到代理（Qoder 国际版登录链路使用）。

### 🎨 界面

- **出口代理上收到面板设置（全局）**：原「ZCode 网络出口」弹窗整段移入右上角齿轮——代理本就是全局出口，不应埋在单一产品线里。所有出网请求（ZCode 上游、Qoder 国际版登录与凭据探测等）共用这一份配置；ZCode 页的出口状态按钮移除。
- **面板设置分页签**：内容越来越多，改为「通用（版本与更新 / 服务维护）/ 网络（出口代理）/ 组件与排序」三个页签——高度减半，后续扩展不再堆长页。
- **组件显隐 chips 横向排布**：页签内组件开关由纵向大列表改为横向小胶囊，一屏看全。
- **日志过滤器归位**：「全部 / 只看提醒」分段控件移到日志卡右上、与「展开/收起」按钮并排。
- **应用图标重制**：`desktop/icon.png` 此前是 SVG 的浏览器截图（带滚动条与白底），现由 `desktop/gen-icon.js` 从矢量源离屏栅格化为干净的 1024×1024 透明底（macOS 构建同样要求 ≥512 的图标源）。

### 📌 说明

- MiniMax Code 客户端**不支持多端登录**（本机凭据只有一条活动记录，且 refreshToken 轮换式一次性），CreditDaddy 与客户端共用必然互抢凭据——因此 MiniMax 不做卡片切换登录，保留顶栏「打开客户端」按钮；账号管理走额度 / 签到 / 本地网关轮换。
- MiniMax 国际版（`minimax-intl`）在本版开发过程中曾短暂实现，实测其 API 侧对国内出口**全链路 401**（账号区域按出口 IP 识别，无法绕过），发布前已整体撤回；启动时会自动清理存量国际版账号并在运行日志说明。

---

## [1.3.2] (2026-10-06)

本版主题:**一键重启(托盘/面板/API) + CLI 后台运行(关终端断 SSH 签到照跑) + ZCode 网关 3012 风控修复(脱敏后恢复 plan 形状注入) + 网关日志轻重缓急分级**。无破坏性变更,可直接升级。

### ✨ 新功能

- **立即重启能力（托盘菜单、网关配置与面板维护）**：
  - **托盘菜单**：右键菜单新增「重启 CreditDaddy」，无需退出后重新翻找可执行程序。
  - **网关配置修改后立即生效**：修改 ZCode / MiniMax / Trae 体验包与本地网关的「对局域网开放」绑定设置后，自动弹窗提示「是否立即重启」，点击后无缝重启并自动刷新重连，无需用户手动重启。
  - **面板设置快捷入口**：右上角「面板设置」弹窗内增加「服务维护 - 重启 CreditDaddy」按钮。
  - **核心支持与系统接口**：新增 `POST /api/system/restart` 接口并对接桌面端 IPC（`app.relaunch()`），CLI 环境支持自动派生重启。
- **CLI 后台运行**：`creditdaddy start` 把守护进程拉进独立进程组，**关掉终端 / 断开 SSH 后每日自动签到照常跑**，此前只有「前台跑」一种形态。配套 `stop` / `status` / `restart`，`start` 与 `stop` 均幂等（脚本里可放心串写），`status` 未运行时退出码 1 便于脚本判断。运行信息记在 `<数据目录>/daemon.json`（含**实际监听端口**——端口被占时 daemon 会自动 +1 重试），日志在 `<数据目录>/logs/background.log`。仍是零依赖纯标准库：托盘图标与开机自启归桌面版，CLI 不引入任何原生模块。
- **10Router 导出 Qoder 网页会话检查（issue #44）**：导出 Qoder 账号时，前置点名提示网页会话缺失或已超过 7 天过期的账号，引导重新浏览器登录后再导出，避免导入 10Router 后套餐内积分凭空消失。

### 🌐 网关健壮性与多产品线对齐

- **ZCode 网关 plan 形状修复（issue #15 / #16）**：恢复镜像本机客户端真实流量的请求形状——`buildPlanRequest` 重新注入 system 提示词数组、首条 user 消息前的 `<system-reminder>` 日期块与 `metadata.user_id` 会话形状。实测证明这正是上游 405/3012 风控的通过票：1.3.2 首版的「纯净透传」（不注入 system）会让所有账号的补全请求被 `验证码被拒 ([code:3012])` 全量拒绝，恢复注入后全天稳定 `补全成功 (200)`（见 #15 更正评论）。同时 `zcodePlanShape.json` 保留注入所需的形状模板并完成脱敏：抓包来源的真实用户路径（`C:\Users\<user>\<workspace>`）与会话 id 替换为占位符，日期块运行时动态生成为当天——隐私清理与风控通过兼得（见 #16 更正评论）。
- **网关日志轻重缓急分级**：`流式转发中断 / 流式（非流式）读取中断`（客户端主动断开，属正常收尾）由 warn 降为 debug；`验证码被拒`、`验证码重解失败`、`JWT 失效拉黑` 由 info/debug 升为 warn——此前真正严重的风控/凭据事件是最不起眼的灰色，无害的流中断反而顶着告警色，轻重倒挂。新增 `summarizeAttempts`：「全部 N 次尝试失败」现在附带归因明细（如 `网络错误×4`、`验证码被拒×3、网络错误×3`），不必再靠「有没有伴随 3012」反推；MiniMax / Trae 网关全失败此前完全静默，现同样补上明细。面板日志卡新增 `✗ / ⚠ / ·` 级别图标与「全部 / 只看提醒」过滤器。
- **桌面端局域网绑定修复**：桌面端启动检测由单一 `zcodeGatewayLan` 拓展为三网关统一判定（ZCode / MiniMax / Trae 任一开启即绑定 `0.0.0.0`），修复此前仅开启 MiniMax 或 Trae 局域网时桌面端仍绑定 `127.0.0.1` 导致外部连不上的问题。
- **防止中断监听器内存泄漏**：MiniMax 与 Trae 网关重试循环中移除循环内 `req.on('close')`，改为循环外单例 `clientAbort` 与 `req.once('close')` 级联取消，彻底杜绝 `MaxListenersExceededWarning`。
- **连接段两段式超时保护**：MiniMax 与 Trae 网关统一接入 `UPSTREAM_CONNECT_MS = 15_000` 两段式超时，上游遭遇 DNS/TLS 网络黑洞时 15 秒快速失败并切换下一个账号，避免死挂 10 分钟。
- **热路径磁盘读合并**：MiniMax 与 Trae 网关入口合并配置读取，省掉一次每请求高频磁盘 I/O。
- **面板指引与弹窗文案完全对齐**：ZCode 弹窗统一指向规范的 `<code>/gateway/zcode/v1/messages</code>`，MiniMax / Trae 弹窗复选框与保存 Toast 统一为「重启后绑定 0.0.0.0 / 绑定改动重启后生效」。

### 🐛 修复与体验优化

- **夜间模式（Dark Theme）输入框文字发黑修复**：根节点增加 `color-scheme: dark` 声明；补齐 `textarea` 的字体与颜色继承；为 `.input` 显式指定 `color: var(--text)` 并增加 `.input::placeholder` 规则，彻底解决夜间模式下 IP 白名单框等输入控件文字与占位符发黑看不清的问题。
- **多实例并存时日志静默丢失**：`gzipAndCleanup` 压缩当天日志后会 unlink 原文件，而同目录可能还有另一个实例（前台 daemon / 桌面版）以 O_APPEND 持有同一个 fd——POSIX 上它的后续写入会落进已无链接的 inode。改为压缩后**截断**原文件，同一个 inode 从 0 继续追加。同时 `closeArchiveStream()` 改为返回 Promise 并等流真正 close 才 resolve，优雅退出流程不再在 gzip 落盘前就 `process.exit()`。
- **优雅退出**（此前 `src/` 里没有任何 `process.on`，Ctrl+C 是硬杀）：现在 SIGINT / SIGTERM 会停掉签到定时器、关闭 HTTP server、清理自己写的状态文件并等日志归档完成再退出；非交互式（后台）实例忽略 SIGHUP，终端消失不算「收摊」。
- **端口占用探测**：`start` 前的端口预检改用 bind 探测。此前发 HTTP 请求探活，端口被非 HTTP 程序（数据库等）占着时对方不回话，请求超时后误报「端口空闲」，子进程便悄悄漂到下一个端口，用户摸不着面板到底在哪；现在能正确识别 EADDRINUSE 并直接报错、不留状态文件。
- **主题实时跟随系统深色模式**：此前只在首次打开时读一次 `prefers-color-scheme`，系统换深色/浅色页面不响应；现在无手动选择时监听 `matchMedia('prefers-color-scheme')` change 实时切换（不用刷新页面），用户手动切过则尊重其选择不再跟跑。
- **Qoder 卡片徽章提示**：账号为 Qoder 且网页会话（Cookie）缺失或超 7 天时，卡片出橙色警告徽章「缺网页会话 / 网页会话过期」（tooltip 说明：导出到 10Router 后「套餐内 Credits」逐资源包明细可能缺失，用「浏览器登录」重登一次即可补上）。判定口径与导出弹窗检查一致。
- **bgdaemon.stopDaemon 竞态修复**：此前只等端口释放就报 stopped，Linux runner 上端口先于 pid 回收完成导致测试断言 `isAlive(pid)` 仍读到 true。新增 `waitPidDead` 轮询直到进程从进程表消失才返回，8s 超时记 warn 日志但不阻塞流程（不 SIGKILL）。

---

## [1.3.1] (2026-10-05)

本版主题:**Trae SOLO 本地 Anthropic 兼容网关(10Router 直接调度) + ZCode 网关路径统一 /gateway/zcode/v1/messages + 两段式超时根治补全「卡十分钟」 + 多项额度/签到显示修复**。无破坏性变更,可直接升级。

### ✨ 新功能

- **Trae SOLO 本地 Anthropic 兼容网关**：`POST /gateway/trae/v1/messages`（上游为 Trae SOLO 的 OpenAI 兼容补全接口），10Router 建 anthropic-compatible 节点指向即可把 Trae 当普通供应商调度。多账号轮换、额度不足标记、面板开关与局域网白名单机制与 MiniMax 网关同款；`test/trae-gateway.test.js` 覆盖转发/轮换/错误分类。
- **ZCode 网关数据面路径统一为带品牌段** `/gateway/zcode/v1/messages`：与此前 `gatewayStatus()` 展示、注释、错误提示一致（旧路径 `/gateway/v1/messages`、`/v1/messages` 保留为别名向后兼容——后者与 zcode-api 端点同形，10Router 的 zcode-free 供应商换 host:port 即可切换）。按面板提示填 endpoint 不再 404。

### 🐛 修复

- **ZCode：BigModel 登录态账号额度显示「无有效套餐（仅免费额度）」**（如 techysy）：上游 `quota/limit` 对部分 oauth token 偶发返回 **HTTP 200 + 空 body**，`getJson` 把非 JSON 响应兜底成 `{code:200}` 被 `businessOk` 判真，零额度项提前返回 empty，**短路了本可查到 1 亿 Token 的 `billing/balance`**。现在：非 JSON 响应合成 `code:-1` 永不放行；quota/limit「有效但零额度项」继续把 balance 链试完（对齐 zcode-switch 每 token 双端点连查）；无套餐判定改用显式 `sawNoPlan` 标志（「不存在coding plan / 没有资格」口径），不再靠错误措辞正则。
- **Trae 签到显示 +0 Credits**：claim 响应不返 credits 字段时，用 status 预告值兜底，兜底默认值提为具名常量 `TRAE_DEFAULT_DAILY_CREDITS`。
- **MiniMax 套餐到期显示 58729 年**：`get_membership_info` 的 `expires_at` 混发秒/毫秒两种口径，按量级自适应解析（`<1e12` 视为秒），并补边界测试。
- **accounts.json 数据保护**：覆盖写前先落 `.bak` 备份，写坏时至少可回滚。
- **面板日志卡防御**：无 tag 的日志行（历史数据/异常写入）不再让 `getLogs` 过滤时 TypeError 崩溃。

### ⚡ 性能

- **ZCode 网关不再「卡十分钟」**：补全上游此前只有一个 600s 整墙钟，TCP/TLS 黑洞（被墙、代理失效）时请求吊满才失败换路。`fetchJsonRace` 新增两段式超时——拿到响应头前限时 15s 快速失败换下一条路，响应头到达即解除连接段限时、流式 body 仍可合法跑满墙钟；`handleGateway` 把每请求两次 settings 磁盘读合并为一次，客户端断连经 AbortController 级联取消上游请求。

### 🔧 日志

- 每日签到日志带产品线标签（如 `[Qoder 国内版]`），汇总行不再分不清是哪个产品。
- 运行日志默认排除网关 `*-GW` 流量标签，网关高频调用不再淹没面板运行日志（网关日志仍在各自标签下查看）。

### 🧪 测试

- 全仓 188 → 202 例。新增：`test/zcode-quota.test.js` 额度链 5 例（精确复刻 techysy token 矩阵：500 无套餐/401/空 body 不得短路、零额度项续查、真无套餐、balance 空 body 收敛、鉴权全灭报错）、`test/zcode-net.test.js` 两段式超时 3 例（连接黑洞快速换路、响应头后 body 慢流不误杀、不传 connectMs 旧行为）、`test/daemon-listen.test.js` 网关路由 1 例（三个路径命中、未注册路径 404）、Trae 网关 4 例、MiniMax 到期边界 1 例。

---

## [1.3.0] (2026-10-03)

本版主题:**接入 MiniMax Code 第 7 条产品线(本机导入/浏览器 OAuth 登录/每日签到/积分加权轮询本地网关) + refreshToken 轮换互斥与「重新授权仍被拉黑」根治 + 已存密码查看需面板密码**。无破坏性变更,可直接升级。

### ✨ 新功能

- **接入 MiniMax Code（智谱 MiniMax）作为第 7 条产品线**：本机导入 + 额度查询 + 每日签到领积分 + Anthropic 兼容本地网关。
  - **本机导入**：读取 `~/.minimax/auth/prod/cn/mcode-public/auth.json` 的当前登录记录（明文凭据文件，token 不出机）；`creditdaddy scan` 与面板「本机导入」均可抓取，并缓存 `uid-cache.json` 供离线比对当前登录账号。
  - **额度查询**：`POST /matrix/api/v1/commerce/get_membership_info` 解析积分余额（原「算力币」），按「免费/活动积分」与「购买积分」拆分为多条 part，带套餐名（Pro / 免费版）与到期时间；与 Qoder / Trae 同为「积分」口径，计入仪表盘剩余积分合计。
  - **每日签到**：`signin/status` 判今日是否已领（status 3），未领则 `signin/claim` 领取，返回连续天数与所得积分（含 `claimedAmount` 供面板「今日已领」徽章按产品日界刷新）。
  - **Anthropic 兼容本地网关**：`POST /gateway/minimax/v1/messages`（上游 `agent.minimax.cn/mavis/api/v1/llm/v1/messages`），10Router 建 anthropic-compatible 节点指向即可把 MiniMax 当普通供应商调度；多账号按**剩余积分加权轮询**（平滑加权轮询 SWRR，积分多的分到更多请求，不再雨露均沾的 round-robin）、401 自动刷新重试、429 冷却 5 分钟、SSE 与 JSON 流式透明转发、局域网白名单与回环校验（与 ZCode 体验包接口同机制）。面板开关持久化在 `settings.minimaxGateway`。
- **MiniMax 浏览器登录（官方 OAuth 设备码授权）**：面板「浏览器登录」新增 MiniMax Code 选项，桌面版在内置隐私窗口打开 `account.minimax.cn/oauth-authorize` 完成授权，无需本机客户端、无需粘贴 token。
  - 走 RFC 8628 设备码 + S256 PKCE：`POST /oauth2/device/code` 取 `verification_uri_complete` 与 `user_code`，`POST /oauth2/token`（`grant_type=urn:ietf:params:oauth:grant-type:device_code`）轮询兑换，`authorization_pending` / `slow_down` 继续等待，`expired_token` / `access_denied` 终态失败。
  - **独立凭据链**：设备码登录拿到的是独立 `loginEpoch` 的一条新 refresh token 链，不与本机 `~/.minimax` 客户端共用凭据，因此 CreditDaddy 自行刷新不会作废客户端的 token（从根上消除轮换互斥）；该流程绝不回写 `auth.json`。
  - 登录成功按 uid 与本机导入的同一账号自动去重续期（保留 id 与签到记录）。

### 🐛 修复

- **MiniMax token 刷新报 `invalid_grant`（"this refresh token can no longer be used"）**：根因是刷新令牌轮换互斥——MiniMax 的 refreshToken 是一次性轮换的（`auth.json` 的 `generation` 随之累加），本机客户端会独立刷新，而账号库里的快照刷新后不回写文件，下次刷新即命中已被服务端作废的旧 token。
  - **刷新前对齐**：本机导入账号（带 `meta.authRecordKey`）在刷新前先从 `auth.json` 重读该 record 的最新 `refreshToken`（`alignMiniMaxFromLocal`），不再用陈旧快照；额度查询、签到与本地网关三处刷新路径统一接入。
  - **刷新后安全回写**：仿 mirasim，刷新成功经 `onRefresh` 回写账号库后，再尝试把新凭据写回 `auth.json`（`writeMiniMaxAuth`，原子写 + `generation+1`）——但**仅当客户端未运行时**：客户端运行中回写会让它内存里的 refreshToken 下次刷新命中已被消费的旧 token，反而弄坏客户端，故此时跳过（账号库已更新，下轮刷新前会再重读对齐）。device 登录账号无 `authRecordKey`，回写对其 no-op。
- **重新授权后本地网关仍报「凭据已失效」且开关重开也无效（MiniMax / ZCode 同款）**：根因是网关的失效拉黑名单是进程级、且只按账号 id 记账——授权到期那段时间上游 401 触发的刷新失败把账号拉黑后，即便随后重新登录/重新导入换来了新凭据，进程内旧黑名单仍把它挡在轮换队列外，网关持续 503；而 `setGatewayEnabled` 只翻设置开关、从不清这份状态，导致「开关重开也没用」。
  - **拉黑改记凭据指纹**：MiniMax 记 `token|refreshToken`、ZCode 记 `zcodejwttoken|token`；账号当前指纹与拉黑时不一致即视为已重新授权，自动解除拉黑与冷却并复活入队。凭据未变则拉黑依旧生效，不会反复空打上游。
  - **刷新成功即复活**：网关内就地刷新拿到新 token 回写账号库后，一并清掉该账号的拉黑/冷却。
  - **开启网关清场**：`setGatewayEnabled(true)` 视为「重新开始」，清空进程内黑名单与冷却，重开开关即可恢复。
- 签到「今日已领」徽章改按产品日界刷新（此前统一按 Qoder 的 10:00 UTC+8 翻日，与 MiniMax 口径错位）；客户端当前登录识别与积分口径修正。
- 本地网关流式缓冲透传优化，补充签到 `claimedAmount` 字段。

### 🎨 界面

- **日志卡内标签切换（运行日志 + 各网关调用）**：面板底部一张日志卡，卡内「运行日志 / ZCode 网关 / MiniMax 网关」三段切换；`/api/logs` 支持 `?tag=` 过滤（`MINIMAX-GW` / `ZCODE-GW`）。
  - **默认跟随当前页**：仪表盘默认显示运行日志（签到、额度查询、token 失效、异常等），切到 ZCode / MiniMax 产品页默认显示对应网关调用日志；同一页内手动切换会记住，切到别的页才重置跟随。
  - **网关开关联动**：对应网关开关关闭时隐藏该日志标签（无网关的产品页也不会出现多余的网关标签）。

### 🔧 测试

- 新增 `test/minimax.test.js` 设备码登录与凭据对齐用例：S256 PKCE 请求体校验、`authorization_pending` 轮询、授权完成返回独立凭据链账号（`source=browser`、无 `authRecordKey`）、`expired_token`/`access_denied` 终态、`alignMiniMaxFromLocal` 轮换对齐与 device 账号跳过、`writeMiniMaxAuth` 对 device 账号不回写 / 对本机账号回写并 `generation+1`。
- 新增 `test/minimax-gateway.test.js` 拉黑与复活回归：401 且刷新失败拉黑后 503 分类计数、刷新成功自动复活并回写账号库、**重新授权换凭据后自动复活**（本次修复的核心场景）、同指纹期间拉黑保持不空打上游、`setGatewayEnabled(true)` 清场、网关未开启 503、**按剩余积分加权轮询**（积分多的分到更多请求、额度只查一次）；`test/zcode-gateway.test.js` 补同款「重新导入换 JWT 复活」与「开关清场」用例。全仓 188 例绿。

### 🔒 安全

- **「已保存的密码」需面板访问密码才能查看**：此前托盘菜单「已保存的密码…」直接打开管理窗，点「显示/复制」即可拿到明文（DPAPI 解密对同系统用户无需口令），绕过面板访问密码。现在设了面板访问密码时，打开管理窗前先弹出密码验证（常量时间比较，失败不提示进度），验证通过才允许查看/复制明文；未设面板密码则维持原行为（桌面壳本身已绑定当前系统用户）。

---

## [1.2.0] (2026-10-02)

### ✨ 新功能

- **ZCode 体验包接口局域网改 IP 白名单免密直连**：局域网开放开关 + IP 白名单（每行一个，支持 `192.168.31.*` 通配）收进体验包接口设置弹窗，打开时默认预填 10Router 服务地址的主机。白名单内机器（如 10Router 所在机器）免密直连 `/gateway/v1/messages`——zcode-free 本就是 10Router 侧免授权供应商，不再被迫走虚拟 key；白名单外的局域网请求仍可用「10Router 连接设置」的虚拟 key 鉴权，本机回环始终放行。绑定改动仍需重启生效
- **ZCode / 10Router 状态区分区整理**：ZCode 页顶部的开关从一整条挤成两行改为四个功能分区（活动领取 / 网络出口 / 体验包接口 / 客户端），每组一行带分组标签；10Router 页状态条由随意换行的一长条改为「连接」（地址 · key 掩码 · 同步策略）与「状态」（上次同步 · 额度更新）两行
- **ZCode 设置入口收进顶栏、操作全面弹窗化**：「自动领取 / 出口 / 接口（·局域网）」按钮组放到「添加账号」左侧（桌面版另有「打开客户端」），点开都是弹窗——自动领取（周期 / 时长）、网络出口（直连/代理顺序单选 + 代理地址，一次保存；代理框只以 placeholder 显示脱敏地址不再回填，留空 = 清除）、体验包接口（总开关 + 局域网开放 + IP 白名单同弹窗，总开关关闭时局域网选项联动置灰）。顶部横幅回归纯信息文案（活动领取口径、出口与代理、接口调用统计、客户端状态），不再夹按钮；修掉旧代理弹窗把脱敏地址当真实值回填、回存后密码变成 `****` 的隐患
- **「自动签到」口径进全局设置 + 业务日按产品刷新时点区分**：面板设置弹窗新增「自动签到」说明区（调度周期、下次执行时间、各产品业务日口径、ZCode 自动领取状态）。签到记忆「今日已领」此前统一按 Qoder 的 10:00 (UTC+8) 翻日，导致 WorkBuddy 这类 0 点刷新的产品在 0–10 点间口径错位；现按产品区分——Qoder 10:00、其余产品（WorkBuddy / mirasim 等）00:00，记忆写入与比对、过期清理均按各自口径
- **ZCode 自动领取计划可配置**：面板「自动领取」改为弹窗设置，轮询周期（1–720 分钟，默认 2）与单次运行时长（0 = 一直运行直到手动关闭，或 5–1440 分钟，默认 60）由用户自己决定，配置落 `zcode-net.json`。此前固定「每 2 分钟 × 最多 1 小时」，活动包若在时段结束后才放出（实测每日 0 点左右刷新）就会错过当次领取、只能手动补领；现在把运行时长设为 0 或让时段跨过 0 点即可覆盖。顺带修复时段到期自动关闭后面板开关仍显示「开」的问题（30 秒轮询补上 `loadZNet`）
- **接入 Trae（字节 TRAE SOLO / Trae CN）作为第 6 条产品线**：本机导入 + 额度查询 + 每日签到领积分 + 一键切换登录账号。凭据直接解本机客户端 `<userData>/User/globalStorage/storage.json` 的 `iCubeAuthInfo://icube.cloudide`（Trae 自研「tc」信封：pepper 为随安装包分发的公开常量表，SHA512 两轮派生 + AES-128-CBC + SHA512 完整性前缀），纯 `node:crypto` 实现，不引入依赖、不需要 SQLite。切换按账号存 15 项登录态快照到 `~/.creditdaddy/trae-slots/<uid>/`，换走前先自动快照当前登录避免丢号，客户端在跑时拒绝切换（Trae 会把内存里的旧登录写回文件），强制切换后自动重新拉起。
- 风控口径：`x-device-id` 必须为纯数字设备号（传 GUID 触发 `code 9074`），优先取 `storage.json` 里 `iCubeAuthInfo://icube-dc:<数字>` 的键名后缀以与 IDE 自身指纹一致，缺失时按 uid 确定性派生。
- 有意**不做自动续期**：Trae 的 refresh 会轮转 refreshToken 并作废 IDE 自己那份，等于把用户正在用的客户端踢下线；面板改为显示凭据到期日并在临期变红。
- **给 Qoder 补上一键切换登录账号**（此前仅 WorkBuddy / ZCode / mirasim / 妙手 支持）：把 `auth.v1.dat` 解密后的整份 JSON 存进账号 meta，切换时用同一 DPAPI 密钥重新加密写回并留 `.bak`。Qoder 正在运行时报 409，面板可选「关闭并强制切换」代为结束进程再写入（早期版本按「AI 会话挂在 Qoder 内」的老前提禁止强退；会话迁到 Kimi 后该约束已不存在）。存量账号缺快照时由 status 轮询自动回填本机当前登录的整份 auth，无需重新导入
- **Qoder 客户端当前检测**：`/api/status` 补 `qoderCurrent`（国际 / 国内分开）与 `qoderClient`，当前登录账号显示「客户端当前」角标并隐藏其切换按钮（此前 Qoder 是唯一没有当前检测的产品线）

### 🎨 界面

- **检查更新改用面板内弹窗**：原生系统对话框全部撤掉，换成与 CreditDaddy 同设计语言的模态——分阶段状态（检查中 / 已是最新 / 发现新版本 / 下载进度条 / 已就绪待重启），后台 electron-updater 事件实时推送；入口在「面板设置 → 版本与更新」和托盘菜单。独立下载进度小窗一并移除，主进程改为 `updateUi` 状态机 + `update:*` IPC
- **仪表盘「总览」收进面板容器**：裸飘的标题行改为 panel + toolbar（与产品页同一语言），KPI 四格从独立卡片收成面板内统计条（虚线分隔），不再割裂
- **ZCode / 10Router 顶部重构收尾**：ZCode 设置入口收进顶栏按钮组（状态灯 + 弹窗），横幅单行化只留活动领取口径；10Router 连接信息入设置弹窗、用量同步独立弹窗（自动开关 / 来源 / 手动同步），页面状态条删除（历史在弹窗与日志里）

### 🔒 安全

- **体验包接口删除虚拟 key 鉴权兜底**：局域网访问收口为唯一规则——本机回环放行 + IP 白名单免密直连，白名单外一律 403。原来「白名单外可用 10Router 虚拟 key 鉴权」的旁路与 `gatewayKey` 导出、相关常量时间比较函数一并删除，配置面更少、规则更好记（zcode-free 本就是 10Router 侧免授权供应商，加白即可）

### 🐛 修复

- **Trae 页面残留通用产品线 UI**：Trae 不分国际 / 国内版，产品页顶部不再显示「全部 / 国际版 / 国内版」筛选；「添加账号」弹窗不再显示「粘贴 Token」标签页（Trae 凭据只能从本机客户端 storage.json 解密，不支持贴 Token）
- **ZCode 数据目录挪盘后一直读到陈旧凭据**：上游只找 `~/.zcode/v2/credentials.json`，而 ZCode 支持把数据目录整体挪盘，真实位置记在 `~/.zcode/v2/setting.json` 的 `dataBaseDir` 里（口径对齐 pjpv/zcode-switch 的 `resolve_data_root`）。此前后果是面板永远显示挪盘前的旧账号、点切换还被误判成「已是当前账号」而什么都不做。加密密钥仍按 home 派生，不随数据目录挪动。
- **#13** 10Router 地址兼容 LLM 客户端风格的 `/v1` 后缀：从 LLM 客户端复制的 base URL 常带 `/v1`，原样保存后 `/api/*` 调用全部落空，404 被误判成 TOO_OLD、提示「需要 1.2.1+」误导用户去升级。现在 test/save 统一出口剥离尾部 `/v1`（及多余斜杠），`normalizeEndpoint()` 兜底自愈已保存的坏配置，历史配置无需重存、请求前即剥离；地址输入框 placeholder 注明「站点根地址，不要带 /v1」。

---

## [1.1.1] (2026-10-01)

### 🐛 修复

- **#11** 主题跟随系统：面板未手动锁定主题（localStorage 无记录）时实时跟随系统亮暗切换；Electron 窗口背景色按 `nativeTheme` 取暗色（`#0a0a0c`），消除暗色系统下启动 / 调整窗口大小时的白闪
- **#12** ZCode 领取报 3001：`fetchClaimPlans` / `claimPlan` / `billing/balance` 补 `X-Device-Mid` 设备指纹头（沿用账号 meta 的 deviceMid，没有则生成并落盘，与桌面客户端行为一致）；`client/configs` 公开端点去掉空 `Authorization: Bearer` 畸形头；客户端版本兜底 3.11.2 → 3.14.3（新活动要求 ≥ 3.14.3）

### 🔧 改进

- ZCode 体验包接口上游错误友好化：HTML 错误页提取 `<h1>` 标题、JSON 错误提取业务码与消息、纯文本截断展示，日志不再是整页 HTML 或裸 JSON；JWT 失效日志由 warn 降为 info

---

## [1.1.0] (2026-10-01)

### 🐛 修复

- 10Router 页「全部」供应商汇总卡对齐新配额形态：非包行按名称归并求和（此前只按首个连接的主行名取值，其余连接主行名称不同会被静默丢行——Qoder CN 曾把 2,600 的资源包汇总成 800）；识别 10Router 新版逐包明细标记（detailOnly / summarizesDetail：汇总行已含包行数值），供应商级聚合跳过明细行不重复计数，老版本无标记照常兼容；「积分包×N 剩 X」简讯两种形态都保留

### ✨ 新功能

- 桌面版内置密码管理器（与 10Router 桌面壳同款）：无痕登录窗口遇到账号密码表单弹「保存密码？」询问，下次登录自动填充（站点恰好一条时聚焦回填，多账号右键显式选）；托盘「已保存的密码…」管理窗支持手动添加 / 改名 / 显示 / 复制 / 两步删除。库文件 userData/passwords.json 只落 safeStorage（Windows=DPAPI 绑当前用户）密文，加密不可用即整功能停用、绝不落明文；面板主窗（导出口令等输入框）刻意不注册为容器，口令不会被误存。

- 同步账号到 10Router 时随加密通道带上 Qoder 网页会话（providerSpecificData.creditDaddyWebSession，含 userId 归属校验）：10Router 的 Qoder 额度从「campaign 近似推算逐包」升级为网页端真实逐资源包明细（每包精确 used / 到期时间）；无会话时 10Router 维持原近似，行为不变。回导入 CreditDaddy 时该会话自动恢复到 meta，双向闭环

- Qoder 逐资源包用量明细：网页端「用量明细」接口（`/api/v2/me/usages/big_model_credits`）上线后，桌面版登录窗口关闭前自动抢救 qoder.cn / qoder.com 的会话 Cookie（httpOnly，只有 Electron session API 能读），按响应里的 `user_id` 归到对应账号；额度查询把「附加额度」聚合值展开为每个资源包一条（名称按来源区分 获赠 / 购买 / 组织，各自到期时间进进度条与「N 于 X 到期」提示）。会话失效自动清除并回落聚合数据；无会话（fnOS / 未走过登录窗口）行为不变

---

## [1.0.1] (2026-09-30)

### 🐛 修复

- 桌面版「检查更新」报错修复：v1.0.0 的 release 资产里没有 latest.yml（自动更新功能晚于 v1.0.0 打包才上线），electron-updater 按最新 release 找元数据必 404。electron-updater 失败时改为直查 GitHub Releases API 的兜底通道（zcode/qoder 式更新：比版本号 → 下载 CreditDaddy-Setup-*.exe、按 SHA256SUMS-desktop.txt 校验 → 运行安装程序），托盘菜单与后台静默检查同步接入；后续 release 即使再漏传 latest.yml 也不会断更新。发布 v1.0.1 后，线上 v1.0.0 安装版即可恢复正常自更新
- **#7** 保存 10Router 设置时带上面板密码（原先只在点「同步账号」时发送，保存后密码丢失，同步退回 apikey 通道被 10Router 拦 401；10Router 侧守卫问题见 techysy/10router#38）
- **#5** mirasim 本机导入支持新版密钥 `%APPDATA%\@mirasim\desktop\secret-key.enc`（Electron safeStorage v10）；读不到密钥时明确列出检查过的位置，「解密失败」与「未登录」分开提示；CLI `scan` 打印跳过原因
- **#6** WorkBuddy 国际版浏览器登录改走 `www.workbuddy.ai`（原 `www.codebuddy.ai` 是 CodeBuddy 国际站）；token 识别补 `workbuddy.cc`
- **#4** 探测 Qoder 0.3+ 的 `.qoder-versions\<版本>\resources`、`Program Files (x86)`、卸载注册表里的自定义安装目录，兜底 qodercli 解压的 `runtime-info.exe`；上报实际运行版本
- ZCode 体验包接口：空队列 503 按 耗尽 / 冷却 / 拉黑 / 缺 token 分类说明，额度耗尽不再提示「重新登录导入」；额度查询失败不再误标耗尽；同一请求内已打标账号不重打

### ✨ 新功能

- 领取成功后清除接口的额度耗尽标记（原先要等打标 10 分钟 / 冷却 30 分钟才回轮换），面板约 30 秒内即时刷新对应账号额度
- 用量同步新增「10Router 本机」来源（移植 10router-sync 插件 `--source 10r`）：本机 10Router 实例自己记的账（含 zcode-free 经其中转的行）同步到聚合端；同实例防护、gatewaySync 标记、无时间戳行跳过；来源版本 2→3，已有配置自动并入
- 桌面端自动更新（Windows 安装版）：启动 30 秒后与每 6 小时静默检查 GitHub Releases，后台下载、退出时自动安装；托盘菜单可手动检查、一键重启更新。Portable / macOS（未签名）继续手动下载

### 💄 界面

- 体验包接口的轮换账号徽章挪到账号卡片（「接口使用中」，靛蓝，与「客户端当前」区分）；接口统计随状态轮询 30 秒刷新，不再停留在打开页面时的快照
- 「额度网关」改名「体验包接口」、「网关当前」改名「接口使用中」，相关悬停说明同步更新
- 仪表盘「剩余积分」读取期间显示 …（不再显示部分合计来回跳动）；「今日领取 / 活跃」「领取（国内）」「活跃（国际）」加悬停口径说明
- 额度进度条统一用健康语义色（浅色 / 深色主题都是绿色），不再随主题强调色变化
- 10Router 页「体验包接口」状态行收紧为紧凑横条；「没有可汇总的额度」空卡片不再被拉伸到和正常卡一样高

---

## [1.0.0] (2026-09-29)

### ✨ 新功能

- **ZCode 免费额度网关（Start Plan 体验包 → 本地补全端点）**：
  - **数据面** `POST /gateway/v1/messages`（Anthropic `/v1/messages` 形态）：10Router 建一个 anthropic-compatible 自定义节点指向 `http://127.0.0.1:<端口>/gateway`，即可把 Start Plan 体验包（GLM-5.3-Flash）当普通供应商调度；SSE 流式原样透传。
  - **验证码复用**：补全与「活动领取」共用同一个桌面版隐藏窗口求解器（真 Chromium 静默过阿里云验证码，8 秒未过弹人工）；token 缓存 30 秒摊薄求解开销，被服务端拒（3007/3012）即作废重解。
  - **账号轮换与失败分类**：所有 provider=zcode 且快照里有 zcodejwttoken 的账号参与轮转；401（JWT 失效）拉黑、402/1113（额度不足）跳过半小时、429 冷却 5 分钟，全败返回 502 + 各账号结论汇总；凭据永不回传面板。
  - **面板开关**：ZCode 页新增「额度网关：开/关」（设置持久化），开启后卡片显示本机端点地址；纯 CLI / NAS 环境无验证码提供者，开关给出明确说明。
  - `fetchJsonRace` 支持调用方 AbortSignal 合并（流式转发可随客户端断开中止上游）。
  - 单测 `zcode-gateway.test.js` 7 例（开关门 / 无提供者 / 无凭据账号 / SSE 透传与 token 缓存 / 3007 重解换号 / 401 拉黑与额度跳过 / 方法提示），全仓 109 例绿。

  - **实测打通（09-29）**：CreditDaddy 账号 JWT 直接注入 zcode-api（凭据文件 AES-GCM 本机派生 key 可离线构造，免 auth login），`--cli serve` 起服后补全 **HTTP 200**——体验包（GLM-5.3-Flash）经其求解器可消费；「客户端当前」账号返回 1005（客户端会话占用），非当前账号正常。面板开关 / 轮换 / 局域网鉴权全部就绪。

- **接入美团「妙手」（CatPaw）产品线：额度 / 版本 / 用户信息 + 本机切号**：
  - **桌面客户端凭据解密**：自动定位 `%APPDATA%\catpaw-moon\catx-credential.json`，其 `ssoTokenEnc` 为 AES-256-GCM 密文（`iv‖tag‖ciphertext` base64），密钥由本机 `HKLM\...\Cryptography\MachineGuid` 派生（`sha256(machineId + ":catpaw-desk-token-v2")`），全程内存计算、不改动客户端存储格式即可读写。
  - **桌面网关直连**：额度 / 套餐版本 / 用户信息走 `https://catx.nocode.cn/api/gateway/*`（`auth/current-user` + `credit/balance`，token 置于 `X-Auth-Token` 头）——网页端 `credit.catpaw.meituan.com` 的三个接口只认浏览器 Cookie，daemon 不可用，网关路径为纯 token 鉴权，实测可用。
  - **统一配额结构**：可用 Credits 余额 + 当前套餐（体验版 / 专业版，`planName` 缺失按 `pro` 兜底）+ 套餐到期 / 下次刷新时间；Credits 无总量口径，与 ZCode / mirasim 一样不计入面板「剩余积分」合计。
  - **本机导入与切换**：`/api/local/detect` 报告妙手安装 / 登录 / 运行状态，`creditdaddy scan` 与面板「添加账号 → 本机导入」抓取当前登录（网关补全 uid / 昵称 / 手机号）；切号 = 重写加密凭据 + 重启妙手客户端（客户端无热加载），运行中默认拒绝并给出 409 `CATPAW_RUNNING`，强制切换自动 taskkill 退出并重新拉起；切换前把当前登录同步进账号库防丢号。
  - **凭据失效引导**：妙手没有对外 refresh 接口，401 / 「登录失效」统一提示在妙手客户端重新登录后再本机导入；面板妙手页说明「按套餐发放 Credits、无每日签到」。
  - **全端界面适配**：导航栏 / 仪表盘新增「妙手」产品卡（Credits 余额 + 套餐版本，客户端未导入账号时的当前登录提示），组件开关、导出范围（`p:catpaw`）、`CLIENT_LABEL` 状态芯片、深色模式配色一并接入。

- **面板访问密码搬进右上角「设置」弹窗，可直接开启 / 修改 / 关闭**：
  - 顶栏齿轮图标由原「面板组件」下拉升级为「面板设置」弹窗：一节 **面板访问密码**（状态徽章 + 开启 / 修改密码 / 关闭按钮），下接原有组件显隐排序与账号卡片排序区。
  - 密码持久化在数据目录 `settings.json`（新增 `GET/PUT /api/settings`，响应只回 `panelKeyEnabled` 布尔，不回显密码）；开启后所有 `/api/*` 需 `x-qd-key` 头，面板 401 时自动弹框要密码并重试请求。
  - 环境变量 `CREDITDADDY_PASSWORD`（fnOS 安装向导 / 命令行部署注入）保持兜底优先：`settings.json` 未设或被面板关闭时回退 env，保证 NAS 部署密码始终有效；此类部署下面板内「关闭」会如实提示无法关闭。
  - 关闭访问密码需二次确认（提示局域网 / 公网暴露风险）；关闭后清掉面板本地缓存密钥。桌面版托盘「立即领取」实时读取当前密码（`getPanelKey()`），面板内改密不中断托盘领取。

### 🔒 安全加固

- **账号导出强制加密，移除全部明文导出路径**：
  - `transfer.exportAccounts` 不再接受无口令调用（新错误码 `PASSWORD_REQUIRED`），产物一律为 10router 兼容的 `10router-oauth-secure-v1` 信封（scrypt N=16384 + AES-256-GCM，口令至少 4 位）。
  - 面板导出弹窗口令必填（文件名固定带 `.secure`）；`/api/export` 对缺失 / 过短口令直接 400；CLI `creditdaddy export` 无 `--password` 时拒绝执行并给出用法；导出文件可直接在 10router 或本面板导入。

---

## [0.9.5] - 2026-09-27

> 本版主题：**全面集成 mirasim 产品线（用量 / 额度 / 账号切换）+ ZCode 双套餐体系与客户端切号闭环 + 全局组件开关 + 杀软误报根治与安全审计**。

### ✨ 新功能

- **全面集成 mirasim（原生 AI 编程开发环境）产品线**：
  - **凭据本地安全解密**：自动定位 `~/.mirasim/setting.json` 与 `~/.mirasim/secret.key`。针对 Windows 平台使用 DPAPI 解开十六进制 master key 密文（抽取 UTF-16LE 字节流获取 64 位密钥），配合 AES-256-GCM 原生还原 `mrs1:` 密文（12 字节 IV + 16 字节 tag）。全流程内存计算，敏感 Token 绝不出机。
  - **用户资料与套餐识别**：对接 `GET https://auth.mirasim.ai/auth/me`，自动拉取当前账号主体（UID / 邮箱 / 昵称 / 角色）以及套餐等级（Pro / Plus）和到期时间（`plan_exp`）。
  - **平台额度（5h / 7d 滚动窗口）查询**：对接 `GET https://relay.mirasim.ai/v1/limits`，解析「5小时滚动窗口」、「7天全局窗口」以及分模型上限（Claude、Fable 等）的实时预算、已用量与精确重置时间戳。
  - **区域受限网络自动回退**：`relay.mirasim.ai` 对中国大陆 IP 直连实施区域封控并返回 HTTP 429（`shared_quota_unavailable`）。mirasim 客户端接入统一出口 `fetchJsonRace`，优先调度本机配置的 HTTP 代理（`HTTPS_PROXY` 或面板专属代理），保障国内网络环境下额度实时拉取不断流。
  - **客户端无损切号与热唤醒**：切换账号时原子更新 `~/.mirasim/setting.json` 的 `auth` 节点，**完整保留**用户的 `workspaces`、`models`、`connectors` 等全部配置。切号前自动同步当前在线 Token 进账号库防丢号；桌面版（Electron）切号后自动通过本地可执行文件探测重新拉起 Mirasim 客户端，实现平滑免干预换号。
  - **Token 自动静默续期**：mirasim 的 access_token 约 1 小时过期。额度查询遇 401 时自动用 refreshToken 换新（refreshToken 会轮换，两者一并保存），经 `ctx.onRefresh` 回写账号库，并在该账号正是客户端当前登录时把新凭据加密同步回 `setting.json`，杜绝「积分读取失败：登录凭据已过期」，客户端也不会因 Token 轮换掉线。
  - **全端界面与 CLI 适配**：首页仪表盘增加 mirasim 状态卡（展示套餐级别、有效性及客户端当前登录）；产品标签页支持各窗口使用率条形图与重置倒计时；`creditdaddy scan` 命令与面板「本机导入」自动解密扫描 mirasim 候选账号；标签页提示明确「切号需至少两个已导入账号（当前登录 + 目标）」的操作前提。

- **面板右上角新增全局「组件开关」（偏好本地持久化）**：
  - 在顶栏右侧新增调节图标入口，弹出「面板组件」菜单，支持独立勾选 **Qoder / WorkBuddy / ZCode / mirasim / 10Router**。
  - 取消勾选后：导航栏标签即时隐藏、仪表盘对应产品卡同步收起、「需要处理」与「最近记录」不再混杂被隐藏组件的告警与日志；直接通过 `#zcode` 或 `#mirasim` 等 Hash 访问已收起的页面时自动安全回落至仪表盘。
  - 组件显隐偏好保存在浏览器本地 `localStorage`，不随服务端数据重置，方便只使用单一工具的用户保持面板极简。
  - 组件支持 ↑↓ 上下调序，仪表盘产品卡与顶部标签栏按同一顺序同步渲染。

- **账号 / 连接卡片排序体系（默认积分多者靠前，手动拖拽优先级最高）**：
  - **默认规则**：各产品面板（Qoder / WorkBuddy / ZCode / mirasim）账号卡按剩余积分从多到少排列，无额度数据或查询失败的账号稳定排后；10Router 连接卡在启用优先的前提下按剩余额度 % 从多到少排列，供应商汇总卡同理。
  - **手动拖拽（最高优先级）**：直接拖拽卡片到目标位置即固定顺序（产品面板每产品独立、10Router 每供应商独立，连接卡与供应商汇总卡分别记忆），拖拽过程带插入位置指示线。
  - **设置菜单上下调整**：右上角「面板设置」新增「账号卡片排序」区，按产品分组展示当前顺序，支持 ↑↓ 微调与「恢复默认排序」；调整后卡片列表即时同步。

- **ZCode 账号卡片标明登录渠道徽章（BigModel 国内版 / Z.ai 国际版）**：
  - 解决 ZCode 体系认知痛点：ZCode 客户端内分为国内智谱平台（BigModel，绑定 Coding Plan）与国际平台（Z.ai，绑定 Start Plan / 赠送额度）。
  - 账号卡片在产品名旁根据凭据类型直观标出 **`BigModel`**（国内版）或 **`Z.ai`**（国际版），双登录账号标明 **`Z.ai + BigModel`**，彻底消除切换账号后因渠道不符导致「未登录」的困惑。

### 🔒 安全加固

- **Windows 本地 DPAPI 解密防杀软误报升级（改用 `-EncodedCommand`）**：
  - **背景**：Windows Defender、火绒等杀毒软件具备严格的「命令行启发式（CommandLine Heuristic）」审计规则。直接在子进程命令参数中明文传入 `[ProtectedData]::Unprotect` 会直接命中窃密木马（InfoStealer）特征并触发拦截（报毒阻断导致子进程权限被拒绝）。
  - **修复**：将所有 PowerShell 解密脚本在 Node 内存中即时编译为 UTF-16LE 并转为 Base64 密文，通过官方标准的 `-EncodedCommand` 参数传递，敏感数据走 stdin 管道输入。系统命令行不再包含任何明文字符串，彻底根除杀软误报。
- **DNS 重绑定防御范围扩展**：
  - 针对非 loopback 监听（如监听 `0.0.0.0` 用于 NAS 或局域网环境）且未设置访问密钥的部署场景，Host 头校验扩展到本机全部网卡 IP（IPv4 / IPv6）与主机名白名单，恶意网页无法再通过解析指向内网的域名绕过同源检查。
- **彻底移除 `?key=` 查询参数传密**：
  - 守护进程访问密钥只接受 `x-qd-key` 请求头，不再支持 URL Query 传密，避免密码明文落入反代日志、浏览器历史与系统访问日志中。
- **桌面版验证码窗口内联脚本防护**：
  - 阿里云验证码 SDK 注入模板中对服务端下发的动态配置做 `\u003c` 实体转义，杜绝由于配置内容包含 `</script>` 引发的跨站或闭合逃逸风险。
- **UMID 设备身份组件下载防投毒**：
  - 安装组件时 integrity 校验值必须匹配 npmjs 官方权威注册表；npmmirror 仅作为加速镜像源。当镜像版本与 npmjs 不一致时自动跳过镜像源，杜绝供应链投毒。
- **桌面版面板外链协议收敛**：
  - 桌面壳 `window.open` 拦截器仅放行 `https://` 协议，杜绝恶意或特殊 scheme 调用外部系统程序。

### 🐛 修复

- **ZCode 客户端切号后无法自动唤醒打开**：
  - 修复切号成功后仅关闭进程而未唤醒客户端的问题。桌面版切号后自动延迟 800ms（等待文件锁释放）后调用 `openZcodeClient` 重启客户端；网页端弹窗清晰提示用户打开客户端。
- **ZCode 切号导致「个人套餐未登录」的设置丢失问题**：
  - 逆向 ZCode 客户端 `app.asar` 定位到其套餐登录判定链：客户端经 `nPn` 枚举内置 Individual Coding Plan provider，用 `account-provider:<providerId>:identity` 读出该账号身份 ID，读不到即直接跳过 → 模型页显示「未登录」；随后才用 `account-provider:coding-plan:<providerId>:account:<identity>:api-key` 取密钥，并依赖 `provider_config.json` 的 `defaultModelSelection` 决定默认套餐。
  - 根因即此：`credentials.json` 缺少 `identity` 键、`provider_config.json` 无 `defaultModelSelection`，且切号时漏写 `setting.json`。现切号会按目标账号渠道（`zai` / `bigmodel`）自动补齐 `identity` 键、对齐 `config.json` 的 `builtin:*` 启用状态、`setting.json` 的 `modelProviderFamilySelectedKeys`，并把 `defaultModelSelection` 指向目标账号的 Coding Plan；`provider_config.json` 一并纳入快照生命周期。
- **ZCode 客户端版本探测阻塞事件循环（卡顿 20s+ 修复）**：
  - 原实现使用 `execFileSync` 同步查询 3 个注册表 Hive（每个超时 8s），在启动或首个请求到来时会锁死 Node 单线程事件循环数十秒。现改为异步 `execFile` + 缓存，并在调度器启动时后台预热。
- **桌面托盘「立即领取」在 401 鉴权失败时误报成功**：
  - 修复 `checkinNow()` 未校验 `res.ok`，当设置了访问密码时 401 响应会被默认当成「领取完成」弹窗通知的问题。
- **Qoder 客户端版本探测重复文件扫描消除**：
  - 消除同一次调用中连续两次触发 `detectQoderApps()` 导致的文件系统重复遍历。

### 🔧 工程与测试

- **单测用例扩充至 72 项全部通过**：
  - 新增 `test/mirasim.test.js`：覆盖 mirasim 凭据 AES-GCM 加解密往返、5h/7d 窗口配额归一化解析、`setting.json` 原子替换与配置保全。
  - 扩展 `test/zcode-local.test.js`：新增 `switchTo` 对 `setting.json`、`config.json` 与 `credentials.json` 三文件协同还原的断言。
  - 适配 `test/smoke.test.js`：更新非 loopback 监听 Host 校验用例、新增 mirasim 产品线注册与数据脱敏断言。
- **全仓语法与一致性门禁**：通过 `node --check` 语法检查，确保无语法与模块引用缺陷。

---

## [0.9.4] - 2026-09-27

### 🐛 修复
- 日志时间戳改用本机时区（原为 UTC+0，现跟随系统时区如 UTC+8）。
- 修复前端卡片删除账号无响应问题（`armed is not defined`）(#2)。

---

## [0.9.3] - 2026-09-26

### ✨ 新功能
- ZCode 客户端运行状态芯片（面板实时显示客户端是否运行）。
- 桌面版一键打开 ZCode 客户端。

### 🐛 修复
- 额度条 100% 时残留灰色尾段。

---

## [0.9.2] - 2026-09-26

### 🐛 修复
- 10Router 聚合视图按源数据口径显示：百分比额度显示 %，各行平等，不再被重置为绝对数字。
- 10Router 主额度行改分散对齐：名称靠左，数值与相对重置时间靠右。
- WorkBuddy 产品卡合并行防截断。
- CLI 文案统一为「领取」。

### 🔧 其他
- WorkBuddy 产品卡国内/国际合并为一行（领取 / 活跃 x/x（国内）· x/x（国际））。
- README 门面重构。

---

## [0.9.1] - 2026-09-25

### ✨ 新功能
- ZCode 自动轮询领取开关（默认关）。

### 🔧 其他
- ZCode 卡片不再显示任何徽标。

---

## [0.9.0] - 2026-09-25

### ✨ 新功能
- ZCode 活动领取自动轮询：每轮签到后自动查可领活动并领取。
- 桌面版隐藏窗口静默通过阿里云验证码。

### 🐛 修复
- WorkBuddy 页 innerHTML 汇总覆盖后 s-done 丢失，导致改名/切页报 textContent 空指针。
- store 原子写 rename 失败重试 + 兜底直写，修复 Windows 上 EPERM 导致的签到轮报错。

### 🔧 其他
- ZCode 代理地址可面板配置（优先于 HTTPS_PROXY 环境变量）。
- 仪表盘/详情页措辞按语义拆分：国内签到 / 国际活跃。
- 文案统一为「领鸡蛋」语义：Qoder / WorkBuddy 都叫领取，仅国际版叫保持活跃。
- KPI「活跃 x/x」改为小字副标。
- 汇总卡窗口额度多进度条。
- 设置加「隐藏 0/无额度汇总卡」。
- 胶囊徽章去类型背景色。
- 10Router 全部视角去掉「最早到期」；隐藏项不出现在标签；单连接卡周/月额度默认带进度条。

---

## [0.8.0] - 2026-09-24

### ✨ 新功能
- npm 包发布渠道（`creditdaddy`）。
- macOS 桌面版构建（dmg + zip，Apple Silicon 与 Intel 双架构）。
- 10Router 健康状态显示（/api/health：正常/异常/驱动降级）。
- 10Router 供应商标签页视图：「全部」按供应商汇总成卡，标签页看单连接明细。
- WorkBuddy 国际版「活跃领取」签到。

### 🐛 修复
- macOS 构建要求 ≥512 图标（升级为 1024x1024）。
- ZCode billing 版本跟随本机客户端（3001 修复）。
- ZCode 客户端当前账号按 uid+email 识别。

### 🔧 其他
- 10Router 卡片对齐账号主卡版式；积分包按系列聚合。
- 10Router 额度行对齐三档水位条 + 相对重置标签。
- 10Router 卡片默认只显示主额度，其余收进摘要（明细可展开）。
- ZCode 出口可切「代理优先」并自动回退。

---

## [0.7.0] - 2026-09-24

### ✨ 新功能
- ZCode 活动领取（preview → claim + 面板阿里云验证码）。
- ZCode 卡片显示套餐权益额度。

### 🐛 修复
- ZCode 强制切换先关闭客户端（防止内存旧登录覆盖回文件）。

---

## [0.6.0] - 2026-09-24

### ✨ 新功能
- 10Router 集成（供应商额度卡片 + 用量自动同步）。
- 飞牛 fnOS 窗口版 fpk（桌面多窗口模式）。
- WorkBuddy/CodeBuddy 及 ZCode 浏览器登录授权与自动入库。

### 🐛 修复
- fnOS 安装向导设置面板访问密码；面板 401 时自动重新提示输入。

---

## [0.5.0] - 2026-09-24

### ✨ 新功能
- Qoder 国际版在 fnOS/Linux 上通过「设备身份组件（UMID）」实现免客户端签到。
- 飞牛 fnOS 双桌面入口（新标签页 + fnOS 独立窗口）；页内原生交互对话框。

---

## [0.4.0] - 2026-09-23

### ✨ 新功能
- 接入 ZCode 账号管理：本地解密 `~/.zcode/v2/credentials.json` 的 `enc:v1:` AES-256-GCM 凭据，Token 绝不出机。
- 桌面版内置隐私（无痕）登录窗口：隔离一次性 session，不污染系统浏览器 Cookie。

---

## [0.3.0] - 2026-09-23

### ✨ 新功能
- **项目更名为 CreditDaddy**：数据目录自动从 `~/.qoderdaddy` 平滑迁移至 `~/.creditdaddy`（旧目录保留）。
- 接入 WorkBuddy（腾讯 CodeBuddy 系）账号管理与客户端热切换：本地读取 `%LOCALAPPDATA%\CodeBuddyExtension\Data\Public\auth\` 会话，支持国内版每日签到与国际版流式对话保持活跃。

---

## [0.2.0] - 2026-09-23

### ✨ 新功能
- Qoder 国际版每日签到支持（携带官方设备风控身份 Cosy-MachineToken）。
- 本机客户端一键导入：本地 DPAPI 解密 Qoder / Qoder CN 的 `auth.v1.dat` 凭据。
- 账号安全加密导出导入（兼容 10Router 的 `10router-oauth-secure-v1` 迁移标准）。
- 仪表盘与卡片式 UI、桌面托盘常驻。

---

## [0.1.0] - 2026-09-23

### ✨ 新功能
- 项目诞生（原名 **QoderDaddy**）：Qoder 多账号本地管理与每日积分自动签到助手。
- 本地守护进程架构（监听 127.0.0.1，Host/Origin 校验防 DNS 重绑定与 CSRF，数据全留本机）。
- Electron 桌面版外壳（Windows 托盘常驻）与飞牛 fnOS 应用包（fpk）支持。
- Qoder PKCE 设备码登录与本机 IDE 凭据扫描。

