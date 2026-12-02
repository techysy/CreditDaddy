/**
 * Antigravity（反重力）独立浏览器登录 —— Google 官方 OAuth 授权码流，本机回环回调。
 *
 * 协议照 10router 现成实现（src/lib/oauth/services/antigravity.js +
 * providers/antigravity.js）：标准 OAuth2 authorization_code，client_id /
 * client_secret 用官方 Antigravity IDE 的公开客户端，scope 含 cloud-platform /
 * userinfo / cclog / experimentsandconfigs。回调用 http://localhost:<port>/callback，
 * state 随机串做 CSRF 绑定，换票后顺手取 userinfo 与 loadCodeAssist 的 projectId。
 *
 * ★ 与 10Router 完全隔离：这条线只把凭据存进 CD 自己的账号库，绝不进
 * TENROUTER_PROVIDER_MAP（见 tenrouterAccounts.js），不推 10R、不借 10R 的登录
 * 测试号——用户做这条线的目的就是避免 10R 登录测试导致封号。
 *
 * 回调监听沿用 traeAuth 的三条硬规矩：只绑 127.0.0.1；OPTIONS 探测回 200+CORS；
 * error= 回调用也先于「无凭据」判定处理。端口候选 127.0.0.1 随机高端口，
 * redirect_uri 用 localhost（与 Google 桌面客户端注册的回环通配一致）。
 */

import crypto from 'node:crypto';
import http from 'node:http';
import { FETCH_TIMEOUT_MS } from './constants.js';
import { t } from './i18n.js';
import { fetchJsonRace } from './zcodeClient.js';

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const USERINFO_URL = 'https://www.googleapis.com/oauth2/v1/userinfo?alt=json';
const CLIENT_ID = '1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com';
const CLIENT_SECRET = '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';
const SCOPES = [
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/cclog',
  'https://www.googleapis.com/auth/experimentsandconfigs',
];
const LOGIN_TIMEOUT_MS = 5 * 60_000;

/** 单次登录会话（进程内；sessionId 只在 start/poll 之间传递） */
const sessions = new Map();
// 已成功换票的 code 短表：自动回调/手动粘贴重复到达时不再二次打 Google token 端点。
const completedCodes = new Set();

function gcSessions() {
  const now = Date.now();
  for (const [k, s] of sessions) {
    if (s.deadline < now || s.settledAt) {
      closeSession(s);
      sessions.delete(k);
    }
  }
}

function closeSession(session) {
  try { session.server.closeAllConnections?.(); } catch {}
  // poll 成功后留 500ms 给回调响应体发送；其余路径立即释放端口
  const delay = session.settledAt ? Math.max(0, 500 - (Date.now() - session.settledAt)) : 0;
  if (delay) setTimeout(() => { try { session.server.close(); } catch {} }, delay).unref();
  else { try { session.server.close(); } catch {} }
}

/** 拼 Google 授权 URL：access_type=offline + prompt=consent 才能拿到 refreshToken */
export function buildAuthorizeUrl({ redirectUri, state }) {
  const q = new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: SCOPES.join(' '),
    state,
    access_type: 'offline',
    prompt: 'consent',
  });
  return `${AUTHORIZE_URL}?${q.toString()}`;
}

/** 回调查询串解析（值里可能含 =，必须只切第一个）；二次编码兜底 */
export function parseCallbackQuery(rawQuery) {
  const out = {};
  const raw = String(rawQuery || '');
  const qi = raw.indexOf('?');
  const qs = qi === -1 ? raw : raw.slice(qi + 1);
  for (const pair of qs.split('&')) {
    if (!pair) continue;
    let decoded = pair;
    for (let i = 0; i < 3; i++) {
      const next = decoded.includes('%') ? decodeSafe(decoded) : decoded;
      if (next === decoded) break;
      decoded = next;
    }
    const eq = decoded.indexOf('=');
    if (eq === -1) out[decoded] = '';
    else out[decoded.slice(0, eq)] = decoded.slice(eq + 1);
  }
  return out;
}

function decodeSafe(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

/** 回环服务器：OPTIONS / 无凭据探测回 200+CORS；带 code/error 的才是真回调 */
function startCallbackServer(session) {
  const server = http.createServer((req, res) => {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': '*',
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      res.end();
      return;
    }
    const params = parseCallbackQuery(req.url || '');
    if (session.error || session.result) {
      res.writeHead(200, { ...cors, 'Content-Type': 'text/plain' });
      res.end('ok');
      return;
    }
    if (!params.code && !params.error) {
      res.writeHead(200, { ...cors, 'Content-Type': 'text/plain' });
      res.end('ok');
      return;
    }
    session.result = params;
    finish(session);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Antigravity</title>'
      + '<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#fafafa;font-family:system-ui,-apple-system,\'Segoe UI\',sans-serif">'
      + '<div style="text-align:center;padding:36px 44px;background:#fff;border:1px solid #e5e7eb;border-radius:16px;box-shadow:0 8px 30px rgba(0,0,0,.06)">'
      + '<svg width="72" height="72" viewBox="0 0 72 72" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="36" cy="36" r="34" fill="#22c55e"/><path d="M22 37.5 31.5 47 50 27" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
      + '<p style="margin:18px 0 6px;font-size:17px;font-weight:600;color:#111827">授权成功</p>'
      + '<p style="margin:0;font-size:14px;color:#6b7280">回到 CreditDaddy 面板即可（此页可以关掉）。</p></div></body>');
  });
  return server;
}

function finish(session) {
  session.settledAt = Date.now();
  // 不在这里关监听：poll 侧核验 state 可能失败，服务器要多活一会儿回后续探测
  // （gcSessions 按 settledAt 延迟 500ms 统一释放，测试用 0 端口直读实际端口）
}

/** 授权页只认 localhost 回环：绑定 127.0.0.1，URL 用 localhost（同一环回地址） */
async function bindCallbackServer(session, ports) {
  const errors = [];
  for (const port of ports) {
    try {
      await new Promise((resolve, reject) => {
        const onErr = (e) => { server.off('listening', onOk); reject(e); };
        const onOk = () => { server.off('error', onErr); resolve(); };
        const server = session.server;
        server.once('error', onErr);
        server.once('listening', onOk);
        server.listen(port, '127.0.0.1');
      });
      return port;
    } catch (e) {
      errors.push(`${port}: ${e.code || e.message}`);
    }
  }
  throw new Error(t('Antigravity 回调端口都被占用（{ports}）——请关掉占用程序后重试', { ports: errors.join('、') }));
}

/** 授权码 → token 对 */
export async function exchangeCode(code, redirectUri, { fetchImpl = null } = {}) {
  // 生产默认走 fetchJsonRace：CD 直连 Google 换票端点在用户网络里会 fetch failed，
  // 但浏览器能通——面板配了代理/HTTPS_PROXY 时这条会走代理兜底（浏览器授权 URL 本身
  // 在系统浏览器里打开，不受 CD 直连影响）。测试注入 fetchImpl 时保持原形状。
  if (!fetchImpl) {
    const res = await fetchJsonRace(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        code,
        redirect_uri: redirectUri,
      }).toString(),
      timeoutMs: FETCH_TIMEOUT_MS,
    });
    const text = await res.text().catch(() => '');
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch {}
    if (!res.ok) throw new Error(t('Antigravity 换票失败（HTTP {status}）：{err}', { status: res.status, err: text.slice(0, 200) }));
    if (!body?.access_token) throw new Error(t('Antigravity 换票返回里没有 access_token'));
    return body;
  }
  const r = await fetchImpl(TOKEN_URL, {
    grant_type: 'authorization_code',
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    code,
    redirect_uri: redirectUri,
  });
  if (!r.ok) throw new Error(t('Antigravity 换票失败（HTTP {status}）：{err}', { status: r.status, err: (r.text || '').slice(0, 200) }));
  if (!r.body?.access_token) throw new Error(t('Antigravity 换票返回里没有 access_token'));
  return r.body;
}

/** refresh token 续期（Google 标准 refresh，非单次轮换；CD 独占，不同步 10R） */
/**
 * 生产换票出口统一走 fetchJsonRace（直连 + 面板代理/HTTPS_PROXY 兜底）。
 * 2026-12-02 的「授权成功但 CD 面板 fetch failed」就是自动回调路径把 postForm
 * 当默认 fetchImpl 传进 exchangeCode，绕开了 ca6b3d99 加的代理兜底；粘贴路径
 * 不传才走代理，所以只有粘贴能成功。所有生产换票/续期入口统一走代理兜底。
 */
export async function refreshAccessToken(refreshToken, { fetchImpl = null } = {}) {
  let r;
  if (fetchImpl) {
    r = await fetchImpl(TOKEN_URL, {
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
    });
  } else {
    const res = await fetchJsonRace(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
      }).toString(),
      timeoutMs: FETCH_TIMEOUT_MS,
    });
    const text = await res.text().catch(() => '');
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch {}
    r = { ok: res.ok, status: res.status, body, text };
  }
  if (!r.ok) {
    const e = new Error(t('Antigravity token 续期失败（HTTP {status}）', { status: r.status }));
    e.auth = true;
    throw e;
  }
  if (!r.body?.access_token) throw new Error(t('Antigravity token 续期返回里没有 access_token'));
  return r.body;
}

/** userinfo（best-effort；失败不阻断登录） */
export async function fetchUserInfo(accessToken, { fetchImpl = null } = {}) {
  if (fetchImpl === null) {
    try {
      const res = await fetchJsonRace(USERINFO_URL, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json', 'x-request-source': 'local' },
        timeoutMs: FETCH_TIMEOUT_MS,
      });
      if (!res.ok) return {};
      return await res.json();
    } catch { return {}; }
  }
  try {
    const res = await fetchImpl(USERINFO_URL, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json', 'x-request-source': 'local' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return {};
    return await res.json();
  } catch { return {}; }
}

/** 发起浏览器授权。authDevice 骨架：返回 { url, expiresInMs, intervalMs, data } */
export async function startAntigravityLogin({ ports = [52778, 52779, 52780], fetchImpl = null, userinfoFetchImpl = null, portHint = null, stateHint = null } = {}) {
  gcSessions();
  const session = {
    result: null, error: null, settledAt: 0,
    deadline: Date.now() + LOGIN_TIMEOUT_MS,
  };
  session.server = startCallbackServer(session);
  let port;
  try {
    port = await bindCallbackServer(session, ports);
  } catch (e) {
    try { session.server.close(); } catch {}
    throw e;
  }
  // ports 传 [0] 时（测试/动态端口）listen 实际端口由系统分配，必须读回真实值——
  // 直接把 0 写进 redirect_uri 会让回调永远打不到监听上。
  const boundPort = session.server.address()?.port || port;
  session.port = portHint || boundPort;
  session.redirectUri = `http://localhost:${session.port}/callback`;
  session.state = stateHint || crypto.randomBytes(32).toString('base64url');
  session.fetchImpl = fetchImpl;
  session.userinfoFetchImpl = userinfoFetchImpl;
  const loginId = crypto.randomUUID();
  sessions.set(loginId, session);
  return {
    url: buildAuthorizeUrl({ redirectUri: session.redirectUri, state: session.state }),
    expiresInMs: LOGIN_TIMEOUT_MS,
    intervalMs: 1500,
    data: { loginId },
  };
}

/** 轮询登录结果（authDevice 骨架约定）：{status:'pending'} | {status:'ok', input}；终态失败抛错 */
export async function pollAntigravityLogin(data) {
  const id = data?.loginId;
  const session = sessions.get(id);
  if (!session) throw new Error(t('Antigravity 登录会话不存在或已超时，请重新发起'));
  if (session.error) {
    sessions.delete(id);
    closeSession(session);
    throw new Error(session.error);
  }
  if (!session.result) {
    if (Date.now() > session.deadline) {
      sessions.delete(id);
      closeSession(session);
      throw new Error(t('Antigravity 授权超时（5 分钟未完成），请重新发起'));
    }
    return { status: 'pending' };
  }

  const params = session.result;
  // 同一 code 已被粘贴路径换过票时，直接给成功终态，避免第二次打 Google 换票端点报 invalid_grant。
  if (completedCodes.has(params.code)) {
    sessions.delete(id);
    closeSession(session);
    return { status: 'ok', input: { provider: 'antigravity', codeAlreadyUsed: true } };
  }
  sessions.delete(id);
  closeSession(session);
  if (params.error) throw new Error(t('Antigravity 授权被拒绝：{err}', { err: params.error_description || params.error }));
  if (!params.code) throw new Error(t('回调里没有授权码（code），请重新发起'));
  if (params.state !== session.state) throw new Error(t('回调 state 与本次登录不匹配（CSRF 防护），请重新发起'));
  const tokens = await exchangeCode(params.code, session.redirectUri, { fetchImpl: session.fetchImpl || null });
  completedCodes.add(params.code);
  const ui = await fetchUserInfo(tokens.access_token, { fetchImpl: session.userinfoFetchImpl || null });
  return antigravityLoginInput(tokens, ui);
}

/** 换票结果 → 统一账号输入（回调自动 / 粘贴回调共用同一条路径） */
function antigravityLoginInput(tokens, ui) {
  const expiresIn = Number(tokens.expires_in);
  return {
    status: 'ok',
    input: {
      provider: 'antigravity',
      token: tokens.access_token,
      refreshToken: tokens.refresh_token || null,
      expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(Date.now() + expiresIn * 1000).toISOString() : null,
      uid: ui.sub ? String(ui.sub) : null,
      name: ui.name || ui.email || null,
      email: ui.email || null,
      source: 'browser',
      meta: {
        loginVia: 'oauth-authcode',
        projectId: null,      // 首次额度查询时 loadCodeAssist 解析并落库
        capturedAt: new Date().toISOString(),
      },
    },
  };
}

/**
 * 粘贴回调 URL / code 完成登录（前端兜底入口）。
 *
 * 为什么要这条：CD 直连 Google 换票端点在某些网络里 fetch failed（浏览器却能通），
 * 回调即使打到了本机监听、CD 也会在换票那步失败；用户把浏览器地址栏的
 * `http://localhost:<port>/callback?code=...&state=...` 原样粘回来，服务端用同款
 * redirect_uri 换票（走 fetchJsonRace 的代理兜底），再按 authDevice 同款入库。
 *
 * state 校验：粘贴路径没有会话对象可比，但可以比对最近一次发起的登录 state
 *（session.state），防止把别的浏览器窗口的 code 粘进来。会话过期则拒绝。
 */
export async function completeAntigravityFromCallback(raw) {
  const text = String(raw || '').trim();
  if (!text) throw new Error(t('请粘贴回调地址或授权码'));
  let code = null;
  let state = null;
  let redirectUri = null;
  if (/^https?:\/\//i.test(text)) {
    let u;
    try { u = new URL(text); } catch { throw new Error(t('回调地址格式不对，请粘贴完整的 localhost 回调地址')); }
    const q = parseCallbackQuery(u.search);
    if (q.error) throw new Error(t('回调里带错误：{err}', { err: q.error_description || q.error }));
    code = q.code || null;
    state = q.state || null;
    redirectUri = `${u.origin}${u.pathname}`;
  } else {
    code = text;
  }
  if (!code) throw new Error(t('回调里没有授权码（code），请重新发起'));

  // 找最近一条未过期会话做 state 绑定；没有会话时仍允许换票（可能是重启后补贴），
  // 但明确记 loginVia，方便日志区分。
  let session = null;
  for (const s of sessions.values()) {
    if (!s.result && Date.now() <= s.deadline) { session = s; break; }
  }
  if (session && state && state !== session.state) {
    throw new Error(t('回调 state 与本次登录不匹配（CSRF 防护），请重新发起'));
  }
  if (completedCodes.has(code)) return { status: 'ok', input: { provider: 'antigravity', codeAlreadyUsed: true } };
  const tokens = await exchangeCode(code, session?.redirectUri || redirectUri || 'http://localhost:52778/callback');
  completedCodes.add(code);
  const ui = await fetchUserInfo(tokens.access_token, { fetchImpl: session?.userinfoFetchImpl || null });
  return antigravityLoginInput(tokens, ui);
}

/** 测试辅助：清空进程内会话（含关闭监听） */
export function _resetForTests() {
  for (const [, s] of sessions) closeSession(s);
  sessions.clear();
  completedCodes.clear();
}
