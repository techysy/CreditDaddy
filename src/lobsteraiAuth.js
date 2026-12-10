/**
 * LobsterAI（有道龙虾）浏览器登录 —— 与官方桌面端同一握手
 * （netease-youdao/lobsterai src/main/libs/authLocalCallbackServer.ts + authBrowserLogin.ts）：
 *
 *   1. 本机起回调监听 127.0.0.1:<随机端口>/auth/callback
 *   2. 打开 https://lobsterai.youdao.com/portal#/login?source=electron&redirect_uri=<回调>&state=<随机>
 *      （参数在 hash 路由里；门户只认 host 恰为 127.0.0.1、path /auth/callback、显式端口的回环地址；
 *       无 client_id、无 PKCE）
 *   3. 用户在门户登录 → 浏览器跳回 http://127.0.0.1:<port>/auth/callback?code=<uuid>&state=<s>
 *   4. POST /api/auth/exchange {authCode} 换 accessToken + refreshToken + user（lobsteraiClient.js）
 *
 * 结构照 traeAuth.js（授权码 + 本机回调 + authDevice 统一 start/poll 骨架），外加跨机兜底：
 * CD 常跑在服务器上、用户在自己电脑的浏览器里登录，回调跳到用户电脑的 127.0.0.1 必然打不开——
 * 把地址栏里那条完整地址粘回面板（submitLobsteraiCallback），效果与回调监听抓到完全一样。
 * 不加 return_to（官方客户端会加，门户解码后拼回会把 code/state 挤到裸 '#' 后面）；
 * 解析仍按整串扫描（parseLobsteraiCallback），两种形状都认。
 *
 * 授权码几分钟内过期，换票失败（40102）如实提示重新发起。会话只在内存里，重启重来即可。
 */

import crypto from 'node:crypto';
import http from 'node:http';
import { t } from './i18n.js';
import { renderAuthCallbackPage } from './authCallbackPage.js';
import {
  LOBSTERAI_PORTAL_LOGIN_URL, LOBSTERAI_CALLBACK_PATH,
  parseLobsteraiCallback, exchangeLobsteraiCode, lobsteraiLoginToAccount,
} from './lobsteraiClient.js';

const LOGIN_TIMEOUT_MS = 10 * 60_000;
const sessions = new Map();

function gcSessions() {
  const now = Date.now();
  for (const [k, s] of sessions) {
    if (s.deadline < now) {
      try { s.server?.close(); } catch {}
      sessions.delete(k);
    }
  }
}

/** 把参数塞进门户 hash 路由的查询串（portal#/login?…） */
export function buildLobsteraiLoginUrl({ port, state, base = LOBSTERAI_PORTAL_LOGIN_URL }) {
  const u = new URL(base);
  const hash = u.hash.slice(1);
  const qi = hash.indexOf('?');
  const hashPath = qi >= 0 ? hash.slice(0, qi) : hash;
  const params = new URLSearchParams(qi >= 0 ? hash.slice(qi + 1) : '');
  params.set('source', 'electron');
  params.set('redirect_uri', `http://127.0.0.1:${port}${LOBSTERAI_CALLBACK_PATH}`);
  params.set('state', state);
  u.hash = `${hashPath}?${params.toString()}`;
  return u.toString();
}

function startCallbackServer(session) {
  return http.createServer((req, res) => {
    let url;
    try { url = new URL(req.url, 'http://127.0.0.1'); } catch { res.writeHead(400); res.end(); return; }
    if (url.pathname !== LOBSTERAI_CALLBACK_PATH) { res.writeHead(404); res.end(); return; }
    const info = parseLobsteraiCallback(req.url);
    if (!info.code && !info.error) {
      // 不带 code 的请求（预检 / 探测）：回 200，不结束会话
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
      res.end('ok');
      return;
    }
    // 只认本次会话 state：挡住本机其它页面/浏览器抢先拿乱填的 code 投毒（与粘贴兜底同口径）
    if (info.state !== session.state) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(renderAuthCallbackPage({
        pageTitle: 'LobsterAI',
        heading: t('授权请求校验失败'),
        body: t('请回到 CreditDaddy 重新发起登录。'),
        ok: false,
      }));
      return;
    }
    if (!session.result) session.result = { ...info, via: 'listener' };
    if (info.error) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(renderAuthCallbackPage({
        pageTitle: 'LobsterAI',
        heading: t('未完成授权'),
        body: t('你可以关闭此页面。'),
        ok: false,
      }));
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(renderAuthCallbackPage({ pageTitle: 'LobsterAI' }));
    }
    setTimeout(() => { try { session.server.close(); } catch {} }, 200);
  });
}

function bindCallbackServer(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.unref(); resolve(server.address().port); });
  });
}

/** authDevice 骨架：发起登录 → {url, expiresInMs, intervalMs, data} */
export async function startLobsteraiLogin(kind, { listen = true } = {}) {
  gcSessions();
  const state = crypto.randomBytes(16).toString('hex');
  const session = { state, result: null, server: null, port: null, deadline: Date.now() + LOGIN_TIMEOUT_MS };
  if (listen) {
    session.server = startCallbackServer(session);
    try { session.port = await bindCallbackServer(session.server); }
    catch { session.server = null; }
  }
  // 绑不上监听（或测试关掉）也照样能走粘贴回调；门户要求显式端口，随便给一个合法端口即可
  if (!session.port) session.port = 20000 + crypto.randomInt(20000);
  const loginId = crypto.randomUUID();
  sessions.set(loginId, session);
  return {
    url: buildLobsteraiLoginUrl({ port: session.port, state }),
    expiresInMs: LOGIN_TIMEOUT_MS,
    intervalMs: 1500,
    data: { loginId },
  };
}

/**
 * 跨机兜底：把浏览器停在的完整回调地址交给会话。
 * 只认 http://127.0.0.1:<port>/auth/callback?code=…&state=…，裸码和缺 state 一律拒绝
 * （裸码没有 state 可校验，会把任意授权码喂进本次会话），错误同步抛给面板。
 */
export function submitLobsteraiCallback(loginId, input) {
  const session = sessions.get(loginId);
  if (!session) throw new Error(t('LobsterAI 登录会话不存在或已过期，请重新发起'));
  const raw = String(input ?? '').trim();
  let cb;
  try { cb = new URL(raw); } catch { cb = null; }
  const callbackHost = cb && cb.protocol === 'http:' && cb.hostname === '127.0.0.1'
    && cb.pathname === LOBSTERAI_CALLBACK_PATH && /^\d+$/.test(cb.port);
  if (!callbackHost) throw new Error(t('请粘贴本次登录跳转后的完整回调地址：http://127.0.0.1:<端口>/auth/callback?code=…&state=…'));
  const info = parseLobsteraiCallback(raw);
  if (info.error) throw new Error(t('LobsterAI 授权被拒绝：{err}', { err: info.error }));
  if (!info.code) throw new Error(t('没有在粘贴的内容里找到授权码：请粘贴浏览器地址栏里完整的 http://127.0.0.1:…/auth/callback?…code=… 地址'));
  if (info.state !== session.state) throw new Error(t('回调里的 state 与本次登录不匹配：请粘贴本次登录跳转后的地址'));
  session.result = { ...info, via: 'paste' };
  return { ok: true };
}

/** authDevice 骨架：{status:'pending'} | {status:'ok', input}；终态失败抛错 */
export async function pollLobsteraiLogin(data, { fetchImpl = null } = {}) {
  const session = sessions.get(data?.loginId);
  if (!session) throw new Error(t('LobsterAI 登录会话不存在或已过期，请重新发起'));
  if (!session.result) {
    if (Date.now() > session.deadline) {
      sessions.delete(data.loginId);
      try { session.server?.close(); } catch {}
      throw new Error(t('LobsterAI 授权超时（10 分钟未完成），请重新发起'));
    }
    return { status: 'pending' };
  }
  const info = session.result;
  const destroy = () => {
    sessions.delete(data.loginId);
    try { session.server?.close(); } catch {}
  };
  if (info.error) { destroy(); throw new Error(t('LobsterAI 授权被拒绝：{err}', { err: info.error })); }
  if (info.state !== session.state) { destroy(); throw new Error(t('回调里的 state 与本次登录不匹配：请粘贴本次登录跳转后的地址')); }
  // 换票成功后才销毁会话：授权码一次性，换票因网络抖动抛错时留着它，下一次轮询还能拿
  // 同一个码重试（此前先删后换，一次抖动就得整轮重来）。终态失败（被拒绝 / state 不匹配）
  // 照旧立即销毁。会话超时仍由 gcSessions 兜底。
  const tokens = await exchangeLobsteraiCode(info.code, { fetchImpl });
  destroy();
  return { status: 'ok', input: lobsteraiLoginToAccount(tokens) };
}

/** 测试用：清空会话并关闭监听 */
export function _resetLobsteraiSessionsForTests() {
  for (const s of sessions.values()) { try { s.server?.close(); } catch {} }
  sessions.clear();
}
