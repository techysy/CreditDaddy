/**
 * WorkBuddy / CodeBuddy 浏览器登录 — 与桌面端同一流程：
 *
 *   1. POST {host}/v2/plugin/auth/state?platform={platform}       → {state, authUrl}
 *   2. 用户在浏览器（桌面版为隐私窗口）打开 authUrl 登录
 *   3. GET  {host}/v2/plugin/auth/token?state=…                   code 11217 = 等待；成功返回 accessToken 等
 *   4. GET  {host}/v2/plugin/login/account?state=…（Bearer）       code 12151 = 等待；返回当前账号
 *   5. GET  {host}/v2/plugin/accounts（Bearer）                    账号列表（best-effort）
 *
 * 3~5 组装成与 workbuddy-desktop.info 相同结构的会话，经 sessionToAccount 入库，
 * 因此浏览器登录的账号与「本机导入」一样可签到、查积分、一键切换 WorkBuddy / CodeBuddy IDE 客户端。
 * 三种入口：
 *   - workbuddy       国内版（WorkBuddy / CodeBuddy 同源，走 www.codebuddy.cn，platform=WorkBuddy）
 *   - workbuddy-intl  WorkBuddy 国际版（走 www.workbuddy.ai，platform=WorkBuddy）
 *   - codebuddy-intl  CodeBuddy 国际版（走 www.codebuddy.ai，platform=ide，对齐 10Router codebuddy-intl）
 */

import { FETCH_TIMEOUT_MS } from './constants.js';
import { sessionToAccount } from './workbuddyLocal.js';

const USER_AGENT = 'CLI/2.108.1 CodeBuddy/2.108.1';
const IDE_USER_AGENT = 'IDE/2.191.3 CodeBuddy/2.191.3';
const LOGIN_CONFIGS = {
  workbuddy: { host: 'www.codebuddy.cn', platform: 'WorkBuddy', userAgent: USER_AGENT },
  'workbuddy-intl': { host: 'www.workbuddy.ai', platform: 'WorkBuddy', userAgent: USER_AGENT },
  'codebuddy-intl': { host: 'www.codebuddy.ai', platform: 'ide', userAgent: IDE_USER_AGENT, ideFlavor: 'intl' },
};
const RETRY_FETCH_TOKEN = 11217;
const RETRY_FETCH_ACCOUNT = 12151;
const ACCOUNT_MAX_ATTEMPTS = 8;   // 拿到 token 后账号信息迟迟不就绪时，退化为仅 token 入库

function headers(host, extra = {}, userAgent = USER_AGENT) {
  return {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'User-Agent': userAgent,
    'X-Requested-With': 'XMLHttpRequest',
    'X-Domain': host,
    'X-Product': 'SaaS',
    ...extra,
  };
}
const ANON = { 'X-No-Authorization': 'true', 'X-No-User-Id': 'true', 'X-No-Enterprise-Id': 'true', 'X-No-Department-Info': 'true' };

async function fetchJson(url, init = {}) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch {}
  return { res, body };
}

export async function startWorkbuddyLogin(provider) {
  const cfg = LOGIN_CONFIGS[provider] || LOGIN_CONFIGS.workbuddy;
  const { host, platform, userAgent, ideFlavor } = cfg;
  const { res, body } = await fetchJson(`https://${host}/v2/plugin/auth/state?platform=${platform}`, {
    method: 'POST',
    headers: headers(host, { 'X-No-Authorization': 'true', 'X-No-User-Id': 'true' }, userAgent),
    body: '{}',
  });
  const d = body?.data;
  if (!res.ok || body?.code !== 0 || !d?.state || !d?.authUrl) {
    throw new Error('WorkBuddy 登录初始化失败：' + (body?.msg || 'HTTP ' + res.status));
  }
  return {
    url: d.authUrl,
    expiresInMs: 10 * 60e3,
    intervalMs: 3000,
    data: {
      provider, host, platform, userAgent,
      ...(ideFlavor ? { ideFlavor } : {}),
      state: d.state, token: null, accountAttempts: 0,
    },
  };
}

/** 单次轮询（按阶段推进，状态存在 data 上）：{status:'pending'} | {status:'ok', input}；失败抛错 */
export async function pollWorkbuddyLogin(data) {
  const { host, state, userAgent = USER_AGENT, ideFlavor } = data;
  if (!data.token) {
    const { res, body } = await fetchJson(`https://${host}/v2/plugin/auth/token?state=${encodeURIComponent(state)}`, {
      headers: headers(host, ANON, userAgent),
    });
    if (body?.code === RETRY_FETCH_TOKEN) return { status: 'pending' };
    if (res.status >= 500 || res.status === 429) return { status: 'pending' };
    if (!res.ok || body?.code !== 0 || !body?.data?.accessToken) {
      throw new Error('WorkBuddy 授权失败：' + (body?.msg || 'HTTP ' + res.status));
    }
    const now = Date.now();
    const t = body.data;
    data.token = {
      ...t,
      domain: t.domain || host,
      lastRefreshTime: now,
      ...(Number.isFinite(t.expiresIn) ? { expiresAt: now + t.expiresIn * 1000 } : {}),
      ...(Number.isFinite(t.refreshExpiresIn) ? { refreshExpiresAt: now + t.refreshExpiresIn * 1000 } : {}),
    };
  }

  const auth = { Authorization: `Bearer ${data.token.accessToken}` };
  let account = null;
  data.accountAttempts++;
  try {
    const { res, body } = await fetchJson(`https://${host}/v2/plugin/login/account?state=${encodeURIComponent(state)}`, {
      headers: headers(host, { ...auth, 'X-No-User-Id': 'true', 'X-No-Enterprise-Id': 'true', 'X-No-Department-Info': 'true' }, userAgent),
    });
    if (res.ok && body?.code === 0 && body.data && typeof body.data === 'object') account = body.data;
    else if (data.accountAttempts < ACCOUNT_MAX_ATTEMPTS
      && (body?.code === RETRY_FETCH_ACCOUNT || res.status === 401 || res.status === 403 || res.status >= 500)) {
      return { status: 'pending' };
    }
  } catch {
    if (data.accountAttempts < ACCOUNT_MAX_ATTEMPTS) return { status: 'pending' };
  }

  let list = [];
  if (account) {
    try {
      const { res, body } = await fetchJson(`https://${host}/v2/plugin/accounts`, { headers: headers(host, auth, userAgent) });
      if (res.ok && Array.isArray(body?.data?.accounts)) list = body.data.accounts;
    } catch {}
  }

  // 与 WorkBuddy 客户端的会话文件同构；拿不到账号信息时只保留 token（可签到 / 查积分，不能切换客户端）
  const session = account
    ? {
      account: { ...(list.find((a) => a.uid === account.uid) || {}), ...account, lastLogin: true },
      accounts: list.filter((a) => a.pluginEnabled),
      allAccounts: list,
      auth: data.token,
    }
    : { auth: data.token };
  const input = await sessionToAccount(session, '浏览器登录');
  if (!input) throw new Error('WorkBuddy 返回的 token 无法识别（签发方不是 CodeBuddy / WorkBuddy）');
  if (!account) delete input.meta.session;
  if (ideFlavor) input.meta.codebuddyIdeFlavor = ideFlavor;
  input.source = 'browser';
  return { status: 'ok', input };
}
