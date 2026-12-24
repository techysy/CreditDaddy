/**
 * 办公小浣熊（商汤，office.xiaohuanxiong.com / xiaohuanxiong.com）积分余额 + 每日签到（issue #27）。
 *
 * ── 签到协议（2026-12 官网 bundle 考古 + 无凭据端点实测，10R 当年「13 路径 404」漏了 v2）──
 * 鉴权：`Authorization: Bearer <raccoon_token JWT>`（IAM token）+ `X-Raccoon-Language: zh`
 *   （企业身份另带 X-Org-Code，个人不带）。裸 Cookie 头打过去 401 code 200001（authorization_empty）。
 *
 * 两步签到（官网前端 daily-claim 类实锤）：
 *   1. POST /api/web/points/v2/daily-claim/prepare  body {} → { claim_token, points }
 *      - 无凭据探测实测存活：返 401 + code 200001（authorization_empty_error）
 *      - code 1000007 = 今日已领取（already），其他非 0 抛错
 *   2. POST /api/web/points/v2/daily-claim  body { claim_token, captcha_param }
 *      → { status:"claimed", granted_points, available_points }
 *      - claim_token 一次性：prepare 后必须立即 claim，过期（1000207）要重新 prepare
 *      - captcha_param 必填：阿里云滑块验证（SceneId 1pkmy0x3、prefix hk1r5l，官网前端硬编码）
 *      - 错误码：1000204=需验证码、1000206=验证码失败、1000207=token 过期
 *
 * 资格读取：GET /api/web/auth/v1/setting_info → data.daily_point_claim.{enabled,status}
 *   status=="claimable" 才可领（status==claimed 等则跳过）。该端点在裸域 404，走个人版基址。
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
export const XHX_SETTING_INFO_URL = `${XHX_API_BASE}/api/web/auth/v1/setting_info`;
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

// 签到业务码 → 归类
const CLAIM_ALREADY = 1000007;       // 今日已领取
const CLAIM_CAPTCHA_INVALID = 1000201; // 验证码无效（真机实测：乱码 captcha_param 走这条）
const CLAIM_NEED_CAPTCHA = 1000204;  // 需验证码
const CLAIM_CAPTCHA_FAIL = 1000206;  // 验证码失败
const CLAIM_TOKEN_EXPIRED = 1000207; // claim_token 过期

/**
 * 从 cookie 串或裸 JWT 里取 Bearer token。
 * 小浣熊 API 只认 `Authorization: Bearer <raccoon_token>`（bundle 事实源），裸 Cookie 头打过去
 * 就是 401 + code 200001（authorization_empty）——token 从收割的 cookie 串里抽出来拼 Bearer。
 * 若 account.token 本身就是 JWT（无 cookie 格式，如 OAuth 直存），直接返回。
 */
export function raccoonTokenOf(cookieOrToken) {
  const raw = String(cookieOrToken || '').trim();
  if (!raw) return null;
  const m = /(?:^|;\s*)raccoon_token=([^;]+)/.exec(raw);
  if (m) return decodeURIComponent(m[1].trim());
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

/** 资格状态：setting_info → daily_point_claim.{enabled,status}。失败返回 null（不阻断签到主流程） */
export async function fetchRaccoonClaimQualification(cookieOrToken, { fetchImpl, orgCode = '' } = {}) {
  const token = raccoonTokenOf(cookieOrToken);
  if (!token) return null;
  const r = await xhxApi(XHX_SETTING_INFO_URL, { token, fetchImpl, orgCode });
  if (r.networkError || r.code !== 0) return null;
  const dc = r.data?.daily_point_claim;
  if (!dc || typeof dc !== 'object') return null;
  return { enabled: dc.enabled === true, status: dc.status || null };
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
 *     1000201 captcha_invalid（验证失败）、1000204 需验证码、1000206 验证码失败
 *   ⇒ 不存在「不带验证码直接领」这条路，必须先拿到阿里云滑块结果再 claim。
 * @returns {{ ok: boolean, granted_points?: number, available_points?: number, needCaptcha?: boolean, captchaFail?: boolean, tokenExpired?: boolean, authExpired?: boolean, error?: string, code?: number }}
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
  if (r.code === CLAIM_NEED_CAPTCHA) return { ok: false, needCaptcha: true, code: r.code, error: r.message || '需要人机验证' };
  if (r.code === CLAIM_CAPTCHA_FAIL) return { ok: false, captchaFail: true, code: r.code, error: r.message || '验证码验证失败' };
  if (r.code === CLAIM_TOKEN_EXPIRED) return { ok: false, tokenExpired: true, code: r.code, error: r.message || 'claim_token 已过期' };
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

// ── 签到主入口（照 ZCode 模式：先不带验证码试 → 被拒走验证码 → 无 provider 需手动）──

/**
 * 为单个小浣熊账号执行一次每日签到。
 * 策略（对齐用户手动路径，逐级尝试）：
 *   1. prepare 拿 claim_token；1000007 → already
 *   2. 走验证码：provider（桌面隐藏窗口静默过阿里云滑块）拿 captcha_param → claim。
 *      ⚠️ 服务端强制 captcha_param 非空（空串/缺字段一律 100000 request_body_error，
 *      2026-12-15 真机实测）——没有「不带验证码直接领」这条路，别再浪费一次请求
 *   3. 验证码被拒（1000201/1000204/1000206）或 claim_token 过期（1000207）→
 *      换新验证码再试一轮（过期时先重新 prepare）
 *   4. 无 provider（NAS/CLI）或两轮全拒 → 标「需手动」
 * @returns {{ status, message, claimedAmount?, amount?, balanceAfter?, riskBlocked? }}
 */
export async function checkinXiaohuanxiong(account, ctx = {}) {
  const fetchImpl = ctx?.fetchImpl;
  const orgCode = typeof ctx?.orgCode === 'string' ? ctx.orgCode : '';
  const token = raccoonTokenOf(account?.token);
  if (!token) {
    return { status: 'failed', authExpired: true, message: t('办公小浣熊凭据缺失，请在「网页会话」页重新登录捕获') };
  }
  const log = ctx?.log || (() => {});

  // 资格预检（失败不阻断——prepare 本身也是资格探针）
  const qual = await fetchRaccoonClaimQualification(account.token, { fetchImpl, orgCode }).catch(() => null);
  if (qual && qual.enabled === false) {
    return { status: 'no-activity', message: t('当前账号未开启每日积分领取') };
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
        message: t('定时签到已到点，但当前环境无法完成滑块验证——请在桌面版 CreditDaddy 里开启定时签到，或到面板「立即签到」手动完成'),
        riskBlocked: false,
      };
    }
    return {
      status: 'limited',
      message: t('需要人机验证，本环境无法自动通过，请在面板「立即签到」手动完成'),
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

  try {
    const captchaParam = captchaParamOf(await captchaProvider(XHX_CAPTCHA_CFG));
    if (!captchaParam) {
      return { status: 'failed', message: t('验证码未返回有效参数，请重试') };
    }
    let r = await doClaim(captchaParam);
    if (r.ok) return checkedIn(r, true);
    if (r.tokenExpired) {
      const again = await reprepare();
      if (again === 'already') return { status: 'already', message: t('今日积分已领取') };
      if (!again) return { status: 'failed', message: t('重新 prepare 失败') };
      r = await doClaim(captchaParam);
      if (r.ok) return checkedIn(r, true);
    }
    // 验证码被拒（1000201/1000204/1000206）或 token 过期：换新验证码再试一轮
    if (r.captchaFail || r.needCaptcha || r.tokenExpired) {
      if (r.tokenExpired) {
        const again = await reprepare();
        if (again === 'already') return { status: 'already', message: t('今日积分已领取') };
        if (!again) return { status: 'failed', message: t('重新 prepare 失败') };
      }
      log(t('首轮验证码被拒，换新验证码重试'));
      const captchaParam2 = captchaParamOf(await captchaProvider(XHX_CAPTCHA_CFG));
      if (!captchaParam2) {
        return { status: 'failed', message: t('验证码未返回有效参数，请重试') };
      }
      const r2 = await doClaim(captchaParam2);
      if (r2.ok) return checkedIn(r2, true);
      if (r2.captchaFail || r2.needCaptcha || r2.tokenExpired) {
        return {
          status: 'limited',
          message: t('验证码未通过，请在面板「立即签到」手动完成人机验证'),
        };
      }
      return { status: 'failed', message: r2.error || t('办公小浣熊签到失败') };
    }
    return { status: 'failed', message: r.error || t('办公小浣熊签到失败') };
  } catch (e) {
    return {
      status: 'limited',
      message: t('验证码未完成，请在面板「立即签到」手动完成人机验证'),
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
