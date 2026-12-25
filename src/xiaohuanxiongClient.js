/**
 * 办公小浣熊（商汤，office.xiaohuanxiong.com / xiaohuanxiong.com）积分余额 + 每日签到（issue #27）。
 *
 * ── 签到协议（2026-12 官网 bundle 考古 + 无凭据端点实测，10R 当年「13 路径 404」漏了 v2）──
 * 鉴权：`Authorization: Bearer <raccoon_token JWT>`（IAM token）+ `X-Raccoon-Language: zh`
 *   （企业身份另带 X-Org-Code，个人不带）。裸 Cookie 头打过去 401 code 200001（authorization_empty）。
 *
 * 两步签到（官网前端 daily-claim 类实锤）：
 *   1. POST /api/web/points/v2/daily-claim/prepare  body {} → { claim_token, points, business_date }
 *      - 无凭据探测实测存活：返 401 + code 200001（authorization_empty_error）
 *      - ⚠️ 2026-12-25 真机复验：**当天已领时 prepare 照样返回 code 0 + 新 claim_token**
 *        （不再打 1000007）——prepare 不能当「今日已领」探针用，唯一判据是下面的 setting_info
 *      - code 1000007 = 今日已领取（already），保留兼容
 *   2. POST /api/web/points/v2/daily-claim  body { claim_token, captcha_param }
 *      → { status:"claimed", granted_points, available_points }
 *      - claim_token 一次性：prepare 后必须立即 claim，过期（1000207）要重新 prepare
 *      - captcha_param 必填：阿里云滑块验证（SceneId 1pkmy0x3、prefix hk1r5l，官网前端硬编码）
 *      - 错误码（2026-12-25 对着官网 bundle 99349/71697 号模块逐条核过）：
 *        1000201=验证码无效、1000202=验证码组件不可用、1000203=token 过期、
 *        **1000204=今日已领（alreadyClaimed，不是「需验证码」！）**、1000205=处理中、
 *        1000206=验证失败、1000207=token 过期
 *        ⇒ 把 1000204 当「再要一次验证码」会导致一次点击弹两次滑块（2026-12-25 用户实测）
 *
 * 资格读取：GET /api/web/office/v3/setting_info → data.daily_point_claim.{enabled,status,points,
 *   business_date_timestamp}。status=="claimable" 才可领、"claimed" 即今日已领——这是上游**唯一**
 *   可靠的「今天领过没有」判据。
 *   ⚠️ 2026-12-25 实测：老址 /api/web/auth/v1/setting_info 已 **404**（端点搬家到 office/v3），
 *   打错地址时返回的是 HTML「404 page not found」而非 JSON，必须回退到新址再判失效，
 *   否则「今日已领」永远读不到 → 面板一直显示未领、每次都去弹滑块。
 *   企业身份（带 X-Org-Code）走 /api/web/org/user/v1/setting_info（bundle 86878 号模块实锤）。
 *
 * ── 余额（沿用 v1.5.0 只读接入，四桶构成）──
 *   GET /api/web/points/v1/balance → { available_points, daily_points, monthly_points,
 *   reward_points, topup_points, topup_frozen, ... }
 *   会话失效 = 401 + code 200001。消耗按桶顺序：每日→每月→奖励→加油包。
 *
 * ⚠ API 根 = 裸域 https://xiaohuanxiong.com（office 子域只负责页面；在 office 子域拼 API 会
 *   307 跳登录页，看起来像「会话失效」实际是 URL 错了——接入时最容易误判的一个）。
 *
 * 验证码：与 ZCode 同款阿里云滑块。桌面版（Electron）注册的隐藏窗口静默验证 provider
 * （见 desktop/main.js zcodeCaptchaVerify，参数化 cfg 可直接复用）；NAS / CLI 无 provider
 * → 走「需手动领取」分支，如实提示。
 *
 * 安全纪律：会话 cookie / JWT 只存本机账号库（0600），推 10Router 只带积分数字标量。
 */

import { fetchJsonRace } from './zcodeClient.js';
import { FETCH_TIMEOUT_MS } from './constants.js';
import { t } from './i18n.js';
import { snapshotAgeTag } from './externalQuota.js';

export const XHX_HOME_URL = 'https://office.xiaohuanxiong.com/home';
/** API 根 = 裸域（office 子域只负责页面，拼错会 307 跳登录） */
export const XHX_API_BASE = 'https://xiaohuanxiong.com';
export const XHX_BALANCE_URL = `${XHX_API_BASE}/api/web/points/v1/balance`;
export const XHX_USER_INFO_URL = `${XHX_API_BASE}/api/web/auth/v1/user_info`;
/**
 * 资格端点（2026-12-25 上游搬家）：个人身份 = office/v3，企业身份 = org/user/v1（带 X-Org-Code）。
 * 老址 auth/v1/setting_info 现已 404，仅作历史注释保留，不再请求。
 */
export const XHX_SETTING_INFO_URL = `${XHX_API_BASE}/api/web/office/v3/setting_info`;
export const XHX_SETTING_INFO_URL_ORG = `${XHX_API_BASE}/api/web/org/user/office/v1/setting_info`;
export const XHX_DAILY_PREPARE_URL = `${XHX_API_BASE}/api/web/points/v2/daily-claim/prepare`;
export const XHX_DAILY_CLAIM_URL = `${XHX_API_BASE}/api/web/points/v2/daily-claim`;

/** 阿里云滑块验证码配置（官网前端 bundle 硬编码，非服务端下发，2026-12 实锤） */
export const XHX_CAPTCHA_CFG = {
  region: 'cn',
  prefix: 'hk1r5l',
  sceneId: '1pkmy0x3',
  // 桌面壳的验证码窗口标题（壳里按 i18n 词典翻译；不给就用 ZCode 的默认标题）
  title: '完成验证码（办公小浣熊每日签到）',
};

const XHX_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';

// 签到业务码 → 归类（2026-12-25 对着官网 bundle 71697 号模块的错误码表逐条核过）
const CLAIM_ALREADY = 1000007;          // 今日已领取（prepare 侧；12-25 实测已领时 prepare 不再打这条）
const CLAIM_CAPTCHA_INVALID = 1000201;  // 验证码无效（真机实测：乱码 captcha_param 走这条）
const CLAIM_CAPTCHA_UNAVAILABLE = 1000202; // 验证码组件不可用（官网映射 captchaUnavailable → 终止本轮）
const CLAIM_TOKEN_EXPIRED_OLD = 1000203;   // claim_token 过期（bundle: expired + clearToken）
const CLAIM_ALREADY_ON_CLAIM = 1000204;    // ⚠️ 今日已领（bundle: alreadyClaimed）——不是「需验证码」！
const CLAIM_PROCESSING = 1000205;          // 上游处理中（bundle: processing → 状态未知，别重试）
const CLAIM_CAPTCHA_FAIL = 1000206;        // 验证码失败
const CLAIM_TOKEN_EXPIRED = 1000207;       // claim_token 过期

/**
 * 从 cookie 串或裸 JWT 里取 Bearer token。
 * 小浣熊 API 只认 `Authorization: Bearer <JWT>`（bundle 事实源），裸 Cookie 头打过去
 * 就是 401 + code 200001（authorization_empty）——token 从收割的 cookie 串里抽出来拼 Bearer。
 * ⚠️ 2026-12-25 真机实测：站点已把鉴权 cookie 从 `raccoon_token` **改名为 `xhx_token`**
 *   （同一枚 IAM JWT，值形状不变）。只认老名字会导致换号后收割不到凭据——面板显示
 *   「会话失效 / 未登录」，用户看着浏览器明明登着（2026-12-25 用户反馈「已登录状态没有识别」）。
 *   两个名字都吃，老 cookie 继续兼容。
 * 若 account.token 本身就是 JWT（无 cookie 格式，如扫码/OAuth 直存），直接返回。
 */
export const XHX_TOKEN_COOKIE_NAMES = ['raccoon_token', 'xhx_token'];

export function raccoonTokenOf(cookieOrToken) {
  const raw = String(cookieOrToken || '').trim();
  if (!raw) return null;
  for (const name of XHX_TOKEN_COOKIE_NAMES) {
    const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(raw);
    if (m) return decodeURIComponent(m[1].trim());
  }
  // 裸 JWT（三段 base64url）直接当 token
  return /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(raw) ? raw : null;
}

function xhxHeaders(token, { orgCode = '' } = {}) {
  return {
    Accept: 'application/json, text/plain, */*',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    'X-Raccoon-Language': 'zh',
    ...(orgCode ? { 'X-Org-Code': orgCode } : {}),
    Referer: XHX_HOME_URL,
    'User-Agent': XHX_UA,
  };
}

/** 通用 JSON 请求：返回 { code, message, data, httpStatus }；网络异常返回 { networkError } */
async function xhxApi(url, { token, method = 'GET', body = null, orgCode = '', fetchImpl, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  const doFetch = fetchImpl || ((u, init) => fetchJsonRace(u, { headers: init.headers, timeoutMs, method: init.method || 'GET', body: init.body }));
  try {
    const res = await doFetch(url, { method, headers: xhxHeaders(token, { orgCode }), ...(body !== null ? { body: JSON.stringify(body) } : {}) });
    let parsed;
    try { parsed = await res.json(); } catch { parsed = null; }
    return {
      httpStatus: res.status,
      code: parsed?.code ?? (res.ok ? 0 : res.status),
      message: parsed?.message || parsed?.msg || '',
      data: parsed?.data ?? null,
      raw: parsed,
    };
  } catch (e) {
    return { networkError: true, error: e?.message || String(e) };
  }
}

// ── 余额（只读，沿用 v1.5.0）────────────────────────────────────────────────

/**
 * balance 响应 → 积分余额。信封与字段：
 *   { code, message, data: { available_points, daily_points, monthly_points,
 *     reward_points, topup_points, topup_frozen, enterprise_topup_points? } }
 * 会话失效 = HTTP 401 + code 200001（authorization_empty_error）。
 */
export async function fetchRaccoonBalance(cookieOrToken, { fetchImpl, orgCode = '' } = {}) {
  const token = raccoonTokenOf(cookieOrToken);
  if (!token) return { ok: false, authExpired: true, error: '缺少 raccoon_token 凭据' };
  const r = await xhxApi(XHX_BALANCE_URL, { token, fetchImpl, orgCode });
  if (r.networkError) return { ok: false, error: r.error };
  if (r.httpStatus === 401 || r.httpStatus === 403 || r.code === 200001) {
    return { ok: false, status: r.httpStatus, authExpired: true, error: `会话失效（HTTP ${r.httpStatus}）` };
  }
  if (r.code !== 0) return { ok: false, status: r.httpStatus, code: r.code, error: r.message || `HTTP ${r.httpStatus}` };
  const d = r.data;
  const balance = Number(d?.available_points);
  if (!d || !Number.isFinite(balance) || balance < 0) {
    const keys = Object.keys(d || r.raw || {}).slice(0, 12).join(',');
    return { ok: false, status: r.httpStatus, error: `未能从响应中提取积分余额（响应字段：${keys || '空'}）`, raw: r.raw };
  }
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0;
  };
  const buckets = {
    daily: num(d.daily_points),
    monthly: num(d.monthly_points),
    reward: num(d.reward_points),
    topup: num(d.topup_points),
  };
  return { ok: true, balance: num(balance), buckets, raw: r.raw };
}

/** 身份尽力而为：auth/v1/user_info（{data:{id,name,…}}）；失败不影响余额（返回 null） */
export async function fetchRaccoonIdentity(cookieOrToken, { fetchImpl, orgCode = '' } = {}) {
  const token = raccoonTokenOf(cookieOrToken);
  if (!token) return null;
  const r = await xhxApi(XHX_USER_INFO_URL, { token, fetchImpl, orgCode });
  if (r.networkError || r.code !== 0) return null;
  const d = r.data && typeof r.data === 'object' ? r.data : {};
  const id = d.id || d.user_id || d.uid || null;
  const name = d.name || d.nickname || d.username || null;
  const email = d.email || null;
  return id || name || email ? { id: id ? String(id) : null, name, email } : null;
}

/**
 * 资格状态：setting_info → daily_point_claim.{enabled,status,points,business_date_timestamp}。
 * 这是上游**唯一**可靠的「今天领过没有」判据（prepare 已领会照样返 code 0，见文件头），
 * 面板徽章与签到前置判定都吃它。失败返回 null（不阻断主流程，签到仍会打上游）。
 *
 * 端点选址按 bundle 86878 号模块：个人 = office/v3，企业（有 X-Org-Code）= org/user/office/v1；
 * 两处都试一遍再判失败——上游 2026-12 刚搬过一次家（老址 auth/v1 现 404），
 * 且 404 回的是 HTML 而非 JSON（xhxApi 会把 code 记成 404），不能当成「会话失效」。
 */
export async function fetchRaccoonClaimQualification(cookieOrToken, { fetchImpl, orgCode = '' } = {}) {
  const token = raccoonTokenOf(cookieOrToken);
  if (!token) return null;
  const urls = orgCode
    ? [XHX_SETTING_INFO_URL_ORG, XHX_SETTING_INFO_URL]
    : [XHX_SETTING_INFO_URL, XHX_SETTING_INFO_URL_ORG];
  for (const url of urls) {
    const r = await xhxApi(url, { token, fetchImpl, orgCode });
    if (r.networkError) return null;               // 网络问题不重试第二个地址
    if (r.httpStatus === 401 || r.httpStatus === 403 || r.code === 200001) {
      return { authExpired: true, enabled: null, status: null };
    }
    if (r.code !== 0) continue;                    // 404 / 其它非 0 → 换下一个候选地址
    const dc = r.data?.daily_point_claim;
    if (!dc || typeof dc !== 'object') continue;
    const ts = Number(dc.business_date_timestamp);
    return {
      enabled: dc.enabled === true,
      status: dc.status || null,
      points: Number.isFinite(Number(dc.points)) ? Number(dc.points) : null,
      // 业务日（上游按 UTC+8 0 点翻日）：换算成 YYYY-MM-DD 供面板与本地记忆比对
      businessDate: Number.isFinite(ts) && ts > 0
        ? new Date(ts + 8 * 3600_000).toISOString().slice(0, 10)
        : null,
    };
  }
  return null;
}

/** 断面快照入库形状（capture/reprobe 共用）：余额 + 四桶 + 时间戳 */
export function raccoonSnapshot(bal) {
  return {
    amount: bal.balance,
    buckets: bal.buckets,
    at: new Date().toISOString(),
  };
}

// ── 每日签到 ────────────────────────────────────────────────────────────────

/**
 * 第一步：prepare 领取。POST /v2/daily-claim/prepare → { claim_token, points }
 * @returns {{ ok: boolean, claim_token?: string, points?: number, already?: boolean, authExpired?: boolean, error?: string, code?: number }}
 */
export async function prepareDailyClaim(cookieOrToken, { fetchImpl, orgCode = '' } = {}) {
  const token = raccoonTokenOf(cookieOrToken);
  if (!token) return { ok: false, authExpired: true, error: '缺少 raccoon_token 凭据' };
  const r = await xhxApi(XHX_DAILY_PREPARE_URL, { token, method: 'POST', body: {}, fetchImpl, orgCode, timeoutMs: 15000 });
  if (r.networkError) return { ok: false, error: r.error };
  if (r.httpStatus === 401 || r.httpStatus === 403 || r.code === 200001) {
    return { ok: false, authExpired: true, status: r.httpStatus, error: `会话失效（HTTP ${r.httpStatus}）` };
  }
  if (r.code === CLAIM_ALREADY) return { ok: false, already: true, code: r.code, error: r.message || '今日积分已领取' };
  if (r.code !== 0) return { ok: false, code: r.code, error: r.message || `prepare 失败（code ${r.code}）` };
  const d = r.data;
  const claimToken = d?.claim_token;
  const points = Number(d?.points);
  if (!claimToken || !Number.isFinite(points)) {
    return { ok: false, error: 'prepare 响应缺少 claim_token/points' };
  }
  return { ok: true, claim_token: String(claimToken), points, raw: r.raw };
}

/**
 * 第二步：领取。POST /v2/daily-claim body { claim_token, captcha_param }
 * ⚠️ captcha_param **必须是非空字符串**（2026-12-15 真机实测）：
 *   空串 / 缺字段 / null / 对象 → HTTP 400 + code 100000 request_body_error
 *   （"request body empty or json invalid"——服务端把「验证码参数为空」也报成这句通用错）
 *   非空串（哪怕是乱码）→ 过了 body 校验，进业务校验：
 *     1000201 captcha_invalid（验证失败）、1000204 **今日已领**、1000206 验证码失败
 *   ⇒ 不存在「不带验证码直接领」这条路，必须先拿到阿里云滑块结果再 claim。
 * @returns {{ ok: boolean, granted_points?: number, available_points?: number, already?: boolean, captchaUnavailable?: boolean, processing?: boolean, captchaFail?: boolean, tokenExpired?: boolean, authExpired?: boolean, error?: string, code?: number }}
 */
export async function claimDailyPoints(cookieOrToken, claimToken, captchaParam = '', { fetchImpl, orgCode = '' } = {}) {
  const token = raccoonTokenOf(cookieOrToken);
  if (!token) return { ok: false, authExpired: true, error: '缺少 raccoon_token 凭据' };
  if (!claimToken) return { ok: false, error: '缺少 claim_token（需先 prepare）' };
  const r = await xhxApi(XHX_DAILY_CLAIM_URL, {
    token, method: 'POST',
    body: { claim_token: claimToken, captcha_param: captchaParam || '' },
    fetchImpl, orgCode, timeoutMs: 15000,
  });
  if (r.networkError) return { ok: false, error: r.error };
  if (r.httpStatus === 401 || r.httpStatus === 403 || r.code === 200001) {
    return { ok: false, authExpired: true, status: r.httpStatus, error: `会话失效（HTTP ${r.httpStatus}）` };
  }
  if (r.code === CLAIM_CAPTCHA_INVALID) return { ok: false, captchaFail: true, code: r.code, error: r.message || '验证码验证失败' };
  // ⚠️ 1000204 = 今日已领（官网 bundle 71697 映射 alreadyClaimed）。此前按「需验证码」处理，
  // 于是签到流程把它当验证码被拒 → 再要一次滑块 → 一次点击弹两次滑块（2026-12-25 用户实测）。
  if (r.code === CLAIM_ALREADY_ON_CLAIM) return { ok: false, already: true, code: r.code, error: r.message || '今日积分已领取' };
  if (r.code === CLAIM_CAPTCHA_UNAVAILABLE) return { ok: false, captchaUnavailable: true, code: r.code, error: r.message || '验证码组件不可用' };
  if (r.code === CLAIM_PROCESSING) return { ok: false, processing: true, code: r.code, error: r.message || '上游处理中，请稍后查看是否已到账' };
  if (r.code === CLAIM_TOKEN_EXPIRED_OLD || r.code === CLAIM_TOKEN_EXPIRED) return { ok: false, tokenExpired: true, code: r.code, error: r.message || 'claim_token 已过期' };
  if (r.code === CLAIM_CAPTCHA_FAIL) return { ok: false, captchaFail: true, code: r.code, error: r.message || '验证码验证失败' };
  if (r.code !== 0) return { ok: false, code: r.code, error: r.message || `领取失败（code ${r.code}）` };
  const d = r.data;
  if (d?.status !== 'claimed' || !Number.isFinite(Number(d?.granted_points))) {
    return { ok: false, code: r.code, error: '领取响应状态异常（status 非 claimed）' };
  }
  return {
    ok: true,
    granted_points: Number(d.granted_points),
    available_points: Number(d.available_points),
    raw: r.raw,
  };
}

// ── 验证码 provider（桌面版注册，NAS/CLI 为 null → 需手动）───────────────────

let captchaProvider = null;
export function setXhxCaptchaProvider(fn) { captchaProvider = typeof fn === 'function' ? fn : null; }
export function hasXhxCaptchaProvider() { return Boolean(captchaProvider); }
export function getXhxCaptchaProvider() { return captchaProvider; }

// ── 签到主入口（资格预检 → prepare → 滑块 → claim；错误码按官网 bundle 语义）──

/**
 * 为单个小浣熊账号执行一次每日签到。
 * 策略（对齐官网前端 daily-claim 状态机，2026-12-25 对着真 bundle 逐条核过）：
 *   1. setting_info 预检：status=='claimed' → 直接 already。
 *      ⚠️ 这一步是**唯一**可靠的「今天领过没有」判据——上游 prepare 在已领当天照样返回
 *      code 0 + 新 claim_token（12-25 真机复验），靠 prepare 判已领会白弹一次滑块。
 *   2. prepare 拿 claim_token；1000007 → already（保留兼容）
 *   3. 走验证码：provider（桌面隐藏窗口静默过阿里云滑块，被风控才显示窗口让人工拖）
 *      拿 captcha_param → claim。
 *      ⚠️ 服务端强制 captcha_param 非空（空串/缺字段一律 100000 request_body_error，
 *      2026-12-15 真机实测）——没有「不带验证码直接领」这条路，别再浪费一次请求
 *   4. 只有「验证码真被拒」（1000201/1000206）或「claim_token 过期」（1000203/1000207）
 *      才换新验证码重试一轮；1000204=已领、1000202=组件不可用、1000205=处理中一律终止本轮。
 *      ⚠️ 此前把 1000204 当「需验证码」→ 一次点击弹两次滑块（2026-12-25 用户实测）
 *   5. 无 provider（NAS/CLI）或两轮全拒 → 标「需手动」
 * @returns {{ status, message, claimedAmount?, amount?, balanceAfter?, riskBlocked?, claimDate? }}
 */
export async function checkinXiaohuanxiong(account, ctx = {}) {
  const fetchImpl = ctx?.fetchImpl;
  const orgCode = typeof ctx?.orgCode === 'string' ? ctx.orgCode : '';
  const token = raccoonTokenOf(account?.token);
  if (!token) {
    return { status: 'failed', authExpired: true, message: t('办公小浣熊凭据缺失，请在「网页会话」页重新登录捕获') };
  }
  const log = ctx?.log || (() => {});

  // 第 0 步：资格预检（setting_info）。读不到不阻断——上游若真已领会在 claim 侧回 1000204
  // 本地快路径：上一轮已确认「今日已领」（签到成功落库 / 额度轮顺带读取），且业务日仍是今天
  // → 直接 already，一次网络都不打。这是「连点两次弹两次滑块」的第二道闸。
  const bizToday = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const cached = account?.meta?.xhxClaim;
  if (cached && cached.status === 'claimed' && (!cached.businessDate || cached.businessDate === bizToday)) {
    return { status: 'already', message: t('今日积分已领取'), claimDate: cached.businessDate || bizToday };
  }
  const qual = await fetchRaccoonClaimQualification(account.token, { fetchImpl, orgCode }).catch(() => null);
  if (qual?.authExpired) {
    return { status: 'failed', authExpired: true, message: t('办公小浣熊会话已失效，请重新登录捕获') };
  }
  if (qual && qual.enabled === false) {
    return { status: 'no-activity', message: t('当前账号未开启每日积分领取') };
  }
  if (qual && qual.status === 'claimed') {
    return {
      status: 'already', message: t('今日积分已领取'), claimDate: qual.businessDate || bizToday,
      // 上游权威状态回传，由 checkin.js 落 meta.xhxClaim（面板徽章同一口径，不再挂「未领取」）
      claimState: { status: 'claimed', businessDate: qual.businessDate || bizToday, points: qual.points ?? null },
    };
  }

  // 第 1 步：prepare
  let prep = await prepareDailyClaim(account.token, { fetchImpl, orgCode });
  if (prep.authExpired) {
    return { status: 'failed', authExpired: true, message: t('办公小浣熊会话已失效，请重新登录捕获') };
  }
  if (prep.already) {
    return { status: 'already', message: t('今日积分已领取') };
  }
  if (!prep.ok) {
    return { status: 'failed', message: prep.error || t('办公小浣熊签到 prepare 失败') };
  }

  const doClaim = async (captchaParam) => claimDailyPoints(account.token, prep.claim_token, captchaParam, { fetchImpl, orgCode });

  // 第 2 步：验证码。服务端强制 captcha_param 非空（空串/缺字段一律 100000 request_body_error，
  // 2026-12-15 真机实测）——不存在「不带验证码直接领」这条路，必须先过阿里云滑块。
  if (!captchaProvider) {
    // 定时轮（scheduled: true，用户排好的「每日定时签到」到点触发）且当前环境没有验证码通道：
    // 桌面版有隐藏窗口 provider，到点走静默/弹窗滑块；这里只有 NAS/CLI 的 daemon 才会走到。
    if (ctx?.scheduled) {
      return {
        status: 'failed',
        message: t('定时签到已到点，但当前环境无法完成滑块验证——请在桌面版 CreditDaddy 里开启定时签到，或到面板的小浣熊页点「立即签到」手动完成'),
        riskBlocked: false,
      };
    }
    return {
      status: 'limited',
      message: t('需要人机验证，本环境无法自动通过，请在 CreditDaddy 面板的小浣熊页点「立即签到」手动完成'),
      riskBlocked: false,
    };
  }

  // provider 两种返回形状都吃：{ captchaParam } 或裸字符串
  const captchaParamOf = (p) => (typeof p === 'string' ? p : (p && typeof p === 'object' ? (p.captchaParam || '') : ''));
  const checkedIn = (r, silent) => ({
    status: 'checked-in',
    message: silent
      ? t('已领取每日积分 +{n}（静默验证码）', { n: r.granted_points })
      : t('已领取每日积分 +{n}', { n: r.granted_points }),
    claimedAmount: r.granted_points,
    amount: r.granted_points,
    // 领成功即把上游状态带回（checkin.js 落 meta.xhxClaim）：同一天再点「立即签到」
    // 走上面的本地快路径直接 already，不会重新 prepare/弹滑块
    claimState: { status: 'claimed', businessDate: bizToday, points: r.granted_points },
    ...(Number.isFinite(r.available_points) ? { balanceAfter: r.available_points } : {}),
  });
  // 重新 prepare（claim_token 过期时用），返回新的 claim_token 或 null
  const reprepare = async () => {
    log(t('claim_token 过期，重新 prepare'));
    const p = await prepareDailyClaim(account.token, { fetchImpl, orgCode });
    if (p.already) return 'already';
    if (!p.ok) return null;
    prep = p;
    return p.claim_token;
  };
  // claim 被拒后的统一归类：已领 / 终止 / 可重试（只重试一次，避免连弹滑块）
  const refused = (r) => (r.already
    ? { status: 'already', message: t('今日积分已领取'), claimState: { status: 'claimed', businessDate: bizToday, points: null } }
    : r.captchaUnavailable
      ? { status: 'limited', claimState: { status: 'claimable', businessDate: bizToday, points: prep.points ?? null }, message: t('验证码组件不可用，请稍后在 CreditDaddy 面板的小浣熊页点「立即签到」重试'), riskBlocked: false }
      : r.processing
        ? { status: 'failed', message: t('上游正在处理本次领取，请稍后刷新查看是否已到账') }
        : null);

  try {
    const captchaParam = captchaParamOf(await captchaProvider(XHX_CAPTCHA_CFG));
    if (!captchaParam) {
      return { status: 'failed', message: t('验证码未返回有效参数，请重试') };
    }
    let r = await doClaim(captchaParam);
    if (r.ok) return checkedIn(r, true);
    const stop1 = refused(r);
    if (stop1) return stop1;
    if (r.tokenExpired) {
      const again = await reprepare();
      if (again === 'already') return { status: 'already', message: t('今日积分已领取') };
      if (!again) return { status: 'failed', message: t('重新 prepare 失败') };
      r = await doClaim(captchaParam);
      if (r.ok) return checkedIn(r, true);
      const stop2 = refused(r);
      if (stop2) return stop2;
    }
    // 验证码真被拒（1000201/1000206）或 token 过期：换新验证码再试一轮（桌面 provider 静默优先，
    // 被风控才会显示窗口让人工拖——与官网前端「先静默验、失败弹滑块」同构）。
    // ⚠️ 定时轮（scheduled: true）不重试：到点是用户在睡觉/干活的时候，第二轮等于再弹一次
    // 窗口催命（2026-12-25 用户拍板「到点自动领，被拦就弹一次滑块让人工过」——一次，不是两次）。
    // 本轮没领上会如实留「待人工验证」，下次进面板点一下即可。
    if ((r.captchaFail || r.tokenExpired) && !ctx?.scheduled) {
      log(t('首轮验证码被拒，换新验证码重试'));
      const captchaParam2 = captchaParamOf(await captchaProvider(XHX_CAPTCHA_CFG));
      if (!captchaParam2) {
        return { status: 'failed', message: t('验证码未返回有效参数，请重试') };
      }
      const r2 = await doClaim(captchaParam2);
      if (r2.ok) return checkedIn(r2, true);
      const stop3 = refused(r2);
      if (stop3) return stop3;
      if (r2.captchaFail || r2.tokenExpired) {
        return {
          status: 'limited',
          claimState: { status: 'claimable', businessDate: bizToday, points: prep.points ?? null },
          message: t('验证码未通过，请在 CreditDaddy 面板的小浣熊页点「立即签到」手动完成人机验证'),
          riskBlocked: false,
        };
      }
      return { status: 'failed', message: r2.error || t('办公小浣熊签到失败') };
    }
    if (r.captchaFail || r.tokenExpired) {
      // 定时轮到此为止：滑块已被拒一次，不再要第二次。状态如实给「待人工」——
      // 既不能报 checked-in（没领到），也不能报 failed（会被记成失败、面板红字吓人），
      // 更不能落 claimed（上游明明还说可领）。
      return {
        status: 'limited',
        claimState: { status: 'claimable', businessDate: bizToday, points: prep.points ?? null },
        message: t('验证码未通过，请在 CreditDaddy 面板的小浣熊页点「立即签到」手动完成人机验证'),
        riskBlocked: false,
      };
    }
    return { status: 'failed', message: r.error || t('办公小浣熊签到失败') };
  } catch (e) {
    return {
      status: 'limited',
      message: t('验证码未完成，请在 CreditDaddy 面板的小浣熊页点「立即签到」手动完成人机验证'),
      riskBlocked: false,
    };
  }
}

// ── 10Router 推卡载荷（沿用 v1.5.0 只读口径）────────────────────────────────

/**
 * 组装办公小浣熊的 10Router external-quota 载荷（储值积分卡，modelscope 同口径）：
 *  - Balance 行 = available_points（isCreditBalance + summarizesDetail，不进逐包明细）；
 *  - 四条 detailOnly 明细腿 = 每日 / 每月 / 奖励 / 加油包（0 腿也出行，对位官方构成 UI）。
 * @param {object} account  meta.raccoonSession（身份）/ meta.raccoonBalance（快照）
 * @param {{ balance?: number, buckets?: object, error?: string, authInvalid?: boolean }} [liveData]
 *   authInvalid = live 拉取明确 401/403（会话失效）——不回退旧快照，降级 message 状态卡
 * @returns {{ source: string, payload: object }}
 */
export function buildXhxQuotaPayload(account, liveData = null) {
  const sess = account?.meta?.raccoonSession || {};
  const userId = account?.uid || sess.id || '';
  const short = String(userId).toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24);
  const source = short ? `xiaohuanxiong-${short}`.slice(0, 32) : `xiaohuanxiong-${(account?.id || 'default').slice(0, 24)}`;
  const nameStr = String(account?.name || '').trim();
  const email = sess.email || /[\w.+-]+@[\w-]+\.[\w.]+/.exec(nameStr)?.[0] || '';
  const label = (nameStr || (email ? `办公小浣熊 (${email})` : '办公小浣熊')).slice(0, 100);

  if (liveData?.authInvalid) {
    return {
      source,
      payload: {
        provider: 'xiaohuanxiong',
        label,
        message: liveData.error || t('办公小浣熊会话已失效，请在 CreditDaddy「网页会话」页重新登录捕获'),
      },
    };
  }

  let balance = liveData?.balance;
  let ageTag = '';
  if (!Number.isFinite(balance)) {
    const snap = account?.meta?.quotaSnapshot;
    balance = Number(snap?.total ?? account?.meta?.raccoonBalance?.amount);
    ageTag = snapshotAgeTag(snap?.at ? snap : account?.meta?.raccoonBalance);
  }
  const payload = { provider: 'xiaohuanxiong', label, plan: t('积分余额') + ageTag };

  if (Number.isFinite(balance) && balance >= 0) {
    const buckets = (liveData?.buckets || account?.meta?.raccoonBalance?.buckets) || {};
    const f = (n) => Number(n || 0).toFixed(0);
    const subText = t('每日 {daily} · 每月 {monthly} · 奖励 {reward} · 加油包 {topup}', {
      daily: f(buckets.daily), monthly: f(buckets.monthly), reward: f(buckets.reward), topup: f(buckets.topup),
    });
    payload.quotas = {
      Balance: {
        name: `${subText} (${t('积分')})`,
        used: 0,
        total: Math.max(0, balance) || 0.000001,
        remainingPercentage: balance > 0 ? 100 : 0,
        displayRemaining: true,
        isCreditBalance: true,
        summarizesDetail: true,
      },
    };
    const legs = [
      ['Daily', t('每日额度'), buckets.daily],
      ['Monthly', t('每月额度'), buckets.monthly],
      ['Reward', t('奖励积分'), buckets.reward],
      ['Topup', t('加油包'), buckets.topup],
    ];
    for (const [key, name, val] of legs) {
      const v = Number.isFinite(Number(val)) ? Number(val) : 0;
      payload.quotas[key] = {
        name,
        used: 0,
        total: Math.max(0, v) || 0.000001,
        remainingPercentage: v > 0 ? 100 : 0,
        displayRemaining: true,
        isCreditBalance: true,
        detailOnly: true,
      };
    }
  } else {
    payload.message = liveData?.error || t('办公小浣熊会话已失效，请在 CreditDaddy「网页会话」页重新登录捕获');
  }

  return { source, payload };
}
