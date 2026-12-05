/**
 * LobsterAI（有道龙虾）账号面协议 —— 非官方接口，对齐官方桌面端
 * （netease-youdao/lobsterai）与 Duseus/10router feat/lobsterai-oauth 的实现
 * （open-sse/shared/lobsterai/{auth,account}.js、services/usage/lobsterai.js）。
 *
 * CD 侧只做「账号面」：浏览器登录换票 / 刷新 / 额度 / 每日签到 / 邀请进度；
 * 聊天网关不在本产品线范围。结构照 autoclawClient.js：常量 → wire → 凭据纪律 →
 * providers.js 三入口（quota / checkin / verify）。
 *
 * 全部端点 https://lobsterai-server.youdao.com，响应 {code, message, data}，code 0 = 成功。
 *   POST /api/auth/exchange {authCode}         → {accessToken, refreshToken, user, quota}
 *   POST /api/auth/refresh  {refreshToken}     → 新的一对（**双 token 都轮换**，必须整对回写）
 *   GET  /api/user/quota                       → freeCreditsTotal/Used/Remaining/ExpiresAt（北京日期）…
 *   GET  /api/invitation/reward-credits        → {totalCredits, usedCredits, remainingCredits}
 *        ——名字叫邀请，实为整个「奖励积分池」：每日签到的 +100 也记在这里（10R 实测 0→100）
 *   GET  /api/invitation/progress              → 邀请码 + 阶段进度（纯读，无副作用）
 *   GET  /api/client-activities/slot?…         → 当前侧栏活动（activityCode + configRevision，绝不写死）
 *   GET  /api/client-activities/<code>/context → state.claimedToday / claimedDays / rewardCredits
 *   POST /api/client-activities/<code>/actions/check_in {configRevision, idempotencyKey, payload:{}}
 *
 * wire 规则：
 *  - 无签名，只有 Bearer JWT；每个请求带桌面端身份头（UA / X-LobsterAI-Client-Version / -Capabilities）。
 *  - 坏 token 也可能回 HTTP 200：quota 回 {code:-1,"未登录"}；40100 = 登录过期、40101 = token 无效
 *    → 一律当凭据失效（err.auth = true，面板据此显示「续期失败 · 请重新授权」）。
 *  - 40102 = 授权码无效 / 过期（换票专用，授权码几分钟内就失效）。
 *  - 签到业务日按 UTC+8 0 点翻日（与 checkin.js 默认口径一致）。
 *
 * ## 凭据纪律（refresh token 轮换）
 *
 * access ≈ 30 天、refresh ≈ 180 天，刷新时两者一起换新、旧 rt 当场作废。所以：
 *  - CD 只用**自己浏览器登录拿到的独立一对**（与桌面端 / 10Router 各登各的，互不作废）；
 *    不做本机导入、不做 token 粘贴、不同步 10Router（同一对被两处持有必互杀）。
 *  - access 未到期（留 10 分钟提前量）直接用；到期才刷新，新的一对经 ctx.onRefresh 立即落库。
 *  - 用 access 调接口撞到凭据失效时，只兜底刷新一次再重试一次，绝不循环。
 * token 只在本机进程内流转，不落日志、不出本机。
 */

import crypto from 'node:crypto';
import { FETCH_TIMEOUT_MS } from './constants.js';
import { t } from './i18n.js';

// ── 常量（对齐 10R open-sse/config/lobsterai.js）──

export const LOBSTERAI_API = 'https://lobsterai-server.youdao.com';
export const LOBSTERAI_PORTAL_LOGIN_URL = 'https://lobsterai.youdao.com/portal#/login';
export const LOBSTERAI_WEBSITE = 'https://lobsterai.youdao.com';
export const LOBSTERAI_CALLBACK_PATH = '/auth/callback';
export const LOBSTERAI_CLIENT_VERSION = '2026.12.3';
export const LOBSTERAI_CLIENT_CAPABILITIES = [
  'virtual-models-v1',
  'kimi-k3-agentic-v1',
  'thinking-level-control-v1',
  'upstream-error-details-v1',
  'context-window-selection-v1',
].join(',');
export const LOBSTERAI_USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) LobsterAI/${LOBSTERAI_CLIENT_VERSION} Chrome/144.0.0.0 Electron/43.5.0 Safari/537.36`;

export const LOBSTERAI_PATHS = {
  exchange: '/api/auth/exchange',
  refresh: '/api/auth/refresh',
  quota: '/api/user/quota',
  rewardCredits: '/api/invitation/reward-credits',
  inviteProgress: '/api/invitation/progress',
  activitySlot: '/api/client-activities/slot',
};

/** 侧栏签到活动（桌面端 activityClient.ts 同参；activityCode 每次经 slot 解析） */
export const LOBSTERAI_ACTIVITY = {
  placement: 'desktop_sidebar',
  containerApiVersion: 2,
  platform: 'win32',
  activityType: 'daily_check_in',
  actionId: 'check_in',
};

/**
 * 开屏「登录礼」一次性积分弹窗（桌面端 shared/activity/constants.ts：
 * ActivityPlacement.DesktopStartupModal / ContainerApiVersion.NativeStartupCreditV1=3 /
 * ActivityType.OneTimeCreditReward / OneTimeCreditAction.Claim）。上游只在运营期挂出，
 * 平时 slot 回 slotState:"empty"——那就什么都不做。
 */
export const LOBSTERAI_STARTUP_ACTIVITY = {
  placement: 'desktop_startup_modal',
  containerApiVersion: 3,
  platform: 'win32',
  activityType: 'one_time_credit_reward',
  actionId: 'claim',
};
/** 活动业务码（桌面端 ActivityServerErrorCode）：51101 未生效 / 51104 已领过 */
export const LOBSTERAI_ACTIVITY_NOT_ACTIVE = 51101;
export const LOBSTERAI_ACTIVITY_ALREADY_CLAIMED = 51104;

/** 邀请分享：被邀请方在桌面端登录页填码（+300 新人积分）；链接为下载页 */
export const LOBSTERAI_INVITE_SHARE_URL = 'https://lobsterai.youdao.com/#/index?keyfrom=invitation';

/** 业务码：凭据失效（40100 过期 / 40101 无效 / -1 未登录）；40102 = 授权码无效或过期 */
export const LOBSTERAI_AUTH_DEAD_CODES = [40100, 40101, -1];
export const LOBSTERAI_BAD_AUTH_CODE = 40102;
export const LOBSTERAI_REFRESH_LEAD_MS = 10 * 60 * 1000;
export const LOBSTERAI_ACCESS_LIFETIME_S = 30 * 24 * 3600;

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const round2 = (v) => Math.round(v * 100) / 100;

let fetchOverride = null;
/** 测试注入：替换全局 fetch（null 还原）。生产路径永不调用。 */
export function _setFetchForTests(fn) { fetchOverride = fn || null; }
const doFetch = (fetchImpl) => fetchImpl || fetchOverride || globalThis.fetch;

export class LobsteraiApiError extends Error {
  constructor(message, { auth = false, code = null, status = null } = {}) {
    super(message);
    this.name = 'LobsteraiApiError';
    if (auth) this.auth = true;
    this.code = code;
    this.status = status;
  }
}

/** 桌面端身份头（每个请求都带；接口不做签名） */
export function lobsteraiHeaders(accessToken = null, extra = {}) {
  return {
    Accept: 'application/json',
    'User-Agent': LOBSTERAI_USER_AGENT,
    'X-LobsterAI-Client-Capabilities': LOBSTERAI_CLIENT_CAPABILITIES,
    'X-LobsterAI-Client-Version': LOBSTERAI_CLIENT_VERSION,
    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    ...extra,
  };
}

/** JWT payload（解不开回 null，不抛） */
export function lobsteraiJwtPayload(token) {
  try {
    const part = String(token || '').split('.')[1];
    if (!part) return null;
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch { return null; }
}

/** access 到期时刻（ms；读不出 exp 回 null） */
export function lobsteraiExpiresAtMs(token) {
  const exp = Number(lobsteraiJwtPayload(token)?.exp);
  return Number.isFinite(exp) && exp > 0 ? exp * 1000 : null;
}

/** access 是否还能用（留提前量；读不出 exp 时按账号库的 expiresAt 判，都没有就当能用、撞墙再刷） */
export function lobsteraiTokenUsable(token, expiresAt = null, nowMs = Date.now()) {
  if (!token) return false;
  const exp = lobsteraiExpiresAtMs(token) ?? (expiresAt ? Date.parse(expiresAt) : NaN);
  if (!Number.isFinite(exp)) return true;
  return exp - LOBSTERAI_REFRESH_LEAD_MS > nowMs;
}

const isDeadCode = (code) => LOBSTERAI_AUTH_DEAD_CODES.includes(Number(code));

async function lobsteraiRequest(path, { method = 'GET', accessToken = null, body, fetchImpl = null } = {}) {
  let res;
  try {
    res = await doFetch(fetchImpl)(LOBSTERAI_API + path, {
      method,
      headers: lobsteraiHeaders(accessToken, {
        'Cache-Control': 'no-store',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      }),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (e) {
    throw new LobsteraiApiError(t('LobsterAI 服务器连不上（{err}）', { err: e?.cause?.code || e?.name || 'network' }), { status: 0 });
  }
  let payload = null;
  try { payload = await res.json(); } catch {}
  return { res, payload };
}

/** 带凭据的业务调用：成功回 data；凭据失效抛 auth 错误；其余业务失败如实抛错 */
async function lobsteraiCall(path, accessToken, { method = 'GET', body, fetchImpl = null } = {}) {
  const { res, payload } = await lobsteraiRequest(path, { method, accessToken, body, fetchImpl });
  if (res.status === 401 || isDeadCode(payload?.code)) {
    throw new LobsteraiApiError(t('LobsterAI 登录已失效，请重新浏览器登录'), { auth: true, code: payload?.code ?? 401, status: res.status });
  }
  if (!res.ok || Number(payload?.code) !== 0) {
    throw new LobsteraiApiError(t('LobsterAI 接口 {path} 失败（{reason}）', {
      path: path.split('?')[0],
      reason: payload?.message || payload?.code || `HTTP ${res.status}`,
    }), { code: payload?.code ?? null, status: res.status });
  }
  return payload.data;
}

// ── 登录换票 / 刷新 ──

/**
 * 从用户粘回来的任何东西里抠出授权码与 state：裸码、完整回调 URL，或带 return_to 的变形。
 * ⚠ 门户会把 return_to 解码后拼回，回调长这样：
 *   http://127.0.0.1:P/auth/callback?return_to=https://lobsterai.youdao.com/portal#/login?source=electron&electronLogin=success&code=<uuid>&state=<s>
 * code / state 落在一个裸 '#' 之后，URL.searchParams 拿不到——所以按整串扫描（行首或 [?&#] 后的 code=），
 * 取最后一次出现（return_to 里不会再套一层 code，但以防万一取最靠后的那个）。
 */
export function parseLobsteraiCallback(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return { code: null, state: null, error: null };
  const pick = (key) => {
    const re = new RegExp(`(?:^|[?&#])${key}=([^&#\\s]+)`, 'g');
    let m, last = null;
    while ((m = re.exec(raw))) last = m[1];
    if (last === null) return null;
    try { return decodeURIComponent(last.replace(/\+/g, ' ')); } catch { return last; }
  };
  const looksLikeUrl = /[?&#=]/.test(raw) || raw.includes('://');
  if (!looksLikeUrl) return { code: raw, state: null, error: null };
  return { code: pick('code'), state: pick('state'), error: pick('error') };
}

/** 登录返回的 user 对象 → 账号身份（uid / 昵称 / 掩码手机号） */
export function lobsteraiIdentity(user, accessToken = null) {
  const u = user && typeof user === 'object' ? user : {};
  const claims = lobsteraiJwtPayload(accessToken) || {};
  const uid = u.userId != null && u.userId !== '' ? String(u.userId) : (claims.sub ? String(claims.sub) : null);
  const nickname = typeof u.nickname === 'string' && u.nickname.trim() ? u.nickname.trim() : null;
  return { uid, name: nickname, phone: maskLobsteraiPhone(u.phone), yid: u.yid ? String(u.yid) : (claims.yid ? String(claims.yid) : null), accountMode: u.accountMode || claims.accountMode || null };
}

export function maskLobsteraiPhone(phone) {
  const p = String(phone ?? '').replace(/\s+/g, '');
  if (!p) return null;
  if (p.length >= 7) return p.slice(0, 3) + '****' + p.slice(-4);
  return p.slice(0, 1) + '***';
}

/** POST /api/auth/exchange {authCode} → data{accessToken, refreshToken, user, quota} */
export async function exchangeLobsteraiCode(code, { fetchImpl = null } = {}) {
  const authCode = String(code ?? '').trim();
  if (!authCode) throw new LobsteraiApiError(t('没有找到 LobsterAI 授权码'));
  const { res, payload } = await lobsteraiRequest(LOBSTERAI_PATHS.exchange, { method: 'POST', body: { authCode }, fetchImpl });
  const data = payload?.data;
  if (!res.ok || Number(payload?.code) !== 0 || !data?.accessToken) {
    if (Number(payload?.code) === LOBSTERAI_BAD_AUTH_CODE) {
      throw new LobsteraiApiError(t('LobsterAI 授权码无效或已过期（几分钟内有效），请重新发起登录'), { code: payload.code, status: res.status });
    }
    throw new LobsteraiApiError(t('LobsterAI 换票失败（{reason}）', { reason: payload?.message || payload?.code || `HTTP ${res.status}` }), { code: payload?.code ?? null, status: res.status });
  }
  return data;
}

/**
 * POST /api/auth/refresh {refreshToken}（双 token 轮换）。
 * 回 {accessToken, refreshToken, expiresAt} | {error:'invalid_grant'}（rt 已死，需重新登录）| null（瞬时故障）。
 */
export async function refreshLobsteraiToken(refreshToken, { fetchImpl = null } = {}) {
  if (!refreshToken) return { error: 'invalid_grant' };
  let r;
  try { r = await lobsteraiRequest(LOBSTERAI_PATHS.refresh, { method: 'POST', body: { refreshToken }, fetchImpl }); }
  catch { return null; }
  const { res, payload } = r;
  const data = payload?.data;
  if (res.ok && Number(payload?.code) === 0 && data?.accessToken) {
    const expMs = lobsteraiExpiresAtMs(data.accessToken) ?? (Date.now() + LOBSTERAI_ACCESS_LIFETIME_S * 1000);
    return { accessToken: data.accessToken, refreshToken: data.refreshToken || refreshToken, expiresAt: new Date(expMs).toISOString() };
  }
  if (res.status === 401 || isDeadCode(payload?.code)) return { error: 'invalid_grant' };
  return null;
}

/** 换票结果 → addAccount 的入参（authDevice / lobsteraiAuth 共用） */
export function lobsteraiLoginToAccount(data) {
  const ident = lobsteraiIdentity(data?.user, data?.accessToken);
  const expMs = lobsteraiExpiresAtMs(data?.accessToken) ?? (Date.now() + LOBSTERAI_ACCESS_LIFETIME_S * 1000);
  return {
    provider: 'lobsterai',
    token: data.accessToken,
    refreshToken: data.refreshToken || null,
    expiresAt: new Date(expMs).toISOString(),
    uid: ident.uid,
    name: ident.name || ident.phone || null,
    email: null,
    source: 'browser',
    meta: {
      ...(ident.phone ? { phone: ident.phone } : {}),
      ...(ident.accountMode ? { lobsteraiAccountMode: String(ident.accountMode) } : {}),
      ...(typeof data?.quota?.planName === 'string' && data.quota.planName ? { lobsteraiPlan: data.quota.planName } : {}),
    },
  };
}

// ── 凭据解析（providers.js 三入口共用）──

function authError(msg) {
  return new LobsteraiApiError(msg, { auth: true });
}

/**
 * 取一条可用的 access：账号库未到期直接用；到期用账号自己的 rt 刷新（整对经 ctx.onRefresh 落库）。
 * force=true：调用方刚撞到凭据失效，跳过「未到期」判断直接刷新。
 */
export async function resolveLobsteraiAuth(account, ctx = {}, { force = false } = {}) {
  const access = account?.token ? String(account.token) : null;
  if (!force && lobsteraiTokenUsable(access, account?.expiresAt)) return { accessToken: access, from: 'account' };
  const rt = account?.refreshToken ? String(account.refreshToken) : null;
  if (!rt) throw authError(t('LobsterAI 登录已失效（没有 refreshToken），请重新浏览器登录'));
  const r = await refreshLobsteraiToken(rt, { fetchImpl: ctx.fetchImpl });
  if (!r) throw new LobsteraiApiError(t('LobsterAI 凭据刷新失败（网络或服务端异常，稍后自动重试）'));
  if (r.error) throw authError(t('LobsterAI 登录已失效，请重新浏览器登录'));
  const creds = { token: r.accessToken, refreshToken: r.refreshToken, expiresAt: r.expiresAt };
  // 先改内存里的账号对象，同一轮里后续调用拿到的就是新的一对（不会再用作废的 rt）
  account.token = creds.token;
  account.refreshToken = creds.refreshToken;
  account.expiresAt = creds.expiresAt;
  try { await ctx.onRefresh?.(creds); } catch {}
  return { accessToken: creds.token, from: 'refreshed' };
}

/** 用 access 跑 fn；撞凭据失效且这条 access 不是刚刷出来的 → 刷新一次再跑一次 */
export async function withLobsteraiAuth(account, ctx, fn) {
  const auth = await resolveLobsteraiAuth(account, ctx);
  try {
    return await fn(auth.accessToken);
  } catch (e) {
    if (!e?.auth || auth.from === 'refreshed') throw e;
    const again = await resolveLobsteraiAuth(account, ctx, { force: true });
    return fn(again.accessToken);
  }
}

// ── 额度 ──

export function fetchLobsteraiQuotaRaw(accessToken, opts = {}) {
  return lobsteraiCall(LOBSTERAI_PATHS.quota, accessToken, opts);
}

export async function fetchLobsteraiRewardCredits(accessToken, opts = {}) {
  const d = await lobsteraiCall(LOBSTERAI_PATHS.rewardCredits, accessToken, opts);
  return { total: num(d?.totalCredits) ?? 0, used: num(d?.usedCredits) ?? 0, remaining: num(d?.remainingCredits) ?? 0 };
}

/** 免费积分到期日（北京日期 "2026-12-18"）→ 当天 23:59:59 UTC+8 的 ISO */
export function lobsteraiExpiryToIso(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const m = raw.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return new Date(`${m[1]}-${m[2]}-${m[3]}T23:59:59+08:00`).toISOString();
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * LobsterAI 额度 = 纯积分账面（与 AutoClaw 同形状：unit 积分，headline = 可用余额）。
 * 免费版：余额 = 免费积分剩余 + 奖励池剩余（桌面端花的就是这两池），明细逐条列：
 *   免费积分（带到期日）/ 奖励积分（签到/邀请，池子 > 0 时）/ 每日签到状态行。
 * 付费 / 团队版（monthlyCreditsLimit / limit+used）按其窗口出一行，奖励池仍并入余额。
 * 读不到 quota 由上层抛错显示，绝不报 0；奖励池与签到状态是 best-effort（传 null 即省略）。
 */
export function normalizeLobsteraiQuota(q, reward = null, checkin = null) {
  const parts = [];
  let base = null;            // 主池剩余
  let baseTotal = 0;
  let planExpiresAt = null;
  if (num(q?.limit) !== null) {
    const total = num(q.limit), used = num(q.used) ?? 0;
    base = Math.max(0, total - used); baseTotal = total;
    parts.push({ name: t('团队积分'), total, used, remaining: base, expiresAt: null, recurring: true, unit: '积分' });
  } else if (num(q?.freeCreditsTotal) !== null) {
    const total = num(q.freeCreditsTotal);
    const used = num(q.freeCreditsUsed) ?? 0;
    let left = num(q.freeCreditsRemaining) ?? Math.max(0, total - used);
    if (q.freeCreditsExpired === true) left = 0;
    base = round2(Math.max(0, left)); baseTotal = total;
    planExpiresAt = lobsteraiExpiryToIso(q.freeCreditsExpiresAt);
    parts.push({ name: t('免费积分'), total, used: Math.max(0, total - base), remaining: base, expiresAt: planExpiresAt, recurring: false, unit: '积分' });
  } else if (num(q?.monthlyCreditsLimit) !== null) {
    const total = num(q.monthlyCreditsLimit), used = num(q.monthlyCreditsUsed) ?? 0;
    base = Math.max(0, total - used); baseTotal = total;
    parts.push({ name: t('月度积分'), total, used, remaining: base, expiresAt: null, recurring: true, unit: '积分' });
  }
  const rewardLeft = reward ? Math.max(0, num(reward.remaining) ?? Math.max(0, (num(reward.total) ?? 0) - (num(reward.used) ?? 0))) : 0;
  if (reward && (num(reward.total) ?? 0) > 0) {
    parts.push({ name: t('奖励积分（签到/邀请）'), total: num(reward.total), used: num(reward.used) ?? 0, remaining: rewardLeft, expiresAt: null, recurring: false, unit: '积分' });
  }
  if (checkin) {
    const reward = checkin.rewardCredits || 100;
    parts.push({ name: t('每日签到'), total: reward, used: 0, remaining: checkin.claimedToday ? reward : 0, expiresAt: null, recurring: true, unit: '积分' });
  }
  const remaining = round2((base ?? 0) + rewardLeft);
  const total = round2(baseTotal + (reward ? (num(reward.total) ?? 0) : 0));
  const exceeded = remaining <= 0 && q?.hasPaidCredits !== true;
  return {
    unit: '积分',
    total: remaining,           // 积分账面：headline 只看余额（AutoClaw 同口径），总发放量在明细里
    used: 0,
    remaining,
    exceeded,
    plan: typeof q?.planName === 'string' && q.planName ? q.planName : null,
    planExpiresAt: null,        // 免费积分到期日挂在明细行上；不冒充套餐到期（否则凭据状态格被它顶掉）
    parts: parts.length ? parts : [{ name: t('积分余额'), total: remaining, used: 0, remaining, expiresAt: null, recurring: false, unit: '积分' }],
    empty: remaining <= 0,
    grantedTotal: total,
    ...(planExpiresAt ? { freeCreditsExpiresAt: planExpiresAt } : {}),
  };
}

// ── 每日签到（侧栏活动：slot → context → check_in）──

export async function resolveLobsteraiCheckinActivity(accessToken, opts = {}) {
  const q = new URLSearchParams({
    placement: LOBSTERAI_ACTIVITY.placement,
    clientVersion: LOBSTERAI_CLIENT_VERSION,
    containerApiVersion: String(LOBSTERAI_ACTIVITY.containerApiVersion),
    platform: LOBSTERAI_ACTIVITY.platform,
  });
  const data = await lobsteraiCall(`${LOBSTERAI_PATHS.activitySlot}?${q}`, accessToken, opts);
  const a = data?.activity;
  if (!a?.activityCode || a.activityType !== LOBSTERAI_ACTIVITY.activityType) return null;
  return { activityCode: String(a.activityCode), configRevision: Number(a.configRevision) || 1, title: a.cardTitle || null };
}

export async function fetchLobsteraiCheckinState(accessToken, activity, opts = {}) {
  const q = new URLSearchParams({ configRevision: String(activity.configRevision) });
  const data = await lobsteraiCall(`/api/client-activities/${encodeURIComponent(activity.activityCode)}/context?${q}`, accessToken, opts);
  const s = data?.state || {};
  return {
    claimedToday: s.claimedToday === true,
    claimedDays: Number(s.claimedDays) || 0,
    rewardCredits: Number(s.rewardCredits) || 0,
    claimedCredits: Number(s.claimedCredits) || 0,
    canCheckIn: Array.isArray(data?.actions) && data.actions.includes(LOBSTERAI_ACTIVITY.actionId),
  };
}

/** 额度卡用的签到状态（slot + context，纯读；读不到回 null，不影响余额显示） */
export async function fetchLobsteraiSigninStatus(accessToken, opts = {}) {
  try {
    const activity = await resolveLobsteraiCheckinActivity(accessToken, opts);
    if (!activity) return null;
    return await fetchLobsteraiCheckinState(accessToken, activity, opts);
  } catch (e) {
    if (e?.auth) throw e;
    return null;
  }
}

/**
 * 状态门控签到：context.claimedToday 已签就不再打 check_in（never blind-fire，10R 同纪律）。
 * 回 {status: checked-in|already|no-activity, points, claimedDays, expiresAt, message}
 */
export async function claimLobsteraiDailyCheckin(accessToken, { fetchImpl = null, idempotencyKey = crypto.randomUUID() } = {}) {
  const opts = { fetchImpl };
  const activity = await resolveLobsteraiCheckinActivity(accessToken, opts);
  if (!activity) return { status: 'no-activity', points: 0, claimedDays: 0, message: t('LobsterAI 当前没有可用的每日签到活动') };
  const before = await fetchLobsteraiCheckinState(accessToken, activity, opts);
  if (before.claimedToday) {
    return { status: 'already', points: 0, claimedDays: before.claimedDays, message: t('今日已签到（累计 {n} 天）', { n: before.claimedDays }) };
  }
  if (!before.canCheckIn) {
    return { status: 'no-activity', points: 0, claimedDays: before.claimedDays, message: t('LobsterAI 签到活动当前不可签到') };
  }
  const result = await lobsteraiCall(
    `/api/client-activities/${encodeURIComponent(activity.activityCode)}/actions/${LOBSTERAI_ACTIVITY.actionId}`,
    accessToken,
    { method: 'POST', body: { configRevision: activity.configRevision, idempotencyKey, payload: {} }, fetchImpl },
  );
  const r = result?.result || {};
  const claimedDays = Number(r.claimedDays) || Number(result?.context?.state?.claimedDays) || before.claimedDays + 1;
  const points = Number(r.creditsGranted ?? before.rewardCredits) || 0;
  const expiresAt = typeof r.expiresAt === 'string' ? r.expiresAt : null;
  if (result?.replayed === true) {
    return { status: 'already', points: 0, claimedDays, expiresAt, message: t('今日已签到（累计 {n} 天）', { n: claimedDays }) };
  }
  return {
    status: 'checked-in', points, claimedDays, expiresAt,
    message: expiresAt
      ? t('签到成功 +{points} 积分（累计 {n} 天，{d} 到期）', { points, n: claimedDays, d: expiresAt.slice(0, 10) })
      : t('签到成功 +{points} 积分（累计 {n} 天）', { points, n: claimedDays }),
  };
}

// ── 开屏登录礼（一次性领取：slot(desktop_startup_modal, v3) → context 门控 → claim）──

export async function resolveLobsteraiStartupActivity(accessToken, opts = {}) {
  const a = LOBSTERAI_STARTUP_ACTIVITY;
  const q = new URLSearchParams({
    placement: a.placement,
    clientVersion: LOBSTERAI_CLIENT_VERSION,
    containerApiVersion: String(a.containerApiVersion),
    platform: a.platform,
  });
  const data = await lobsteraiCall(`${LOBSTERAI_PATHS.activitySlot}?${q}`, accessToken, opts);
  const act = data?.activity;
  if (data?.slotState === 'empty' || !act?.activityCode || act.activityType !== a.activityType) return null;
  return { activityCode: String(act.activityCode), configRevision: Number(act.configRevision) || 1, title: act.modalTitle || act.cardTitle || null };
}

/**
 * 有开屏登录礼就领，没有就什么都不做；同样状态门控（claimed / 非 active / 不可领 绝不打 claim）。
 * 回 {status: none|already|claimed|unavailable|error, points, expiresAt, message}。
 * 只有凭据失效会抛出（交给 withLobsteraiAuth 刷新重试）；其余失败收成 status:error，
 * 绝不连累每日签到的结果。
 */
export async function claimLobsteraiStartupBonus(accessToken, { fetchImpl = null, idempotencyKey = crypto.randomUUID() } = {}) {
  const opts = { fetchImpl };
  try {
    const activity = await resolveLobsteraiStartupActivity(accessToken, opts);
    if (!activity) return { status: 'none', points: 0 };
    const q = new URLSearchParams({ configRevision: String(activity.configRevision) });
    const ctx = await lobsteraiCall(`/api/client-activities/${encodeURIComponent(activity.activityCode)}/context?${q}`, accessToken, opts);
    const st = ctx?.state || {};
    if (st.claimed === true) return { status: 'already', points: 0, message: t('开屏登录礼已领取过') };
    const canClaim = st.claimable === true
      && (!ctx?.lifecycleState || ctx.lifecycleState === 'active')
      && Array.isArray(ctx?.actions) && ctx.actions.includes(LOBSTERAI_STARTUP_ACTIVITY.actionId);
    if (!canClaim) return { status: 'unavailable', points: 0 };
    const res = await lobsteraiCall(
      `/api/client-activities/${encodeURIComponent(activity.activityCode)}/actions/${LOBSTERAI_STARTUP_ACTIVITY.actionId}`,
      accessToken,
      { method: 'POST', body: { configRevision: activity.configRevision, idempotencyKey, payload: {} }, fetchImpl },
    );
    if (res?.replayed === true) return { status: 'already', points: 0, message: t('开屏登录礼已领取过') };
    const r = res?.result || {};
    const points = Number(r.creditsGranted ?? st.rewardCredits) || 0;
    const expiresAt = typeof r.expiresAt === 'string' ? r.expiresAt : null;
    return {
      status: 'claimed', points, expiresAt,
      message: expiresAt
        ? t('开屏登录礼 +{points} 积分（{d} 到期）', { points, d: expiresAt.slice(0, 10) })
        : t('开屏登录礼 +{points} 积分', { points }),
    };
  } catch (e) {
    if (e?.auth) throw e;
    if (Number(e?.code) === LOBSTERAI_ACTIVITY_ALREADY_CLAIMED) return { status: 'already', points: 0, message: t('开屏登录礼已领取过') };
    if (Number(e?.code) === LOBSTERAI_ACTIVITY_NOT_ACTIVE) return { status: 'unavailable', points: 0 };
    return { status: 'error', points: 0, message: t('开屏登录礼领取失败：{err}', { err: e?.message || String(e) }) };
  }
}

// ── 邀请进度（纯读：GET /api/invitation/progress；不调用 POST /api/invitation/code）──

export function normalizeLobsteraiInvite(p, reward = null) {
  const d = p && typeof p === 'object' ? p : {};
  const stage2 = d.stage1Completed === true;
  const code = typeof d.invitationCode === 'string' && d.invitationCode ? d.invitationCode : null;
  return {
    myCode: code,
    shareUrl: LOBSTERAI_INVITE_SHARE_URL,
    invitedCount: Number(d.invitedCount) || 0,
    currentStage: Number(d.currentStage) || 1,
    nextThreshold: num(stage2 ? d.stage2Threshold : d.stage1Threshold),
    nextReward: num(stage2 ? d.stage2RewardCredits : d.stage1RewardCredits),
    nextExtraReward: num(stage2 ? d.stage2ExtraRewardCredits : d.stage1ExtraRewardCredits),
    perInviteRewardCredits: num(d.perInviteRewardCredits),
    totalRewardCredits: Number(d.totalRewardCredits) || 0,
    stage1Completed: d.stage1Completed === true,
    stage2Completed: d.stage2Completed === true,
    rewardCredits: reward,
  };
}

/** 面板「我的邀请码」弹窗：进度 + 奖励池（奖励池 best-effort） */
export async function fetchLobsteraiInviteForAccount(account, ctx = {}) {
  return withLobsteraiAuth(account, ctx, async (token) => {
    const opts = { fetchImpl: ctx.fetchImpl };
    const progress = await lobsteraiCall(LOBSTERAI_PATHS.inviteProgress, token, opts);
    let reward = null;
    try { reward = await fetchLobsteraiRewardCredits(token, opts); } catch (e) { if (e?.auth) throw e; }
    return normalizeLobsteraiInvite(progress, reward);
  });
}

// ── providers.js 三入口 ──

/** 额度查询：quota 必须读到；奖励池 / 签到状态读不到只省略对应行 */
export async function fetchLobsteraiQuotaForAccount(account, ctx = {}) {
  return withLobsteraiAuth(account, ctx, async (token) => {
    const opts = { fetchImpl: ctx.fetchImpl };
    const q = await fetchLobsteraiQuotaRaw(token, opts);
    let reward = null;
    try { reward = await fetchLobsteraiRewardCredits(token, opts); } catch (e) { if (e?.auth) throw e; }
    const signin = await fetchLobsteraiSigninStatus(token, opts);
    return normalizeLobsteraiQuota(q, reward, signin);
  });
}

/**
 * 每日签到（checkin.js 调度器入口）。status：checked-in（含积分与连签）/ already / no-activity / failed；
 * 成功回写 balanceAfter（免费 + 奖励池余额）走既有落库口径。
 */
export async function checkinLobsterai(account, ctx = {}) {
  return withLobsteraiAuth(account, ctx, async (token) => {
    const r = await claimLobsteraiDailyCheckin(token, { fetchImpl: ctx.fetchImpl });
    // 开屏登录礼（一次性）：每轮顺带探一次，平时 slot 为空即 no-op；失败不影响每日签到
    const bonus = await claimLobsteraiStartupBonus(token, { fetchImpl: ctx.fetchImpl });
    if (bonus.status === 'claimed') ctx.log?.(bonus.message);
    else if (bonus.status === 'error') ctx.log?.(bonus.message);
    const bonusPts = bonus.status === 'claimed' ? bonus.points : 0;
    if (r.status === 'no-activity' && !bonusPts) return { status: 'no-activity', message: r.message };
    let balanceAfter;
    try {
      const opts = { fetchImpl: ctx.fetchImpl };
      const q = normalizeLobsteraiQuota(await fetchLobsteraiQuotaRaw(token, opts), await fetchLobsteraiRewardCredits(token, opts).catch(() => null));
      if (Number.isFinite(q.remaining)) balanceAfter = q.remaining;
    } catch {}
    // 只领到登录礼（每日签到已签 / 无活动）也算本轮领取成功；连签仍按每日签到口径
    const status = r.status === 'checked-in' || bonusPts ? 'checked-in' : r.status;
    const dailyPts = r.status === 'checked-in' ? r.points : 0;
    const streakBase = r.status === 'checked-in' ? Math.max(0, r.claimedDays - 1) : r.claimedDays;
    return {
      status,
      message: [r.status === 'no-activity' ? null : r.message, bonusPts ? bonus.message : null].filter(Boolean).join(t('；')),
      ...(status === 'checked-in' ? { claimedAmount: dailyPts + bonusPts } : {}),
      // 调度器对 checked-in 会再 +1：回「本轮之前的连签」；already 回当前累计；只领登录礼时减 1 抵消
      ...(r.claimedDays ? { streakDays: status === 'checked-in' && r.status !== 'checked-in' ? Math.max(0, r.claimedDays - 1) : streakBase } : {}),
      ...(balanceAfter !== undefined ? { balanceAfter } : {}),
      ...(bonus.status !== 'none' ? { startupBonus: { status: bonus.status, points: bonusPts } } : {}),
    };
  });
}

/** 添加账号时的身份补全：只有浏览器登录一条线（trusted），这里兜底读一次 quota 证明 token 活着 */
export async function verifyLobsteraiAccount(account) {
  await withLobsteraiAuth(account, {}, (token) => fetchLobsteraiQuotaRaw(token));
  const ident = lobsteraiIdentity(null, account.token);
  if (!ident.uid) throw new LobsteraiApiError(t('LobsterAI 身份验证失败（token 里没有用户 id）'));
  return { uid: ident.uid, name: null, email: null };
}
