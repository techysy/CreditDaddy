/**
 * DeepSeek 开放平台（platform.deepseek.com）网页会话与余额抓取。
 *
 * 10Router 的 deepseek API Key 渠道只在用户配置了 apiKey 时通过
 * `GET https://api.deepseek.com/user/balance` 出卡；如果只在平台网页端登录、
 * 或想监控欠费/余额（如 `- ¥0.53 CNY`），凭据来自浏览器 localStorage：
 *   - `userToken`：JSON `{ value: "<token>", __version: "0" }`（也兼容裸串）
 *   - `__appKit_userInfo`：JSON `{ value: { id, email, mobile, mobile_number }, __version: "0" }`
 *
 * 平台后端接口（2026-12 实测线上前端分包）：
 *   - 余额汇总：`GET https://platform.deepseek.com/api/v0/users/get_user_summary`
 *     返回 `data.biz_data.{ normal_wallets, bonus_wallets, total_costs, total_usage, monthly_usage }`
 *     （`normal_wallets` / `bonus_wallets` 中的 `balance` 允许为负，如 `-0.53` CNY）
 *   - 身份兜底：`GET https://platform.deepseek.com/auth-api/v0/users/current`
 *     未登录 / 过期统一返回 HTTP 200 `{ code: 40002|40003 }`。
 *
 * 安全纪律：仅向 10Router 推送额度标量/状态文案，userToken 与 Cookie 绝不出本机。
 */

import { fetchJsonRace } from './zcodeClient.js';
import { FETCH_TIMEOUT_MS } from './constants.js';
import { t } from './i18n.js';
import { snapshotAgeTag } from './externalQuota.js';

export const DEEPSEEK_PLATFORM_BASE = 'https://platform.deepseek.com';
export const DEEPSEEK_SUMMARY_URL = `${DEEPSEEK_PLATFORM_BASE}/api/v0/users/get_user_summary`;
export const DEEPSEEK_USER_CURRENT_URL = `${DEEPSEEK_PLATFORM_BASE}/auth-api/v0/users/current`;
export const DEEPSEEK_USAGE_URL = `${DEEPSEEK_PLATFORM_BASE}/usage`;
export const DEEPSEEK_STORAGE_KEYS = ['userToken', '__appKit_userInfo'];

function deepseekHeaders(token) {
  const tzOffsetSec = -new Date().getTimezoneOffset() * 60;
  return {
    Authorization: `Bearer ${String(token || '').trim()}`,
    Accept: 'application/json, text/plain, */*',
    Referer: `${DEEPSEEK_USAGE_URL}`,
    'x-client-bundle-id': 'com.deepseek.chat',
    'x-client-platform': 'web',
    'x-client-version': '1.0.1',
    'x-client-locale': 'zh_CN',
    'x-client-timezone-offset': String(tzOffsetSec),
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
  };
}

function unwrapVersionedValue(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'object') {
    return Object.prototype.hasOwnProperty.call(raw, 'value') ? raw.value : raw;
  }
  const s = String(raw).trim();
  if (!s) return null;
  if (s.startsWith('{') || s.startsWith('"')) {
    try {
      const parsed = JSON.parse(s);
      if (parsed && typeof parsed === 'object' && Object.prototype.hasOwnProperty.call(parsed, 'value')) {
        return parsed.value;
      }
      return parsed;
    } catch {
      return s;
    }
  }
  return s;
}

/**
 * 从粘贴文本 / Cookie / localStorage JSON 中宽容提取 DeepSeek `userToken`。
 * 支持：
 *  - 裸 token
 *  - `Bearer <token>`
 *  - `{"value":"<token>","__version":"0"}`
 *  - `userToken=<token>; ...`
 */
export function extractDeepseekToken(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  const unwrapped = unwrapVersionedValue(raw);
  if (typeof unwrapped === 'string') {
    const s = unwrapped.trim();
    if (/^Bearer\s+/i.test(s)) return s.replace(/^Bearer\s+/i, '').trim() || null;
    const m = /(?:^|;\s*)userToken=([^;\s]+)/i.exec(s);
    if (m) {
      try { return decodeURIComponent(m[1]).trim() || null; } catch { return m[1].trim() || null; }
    }
    if (!s.includes(';') && !s.includes(' ') && s.length >= 16) return s;
  }
  return null;
}

/**
 * 解析 desktop 收割的 localStorage 快照（`userToken` / `__appKit_userInfo`）。
 * @param {Record<string, string|null>} storage
 * @returns {{ token: string|null, user: { id?: string|null, email?: string|null, mobile?: string|null } }}
 */
export function parseDeepseekStorage(storage) {
  const s = storage && typeof storage === 'object' ? storage : {};
  const token = extractDeepseekToken(s.userToken);
  const info = unwrapVersionedValue(s.__appKit_userInfo);
  const user = (info && typeof info === 'object')
    ? {
        id: info.id ? String(info.id) : null,
        email: info.email ? String(info.email) : null,
        mobile: (info.mobile || info.mobile_number) ? String(info.mobile || info.mobile_number) : null,
      }
    : { id: null, email: null, mobile: null };
  return { token, user };
}

/** 手机号/邮箱脱敏展示（归户键仍用原始 id / email / mobile） */
export function maskDeepseekIdentity(user) {
  if (!user) return null;
  const email = typeof user.email === 'string' ? user.email.trim() : '';
  if (email && email.includes('@')) return email;
  const mobile = typeof user.mobile === 'string' ? user.mobile.trim() : '';
  if (mobile.length >= 7) return mobile.slice(0, 3) + '****' + mobile.slice(-4);
  if (mobile) return mobile;
  const id = typeof user.id === 'string' ? user.id.trim() : '';
  if (id.length > 10) return id.slice(0, 4) + '…' + id.slice(-4);
  return id || null;
}

function roundMoney(n) {
  return Math.round(Number(n) * 100) / 100;
}

/** 格式化带符号货币金额：`-0.53` + `CNY` → `- ¥0.53`；`12.5` + `USD` → `$12.50` */
export function formatSignedMoney(amount, currency = 'CNY') {
  const n = Number(amount);
  if (!Number.isFinite(n)) return '—';
  const sym = String(currency || 'CNY').toUpperCase() === 'USD' ? '$' : '¥';
  const abs = Math.abs(n).toFixed(2);
  return n < 0 ? `- ${sym}${abs}` : `${sym}${abs}`;
}

function isAuthCode(code) {
  const c = Number(code);
  return c === 40002 || c === 40003;
}

function parseJsonResponse(text, status) {
  try {
    return { data: JSON.parse(text) };
  } catch {
    if (status === 429 || /Request Blocked|HWWAF/i.test(text)) {
      return { error: `上游风控拦截或请求过频（HTTP ${status || 429}）`, waf: true };
    }
    return { error: '非 JSON 响应' };
  }
}

/**
 * 获取 DeepSeek 当前登录用户信息（身份归户与备注名兜底）。
 */
export async function fetchDeepseekProfile(token, { fetchImpl } = {}) {
  const tok = extractDeepseekToken(token);
  if (!tok) return { ok: false, authExpired: true, error: '缺少 DeepSeek 登录令牌（userToken）' };
  const doFetch = fetchImpl || ((u, init) => fetchJsonRace(u, { headers: init.headers, timeoutMs: FETCH_TIMEOUT_MS }));
  try {
    const res = await doFetch(DEEPSEEK_USER_CURRENT_URL, { headers: deepseekHeaders(tok) });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, authExpired: true, status: res.status, error: `会话失效（HTTP ${res.status}）` };
    }
    const text = await res.text();
    const parsed = parseJsonResponse(text, res.status);
    if (!res.ok) {
      return { ok: false, status: res.status, error: parsed.error || `HTTP ${res.status}`, waf: Boolean(parsed.waf) };
    }
    if (!parsed.data) return { ok: false, status: res.status, error: parsed.error, waf: Boolean(parsed.waf) };
    const root = parsed.data;
    if (isAuthCode(root?.code)) {
      return { ok: false, authExpired: true, status: res.status, error: root?.toast?.content || root?.msg || '登录信息已失效，请重新登录' };
    }
    const bizCode = root?.data?.biz_code;
    if (bizCode !== undefined && Number(bizCode) !== 0) {
      return { ok: false, status: res.status, error: root?.data?.biz_msg || `业务错误 ${bizCode}` };
    }
    const rawUser = root?.data?.biz_data || root?.data || {};
    const user = {
      id: rawUser.id ? String(rawUser.id) : null,
      email: rawUser.email ? String(rawUser.email) : null,
      mobile: (rawUser.mobile || rawUser.mobile_number) ? String(rawUser.mobile || rawUser.mobile_number) : null,
    };
    if (!user.id && !user.email && !user.mobile) {
      return { ok: false, status: res.status, error: '未能从响应中提取 DeepSeek 账号标识' };
    }
    return { ok: true, user, raw: root };
  } catch (e) {
    return { ok: false, error: e?.message || String(e) };
  }
}

/**
 * 汇总钱包数组：优先 CNY，其次 USD，或首个币种。
 * 注意：允许负余额（如 `-0.53`），绝不 clamp 到 0！
 */
function pickPrimaryCurrency(normalWallets, bonusWallets) {
  const all = [...normalWallets, ...bonusWallets];
  const currencies = all.map((w) => String(w?.currency || '').toUpperCase()).filter(Boolean);
  if (currencies.includes('CNY')) return 'CNY';
  if (currencies.includes('USD')) return 'USD';
  return currencies[0] || 'CNY';
}

function sumCurrency(wallets, currency) {
  let sum = 0;
  let found = false;
  for (const w of wallets || []) {
    if (!w || String(w.currency || '').toUpperCase() !== currency) continue;
    const n = Number(w.balance);
    if (Number.isFinite(n)) {
      sum += n;
      found = true;
    }
  }
  return found ? roundMoney(sum) : 0;
}

/**
 * 获取 DeepSeek 开放平台「用量信息」页余额与消费汇总。
 * 负余额如实返回（例如 `normalBalance: -0.53`, `totalBalance: -0.53`）。
 */
export async function fetchDeepseekSummary(token, { fetchImpl } = {}) {
  const tok = extractDeepseekToken(token);
  if (!tok) return { ok: false, authExpired: true, error: '缺少 DeepSeek 登录令牌（userToken）' };
  const doFetch = fetchImpl || ((u, init) => fetchJsonRace(u, { headers: init.headers, timeoutMs: FETCH_TIMEOUT_MS }));
  try {
    const res = await doFetch(DEEPSEEK_SUMMARY_URL, { headers: deepseekHeaders(tok) });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, authExpired: true, status: res.status, error: `会话失效（HTTP ${res.status}）` };
    }
    const text = await res.text();
    const parsed = parseJsonResponse(text, res.status);
    if (!res.ok) {
      return { ok: false, status: res.status, error: parsed.error || `HTTP ${res.status}`, waf: Boolean(parsed.waf) };
    }
    if (!parsed.data) return { ok: false, status: res.status, error: parsed.error, waf: Boolean(parsed.waf) };
    const root = parsed.data;
    if (isAuthCode(root?.code)) {
      return { ok: false, authExpired: true, status: res.status, error: root?.toast?.content || root?.msg || '登录信息已失效，请重新登录' };
    }
    const bizCode = root?.data?.biz_code;
    if (bizCode !== undefined && Number(bizCode) !== 0) {
      return { ok: false, status: res.status, error: root?.data?.biz_msg || `业务错误 ${bizCode}` };
    }
    const bd = root?.data?.biz_data || {};
    const normalWallets = Array.isArray(bd.normal_wallets) ? bd.normal_wallets : [];
    const bonusWallets = Array.isArray(bd.bonus_wallets) ? bd.bonus_wallets : [];
    const totalCosts = Array.isArray(bd.total_costs) ? bd.total_costs : [];
    const currency = pickPrimaryCurrency(normalWallets, bonusWallets);
    const normalBalance = sumCurrency(normalWallets, currency);
    const bonusBalance = sumCurrency(bonusWallets, currency);
    const totalBalance = roundMoney(normalBalance + bonusBalance);
    const costEntry = totalCosts.find((c) => String(c?.currency || '').toUpperCase() === currency);
    const totalCost = costEntry && Number.isFinite(Number(costEntry.amount))
      ? roundMoney(Number(costEntry.amount))
      : null;
    return {
      ok: true,
      currency,
      normalBalance,
      bonusBalance,
      totalBalance,
      totalCost,
      totalUsage: bd.total_usage ?? null,
      monthlyUsage: bd.monthly_usage ?? null,
      normalWallets,
      bonusWallets,
      raw: root,
    };
  } catch (e) {
    return { ok: false, error: e?.message || String(e) };
  }
}

/** 规范化落库快照（写入 `meta.deepseekBalance`） */
export function deepseekSnapshot(summary, at = new Date().toISOString()) {
  if (!summary) return null;
  return {
    currency: String(summary.currency || 'CNY').toUpperCase(),
    balance: roundMoney(summary.totalBalance),
    normal: roundMoney(summary.normalBalance),
    bonus: roundMoney(summary.bonusBalance),
    totalCost: Number.isFinite(Number(summary.totalCost)) ? roundMoney(summary.totalCost) : null,
    at,
  };
}

/**
 * 组装单个 DeepSeek 账号的 10Router `POST /api/external-quota/<source>` 载荷。
 *
 * 兼容性说明（已对照 10Router `src/lib/externalQuota.js` 源码）：
 * - `quotas.*.total` 校验为 `positiveNumber`（`> 0`），直接传负数会被 10R 丢弃变 0。
 * - 因此：
 *   - 正余额与负余额统一推标准储值卡（负余额按 0 推，`remainingPercentage: 0`，plan/副标题保留真实欠费金额）。
 *   - `Bonus` 明细行与副标题里的「赠送余额」仅在真实 `bonus > 0` 时才附带，避免无赠送时推送 0。
 * - 安全纪律：载荷只含标量数字/文本，token 与 cookie 绝不进入载荷。
 */
export function buildDeepseekQuotaPayload(account, liveData = null) {
  const uid = account?.meta?.deepseekUser?.id
    || account?.uid
    || account?.meta?.identityHash
    || account?.id
    || 'default';
  const cleanId = String(uid).toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 22) || 'acc';
  const source = `deepseek-${cleanId}`.slice(0, 32);
  const label = String(account?.name || '').trim() || 'DeepSeek';

  if (liveData?.authInvalid) {
    return {
      source,
      payload: {
        provider: 'deepseek',
        label,
        message: liveData.error || t('DeepSeek 控制台会话已失效，请在 CreditDaddy「网页会话」页重新登录捕获'),
      },
    };
  }

  const stored = account?.meta?.deepseekBalance;
  const snap = account?.meta?.quotaSnapshot;
  let balance = liveData?.totalBalance ?? liveData?.balance;
  let normal = liveData?.normalBalance ?? liveData?.normal;
  let bonus = liveData?.bonusBalance ?? liveData?.bonus;
  let currency = liveData?.currency || stored?.currency || 'CNY';
  let ageTag = '';
  if (!Number.isFinite(Number(balance))) {
    balance = stored?.balance ?? snap?.total;
    normal = Number.isFinite(Number(normal)) ? Number(normal) : stored?.normal;
    bonus = Number.isFinite(Number(bonus)) ? Number(bonus) : stored?.bonus;
    ageTag = snapshotAgeTag(stored?.at ? stored : snap);
  }
  balance = Number(balance);
  currency = String(currency || 'CNY').toUpperCase();

  if (!Number.isFinite(balance)) {
    return {
      source,
      payload: {
        provider: 'deepseek',
        label,
        plan: t('开放平台余额') + ageTag,
        message: liveData?.error || t('DeepSeek 控制台会话已失效，请在 CreditDaddy「网页会话」页重新登录捕获'),
      },
    };
  }

  const normalVal = Number.isFinite(Number(normal)) ? Number(normal) : balance;
  const bonusVal = Number.isFinite(Number(bonus)) ? Number(bonus) : 0;
  const normalText = formatSignedMoney(normalVal, currency);
  const bonusText = formatSignedMoney(bonusVal, currency);
  const isOverdrawn = balance < 0;

  // 负余额兼容（已与用户确认）：10R 当前 schema 的 total 为 positiveNumber，
  // 负数按 0 推标准储值卡（remainingPercentage: 0）；副标题与 plan 仍保留真实欠费金额。
  // 赠送余额为 0 或缺失时不再塞入副标题和 Bonus 明细行，与面板显示口径一致。
  const hasBonus = bonusVal > 0;
  const subText = hasBonus
    ? t('充值余额：{normal} · 赠送余额：{bonus}', {
        normal: normalText,
        bonus: bonusText,
      })
    : t('充值余额：{normal}', {
        normal: normalText,
      });
  const quotas = {
    Balance: {
      name: `${subText} (${currency})`,
      used: 0,
      total: Math.max(0, balance) || 0.000001,
      remainingPercentage: balance > 0 ? 100 : 0,
      displayRemaining: true,
      summarizesDetail: true,
    },
    Recharge: {
      name: t('充值余额 ({currency})', { currency }),
      used: 0,
      total: Math.max(0, normalVal),
      remainingPercentage: normalVal > 0 ? 100 : 0,
      displayRemaining: true,
      detailOnly: true,
    },
    ...(hasBonus
      ? {
          Bonus: {
            name: t('赠送余额 ({currency})', { currency }),
            used: 0,
            total: Math.max(0, bonusVal),
            remainingPercentage: 100,
            displayRemaining: true,
            detailOnly: true,
          },
        }
      : {}),
  };

  return {
    source,
    payload: {
      provider: 'deepseek',
      label,
      plan: (isOverdrawn ? t('开放平台余额（欠费）') : t('开放平台余额')) + ageTag,
      quotas,
    },
  };
}
