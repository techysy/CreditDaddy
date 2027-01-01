/**
 * 面板窗口的 preload — 只暴露一个能力：在隐私（无痕）会话里打开一个授权/登录页面。
 *
 * 用途：Qoder / 未来其他产品的网页登录，有时需要绕开系统默认浏览器里已登录的账号（选账号页面
 * 会默认带出已登录身份），或者不想让登录页的 Cookie 混进日常浏览的浏览器里。
 * contextIsolation 下面板拿到的只是这一个函数，不能访问 Node/Electron 的其它能力。
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('creditdaddy', {
  /**
   * @param {string} url 必须是 https:// 开头
   * @param {{persistKey?: string}} [opts] persistKey='cookie-site-<id>' → 持久登录分区
   *   （本窗登录一次，下一轮捕获/重探复用会话免二次登录）；'cookie-site-<id>-s<N>'（N 2~9）
   *   → 该站点的第 N 个会话槽（Chrome 多 profile 式多登录池并存）；缺省 = 一次性隐私窗。
   * @returns {Promise<{ok: boolean, error?: string}>}
   */
  openAuthWindow: (url, opts) => ipcRenderer.invoke('open-auth-window', String(url || ''), opts),
  /** 抹掉某站点持久登录分区的存储（「清除已存会话」）@returns {Promise<{ok: boolean, error?: string}>} */
  clearCookieSiteSession: (persistKey) => ipcRenderer.invoke('clear-cookie-site-session', String(persistKey || '')),
  /** Google 会话槽状态探针（slot 1-6）：{ ok, cookieCount, hasSession } @returns {Promise<object>} */
  googleSlotState: (slot) => ipcRenderer.invoke('google-slot-state', Number(slot) || 1),
  /** 打开本机 ZCode 客户端 @returns {Promise<{ok: boolean, error?: string}>} */
  openZcodeClient: () => ipcRenderer.invoke('open-zcode-client'),
  /** 打开本机 mirasim 客户端 @returns {Promise<{ok: boolean, error?: string}>} */
  openMirasimClient: () => ipcRenderer.invoke('open-mirasim-client'),
  /** 打开本机妙手（美团 CatPaw）客户端 @returns {Promise<{ok: boolean, error?: string}>} */
  openCatpawClient: () => ipcRenderer.invoke('open-catpaw-client'),
  /** 打开本机 Trae 客户端（variant: 'cn' 国内版 Trae CN / 'intl' 国际版 Trae；缺省国内版优先）@returns {Promise<{ok: boolean, error?: string}>} */
  openTraeClient: (variant) => ipcRenderer.invoke('open-trae-client', variant ? String(variant) : undefined),
  /** 打开本机 Qoder 客户端（按渠道：qoder / qoder-cn）@returns {Promise<{ok: boolean, error?: string}>} */
  openQoderClient: (provider) => ipcRenderer.invoke('open-qoder-client', String(provider || 'qoder')),
  /** 打开本机千问办公客户端（按渠道：qwenwork 国际版 / qwenwork-cn 国内版）@returns {Promise<{ok: boolean, error?: string}>} */
  openQwenworkClient: (provider) => ipcRenderer.invoke('open-qwenwork-client', String(provider || 'qwenwork-cn')),
  openDoubaoClient: () => ipcRenderer.invoke('open-doubao-client'),
  /** 打开本机 MiniMax Code 客户端 @returns {Promise<{ok: boolean, error?: string}>} */
  openMiniMaxClient: () => ipcRenderer.invoke('open-minimax-client'),
  /** 打开本机 Loomy 客户端 @returns {Promise<{ok: boolean, error?: string}>} */
  openLoomyClient: () => ipcRenderer.invoke('open-loomy-client'),
  /** 打开本机 DuMate 百度搭子客户端 @returns {Promise<{ok: boolean, error?: string}>} */
  openDuMateClient: () => ipcRenderer.invoke('open-dumate-client'),
  /** 打开本机 QuWork（人人租 QurWork）客户端 @returns {Promise<{ok: boolean, error?: string}>} */
  openQuworkClient: () => ipcRenderer.invoke('open-quwork-client'),
  /** 打开本机 AutoClaw（智谱澳龙）客户端 @returns {Promise<{ok: boolean, error?: string}>} */
  openAutoclawClient: () => ipcRenderer.invoke('open-autoclaw-client'),
  /** 打开本机 LobsterAI（有道龙虾）客户端 @returns {Promise<{ok: boolean, error?: string}>} */
  openLobsteraiClient: () => ipcRenderer.invoke('open-lobsterai-client'),
  /** 打开本机 Antigravity（反重力）客户端 @returns {Promise<{ok: boolean, error?: string}>} */
  openAntigravityClient: () => ipcRenderer.invoke('open-antigravity-client'),
  /** 打开本机办公小浣熊（商汤小浣熊）客户端 @returns {Promise<{ok: boolean, error?: string}>} */
  openXiaohuanxiongClient: () => ipcRenderer.invoke('open-xiaohuanxiong-client'),
  /** 打开本机 WorkBuddy 客户端（flavor: 'cn' 国内版 WorkBuddy / 'intl' 国际版 WorkBuddyAI）@returns {Promise<{ok: boolean, error?: string}>} */
  openWorkbuddyClient: (flavor) => ipcRenderer.invoke('open-workbuddy-client', String(flavor || 'cn')),
  /** 打开本机 CodeBuddy IDE（flavor: 'cn' 国内版 CodeBuddy CN / 'intl' 国际版 CodeBuddy）@returns {Promise<{ok: boolean, error?: string}>} */
  openCodebuddyIdeClient: (flavor) => ipcRenderer.invoke('open-codebuddy-ide-client', String(flavor || 'cn')),
  /** 重启 CreditDaddy 应用 @returns {Promise<{ok: boolean, error?: string}>} */
  restartApp: () => ipcRenderer.invoke('app-restart'),
  /** 简要更新日志（解析随包 CHANGELOG.md 的最近几个版本） */
  changelogBrief: () => ipcRenderer.invoke('changelog-brief'),
  /** 检查更新（面板内弹窗）：状态查询 / 触发检查 / 主按钮动作 / 打开 Releases / 状态推送 */
  update: {
    state: () => ipcRenderer.invoke('update-state'),
    check: () => ipcRenderer.invoke('update-check'),
    install: () => ipcRenderer.invoke('update-install'),
    /** 打开独立更新窗（主窗口卡死时这条通道仍可用） */
    openWindow: () => ipcRenderer.invoke('update-open-window'),
    /** 查询独立更新窗当前是否可见（主窗遮罩防卡死校对） */
    isWindowOpen: () => ipcRenderer.invoke('update-window-open'),
    openReleases: () => ipcRenderer.invoke('update-open-releases'),
    onState: (cb) => { const l = (_e, s) => cb(s); ipcRenderer.on('update:state', l); return () => ipcRenderer.removeListener('update:state', l); },
    onWindowOpen: (cb) => { const l = (_e, open) => cb(Boolean(open)); ipcRenderer.on('update:win-open', l); return () => ipcRenderer.removeListener('update:win-open', l); },
    onChangelogOpen: (cb) => { const l = () => cb(); ipcRenderer.on('changelog:open', l); return () => ipcRenderer.removeListener('changelog:open', l); },
  },
  /** 打开外部 URL（捐赠按钮） */
  shellOpen: (url) => ipcRenderer.invoke('shell-open-external', url),
  /** Loomy 微信扫码：在内置授权窗打开并保留 opener（主进程拦截回调，绕开官网 postMessage 的 origin 不匹配） */
  openLoomyWechatQr: (url) => ipcRenderer.invoke('loomy-wechat-qr-open', String(url || '')),
  /** 主进程收到官网回调 URL 后推来的 {code,state} */
  onLoomyWechatBinding: (cb) => { const l = (_e, p) => cb(p); ipcRenderer.on('loomy:wechat-binding', l); return () => ipcRenderer.removeListener('loomy:wechat-binding', l); },
  openChangelogBrief: () => ipcRenderer.invoke('open-changelog-brief'),
  /** cookie 站点捕获成功（issue #23：桌面壳收割完成通知），cb({site, name}) */
  onCookieCaptured: (cb) => { const l = (_e, p) => cb(p); ipcRenderer.on('cookie-site:captured', l); return () => ipcRenderer.removeListener('cookie-site:captured', l); },
  /** Qoder 网页会话收割绑定完成（cb({bound})）：面板「缺网页会话」徽章即时消失 */
  onQoderWebSessionBound: (cb) => { const l = (_e, p) => cb(p); ipcRenderer.on('qoder-web-session:bound', l); return () => ipcRenderer.removeListener('qoder-web-session:bound', l); },
  /** 桌面壳隐藏系统标题栏模式（win32/linux: 'overlay'，darwin: 'inset'）；浏览器模式无此字段 */
  titleBarMode: process.platform === 'darwin' ? 'inset' : 'overlay',
  /** 把面板当前生效的主题推给桌面壳（验证码窗等壳内小窗按它渲染，和面板同一套视觉） */
  setUiTheme: (theme) => ipcRenderer.send('ui:theme', String(theme || '')),
  /** 打开本机数据目录（设置 → 备份与数据） */
  openDataDir: () => ipcRenderer.invoke('open-data-dir'),
  /** 读取开机自启状态（与托盘菜单同源） */
  getAutoLaunch: () => ipcRenderer.invoke('get-auto-launch'),
  /** 切换开机自启（与托盘菜单同源） */
  setAutoLaunch: (enabled) => ipcRenderer.invoke('set-auto-launch', Boolean(enabled)),
});
