/**
 * ZCode（智谱 GLM / Z.ai）API 客户端 — 额度查询。协议移植自 zcode-switch（MIT）src-tauri/src/quota.rs。
 *
 *   GET https://open.bigmodel.cn/api/monitor/usage/quota/limit      Coding Plan 窗口额度（提示次数 / 使用时长）
 *   GET https://open.bigmodel.cn/api/biz/subscription/list          当前订阅（套餐名 / 到期）
 *   GET https://zcode.z.ai/api/v1/zcode-plan/billing/balance        Start Plan / Z.ai 渠道余额
 * 以上都是 ZCode 客户端自身调用的官方接口；鉴权 token 在多个候选里依次尝试：
 *   config.json 中 coding-plan provider 的 apiKey → zcodejwttoken → oauth:<provider>:access_token
 *
 * 活动领取（同样移植自 zcode-switch claim.rs）：
 *   GET  https://zcode.z.ai/api/v1/zcode-plan/billing/preview  可领取的活动套餐列表
 *   POST https://zcode.z.ai/api/v1/zcode-plan/billing/claim    领取（需 X-Aliyun-Captcha-Verify-Param，验证码在面板里跑）
 *   GET  https://zcode.z.ai/api/v1/client/configs              data.configs.captcha：验证码 sceneId / prefix / region
 * ZCode 没有“每日签到”，providers.js 中 ZCode 不提供 checkin。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { PassThrough } from 'node:stream';
import { execFile } from 'node:child_process';
import { FETCH_TIMEOUT_MS } from './constants.js';
import { defaultSecret, safeDecrypt, decryptJsonOpt, prefetchOsKey } from './zcrypto.js';
import { customExeCandidates } from './clientDirs.js';
import { ensureVirtualDeviceMid } from './zcodeLocal.js';

const QUOTA_LIMIT_URL = 'https://open.bigmodel.cn/api/monitor/usage/quota/limit';
const SUBSCRIPTION_URL = 'https://open.bigmodel.cn/api/biz/subscription/list';
const BILLING_BALANCE_URL = 'https://zcode.z.ai/api/v1/zcode-plan/billing/balance';
const BILLING_PREVIEW_URL = 'https://zcode.z.ai/api/v1/zcode-plan/billing/preview';
const BILLING_CLAIM_URL = 'https://zcode.z.ai/api/v1/zcode-plan/billing/claim';
const CLIENT_CONFIGS_URL = 'https://zcode.z.ai/api/v1/client/configs';
// 与 zcode-switch 一致：billing 类接口对客户端版本有校验（版本过低直接 3001 parameter error），
// 所以优先上报本机已安装 ZCode 的版本（注册表读取），没有客户端时退回兜底值。
const APP_VERSION_FALLBACK = '3.14.3';
let appVersionCache = null;
let appVersionPromise = null;

/** 读注册表拿本机已安装 ZCode 的版本（单 hive，失败返回空串） */
function queryUninstallHive(hive) {
  return new Promise((resolve) => {
    execFile('reg', ['query', hive, '/s'], { encoding: 'utf8', windowsHide: true, timeout: 8000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => resolve(err ? '' : String(stdout)));
  });
}

async function detectAppVersion() {
  if (process.platform !== 'win32') return null;
  for (const hive of [
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ]) {
    const out = await queryUninstallHive(hive);
    const m = out.match(/ZCode[^\r\n]*\r?\n(?:.*\r?\n)*?\s*DisplayVersion\s+REG_SZ\s+([\d.]+)/)
      || out.match(/DisplayName\s+REG_SZ\s+ZCode[^\r\n]*[\s\S]{0,400}?DisplayVersion\s+REG_SZ\s+([\d.]+)/);
    if (m) return m[1];
  }
  return null;
}

/** 客户端版本号（异步：注册表枚举较慢，不能在请求处理里同步执行阻塞事件循环） */
export function zcodeAppVersion() {
  if (appVersionCache) return Promise.resolve(appVersionCache);
  if (!appVersionPromise) {
    appVersionPromise = detectAppVersion()
      .catch(() => null)
      .then((v) => { appVersionCache = v || APP_VERSION_FALLBACK; return appVersionCache; });
  }
  return appVersionPromise;
}

/** 启动时预热版本探测（调度器调用），首个真实请求前缓存即可就绪 */
export function warmZcodeAppVersion() {
  zcodeAppVersion().catch(() => {});
  zcodePlanVersion().catch(() => {});
  // OS Key（enc:v2:os 凭据解密主密钥）同款预热：resolveOsKey 同步路径已绝不 spawn
  // （2026-11-30 卡死事故），密钥靠这里 + 各异步入口的 prefetchOsKey 落缓存
  prefetchOsKey().catch(() => {});
}

/** 异步入口统一守门：先确保 OS Key 在缓存里（已命中/在途/冷却中直接回，不重复开）。
 *  账号快照都来自本机 live 凭据（zcodeLocal.liveToAccount），路径即默认 ~/.zcode/v2/credentials.json。 */
async function ensureOsKeyReady() {
  await prefetchOsKey().catch(() => {});
}
/** 测试用：重置版本探测缓存 */
export function _resetAppVersionCache(v) { appVersionCache = v || null; appVersionPromise = null; }

// ── plan 补全端点的版本指纹（与 billing 链的三段版本是两套口径，别混用）──
// 实测（2026-11-28，zcode.z.ai/api/v1/zcode-plan/anthropic/v1/messages）：
//   X-ZCode-App-Version 与 User-Agent 里的版本任一处报三段 → 3.14.3 = HTTP 200 空信封
//   （{"code":0,"msg":"","logid"}，无任何内容帧，客户端只会报 StreamNoEventsError）；
//   4.0.0 = 405 code 3012 硬拒。报四段 build 版本（= 客户端 exe 的 PE ProductVersion，
//   4.0.0.10870）或不发版本头（UA 用客户端内置兜底 ZCode/unknown）→ 真 SSE。
//   billing 链不受此限：带 X-Device-Mid 时三段/四段都通（3001 是缺 mid，不是版本）。
// 注册表 DisplayVersion 只有三段（4.0.0），发出去就是 3012——所以这里只认 exe 的
// PE 四段版本，探不到就整体不发版本头，绝不回退任何写死的三段值。
let planVersionBox = null; // { v: string|null }；null box = 未解析
let planVersionPromise = null;
let planVersionProbe = null; // 测试注入：async (exePath) => 版本串（空串 = 读不到）

function planExeCandidates() {
  // 自定义安装目录优先（2026-11-30 通用机制）：装在 D:/E: 盘的客户端版本指纹不再失明
  const custom = customExeCandidates('zcode').filter((p) => { try { return fs.existsSync(p); } catch { return false; } });
  if (custom.length) return custom;
  if (process.platform !== 'win32') return [];
  const out = [];
  if (process.env.LOCALAPPDATA) out.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'ZCode', 'ZCode.exe'));
  if (process.env.ProgramFiles) out.push(path.join(process.env.ProgramFiles, 'ZCode', 'ZCode.exe'));
  return out;
}

function powershellProductVersion(exe) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-Command', `(Get-Item -LiteralPath "${exe}").VersionInfo.ProductVersion`],
      { encoding: 'utf8', windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024 },
      (err, stdout) => resolve(err ? '' : String(stdout).trim()));
  });
}

async function detectPlanBuildVersion() {
  const read = planVersionProbe || powershellProductVersion;
  for (const exe of planExeCandidates()) {
    let v = '';
    try { v = await read(exe); } catch { v = ''; }
    // 只认四段 build 版本；三段（注册表形态）绝不外发——上游见三段 4.x 直接 3012
    if (/^\d+\.\d+\.\d+\.\d+$/.test(String(v).trim())) return String(v).trim();
  }
  return null;
}

/** plan 补全指纹版本：exe PE 四段版本；探不到返回 null（调用方应省略版本头） */
export function zcodePlanVersion() {
  if (planVersionBox) return Promise.resolve(planVersionBox.v);
  if (!planVersionPromise) {
    planVersionPromise = detectPlanBuildVersion()
      .catch(() => null)
      .then((v) => { planVersionBox = { v: v || null }; return planVersionBox.v; });
  }
  return planVersionPromise;
}
/** 测试用：重置 plan 版本缓存（传 undefined 回到未解析态；传值/null 直接定死） */
export function _resetPlanVersionCache(v) { planVersionBox = v === undefined ? null : { v: v || null }; planVersionPromise = null; }
/** 测试用：注入 PE 版本读取器（代替 PowerShell 探测） */
export function _setPlanVersionProbeForTests(fn) { planVersionProbe = typeof fn === 'function' ? fn : null; }

// ── HTTP 出口：直连优先 / 代理优先（可切换），任一路成功即返回 ──
// 代理地址：优先用面板里保存的 proxyUrl（zcode-net.json，0600），没有则退回 HTTPS_PROXY 环境变量

function codeHome() {
  return process.env.CREDITDADDY_HOME || process.env.QODERDADDY_HOME || path.join(os.homedir(), '.creditdaddy');
}
const NET_PREFS_FILE = () => path.join(codeHome(), 'zcode-net.json');

let netPrefCache = null;
function netPref() {
  if (netPrefCache) return netPrefCache;
  try {
    const j = JSON.parse(fs.readFileSync(NET_PREFS_FILE(), 'utf8'));
    netPrefCache = {
      proxyFirst: j.proxyFirst === true,
      proxyUrl: typeof j.proxyUrl === 'string' && j.proxyUrl.trim() ? j.proxyUrl.trim() : null,
      autoClaim: j.autoClaim === true,
      autoClaimUntil: Number.isFinite(j.autoClaimUntil) ? j.autoClaimUntil : null,
      claimIntervalMin: Number.isFinite(j.claimIntervalMin) ? Number(j.claimIntervalMin) : null,
      claimWindowMin: Number.isFinite(j.claimWindowMin) ? Number(j.claimWindowMin) : null,
      dailyPlanEnabled: j.dailyPlan?.enabled === true,
      dailyPlanHour: Number.isFinite(j.dailyPlan?.hour) ? Math.round(j.dailyPlan.hour) : null,
      dailyPlanMinute: Number.isFinite(j.dailyPlan?.minute) ? Math.round(j.dailyPlan.minute) : null,
      dailyPlanLastDay: typeof j.dailyPlan?.lastRunDay === 'string' ? j.dailyPlan.lastRunDay : null,
      dailyPlanWeek: Array.isArray(j.dailyPlan?.week) ? j.dailyPlan.week : null,
      // 办公小浣熊每日定时签到（独立于 ZCode 计划；同一份 zcode-net.json，各管各的）
      xhxPlanEnabled: j.xhxPlan?.enabled === true,
      xhxPlanTime: typeof j.xhxPlan?.time === 'string' ? j.xhxPlan.time : null,
      xhxPlanLastDay: typeof j.xhxPlan?.lastRunDay === 'string' ? j.xhxPlan.lastRunDay : null,
    };
  } catch { netPrefCache = { proxyFirst: false, proxyUrl: null, autoClaim: false, autoClaimUntil: null, claimIntervalMin: null, claimWindowMin: null, dailyPlanEnabled: false, dailyPlanHour: null, dailyPlanMinute: null, dailyPlanLastDay: null, dailyPlanWeek: null, xhxPlanEnabled: false, xhxPlanTime: null, xhxPlanLastDay: null }; }
  return netPrefCache;
}
function writeNetPref(p) {
  netPrefCache = p;
  fs.mkdirSync(codeHome(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(NET_PREFS_FILE(), JSON.stringify({
    proxyFirst: p.proxyFirst, proxyUrl: p.proxyUrl, autoClaim: p.autoClaim, autoClaimUntil: p.autoClaimUntil || null,
    claimIntervalMin: p.claimIntervalMin ?? null, claimWindowMin: p.claimWindowMin ?? null,
    dailyPlan: {
      enabled: p.dailyPlanEnabled === true,
      hour: p.dailyPlanHour ?? 8,
      minute: p.dailyPlanMinute ?? 0,
      ...(Array.isArray(p.dailyPlanWeek) ? { week: p.dailyPlanWeek } : {}),
      lastRunDay: p.dailyPlanLastDay || null,
    },
    xhxPlan: {
      enabled: p.xhxPlanEnabled === true,
      time: p.xhxPlanTime || '09:00',
      lastRunDay: p.xhxPlanLastDay || null,
    },
  }, null, 2), { mode: 0o600 });
}
export function proxyFirst() { return netPref().proxyFirst; }
export function proxyUrl() { return netPref().proxyUrl; }
/** 活动自动轮询领取开关（默认关：活动期前再开） */
export function autoClaimEnabled() {
  const p = netPref();
  if (p.autoClaim && p.autoClaimUntil && Date.now() >= p.autoClaimUntil) {
    writeNetPref({ ...p, autoClaim: false, autoClaimUntil: null });
    return false;
  }
  return p.autoClaim;
}
export function autoClaimUntil() { return autoClaimEnabled() ? netPref().autoClaimUntil : null; }
export function setAutoClaimEnabled(v) {
  writeNetPref({ ...netPref(), autoClaim: v === true, autoClaimUntil: null });
}
export function enableAutoClaimFor(durationMs) {
  const duration = Number(durationMs);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('自动领取时长无效');
  writeNetPref({ ...netPref(), autoClaim: true, autoClaimUntil: Date.now() + duration });
}

// ── 自动领取计划：轮询周期 / 单次运行时长（用户可在面板弹窗里改，落 zcode-net.json） ──

/** 轮询周期（分钟）。默认 2，可配 1–720 */
export function claimIntervalMin() {
  const raw = netPref().claimIntervalMin;
  if (raw === null || raw === undefined) return 2;
  const n = Math.round(Number(raw));
  return Number.isFinite(n) && n >= 1 && n <= 720 ? n : 2;
}
export function setClaimIntervalMin(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 1 || n > 720) throw new Error('轮询周期需在 1–720 分钟之间');
  writeNetPref({ ...netPref(), claimIntervalMin: n });
}

/** 单次运行时长（分钟）。默认 60；0 = 一直运行直到手动关闭 */
export function claimWindowMin() {
  const raw = netPref().claimWindowMin;
  if (raw === null || raw === undefined) return 60;
  const n = Math.round(Number(raw));
  if (n === 0) return 0;
  return n >= 5 && n <= 1440 ? n : 60;
}
export function setClaimWindowMin(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 0 || n > 1440 || (n > 0 && n < 5)) throw new Error('运行时长需为 0（一直运行）或 5–1440 分钟');
  writeNetPref({ ...netPref(), claimWindowMin: n });
}

// ── 每日定时计划：每天 HH:MM 到点自动开启一轮「自动领取计划」窗口（复用轮询周期/运行时长）──
// 动机：活动包由服务端在每日 0 点左右刷新放出，用户想让机器在每天早上 8 点自动开始轮询，
// 而不是每天手动点一次「保存并启用」。计划本身落 zcode-net.json（0600），重启后仍生效。
// 防重跑：lastRunDay 记业务日（本地日历日），一天只触发一次；手动停用不受影响——
// 计划到点会重新拉起窗口，用户手动关掉的是「这一轮」，第二天计划照常。
// 按周几排（2026-11-22 用户口径）：周末集成在 WEEKEND BUILD 活动里不用排，工作日每天
// 一刻——周一~周四 20:00、周五 22:00。dailyPlanWeek[0..6] = 周一..周日，null = 该日不排；
// 老配置（只有 dailyPlanHour/Minute）迁移为七天同刻，行为不变。

/** 'H:MM'/'HH:MM' → 当日分钟数；空/非法 → null */
export function weekSlotMinutes(t) {
  if (t === null || t === undefined || t === '') return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t).trim());
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

const fmtSlot = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** 周计划下一次触发时刻（纯函数，测试可直接驱动）：从 startMs 起往后扫 8 天，
 *  week[0..6] = 周一..周日 的 'HH:MM'（null = 该日不排）。只返回严格未来的槽位
 *  （今天已过点的不算——补跑由时钟的 1h 钳制唤醒 + due 判定兜住，见 checkin.js）。
 *  七天全没排 → null。 */
export function nextWeeklyPlanRunAt(startMs, week) {
  const d = new Date(startMs);
  for (let k = 0; k < 8; k++) {
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate() + k);
    const min = weekSlotMinutes(week?.[(day.getDay() + 6) % 7]);   // JS getDay 周日=0，week 按周一=0
    if (min === null) continue;
    const at = day.getTime() + min * 60_000;
    if (at >= startMs) return at;
  }
  return null;
}

/** 每日计划配置。hour/minute 是 legacy 字段（0–23 / 0–59，默认 8:00）——仅作老版本
 *  回读兼容与「未设 week 时」的七天同刻迁移源；enabled 默认关 */
export function dailyClaimPlan() {
  const p = netPref();
  const hour = Number.isFinite(p.dailyPlanHour) && p.dailyPlanHour >= 0 && p.dailyPlanHour <= 23 ? p.dailyPlanHour : 8;
  const minute = Number.isFinite(p.dailyPlanMinute) && p.dailyPlanMinute >= 0 && p.dailyPlanMinute <= 59 ? p.dailyPlanMinute : 0;
  const legacy = fmtSlot(hour * 60 + minute);
  const week = Array.isArray(p.dailyPlanWeek) && p.dailyPlanWeek.length === 7
    ? p.dailyPlanWeek.map((t) => {
        const min = weekSlotMinutes(t);
        return min === null ? null : fmtSlot(min);
      })
    : Array(7).fill(legacy);
  return { enabled: p.dailyPlanEnabled === true, hour, minute, week, lastRunDay: p.dailyPlanLastDay };
}
export function setDailyClaimPlan({ enabled, hour, minute, week } = {}) {
  const cur = dailyClaimPlan();
  let h = cur.hour;
  let m = cur.minute;
  if (hour !== undefined) {
    const n = Math.round(Number(hour));
    if (!Number.isFinite(n) || n < 0 || n > 23) throw new Error('计划时间的小时需在 0–23 之间');
    h = n;
  }
  if (minute !== undefined) {
    const n = Math.round(Number(minute));
    if (!Number.isFinite(n) || n < 0 || n > 59) throw new Error('计划时间的分钟需在 0–59 之间');
    m = n;
  }
  let weekOut;
  if (week !== undefined) {
    if (!Array.isArray(week) || week.length !== 7) throw new Error('周计划需为 7 项（周一..周日），每项 null 或 HH:MM');
    weekOut = week.map((t) => {
      if (t === null || t === '') return null;
      const min = weekSlotMinutes(t);
      if (min === null) throw new Error('周计划时间格式需为 HH:MM（00:00–23:59）');
      return fmtSlot(min);
    });
  }
  writeNetPref({
    ...netPref(),
    dailyPlanEnabled: enabled !== undefined ? enabled === true : cur.enabled,
    dailyPlanHour: h,
    dailyPlanMinute: m,
    ...(weekOut ? { dailyPlanWeek: weekOut } : {}),
    dailyPlanLastDay: cur.lastRunDay,
  });
}
/** 记录「业务日 <day> 已按计划跑过」（防同日重触发；重启后状态仍在文件里） */
export function markDailyClaimRan(day) {
  writeNetPref({ ...netPref(), dailyPlanLastDay: String(day || '') });
}

// ── 办公小浣熊每日定时签到（1.9.0，用户口径）：每天 HH:MM 到点自动跑一轮小浣熊签到 ──
// 上游每日积分签到强制阿里云滑块：到点由桌面壳隐藏窗口静默过验证（需人工时弹窗），
// 用户挑「电脑前的时间」（早上 9 点或下班后 20 点）设一个时刻即可。计划落 zcode-net.json
// 的 xhxPlan 段，与 ZCode 的 dailyPlan 互不影响；防重跑同 dailyPlan（lastRunDay = 本地日历日）。
/** 小浣熊每日定时计划（enabled 默认关，time 默认 09:00） */
export function xhxDailyPlan() {
  const p = netPref();
  const min = weekSlotMinutes(p.xhxPlanTime);
  const time = min === null ? '09:00' : fmtSlot(min);
  return { enabled: p.xhxPlanEnabled === true, time, lastRunDay: p.xhxPlanLastDay };
}
export function setXhxDailyPlan({ enabled, time } = {}) {
  const cur = xhxDailyPlan();
  let nextTime = cur.time;
  if (time !== undefined && time !== null && time !== '') {
    const min = weekSlotMinutes(time);
    if (min === null) throw new Error('小浣熊定时签到的时刻格式需为 HH:MM（00:00–23:59）');
    nextTime = fmtSlot(min);
  }
  writeNetPref({
    ...netPref(),
    xhxPlanEnabled: enabled !== undefined ? enabled === true : cur.enabled,
    xhxPlanTime: nextTime,
    xhxPlanLastDay: cur.lastRunDay,
  });
}
/** 记录「本地日历日 <day> 已按计划跑过」（防同日重触发；重启后状态仍在文件里） */
export function markXhxDailyRan(day) {
  writeNetPref({ ...netPref(), xhxPlanLastDay: String(day || '') });
}
export function setProxyFirst(v) { writeNetPref({ ...netPref(), proxyFirst: v === true }); }
export function setProxyUrl(u) {
  const t = typeof u === 'string' ? u.trim() : '';
  if (t && !/^http:\/\/\S+/i.test(t)) throw new Error('目前只支持 http:// 代理地址');
  writeNetPref({ ...netPref(), proxyUrl: t || null });
}

const envProxy = () => process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || null;
/** 生效代理：面板保存的优先，其次环境变量 */
const effectiveProxy = () => proxyUrl() || envProxy();

/** 目标是否应绕过代理（loopback / NO_PROXY 后缀匹配） */
function proxyBypass(url) {
  const host = new URL(url).hostname.toLowerCase();
  if (host === '127.0.0.1' || host === 'localhost' || host === '::1' || host.endsWith('.local')) return true;
  for (const pat of (process.env.NO_PROXY || process.env.no_proxy || '').split(',')) {
    const p = pat.trim().toLowerCase();
    if (!p) continue;
    const sfx = p.startsWith('.') ? p.slice(1) : p;
    if (host === sfx || host.endsWith('.' + sfx)) return true;
  }
  return false;
}

/**
 * 经 HTTP 代理访问目标（纯 node 内置模块实现，保持核心零依赖）：
 * https 目标走 CONNECT 隧道 + TLS；http 目标走绝对 URI 转发。
 * 支持代理认证（URL 内嵌 user:password → Proxy-Authorization）。
 */
function connectTunnel(proxyUrl, target) {
  return new Promise((resolve, reject) => {
    const p = new URL(proxyUrl);
    const headers = {};
    if (p.username || p.password) {
      const auth = `${decodeURIComponent(p.username)}:${decodeURIComponent(p.password)}`;
      headers['Proxy-Authorization'] = `Basic ${Buffer.from(auth).toString('base64')}`;
    }
    const req = http.request({ host: p.hostname, port: Number(p.port) || 80, method: 'CONNECT', path: target, headers, timeout: 10000 });
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) { socket.destroy(); reject(new Error(`代理隧道失败（CONNECT ${res.statusCode}）`)); return; }
      // CONNECT 成功到 TLS 接管之间有个无人监听的窗口（await 让出微任务的那一拍）：代理此时
      // 断链，裸 socket 的 'error' 没有监听者 → 按未捕获异常掀翻进程（issue #72 同族）。
      // 兜住即可，不吞真实故障：TLS 层的错误仍会在 tlsSocket 上照常抛出给请求方。
      socket.on('error', () => {});
      resolve(socket);
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('连接代理超时')));
    req.end();
  });
}

async function fetchViaProxy(url, { method = 'GET', headers = {}, body = null, timeoutMs = 15000, signal = null } = {}) {
  const proxy = effectiveProxy();
  if (!proxy || !/^http:\/\//i.test(proxy)) throw new Error('没有可用的 http 代理（面板配置或 HTTPS_PROXY 环境变量）');
  const u = new URL(url);
  const p = new URL(proxy);
  const isHttps = u.protocol === 'https:';
  let requestOpts;
  if (isHttps) {
    const socket = await connectTunnel(proxy, `${u.hostname}:443`);
    const tlsSocket = tls.connect({ socket, servername: u.hostname });
    // issue #72 同一函数内的另一处隐患（报告者把 2026-10-05 那次崩溃归到这里）：
    // tls.connect() 只给底层裸 socket 挂了监听，tlsSocket 自己要到交给 https.request 那一刻
    // 才有监听者 —— 握手失败若落在这个交接窗口里就按 Unhandled 'error' event 掀翻守护进程。
    // 常驻空监听封住窗口（PR #73）；再改成 await 握手完成（PR #74）：握手失败按普通请求
    // 错误抛给调用方（fetchJsonRace 照常回退另一条路），且握手段从此被外部取消管住——
    // 此前 request 尚未创建，signal 与 timeout 都还没接上，黑洞代理能把整条调用链吊死。
    // 'error' 是广播语义：req 自己的错误路径照常走，请求该失败还是失败。
    tlsSocket.on('error', () => {});
    await new Promise((up, down) => {
      const off = () => { tlsSocket.removeListener('secureConnect', ok); tlsSocket.removeListener('error', fail); signal?.removeEventListener('abort', onAbort); };
      const ok = () => { off(); up(); };
      const fail = (e) => { off(); tlsSocket.destroy(); down(e); };
      const onAbort = () => fail(Object.assign(new Error('请求已取消'), { name: 'AbortError' }));
      tlsSocket.once('secureConnect', ok);
      tlsSocket.once('error', fail);
      if (signal) {
        if (signal.aborted) return fail(signal.reason || new Error('请求已取消'));
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
    requestOpts = {
      hostname: u.hostname, port: 443, path: u.pathname + u.search, method,
      headers: { ...headers, Host: u.host }, timeout: timeoutMs,
      createConnection: () => tlsSocket,
    };
  } else {
    requestOpts = {
      hostname: p.hostname, port: Number(p.port) || 80, path: url, method,
      headers: { ...headers, Host: u.host }, timeout: timeoutMs,
    };
  }
  return new Promise((resolve, reject) => {
    // request 的 timeout 是「无活动」超时：对端每 14 秒吐一个字节就能一直吊着请求不放。
    // 这里再补一个整条请求的墙钟上限，并接上外部 abort（客户端断开 / 上层取消）。
    const deadline = setTimeout(() => req.destroy(new Error('请求超时')), timeoutMs);
    const onAbort = () => req.destroy(Object.assign(new Error('请求已取消'), { name: 'AbortError' }));
    if (signal) {
      if (signal.aborted) { clearTimeout(deadline); reject(signal.reason || new Error('请求已取消')); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    const done = (fn, arg) => { clearTimeout(deadline); signal?.removeEventListener('abort', onAbort); fn(arg); };
    const req = (isHttps ? https : http).request(requestOpts, (res) => {
      // 流式转发：经代理的响应（含网关 SSE 补全）逐块到达，而不是整包收完才 resolve——
      // 此前代理优先模式下客户端在整个生成期间一个字节都收不到，首 token 超时必然误报
      const pass = new PassThrough();
      // 必须挂一个 'error' 监听：上游中途掐断时 pass.destroy(err) 会发 'error'（下一 tick），
      // 调用方若还没开始读 body，就没有监听者，Node 会按 Unhandled 'error' event
      // 直接把整个守护进程带走（#72：47860 停摆 19 小时）。读 body 的一方仍会从迭代里
      // 拿到这个错误——pass 已进入 errored 状态，body 读取照常 reject，调用方语义不变。
      pass.on('error', () => {});
      res.pipe(pass);
      res.on('error', (e) => pass.destroy(e));
      // close 在正常收尾与异常中断时都会触发；complete=false = 没收完就被掐
      // （abort/超时销毁 socket 后 res 不一定发 'error'）。deadline 也在这里才清：
      // 墙钟上限必须继续管住流式 body，与直连路径（AbortSignal 管到 body 结束）同口径
      res.on('close', () => {
        clearTimeout(deadline);
        signal?.removeEventListener('abort', onAbort);
        if (!res.complete) pass.destroy(new Error('连接中断'));
      });
      resolve(new Response(pass, { status: res.statusCode, headers: res.headers }));
    });
    req.on('error', (e) => done(reject, e));
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    if (body != null) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

/**
 * 统一出口：按「代理优先」开关决定请求顺序，首个成功的返回。
 * - 默认直连优先、代理兜底（无代理环境时等同纯直连，零行为变化）
 * - 代理优先适合直连不稳 / 被拦的网络
 * 返回 fetch Response；调用方按业务 code 自行判定（业务错误也算“成功送达”，不再回退）。
 */
// 测试可替换代理请求实现（生产代码不传）
let viaProxyImpl = null;
export function _setViaProxyForTests(fn) { viaProxyImpl = fn || null; }

/**
 * 组合多个 AbortSignal 成一个：任一源触发即 abort。
 * 与 AbortSignal.any 的区别——这里返回 { signal, releaseConnect }，releaseConnect()
 * 可摘掉 connectSignal 的转发监听：两段式超时里，响应头到达后连接段限时就该失效，
 * 但整墙钟（wallSignal）和外部取消（external）要继续管住流式 body。
 */
function combineSignals({ wallSignal, connectSignal, external }) {
  const ctrl = new AbortController();
  const onWall = () => ctrl.abort(wallSignal.reason);
  const onConnect = () => ctrl.abort(connectSignal.reason);
  const onExternal = () => ctrl.abort(external.reason);
  if (wallSignal.aborted) ctrl.abort(wallSignal.reason);
  else wallSignal.addEventListener('abort', onWall, { once: true });
  if (connectSignal && !ctrl.signal.aborted) {
    if (connectSignal.aborted) ctrl.abort(connectSignal.reason);
    else connectSignal.addEventListener('abort', onConnect, { once: true });
  }
  if (external && !ctrl.signal.aborted) {
    if (external.aborted) ctrl.abort(external.reason);
    else external.addEventListener('abort', onExternal, { once: true });
  }
  // 连接段成功后调用：只摘掉 connectSignal 的转发，墙钟与外部取消继续管住 body 流
  const releaseConnect = () => { connectSignal?.removeEventListener('abort', onConnect); };
  return { signal: ctrl.signal, releaseConnect };
}

/**
 * 直连 / 代理兜底的 fetch。可选 connectMs 启用两段式超时：
 *   - 拿到响应头前（DNS/TCP/TLS/首字节）限时 connectMs——上游黑洞挂死时几秒内
 *     就失败换下一条路，而不是吊满整个 timeoutMs（网关补全场景尤其重要）；
 *   - 拿到响应头后解除连接段限时，只保留 timeoutMs 整墙钟——流式补全可能合法地
 *     跑几分钟，不能因为「连接快、生成慢」被误杀。
 * 不传 connectMs 时退回单段 timeoutMs（旧行为，所有既有调用方不受影响）。
 */
export async function fetchJsonRace(url, { method = 'GET', headers = {}, body = null, timeoutMs = 15000, connectMs = null, signal = null, preferProxy = false, redirect = 'manual', directOnly = false } = {}) {
  // directOnly：强制直连、永不走代理。用于「响应按来源 IP 变化」的端点
  //（client/configs 的验证码 region 按出口 IP 下发 cn/sgp，region 与场景不匹配 → 验证恒失败）。
  // 集中出口仍归这里管：不设代理时行为不变，双路聚合报错也照常（issue #31 的教训不回退）。
  const useProxy = !directOnly && Boolean(effectiveProxy()) && !proxyBypass(url);
  const twoPhase = Number.isFinite(connectMs) && connectMs > 0 && connectMs < timeoutMs;
  // 超时信号必须每次尝试各建一个：共用一个的话，代理优先模式下第一条路吃完 timeoutMs，
  // 兜底那条就对着已触发的 signal 发请求，必定瞬间失败——「代理优先」就此形同虚设
  const makeAttempt = () => {
    const wallSignal = AbortSignal.timeout(timeoutMs);
    const connectSignal = twoPhase ? AbortSignal.timeout(connectMs) : null;
    const { signal: abortSignal, releaseConnect } = combineSignals({ wallSignal, connectSignal, external: signal });
    // redirect 默认 manual：follow 的 301/302 会把 POST 转 GET 丢 body、307 会把大 body 重放。
    const base = { method, headers: { ...headers }, ...(body != null ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}), signal: abortSignal, redirect };
    return {
      // 响应头到达 = 连接段成功：摘掉 connectSignal 转发，此后只有墙钟/外部取消能中断流
      direct: async () => { const r = await fetch(url, base); releaseConnect(); return r; },
      viaProxy: async () => {
        const r = viaProxyImpl
          ? await viaProxyImpl(url, { method, headers, body, timeoutMs, signal: abortSignal })
          : await fetchViaProxy(url, { method, headers, body, timeoutMs, signal: abortSignal });
        releaseConnect();
        return r;
      },
    };
  };
  // preferProxy：该域名按 IP 识别地区（如 qoder.com 国际版），配置了代理就该优先走代理、
  // 直连只作兜底——直连「成功返回 403 风控页」也算成功响应，走默认顺序永远不会轮到代理
  const order = useProxy
    ? (preferProxy || proxyFirst() ? ['viaProxy', 'direct'] : ['direct', 'viaProxy'])
    : ['direct'];
  // 双路都失败时聚合错误再抛：只抛最后一条会把「直连网络抖动」伪装成「代理挂了」
  // （或反之）——issue #31 面板只见 connect ECONNREFUSED 127.0.0.1:3213，看不到直连
  // 那条路到底发生了什么，排查方向直接被带偏
  const errs = [];
  for (const which of order) {
    const attempts = makeAttempt();
    try { return await attempts[which](); } catch (e) { errs.push([which, e]); }
  }
  if (errs.length > 1) {
    const detail = errs.map(([w, e]) => `${w === 'direct' ? '直连' : '代理'}: ${e?.message || e}`).join('；');
    const last = errs[errs.length - 1][1];
    // 优先在最后一条错误上改写 message（保留 err.code / instanceof，调用方判定不受影响）。
    // 但 AbortSignal.timeout / fetch 的 abort reason 是 DOMException——message 只有 getter，
    // 赋值会抛 TypeError 把真实网络错误整个吞掉（2026-10-30 ZCode 活动查询报
    // 「Cannot set property message」即此，真因被掩盖）。descriptor 不可写时退回包一层
    // 普通 Error，原始错误挂 cause、code 透传。
    try {
      last.message = detail;
      throw last;
    } catch (e) {
      if (e === last) throw last;                       // 赋值成功，原样上抛
      const wrapped = new Error(detail);                // 赋值抛错（getter-only message）
      wrapped.cause = last;
      if (last?.code) wrapped.code = last.code;
      throw wrapped;
    }
  }
  throw errs[0]?.[1] || new Error('fetch failed');
}

/** 领取失败码 → 中文提示（取自 zcode-switch i18n.rs） */
const CLAIM_FAIL = {
  1001: '套餐不存在',
  1002: '活动已结束或套餐暂不可领取',
  1003: '该套餐已经领取过',
  1004: '不符合领取条件',
  1005: '今日领取名额已用完',
  3001: '领取参数错误，请刷新后重试',
  3007: '验证码校验失败，请重试',
  401: '请先登录后再领取',
};

const platform = () => `${process.platform}-${process.arch === 'arm64' ? 'arm64' : process.arch === 'x64' ? 'x64' : process.arch}`;

/**
 * 已知活动兜底清单（**仅作最后兜底**，正常路径不依赖它）。
 *
 * ⚠️ 教训（2026-11-04）：曾经把这里当成主路径，结果活动一换 ID 就全废——
 * 用户看到的是「活动已结束」+「打开验证码也没用」，功能形同虚设。
 * 真正的解法是 billing/preview 之前先上报激活事件（见 reportActivationEvents），
 * 服务端才会把这个客户端当活跃端并下发活动列表。
 *
 * **2026-11-04 最终定论：这个清单已彻底废弃，只留空数组占位。**
 * 真机实测证明活动 ID 会换（1102 → gb-1104），任何硬编码都必然过期；
 * 而正确来源是 `/api/v1/marketing/touch` 的 deliveries——官方客户端就是从那里拿 plan_id 的。
 * 见 fetchMarketingClaimPlans()。留着空数组只是为了让旧的调用方不用改。
 */
export const ZCODE_KNOWN_CLAIM_PLANS = [];

// ── 活动发现：marketing/touch（官方客户端的真实来源） ──
// 服务端把活动卡投放放在这里，billing/preview 对隐藏活动返回空。
// deliveries[].banner.buttons[].action = { type:'claim_zcode_plan', args:{ plan_id } }
// 同一条 delivery 的 args.zcode_plan 里带完整权益（name / grant_units / effective_at / ends_at）。
// 2026-11-04 真机实测：preview 空、marketing/touch 返回 plan_id = zcode-v3-start-plan-gb-1104。
const MARKETING_TOUCH_URL = 'https://zcode.z.ai/api/v1/marketing/touch';

/** 递归收集一个对象里所有 claim_zcode_plan 动作的 plan_id */
export function collectClaimActions(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach((x) => collectClaimActions(x, out)); return; }
  if (node.type === 'claim_zcode_plan' && node.args && typeof node.args.plan_id === 'string') {
    out.add(node.args.plan_id.trim());
  }
  for (const v of Object.values(node)) collectClaimActions(v, out);
}

/** 递归找 zcode_plan 元数据（name / grant_units / 时间） */
export function collectPlanMeta(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach((x) => collectPlanMeta(x, out)); return; }
  const zp = node.zcode_plan;
  if (zp && typeof zp === 'object' && typeof zp.plan_id === 'string') {
    const id = zp.plan_id.trim();
    if (id && !out.has(id)) {
      // 与客户端 rzt 同口径：只认 meter==='model_usage' 的权益，其余（如按次/非模型额度）不算 Token 数。
      // 2026-12 官方客户端 Weekend Build 成功弹窗（manualClaimPlan.claim.ticket）里的大数字取的就是其中最大 grant_units，
      // 字段名是 unit_type（不是 unit）。
      const grants = (Array.isArray(zp.entitlements) ? zp.entitlements : [])
        .filter((e) => e && e.meter === 'model_usage')
        .map((e) => {
          const units = Number(e.grant_units) || 0;
          const unitType = typeof e.unit_type === 'string' && e.unit_type ? e.unit_type : 'token';
          const shown = units >= 1e8 ? +(units / 1e8).toFixed(1) + '亿' : units >= 1e4 ? +(units / 1e4).toFixed(1) + '万' : String(units);
          // 名称优先 show_name（客户端 ticket 同款），兜底 showName（上游有驼峰字段的版本）
          return `${e.show_name || e.showName || '额度'} · ${shown} ${unitType === 'token' ? 'Token' : unitType}`;
        });
      out.set(id, {
        name: zp.name || id,
        description: '',
        grants,
        priority: Number(zp.priority) || 0,
        startsAt: Number(zp.starts_at) || null,
        endsAt: Number(zp.ends_at) || null,
      });
    }
  }
  for (const v of Object.values(node)) collectPlanMeta(v, out);
}

/**
 * 从 marketing/touch 发现可领取的活动（含隐藏活动）。
 * 这是官方客户端的真实数据源，比 billing/preview 更可靠——preview 对隐藏活动返回空。
 *
 * @returns {Promise<Array<{planId,name,description,grants,priority,source}>>}
 */
export async function fetchMarketingClaimPlans(account) {
  await ensureOsKeyReady();
  const mid = ensureVirtualDeviceMid(account);
  const ids = new Set();
  const metas = new Map();
  let lastErr = null;
  // 客户端 marketing-touch service 的 query 只带一个身份：Authorization 取「当前登录 token」（oauth access_token，
  // 没有就留空），不是 billing 的 zcodejwttoken。2026-12 官方客户端源码（host-index marketing service）实证：
  // headers = { X-Device-Mid, X-Client-Language, X-ZCode-App-Version, [Authorization: Bearer <login token>] }。
  // 之前拿 claimToken/candidateTokens 试 → 有的账号（只有 oauth 登录、没有 zcodejwttoken）直接跳过，
  // 拿到 429/空体也当“空投放过”静默吞掉。这里改成：先当前登录 token，再退回 claimToken，逐个试；
  // 任何非 JSON/HTTP 错误都记进 lastErr（诊断里能看到），不要静默变成空列表。
  const loginTokens = [];
  const creds = account?.meta?.credentials || {};
  try {
    const secretOpts = defaultSecret(process.env.ZCODE_HOME || os.homedir());
    const active = (safeDecrypt(creds['oauth:active_provider'], secretOpts) || 'zai').trim();
    for (const key of [`oauth:${active}:access_token`, 'oauth:zai_cn:access_token', 'oauth:zai:access_token', 'oauth:bigmodel:access_token']) {
      const t = safeDecrypt(creds[key], secretOpts);
      if (typeof t === 'string' && t.trim().length > 20 && !loginTokens.includes(t.trim())) loginTokens.push(t.trim());
    }
  } catch {}
  const claimTokens = [];
  try { const ct = claimToken(account); if (ct && ct.trim() && !loginTokens.includes(ct.trim())) claimTokens.push(ct.trim()); } catch {}
  const order = [...loginTokens, ...claimTokens];
  if (!order.length) return { plans: [], error: 'NO_TOKEN' };
  for (const t of order) {
    try {
      // 客户端同款精简头：X-Device-Mid + X-Client-Language + X-ZCode-App-Version + Authorization（含 UA 等浏览器风味头）
      // fetchJsonRace 的 redirect:'manual' 对 3xx 不会自动跟；这里直接看 status，非 2xx 记错继续下一个 token。
      const res = await fetchJsonRace(`${MARKETING_TOUCH_URL}?seq=${Date.now() % 1_000_000}`, {
        headers: await zaiHeaders(t, mid),
        timeoutMs: FETCH_TIMEOUT_MS,
      });
      const text = await res.text();
      let v;
      try { v = JSON.parse(text); } catch {
        lastErr = `HTTP ${res.status} ${(text || '').slice(0, 60) || '空响应'}`;
        continue;
      }
      if (!res.ok) { lastErr = `HTTP ${res.status} ${v?.msg || v?.message || ''}`.trim(); continue; }
      if (Number(v?.code) !== 0) { lastErr = v?.msg || `code ${v?.code}`; continue; }
      const deliveries = v?.data?.deliveries;
      if (!Array.isArray(deliveries) || !deliveries.length) { lastErr = null; continue; }
      for (const d of deliveries) {
        collectClaimActions(d, ids);
        collectPlanMeta(d, metas);
      }
      if (ids.size) break;   // 拿到就停，不必再试其它 token
    } catch (e) { lastErr = e.message; }
  }
  if (!ids.size) return { plans: [], error: lastErr };
  const plans = [...ids].map((id) => {
    const m = metas.get(id) || {};
    return {
      planId: id,
      name: m.name || id,
      description: m.description || '',
      grants: m.grants || [],
      priority: m.priority || 0,
      startsAt: m.startsAt,
      endsAt: m.endsAt,
      source: 'marketing',
    };
  });
  plans.sort((a, b) => b.priority - a.priority);
  return { plans, error: null };
}

// ── 激活事件上报（活动领取的前置条件） ──
// 移植自 zcode-switch（MIT）claim.rs 的 report_activation_events。
// 服务端按「活跃客户端」判定活动资格：不上报 app_launch / app_daily_active 时，
// billing/preview 恒返回空 plans，claim 也会被当成非活跃端拒绝。
// 这就是「只能在官方客户端里领」的根因——官方客户端启动时天天在报这些事件。
const EVENT_REPORT_URL = 'https://zcode.z.ai/api/v1/event/report';
const ACTIVATION_EVENTS = ['app_launch', 'app_daily_active'];
const SCREEN_RESOLUTION = '2560x1440';

/** 从凭据里取遥测用的 user_id（oauth:<provider>:user_info 解密后的 id / user_id） */
function telemetryUserId(account) {
  const creds = account?.meta?.credentials || {};
  const secret = defaultSecret(process.env.ZCODE_HOME || os.homedir());
  const active = (safeDecrypt(creds['oauth:active_provider'], secret) || '').trim();
  const candidateProviders = [active, 'zai_cn', 'zai', 'bigmodel'].filter(Boolean);
  for (const provider of candidateProviders) {
    const raw = creds[`oauth:${provider}:user_info`];
    if (typeof raw === 'string' && raw) {
      try {
        const info = JSON.parse(safeDecrypt(raw, secret) || raw);
        const pick = (k) => { const v = info?.[k]; return typeof v === 'string' && v.trim() ? v.trim() : null; };
        const uid = pick('id') || pick('user_id');
        if (uid) return uid;
      } catch {}
    }
  }
  const linked = decryptJsonOpt(creds['oauth:linked_bigmodel'], secret);
  if (linked?.customerId) return String(linked.customerId);
  return null;
}

/**
 * 上报激活事件（活动领取前调用）。
 * 返回 { reported: boolean, userId, error? }——失败不阻塞领取，只是 preview 可能拿不到活动。
 */
export async function reportActivationEvents(account) {
  await ensureOsKeyReady();
  const userId = telemetryUserId(account);
  if (!userId) return { reported: false, userId: null, error: '凭据里没有 user_info，无法上报激活事件' };
  const deviceMid = ensureVirtualDeviceMid(account);
  const ver = await zcodeAppVersion();
  const token = claimToken(account);
  const osCategory = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
  const osVersion = os.release();
  for (const element of ACTIVATION_EVENTS) {
    const body = {
      event_id: crypto.randomUUID(),
      client_timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
      client_language: 'zh-CN',
      element_name: element,
      event_region: 'app',
      event_type: 'view',
      event_text: '',
      event_extra_detail: {},
      user_id: userId,
      screen_resolution: SCREEN_RESOLUTION,
      app_version: ver,
      device_os_category: osCategory,
      device_os_version: osVersion,
      device_mid: deviceMid,
      mac_id: '',
      marketing_params: '{}',
    };
    try {
      const res = await fetchJsonRace(EVENT_REPORT_URL, {
        method: 'POST',
        headers: { ...(await zaiHeaders(token, deviceMid)), 'Content-Type': 'application/json' },
        body,
        timeoutMs: 10_000,
      });
      // 自动轮询每 ~2 分钟打一次上报，服务端会限频（429）：退避 3 秒重试一次，
      // 仍 429 则如实返回失败（不阻塞 preview 查询，只是活动列表可能拿不到）
      if (res.status === 429) {
        await new Promise((r) => setTimeout(r, 3000));
        const res2 = await fetchJsonRace(EVENT_REPORT_URL, {
          method: 'POST',
          headers: { ...(await zaiHeaders(token, deviceMid)), 'Content-Type': 'application/json' },
          body,
          timeoutMs: 10_000,
        });
        const text2 = await res2.text();
        let v2;
        try { v2 = JSON.parse(text2); } catch { v2 = { code: res2.status }; }
        if (Number(v2?.code ?? -1) !== 0) {
          return { reported: false, userId, error: `激活事件 ${element} 上报限频（HTTP 429）` };
        }
        continue;
      }
      const text = await res.text();
      let v;
      try { v = JSON.parse(text); } catch { v = { code: res.status }; }
      const code = Number(v?.code ?? -1);
      if (code !== 0) {
        return { reported: false, userId, error: `激活事件 ${element} 上报被拒（code ${code}${v?.msg ? '：' + v.msg : ''}）` };
      }
    } catch (e) {
      return { reported: false, userId, error: `激活事件 ${element} 上报失败：${e.message}` };
    }
  }
  return { reported: true, userId };
}

export async function zaiHeaders(token, deviceMid) {
  const ver = await zcodeAppVersion();
  return {
    'User-Agent': `ZCode/${ver}`,
    'HTTP-Referer': 'https://zcode.z.ai',
    'X-Title': 'Z Code@electron',
    'X-ZCode-App-Version': ver,
    'X-Platform': platform(),
    'X-Release-Channel': 'stable',
    'X-Client-Language': 'zh-CN',
    'X-Client-Timezone': Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
    'X-Os-Category': process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux',
    ...(deviceMid ? { 'X-Device-Mid': deviceMid } : {}),
    Authorization: `Bearer ${token}`,
    'x-request-id': crypto.randomUUID(),
  };
}

async function bigmodelHeaders(token) {
  return { Authorization: `Bearer ${token}`, 'User-Agent': `ZCode/${await zcodeAppVersion()}`, 'x-request-id': crypto.randomUUID() };
}

async function getJson(url, headers) {
  const res = await fetchJsonRace(url, { headers, timeoutMs: FETCH_TIMEOUT_MS });
  const text = await res.text();
  try { return JSON.parse(text); } catch {
    // 解析失败（含 HTTP 200 + 空 body，服务端偶发对无效 token 就是这样）绝不能伪装成 code:200，
    // 否则 businessOk 会放行并让额度链提前返回“无套餐”，短路后面的 balance 尝试
    return { code: res.ok ? -1 : res.status, msg: (text || `empty response (HTTP ${res.status})`).slice(0, 120) };
  }
}

const businessOk = (v) => {
  const code = v?.code;
  return (code === undefined || code === 200 || code === 0) && v?.success !== false;
};

/** 按 zcode-switch candidate_tokens 的顺序收集可用 token（去重） */
export function candidateTokens(account) {
  const creds = account.meta?.credentials || {};
  const config = account.meta?.config || {};
  const secret = defaultSecret(process.env.ZCODE_HOME || os.homedir());
  const out = [];
  const add = (t) => { if (typeof t === 'string' && t.trim().length > 20 && !out.includes(t)) out.push(t); };
  const providers = Object.entries(config.provider || {})
    .sort(([, a], [, b]) => (b?.enabled === true) - (a?.enabled === true));
  for (const [id, p] of providers) {
    const k = p?.options?.apiKey;
    if (id.includes('coding-plan') && typeof k === 'string' && !k.startsWith('enc:')) add(k);
  }
  add(safeDecrypt(creds.zcodejwttoken, secret));
  const active = safeDecrypt(creds['oauth:active_provider'], secret) || 'zai';
  for (const key of [
    `oauth:${active}:access_token`,
    'oauth:zai_cn:access_token',
    'oauth:bigmodel:access_token',
    'oauth:zai:access_token',
  ]) {
    add(safeDecrypt(creds[key], secret));
  }
  // 支持 linked_bigmodel access_token
  const linked = decryptJsonOpt(creds['oauth:linked_bigmodel'], secret);
  if (linked?.accessToken) add(linked.accessToken);
  if (linked?.access_token) add(linked.access_token);
  return out;
}

/** Start Plan 渠道要用 zcodejwttoken 或 config 中 start-plan provider 的 key */
function billingTokens(account) {
  const creds = account.meta?.credentials || {};
  const config = account.meta?.config || {};
  const secret = defaultSecret(process.env.ZCODE_HOME || os.homedir());
  const out = [];
  const jwt = safeDecrypt(creds.zcodejwttoken, secret);
  if (jwt && jwt.length > 20) out.push(jwt);
  for (const [id, p] of Object.entries(config.provider || {})) {
    const k = p?.options?.apiKey;
    if (id.includes('start-plan') && typeof k === 'string' && !k.startsWith('enc:') && k.length > 20 && !out.includes(k)) out.push(k);
  }
  const zaiCnToken = safeDecrypt(creds['oauth:zai_cn:access_token'], secret);
  if (zaiCnToken && zaiCnToken.length > 20 && !out.includes(zaiCnToken)) out.push(zaiCnToken);
  return out;
}

/** 领取/网关补全用的 token：zcodejwttoken 优先，其次 start-plan key（与 claim.rs claim_token 一致） */
export function claimToken(account) {
  const t = billingTokens(account);
  if (!t.length) throw new Error('账号快照里没有可用的 zcodejwttoken，请在 ZCode 重新登录（或重新本机导入）后再领取');
  return t[0];
}

/* ── 10Router 连接同步的渠道分流（tenrouterAccounts.js 消费） ──
 *
 * 三渠道凭据形状与去向（2026-11-30 定稿，判定依据见任务线）：
 * - zai_cn（ZCode 4.0 国内）：plan JWT（zcodejwttoken，204 字符 HS256 无 exp，吊销靠
 *   token_version 换代）→ 10R `zcode-cn` 连接。10R 自家 OAuth 的 accessToken 就是同一枚
 *   JWT（T-209 真机实测闭环）、反代网关 claimToken 打的也是它——同一凭据同一端点，双边互证。
 * - zai（Z.ai 国际）：coding-plan API key（"{apiKey}.{secretKey}" 组合键）→ 10R `glm` 连接
 *   （10R 自家 OAuth 的 accessToken 也是它；业务 JWT / zcode JWT 都不是聊天凭据，10R 拿到
 *   OAuth token 后还要专门换 key）。key 客户端自己存了两份：config.json 的
 *   builtin:zai-coding-plan（明文）与 credentials 的 account-provider:coding-plan:*:api-key
 *   （enc:v1，本机快照实测）。浏览器登录的快照（zcodeAuth.buildCredentials）不落 key——
 *   缺 key 就跳过，指引重新本机导入补齐。
 * - bigmodel：10R 没有 bigmodel 账号线的连接类型（glm-cn 是纯 apikey 平台密钥形态，
 *   OAuth token 不通用），不硬推。
 *
 * rt 判定：任何渠道都不外推 refresh token。zai_cn 线上游根本不发 rt（10R T-209 实锤）；
 * zai 的 oauth:zai:refresh_token 留在凭据罐里，而凭据罐整体不随同步载荷出本机；10R 的
 * glm/zcode-cn 连接自身也不持有 rt（无 refresh 授权）。plan JWT 换代（用户重登）时 CD 与
 * 10R 两份同时失效，CD 无 rt 可自愈——所以既不是「rotating rt 全量同步」也不需要
 * AutoClaw 式定时重推（CD 不会自主刷新 zcode token，凭据只在用户重登/重导入时变化，
 * 届时手动再同步一次，10R 端按 JWT sub / 同 key 原位更新）。
 */

/** Z.ai coding-plan API key（组合键 "{apiKey}.{secretKey}"）：config.json 的
 *  builtin:zai-coding-plan 明文键优先（candidateTokens 同款扫描），credentials 里
 *  客户端自存的 account-provider:coding-plan:*:api-key（enc:v1）兜底。 */
function zcodeCodingPlanKey(account, secret, family) {
  const cfg = account.meta?.config || {};
  for (const [id, p] of Object.entries(cfg.provider || {})) {
    const k = p?.options?.apiKey;
    if (String(id).includes(family) && String(id).includes('coding-plan')
      && typeof k === 'string' && !k.startsWith('enc:') && /^[^\s]+\.[^\s]+$/.test(k.trim())) {
      return k.trim();
    }
  }
  const creds = account.meta?.credentials || {};
  for (const [k, v] of Object.entries(creds)) {
    if (k.startsWith('account-provider:coding-plan:') && k.includes(family) && k.endsWith(':api-key')) {
      const t = safeDecrypt(v, secret);
      if (typeof t === 'string' && /^[^\s]+\.[^\s]+$/.test(t.trim())) return t.trim();
    }
  }
  return null;
}

/**
 * 同步分流：账号属于哪条 ZCode 渠道、该渠道拿什么凭据推 10R。
 * @returns {{ channel: 'zai_cn'|'zai'|'bigmodel'|null, token: string|null, reason?: string }}
 *   token=null 时 reason 说明为何推不得（进同步摘要的跳过原因）。
 */
export function zcodeSyncTarget(account) {
  const creds = account?.meta?.credentials || {};
  if (!Object.keys(creds).length) {
    return { channel: null, token: null, reason: '快照里没有 ZCode 凭据（请重新本机导入）' };
  }
  const secret = defaultSecret(process.env.ZCODE_HOME || os.homedir());
  const active = safeDecrypt(creds['oauth:active_provider'], secret) || account.meta?.loginProvider || null;
  // 判别口径照 zcodeLocal.switchTo：active_provider 与凭据键存在性双路，旧快照没有
  // loginProvider 字段也能分对渠道（2026-11-30 本机 4 快照实测 2 个缺该字段）
  const isZaiCn = active === 'zai_cn' || Boolean(creds['oauth:zai_cn:access_token']) || Boolean(creds['oauth:zai_cn:user_info']);
  const isZai = !isZaiCn && (active === 'zai' || Boolean(creds['oauth:zai:access_token']) || Boolean(creds['oauth:zai:user_info']));
  if (isZaiCn) {
    // plan JWT：zcodejwttoken 优先（反代网关同源），oauth:zai_cn:access_token 兜底（billingTokens 同序）
    for (const key of ['zcodejwttoken', 'oauth:zai_cn:access_token']) {
      const t = safeDecrypt(creds[key], secret);
      if (typeof t === 'string' && t.trim().length > 20) return { channel: 'zai_cn', token: t.trim() };
    }
    return { channel: 'zai_cn', token: null, reason: '快照里没有可用的 plan JWT（请在 ZCode 重新登录后重新导入）' };
  }
  if (isZai) {
    const key = zcodeCodingPlanKey(account, secret, 'zai');
    if (key) return { channel: 'zai', token: key };
    return { channel: 'zai', token: null, reason: '快照里没有 Z.ai coding-plan API key（10R 的 glm 连接只认它；在 ZCode 客户端登录该号后重新本机导入可补齐）' };
  }
  return { channel: 'bigmodel', token: null, reason: '10R 暂不支持 bigmodel 账号线（glm-cn 只收平台 API key 形态），不硬推' };
}

const iso = (ms) => (Number.isFinite(Number(ms)) && Number(ms) > 0 ? new Date(Number(ms)).toISOString() : null);

/** BigModel quota/limit → 统一结构（unit 字段标明非积分单位，面板不计入“剩余积分”合计） */
export function normalizeQuotaLimit(limitResp, subResp) {
  const limits = Array.isArray(limitResp?.data?.limits) ? limitResp.data.limits : [];
  const parts = limits.map((l) => {
    const unitLabel = l.type === 'TOKENS_LIMIT' ? '次' : l.type === 'TIME_LIMIT' ? '分钟' : '';
    const name = l.type === 'TOKENS_LIMIT' ? '提示次数' : l.type === 'TIME_LIMIT' ? '使用时长' : String(l.type || '额度');
    const total = Number(l.usage);
    const used = Number(l.currentValue);
    const remaining = Number.isFinite(Number(l.remaining)) ? Number(l.remaining) : Math.max(0, total - used);
    return {
      name, unit: unitLabel,
      total: Number.isFinite(total) ? total : 0,
      used: Number.isFinite(used) ? used : 0,
      remaining: Number.isFinite(remaining) ? remaining : 0,
      expiresAt: iso(l.nextResetTime),
      recurring: true,
    };
  });
  const sub = businessOk(subResp) && Array.isArray(subResp?.data)
    ? (subResp.data.find((s) => s.status === 'VALID' && s.inCurrentPeriod !== false) || subResp.data[0])
    : null;
  // 主额度优先取“使用时长”，与 zcode-switch 一致
  const main = parts.find((p) => p.unit === '分钟' && p.total > 0) || parts.find((p) => p.total > 0) || null;
  return {
    total: main?.total || 0,
    used: main?.used || 0,
    remaining: main?.remaining || 0,
    unit: main?.unit || '',
    plan: sub?.productName || limitResp?.data?.level || null,
    planExpiresAt: sub?.endTime || sub?.expireTime || null,
    parts,
    empty: parts.length === 0,
    exceeded: false,
  };
}

/** zcode.z.ai billing/balance → 统一结构 */
export function normalizeBalance(balanceResp) {
  const d = balanceResp?.data || {};
  const epochMs = (v) => iso(Number(v) * (Number(v) < 1e12 ? 1000 : 1));
  const plans = Array.isArray(d.plans) ? d.plans.filter((p) => String(p.status || '').toLowerCase() === 'active') : [];
  // 过期包过滤（2026-11-19 用户实测：已过期的资源包还挂在卡上，有时还配着「已领取」徽章）：
  // 服务端的 balances 不清理过期行（expire_at 已过仍返 remaining=3亿），直接全量映射会让
  // 面板展示已失效的额度。expire_at 已过的行丢弃——one_time 包过期即无意义；周期包
  // （recurring）的 expire_at 是下一轮重置点，不算过期（period_end 语义），不过滤。
  // 注意 epochMs 返回 ISO 字符串（经 iso() 包装），比较前转数字
  const expired = (ms) => { if (!ms) return false; const t = new Date(ms).getTime(); return Number.isFinite(t) && t <= Date.now(); };
  const balanceParts = (Array.isArray(d.balances) ? d.balances : [])
    .filter((b) => {
      const exp = epochMs(b.expire_at || 0);
      return !(expired(exp) && String(b.period || 'one_time').toLowerCase() === 'one_time');
    })
    .map((b) => {
    const total = Number(b.total_units);
    const used = Number(b.used_units);
    const remaining = Number(b.remaining_units ?? b.available_units);
    return {
      name: b.show_name || b.name || b.entitlement_id || b.plan_id || '额度',
      unit: b.unit_type === 'token' ? 'Token' : (b.unit_type || ''),
      total: Number.isFinite(total) ? total : 0,
      used: Number.isFinite(used) ? used : 0,
      remaining: Number.isFinite(remaining) ? remaining : Math.max(0, (total || 0) - (used || 0)),
      expiresAt: epochMs(b.expire_at || b.period_end || 0),
      recurring: Boolean(b.period && b.period !== 'one_time'),
    };
  });
  // balances 可能为空（例如活动权益还没到 effective_at）：此时从生效套餐的权益里派生展示额度。
  // effective_at 在未来的权益标记 pending，面板显示「xx 生效」而不是「剩余 xx」。
  const now = Date.now();
  const entitlementParts = plans.flatMap((p) =>
    (Array.isArray(p.entitlements) ? p.entitlements : [])
      .filter((e) => e.unit_type === 'token' && Number(e.grant_units) > 0)
      // 同款过期过滤：one_time 包的 plan.ends_at 已过 = 该活动额度已失效，不再派生展示
      .filter((e) => {
        const endsAt = epochMs(p.ends_at);
        return !(expired(endsAt) && String(e.period || 'one_time').toLowerCase() === 'one_time');
      })
      .map((e) => {
        const grant = Number(e.grant_units);
        const startsAt = epochMs(e.effective_at || p.starts_at);
        const pending = Boolean(startsAt && new Date(startsAt).getTime() > now);
        return {
          name: e.show_name || e.entitlement_id || '活动额度',
          // 活动名（如「ZCode 1024 Dev Day」）：未生效权益靠它告诉用户「这是哪个活动发的」
          planName: String(p.name || p.plan_id || '') || null,
          unit: 'Token',
          total: grant,
          used: 0,
          remaining: pending ? 0 : grant,
          pending,
          startsAt,
          expiresAt: epochMs(p.ends_at),
          recurring: Boolean(e.period && e.period !== 'one_time'),
        };
      }),
  );
  const parts = balanceParts.length ? balanceParts : entitlementParts;
  // 未生效权益汇总：面板用它显示「待生效 N Token · 活动名 · HH:MM 到账」，
  // 而不是把 0 当成「已用完」——活动权益通常要到生效点才进 balances
  const pendingParts = parts.filter((p) => p.pending);
  const pendingAt = pendingParts.map((p) => p.startsAt).filter(Boolean).sort()[0] || null;
  // 套餐有效期卡片上显示在「有效期至」列之外，这里记录最近的套餐结束时间
  const planEndsAt = plans.map((p) => epochMs(p.ends_at)).filter(Boolean).sort()[0] || null;
  const sum = (k) => parts.reduce((s, p) => s + (p[k] || 0), 0);
  return {
    total: sum('total'), used: sum('used'), remaining: sum('remaining'),
    unit: parts[0]?.unit || 'Token',
    plan: plans[0]?.name || plans[0]?.plan_id || null,
    planEndsAt,
    parts,
    pendingTotal: pendingParts.reduce((s, p) => s + (p.total || 0), 0),
    pendingAt,
    empty: parts.length === 0 && plans.length === 0,
    exceeded: false,
  };
}

const PLAN_PERIOD_LABEL = { daily: '每日', weekly: '每周', monthly: '每月' };
const fmtGrantUnits = (n) => (n >= 1e8 ? `${+(n / 1e8).toFixed(1)}亿` : n >= 1e4 ? `${+(n / 1e4).toFixed(1)}万` : String(Math.round(n)));

/** billing/preview → 可领取活动列表（parse_plan 的移植） */
export function normalizePlans(previewResp) {
  const plans = Array.isArray(previewResp?.data?.plans) ? previewResp.data.plans : [];
  const out = [];
  for (const p of plans) {
    const planId = String(p.plan_id || p.planId || '').trim();
    if (!planId) continue;
    const grantItems = (Array.isArray(p.entitlements) ? p.entitlements : [])
      .filter((e) => e.meter === 'model_usage' && e.unit_type === 'token' && String(e.show_name || '').trim())
      .map((e) => ({
        name: String(e.show_name).trim(),
        units: Number(e.grant_units || e.grantUnits || 0),
        period: String(e.period || 'one_time'),
      }));
    out.push({
      planId,
      name: String(p.name || '').trim(),
      description: String(p.description || '').trim(),
      priority: Number(p.priority || 0),
      grants: grantItems.map((g) => `${g.name} · ${fmtGrantUnits(g.units)} Token（${PLAN_PERIOD_LABEL[g.period] || '一次性'}）`),
    });
  }
  out.sort((a, b) => b.priority - a.priority || a.planId.localeCompare(b.planId));
  return out;
}

/** “当前用户不存在coding plan / 没有资格”属于无套餐的业务口径，不是查询失败（同 zcode-switch is_no_plan_message） */
function isNoPlanMessage(msg) {
  const m = String(msg || '');
  return m.includes('不存在coding plan') || m.includes('没有资格') || /no.*coding.*plan/i.test(m);
}

/**
 * 额度查询：先试 BigModel Coding Plan（quota/limit），再试 Z.ai / Start Plan（billing/balance）。
 * 都没有有效套餐时返回 { empty: true }（不是错误：很多账号只用免费额度）。
 */
export async function fetchZcodeQuota(account) {
  await ensureOsKeyReady();
  const tokens = candidateTokens(account);
  if (!tokens.length) throw new Error('账号快照里没有可用 token，请在 ZCode 登录后重新导入');
  let lastErr = null;
  let sawNoPlan = false;
  let authFails = 0;
  for (const t of tokens) {
    try {
      const limit = await getJson(QUOTA_LIMIT_URL, await bigmodelHeaders(t));
      if (businessOk(limit)) {
        const sub = await getJson(SUBSCRIPTION_URL, await bigmodelHeaders(t)).catch(() => null);
        const ov = normalizeQuotaLimit(limit, sub);
        // BigModel 侧“有效响应但零额度项”不代表账号没额度（Start Plan 账号走 balance 有额度），
        // 不能提前返回 empty，必须继续把 balance 链路试完——与 zcode-switch 每 token 双端点连查一致
        if (!ov.empty) return { ...ov, source: 'bigmodel' };
      }
      if (limit?.code === 401) authFails++;
      else if (isNoPlanMessage(limit?.msg)) sawNoPlan = true;
      else lastErr = limit?.msg || lastErr;
    } catch (e) { lastErr = e.message; }
  }
  for (const t of billingTokens(account)) {
    try {
      const bal = await getJson(`${BILLING_BALANCE_URL}?app_version=${await zcodeAppVersion()}`, await zaiHeaders(t, ensureVirtualDeviceMid(account)));
      // balance 是账号级总余额端点，有效答复（含“确无套餐”）即可采信；
      // 与 bigmodel 侧不同——那里“有效但零额度项”不代表账号没额度，必须继续往下试
      if (businessOk(bal)) return { ...normalizeBalance(bal), source: 'zcode.z.ai' };
      if (bal?.code === 401) authFails++;
    } catch (e) { lastErr = e.message; }
  }
  if (authFails && authFails >= tokens.length) throw new Error('鉴权失败，登录可能已过期，请在 ZCode 重新登录后重新导入');
  // 无套餐口径：显式的“不存在coding plan”或整条链没有任何错误
  if (!lastErr || sawNoPlan) {
    return { total: 0, used: 0, remaining: 0, unit: '', plan: null, parts: [], empty: true, exceeded: false };
  }
  throw new Error(`额度查询失败：${lastErr}`);
}

// ── 活动领取 ──

/**
 * 可领取的活动列表。账户当前没有可领活动时返回 []（不是错误）。
 *
 * ⚠️ 顺序很重要：必须**先上报激活事件**（app_launch / app_daily_active）再查 preview。
 * 服务端按「活跃客户端」判定活动资格——不上报时 preview 恒返回空 plans，
 * 于是只能靠硬编码 planId 撞运气，活动一换 ID 就全废（2026-11-04 实践教训）。
 * 移植自 zcode-switch（MIT）claim.rs：claim_refresh 里 report_activation_events → preview_plans。
 */
export async function fetchClaimPlans(account) {
  await ensureOsKeyReady();
  const token = claimToken(account);
  // 激活事件失败不阻塞查询（服务端偶尔抖动），但要让调用方知道结果用于诊断
  const activation = await reportActivationEvents(account).catch((e) => ({ reported: false, error: e.message }));

  // 两路合并取并集：
  //   preview       —— 公开活动（非隐藏）
  //   marketing/touch —— 投放活动（含隐藏活动，官方客户端用的就是这个）
  // 只靠 preview 会导致「客户端有卡、我们空」，2026-11-04 实测正是此情况。
  let previewPlans = [];
  let serverTime = null;
  let previewErr = null;
  try {
    const v = await getJson(
      `${BILLING_PREVIEW_URL}?app_version=${await zcodeAppVersion()}&platform=${platform()}`,
      await zaiHeaders(token, ensureVirtualDeviceMid(account)),
    );
    if (v?.code === 0) {
      previewPlans = normalizePlans(v);
      serverTime = v?.data?.server_time ? new Date(v.data.server_time * 1000).toISOString() : null;
    } else previewErr = v?.msg || v?.message || `code ${v?.code}`;
  } catch (e) { previewErr = e.message; }

  const marketing = await fetchMarketingClaimPlans(account).catch((e) => ({ plans: [], error: e.message }));

  const byId = new Map();
  for (const p of [...previewPlans, ...(marketing.plans || [])]) {
    if (!p?.planId) continue;
    const prev = byId.get(p.planId);
    // 同一活动两路都有时，营销侧的权益信息更全（带 grant_units / 生效时间），优先保留
    if (!prev || (p.grants || []).length > (prev.grants || []).length) byId.set(p.planId, p);
  }
  const plans = [...byId.values()].sort((a, b) => (b.priority || 0) - (a.priority || 0));

  // 两路都失败才算真失败；任一路有结果就返回（空列表 = 确实没有可领活动）
  if (!plans.length && previewErr && marketing.error) {
    throw new Error(previewErr || marketing.error);
  }
  return {
    plans,
    serverTime,
    activation,
    diagnostics: {
      preview: { count: previewPlans.length, error: previewErr },
      marketing: { count: (marketing.plans || []).length, error: marketing.error },
    },
  };
}

/** 验证码配置（无需登录）。当前服务端未下发时返回 { enabled: false }。 */
export async function fetchCaptchaConfig() {
  // 公开端点：不带任何鉴权头（空 token 会生成畸形的 "Authorization: Bearer "，被上游判为 3001）
  //
  // ⚠️ 这个请求**必须直连**，不能走代理：服务端按来源 IP 下发验证码区域
  // （国内 IP → region:"cn"，海外 IP → region:"sgp"）。而阿里云验证码的场景是在
  // cn 场景签发的，region 与场景不匹配时人机验证永远无法通过 → claim 恒 3007。
  // 2026-11-04 实测：经新加坡出口拿到 region:"sgp"，直连拿到 region:"cn"。
  // directOnly 走集中出口的直连路（不再裸 fetch 绕过传输层——1.7.0 审计发现）；
  // 直连不可达时才退回带代理的统一出口，至少还能拿到一份配置。
  // 注意 fetchJsonRace 返回 Response，必须先 text() 再 parse——
  // 直接把 Response 当 JSON 用会让 `v.code` 恒 undefined → 配置永远判失败（本文件 1.7.0 回归）。
  let v;
  try {
    const res = await fetchJsonRace(CLIENT_CONFIGS_URL, {
      headers: { Accept: 'application/json' },
      timeoutMs: FETCH_TIMEOUT_MS,
      directOnly: true,
    });
    const text = await res.text();
    try { v = JSON.parse(text); } catch { v = { code: res.status, msg: text.slice(0, 120) }; }
  } catch {
    v = await getJson(CLIENT_CONFIGS_URL);
  }
  if (v?.code !== 0) throw new Error('获取验证码配置失败');
  const c = v?.data?.configs?.captcha || {};
  return {
    enabled: c.enabled === true,
    region: typeof c.region === 'string' ? c.region : '',
    prefix: typeof c.prefix === 'string' ? c.prefix : '',
    sceneId: typeof c.sceneId === 'string' ? c.sceneId : '',
  };
}

/**
 * 领取活动套餐。captchaParam 为空时不带验证码头（服务端风控可能拒绝，错误信息原样返回）。
 * 返回 { planName, startsAt, endsAt, serverTime }；失败抛出带 code / nextAt 的 Error。
 */
export async function claimPlan(account, planId, { captchaParam = '', region = '' } = {}) {
  await ensureOsKeyReady();
  const token = claimToken(account);
  const headers = await zaiHeaders(token, ensureVirtualDeviceMid(account));
  if (captchaParam && captchaParam.trim()) headers['X-Aliyun-Captcha-Verify-Param'] = captchaParam.trim();
  if (region && region.trim()) headers['X-Aliyun-Captcha-Verify-Region'] = region.trim();
  const res = await fetchJsonRace(BILLING_CLAIM_URL, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: { plan_id: planId },
    timeoutMs: 25_000,
  });
  const text = await res.text();
  let v;
  try { v = JSON.parse(text); } catch { v = { code: res.status, msg: text.slice(0, 200) }; }
  const code = Number(v?.code ?? -1);
  if (code !== 0) {
    const serverMsg = v?.msg || v?.message || '';
    const base = CLAIM_FAIL[code] || '领取失败';
    const err = new Error(serverMsg ? `${base}（${serverMsg}）` : base);
    err.code = code;
    // 1005（名额用完）带上套餐结束时间，方便提示下次什么时候再试
    if (code === 1005 && v?.data?.plan?.ends_at) err.nextAt = new Date(v.data.plan.ends_at * 1000).toISOString();
    throw err;
  }
  const plan = v?.data?.plan || {};
  return {
    planName: plan.name || planId,
    startsAt: plan.starts_at ? new Date(plan.starts_at * 1000).toISOString() : null,
    endsAt: plan.ends_at ? new Date(plan.ends_at * 1000).toISOString() : null,
    serverTime: v?.data?.server_time ? new Date(v.data.server_time * 1000).toISOString() : null,
  };
}
