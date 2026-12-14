/**
 * 办公小浣熊扫码登录回归钉（2026-12-14 服务端铸码线，协议同 10R #169）：
 *   - 铸码 → SVG 二维码 → 轮询（success/canceled）→ iam/confirm 激活 → authorized
 *   - token 取后即焚（takeXhxToken 二次取空）、pub 不泄露 token
 *   - 铸码失败 → error 带服务端 message
 * 全部走 _setXhxFetchImpl 注入，无网络；结束时 cancel 会话清定时器。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const xhxAuth = await import('../src/xhxAuth.js');

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}
const waitFor = async (s, statuses, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end && !statuses.includes(s.status)) await new Promise((r) => setTimeout(r, 50));
};

test('扫码全链：铸码→waiting→轮询 success→confirm→authorized→token 取后即焚', async () => {
  let pollCount = 0;
  xhxAuth._setXhxFetchImpl(async (url, init) => {
    const p = new URL(String(url)).pathname;
    if (p === '/api/iam/v1/auth/mp/qrcode') {
      return jsonResponse({ code: 0, data: { qrcode_code: 'CODE1', scan_path: '/login/mp', expires_in: 120, poll_interval: 1 } });
    }
    if (p === '/api/iam/v1/auth/mp/qrcode/login') {
      const body = JSON.parse(init.body);
      assert.equal(body.qrcode_code, 'CODE1');
      return jsonResponse(++pollCount < 2 ? { status: 'pending' } : { status: 'success', access_token: 'IAM-TOKEN-1' });
    }
    if (p === '/api/web/auth/v1/iam/confirm') {
      assert.equal(init.headers.Authorization, 'Bearer IAM-TOKEN-1');
      return jsonResponse({ code: 0 });
    }
    throw new Error('unrouted ' + p);
  });
  const s = xhxAuth.startXhxQrSession();
  try {
    await waitFor(s, ['authorized', 'error', 'expired']);
    assert.equal(s.status, 'authorized', '状态应为 authorized，实际 ' + s.status + (s.error ? ' err=' + s.error : ''));
    assert.ok(s.qr && s.qr.startsWith('data:image/svg+xml;base64,'), '二维码应为可放进 img.src 的 data URI');
    assert.ok(Buffer.from(s.qr.slice('data:image/svg+xml;base64,'.length), 'base64').toString('utf8').startsWith('<svg'), 'data URI 内容应为 SVG');
    const t = xhxAuth.takeXhxToken(s);
    assert.equal(t, 'IAM-TOKEN-1');
    assert.equal(xhxAuth.takeXhxToken(s), null, 'token 取后即焚');
    assert.ok(!JSON.stringify(xhxAuth.pubQr(s)).includes('IAM-TOKEN'), 'pub 不泄露 token');
  } finally {
    xhxAuth.cancelXhxQrSession(s.id);
    xhxAuth._setXhxFetchImpl(null);
  }
});

test('扫码取消：服务端回 canceled → 会话 cancelled，终态不回二维码', async () => {
  xhxAuth._setXhxFetchImpl(async (url) => {
    const p = new URL(String(url)).pathname;
    if (p === '/api/iam/v1/auth/mp/qrcode') {
      return jsonResponse({ code: 0, data: { qrcode_code: 'CODE2', scan_path: '/login/mp', expires_in: 60, poll_interval: 1 } });
    }
    if (p === '/api/iam/v1/auth/mp/qrcode/login') return jsonResponse({ status: 'canceled' });
    throw new Error('unrouted ' + p);
  });
  const s = xhxAuth.startXhxQrSession();
  try {
    await waitFor(s, ['cancelled', 'error']);
    assert.equal(s.status, 'cancelled', '应为 cancelled，实际 ' + s.status);
    assert.equal(xhxAuth.pubQr(s).qr, undefined, '终态不回二维码');
  } finally {
    xhxAuth.cancelXhxQrSession(s.id);
    xhxAuth._setXhxFetchImpl(null);
  }
});

test('铸码失败：带服务端 message 归 error', async () => {
  xhxAuth._setXhxFetchImpl(async () => jsonResponse({ code: 1, message: 'rate limited' }));
  const s = xhxAuth.startXhxQrSession();
  try {
    await waitFor(s, ['error', 'expired']);
    assert.equal(s.status, 'error');
    assert.match(s.error, /rate limited|铸码失败/);
  } finally {
    xhxAuth.cancelXhxQrSession(s.id);
    xhxAuth._setXhxFetchImpl(null);
  }
});
