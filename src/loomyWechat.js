/**
 * Loomy 2.0 微信扫码登录（CreditDaddy 侧）。
 *
 * 协议与 10Router 的同名模块一致（逆向自 loomy-desktop-v2 2.0.0）：
 *   POST /api/workspace/auth/wechat/login/start -> {state, authorizationUrl, expiresIn}
 *   微信扫码 -> 官网回调 loomy.xunfei.cn/oauth/wechat/callback?code=..&state=..
 *   POST /api/workspace/auth/wechat/login {code,state}（同一 cookie jar）-> 登录 cookie
 *   POST /api/workspace/auth/model-session {}（同一 jar）-> 短期 Core 凭据
 *
 * 与 10R 的差别：CD 会把拿到的 loomy_web_session 写进本机 Loomy 2.0 客户端
 * Cookie 库（loomyLocal.writeV2WebSessionCookie 已实现），因此扫码登录的账号
 * 既进 CD 账号库，又同时登录桌面客户端，后续额度/签到/切号走既有 2.0 链路。
 */

const WORKSPACE_BASE = 'https://loomy.xunfei.cn';
const CALLBACK_PATH = '/oauth/wechat/callback';
const STATE_RE = /^[a-f0-9]{48}$/;

/**
 * start 端点会种一个 HttpOnly `loomy_wechat_login` cookie（600s）——它就是登录握手的
 * 客户端会话：不带它调 login 官网直接回 WECHAT_LOGIN_EXPIRED（实测：带 cookie → 270101
 * 进入业务校验；不带 → 409 过期）。扫码页在用户浏览器（另一个源），cookie 到不了那边，
 * 所以由服务端按 state 保存并在换凭据时回放。
 */
const COOKIE_TTL_MS = 10 * 60 * 1000;
const sessionCookies = new Map();

function rememberCookie(state, cookie) {
  const now = Date.now();
  for (const [key, entry] of sessionCookies) if (now - entry.at > COOKIE_TTL_MS) sessionCookies.delete(key);
  if (cookie) sessionCookies.set(state, { cookie, at: now });
}

function takeCookie(state) {
  const entry = sessionCookies.get(state);
  if (!entry) return '';
  if (Date.now() - entry.at > COOKIE_TTL_MS) {
    sessionCookies.delete(state);
    return '';
  }
  sessionCookies.delete(state);
  return entry.cookie;
}

export function parseLoomyCallback(rawUrl) {
  const text = String(rawUrl || '').trim();
  if (!text || text.length > 4096) throw new Error('请粘贴微信登录完成后的浏览器地址');
  let url;
  try { url = new URL(text); } catch { throw new Error('地址格式不正确，请复制完整浏览器地址'); }
  if (url.origin !== WORKSPACE_BASE || url.pathname !== CALLBACK_PATH) throw new Error('这不是 Loomy 微信登录回调地址');
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (!code || !/^[\x21-\x7e]{1,1024}$/.test(code) || !state || !STATE_RE.test(state) ||
      url.searchParams.getAll('code').length !== 1 || url.searchParams.getAll('state').length !== 1) {
    throw new Error('回调地址缺少有效的授权码，请重新扫码');
  }
  return { code, state };
}

export async function createLoomyWechatQr() {
  const res = await fetch(`${WORKSPACE_BASE}/api/workspace/auth/wechat/login/start`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: '{}', signal: AbortSignal.timeout(15000),
  });
  const payload = await res.json().catch(() => null);
  if (!res.ok || payload?.success !== true || !payload?.data) throw new Error(payload?.error || `启动微信登录失败 (${res.status})`);
  const d = payload.data;
  if (!STATE_RE.test(d.state) || typeof d.authorizationUrl !== 'string' ||
      !d.authorizationUrl.startsWith('https://open.weixin.qq.com/connect/qrconnect')) throw new Error('微信登录配置响应无效');
  const expiresIn = Number(d.expiresIn);
  if (!Number.isFinite(expiresIn) || expiresIn <= 0 || expiresIn > 600) throw new Error('微信登录配置响应无效');
  const startCookie = (res.headers.getSetCookie?.() ?? [])
    .map((c) => c.split(';')[0])
    .filter((c) => c.startsWith('loomy_wechat_login='))
    .join('; ');
  rememberCookie(d.state, startCookie);
  return { url: d.authorizationUrl, state: d.state, expiresIn };
}

function newJar() {
  const cookies = new Map();
  return {
    seed(raw) {
      for (const part of String(raw || '').split(';')) {
        const trimmed = part.trim();
        const i = trimmed.indexOf('=');
        if (i > 0) cookies.set(trimmed.slice(0, i), trimmed.slice(i + 1));
      }
    },
    header() { return cookies.size ? [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') : ''; },
    absorb(res) {
      const raw = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
      for (const item of raw) {
        const pair = String(item).split(';')[0];
        const i = pair.indexOf('=');
        if (i > 0) cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
      }
    },
  };
}

async function workspacePost(path, body, jar) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  const cookie = jar.header();
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${WORKSPACE_BASE}/api/workspace/${path}`, {
    method: 'POST', headers, body: JSON.stringify(body),
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(20000),
  });
  jar.absorb(res);
  const payload = await res.json().catch(() => null);
  if (!res.ok || payload?.success !== true) {
    const code = payload?.code || '';
    if (code === 'WECHAT_LOGIN_EXPIRED' || code === 'WECHAT_STATE_MISMATCH') throw new Error('微信登录已失效，请重新扫码');
    throw new Error(payload?.error || `微信登录失败 (${res.status})`);
  }
  return payload.data;
}

/**
 * @returns {{credential: object, webCookie: string|null, needPhone: boolean}}
 */
export async function exchangeLoomyWechat(callbackUrl) {
  const { code, state } = parseLoomyCallback(callbackUrl);
  const jar = newJar();
  const startCookie = takeCookie(state);
  if (startCookie) jar.seed(startCookie);
  const login = await workspacePost('auth/wechat/login', { code, state }, jar);
  if (login?.status === 'phone_required') {
    const e = new Error('该微信账号需先在 Loomy 官网绑定手机号后重试扫码');
    e.needPhone = true;
    throw e;
  }
  if (login?.status !== 'authenticated') throw new Error('微信登录响应无效，请重新扫码');
  const credential = await workspacePost('auth/model-session', {}, jar);
  if (!credential || typeof credential.session !== 'string' || !credential.session) throw new Error('微信登录凭据无效');
  const webCookie = jar.header().split(';').map(p => p.trim()).find(p => p.startsWith('loomy_web_session=')) || null;
  return {
    credential: {
      userId: String(credential.userId || ''),
      session: credential.session,
      baseUrl: typeof credential.baseUrl === 'string' ? credential.baseUrl : 'https://loomyad.xunfei.cn/api/v1',
      expiresAt: Number(credential.expiresAt),
    },
    webCookie: webCookie ? webCookie.slice('loomy_web_session='.length) : null,
    needPhone: false,
  };
}
