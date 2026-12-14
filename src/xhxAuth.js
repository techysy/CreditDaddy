/**
 * 办公小浣熊微信扫码登录 —— 服务端铸码 + 轮询拿 IAM JWT（10R #169 同源协议，CD 侧重实现）。
 *
 * 协议（10R 实测 2026-11-24 + CD 侧 2026-12-14 复验端点存活）：
 *   1. POST /api/iam/v1/auth/mp/qrcode  body {} → {data:{qrcode_code, scan_path, expires_in, poll_interval}}
 *      （服务端铸码——客户端自造码小程序不认「已过期或已被使用」）
 *   2. QR 内容 = {site}{scan_path}?code=<qrcode_code>（/login/mp 是微信小程序路由，
 *      浏览器打开 404）——SVG 二维码图由 xhxQrSvg.js 本地生成（qrcode-generator@1.4.4，MIT）
 *   3. 轮询 POST /api/iam/v1/auth/mp/qrcode/login  body {qrcode_code} →
 *      {status: pending|logging|success|canceled|expired, access_token}
 *   4. success 后 POST /api/web/auth/v1/iam/confirm（Bearer 激活，否则推理/签到 200901
 *      iam_confirm_required）；confirm 失败不致命——余额/签到首调时仍会暴露，但登录算成功
 *
 * 与网页会话线的关系：扫码线凭据 = IAM JWT（account.token），写入后 provider=xiaohuanxiong
 * 账号直接可用（checkin/quota/verify 全走 Bearer，无需 cookie）。网页会话捕获保留作第二
 * 登录方式（有 raccoon_token cookie 的用户仍可捕获）；两条凭据线在 checkin 客户端里同构
 * （raccoonTokenOf 同时接受 cookie 串与裸 JWT）。
 *
 * 状态机：starting | waiting | scanned | success | canceled | expired | error
 * 凭据只在本机会话内流转，日志绝不落 token 值。
 */

import { randomBytes } from 'node:crypto';
import { fetchJsonRace } from './zcodeClient.js';
import { FETCH_TIMEOUT_MS } from './constants.js';
import { qrSvgData } from './xhxQrSvg.js';

export const XHX_SITE = 'https://xiaohuanxiong.com';
export const XHX_QRCODE_CREATE_URL = `${XHX_SITE}/api/iam/v1/auth/mp/qrcode`;
export const XHX_QRCODE_POLL_URL = `${XHX_SITE}/api/iam/v1/auth/mp/qrcode/login`;
export const XHX_IAM_CONFIRM_URL = `${XHX_SITE}/api/web/auth/v1/iam/confirm`;

const QR_TTL_MS = 5 * 60_000;      // 服务端 expires_in 默认 300s
const SESSION_KEEP_MS = 15 * 60_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// fetch 注入（测试用）：默认走 fetchJsonRace（代理/直连竞速），注入后直接调用——
// 与 CD 其它 client 的 fetchImpl 惯例一致，便于无网络回归。
let fetchImpl = null;
export function _setXhxFetchImpl(fn) { fetchImpl = typeof fn === 'function' ? fn : null; }

async function xhxPost(url, body, timeoutMs = 15_000) {
  if (fetchImpl) {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    });
    const parsed = await res.json().catch(() => null);
    return { status: res.status, body: parsed };
  }
  const res = await fetchJsonRace(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body,
    timeoutMs,
  });
  const parsed = await res.json().catch(() => null);
  return { status: res.status, body: parsed };
}

/* ---------------- 会话表与后台流程 ---------------- */

const sessions = new Map();
let seq = 0;

function gc() {
  const now = Date.now();
  for (const [k, s] of sessions) if (s.doneAt && now - s.doneAt > SESSION_KEEP_MS) sessions.delete(k);
}

export function finishQr(s, status, error) {
  if (s.doneAt && s.status !== 'authorized') return;
  s.status = status;
  if (error) s.error = error;
  s.doneAt = Date.now();
}

export function pubQr(s) {
  const o = { sid: s.id, status: s.status };
  if (s.qr && ['waiting', 'scanned'].includes(s.status)) { o.qr = s.qr; o.expiresAt = s.expiresAt; }
  if (s.error) o.error = s.error;
  if (s.account) o.account = s.account;
  return o;
}

export function getQrSession(sid) { gc(); return sessions.get(String(sid || '')) || null; }

/** 开新扫码会话；同一实例上未完成的旧会话先取消 */
export function startXhxQrSession() {
  gc();
  for (const s of sessions.values()) if (!s.doneAt) { s.cancelled = true; }
  const s = { id: 'xhxqr-' + (++seq) + '-' + randomBytes(4).toString('hex'), status: 'starting', cancelled: false, doneAt: 0 };
  sessions.set(s.id, s);
  runXhxQr(s).catch(() => finishQr(s, 'error', 'QR flow crashed'));
  return s;
}

export function cancelXhxQrSession(sid) {
  const s = getQrSession(sid);
  if (!s || s.doneAt) return false;
  s.cancelled = true;
  finishQr(s, 'cancelled');
  return true;
}

async function runXhxQr(s) {
  try {
    // 1) 服务端铸码
    const r1 = await xhxPost(XHX_QRCODE_CREATE_URL, {});
    if (r1.status !== 200 || !r1.body?.data?.qrcode_code) {
      throw new Error('铸码失败：' + (r1.body?.message || `HTTP ${r1.status}`));
    }
    const d = r1.body.data;
    const code = String(d.qrcode_code);
    const scanPath = String(d.scan_path || '/login/mp');
    s.expiresAt = Date.now() + Math.min(Number(d.expires_in) || 300, 300) * 1000 || Date.now() + QR_TTL_MS;
    s.pollIntervalMs = Math.max(Number(d.poll_interval) || 2, 2) * 1000;

    // 2) QR 内容 = 小程序路由（浏览器 404），本地生成 SVG 二维码图
    const mpUrl = `${XHX_SITE}${scanPath}?code=${encodeURIComponent(code)}`;
    s.qr = qrSvgData(mpUrl, 6, 8);
    s.status = 'waiting';

    // 3) 轮询直到 success / canceled / 过期
    let errs = 0;
    while (!s.cancelled) {
      if (Date.now() > s.expiresAt) { finishQr(s, 'expired'); return; }
      await sleep(s.pollIntervalMs);
      let r2;
      try {
        r2 = await xhxPost(XHX_QRCODE_POLL_URL, { qrcode_code: code });
        errs = 0;
      } catch {
        if (++errs >= 10) throw new Error('扫码状态轮询连续失败');
        continue;
      }
      if (s.cancelled) return;
      const st = r2.body?.status || r2.body?.data?.status;
      if (st === 'success' && (r2.body?.access_token || r2.body?.data?.access_token)) {
        const tok = r2.body?.access_token || r2.body?.data?.access_token;
        // 4) IAM 激活（失败不致命——签到/余额首调会暴露，登录仍算成功）
        try {
          if (fetchImpl) {
            await fetchImpl(XHX_IAM_CONFIRM_URL, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
              body: JSON.stringify({}),
            });
          } else {
            await fetchJsonRace(XHX_IAM_CONFIRM_URL, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
              body: {},
              timeoutMs: FETCH_TIMEOUT_MS,
            });
          }
        } catch { /* confirm 失败不阻断 */ }
        s.token = String(tok);
        s.status = 'authorized';
        return;
      }
      if (st === 'canceled') { finishQr(s, 'cancelled', '用户在手机上取消了登录'); return; }
      // pending / logging / expired → 继续轮询（expired 码由下次 startQr 重铸）
      if (st === 'scanned' || st === 'logging') s.status = 'scanned';
    }
  } catch (e) {
    if (!s.cancelled) finishQr(s, 'error', String(e && e.message || e).split('\n')[0].slice(0, 200));
  } finally {
    if (s.cancelled && !s.doneAt) finishQr(s, 'cancelled');
  }
}

/** authorized 会话取 token（daemon 路由入库用；取后即焚——token 只在会话内存活一次） */
export function takeXhxToken(s) {
  const t = s?.token || null;
  if (t && s) { delete s.token; }
  return t;
}
