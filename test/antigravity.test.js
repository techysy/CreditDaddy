/**
 * Antigravity（反重力）独立线回归：
 *   1. 登录闭环：Google 授权 URL / state 校验 / 回调换票 / 账号落库形态；
 *   2. 额度解析：summary 双窗口（5h + 每周）百分比、fetchAvailableModels 兜底；
 *   3. 隔离红线：不进 10Router 映射、产品归属独立、无签到。
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  buildAuthorizeUrl, parseCallbackQuery,
  startAntigravityLogin, pollAntigravityLogin, completeAntigravityFromCallback, _resetForTests,
} from '../src/antigravityAuth.js';
import { parseQuotaSummary, parseGeminiQuota, parseModelQuotas, fetchAntigravityQuota, hasAvailableThirdPartyModel, normalizeAntigravityPlan } from '../src/antigravityClient.js';
import { productImpl } from '../src/providers.js';
import { productOf } from '../src/constants.js';
import { mapProviderId } from '../src/tenrouterAccounts.js';

test('授权 URL：Google OAuth 授权码流，含 offline + consent + state', () => {
  const url = buildAuthorizeUrl({ redirectUri: 'http://localhost:52778/callback', state: 'st-1' });
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(u.searchParams.get('client_id'), '1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com');
  assert.equal(u.searchParams.get('response_type'), 'code');
  assert.equal(u.searchParams.get('redirect_uri'), 'http://localhost:52778/callback');
  assert.equal(u.searchParams.get('access_type'), 'offline');
  assert.equal(u.searchParams.get('prompt'), 'consent');
  assert.equal(u.searchParams.get('state'), 'st-1');
  assert.match(u.searchParams.get('scope'), /cloud-platform/);
  assert.match(u.searchParams.get('scope'), /userinfo\.email/);
});

test('回调解析：code 含 = 不被截断、state 二次编码可还原', () => {
  const q = parseCallbackQuery('/callback?code=ac%3D1%3D&state=st%252D1&error=');
  assert.equal(q.code, 'ac=1=');
  assert.equal(q.state, 'st-1');
  assert.equal(q.error, '');
});

test('额度解析：summary 按模型族出 5h + 每周百分比行，resetTime 归一', () => {
  const parts = parseQuotaSummary({
    quotaSummary: {
      groups: [{
        displayName: 'Gemini Models',
        buckets: [
          { bucketId: 'weekly', remainingFraction: 0.25, resetTime: 1760000000 },
          { bucketId: '5h', remainingFraction: { remainingFraction: 0.6 }, resetTime: 1760000000 },
        ],
      }, {
        displayName: 'Claude and GPT models',
        buckets: [{ window: 'weekly', remainingFraction: 1 }],
      }],
    },
  });
  assert.equal(parts.length, 3);
  assert.equal(parts[0].name, 'Gemini Models · 5 小时窗口');
  assert.equal(parts[0].remainingPercentage, 60);
  assert.equal(parts[0].percentScale, true);
  assert.equal(parts[0].recurring, true);
  assert.equal(parts[0].resetAt, new Date(1760000000000).toISOString());
  assert.equal(parts[1].remainingPercentage, 25);
  assert.equal(parts[2].name, 'Claude and GPT models · 每周窗口');
  assert.equal(parts[2].unlimited, true);
});

test('额度解析：fetchAvailableModels 逐模型兜底', () => {
  const parts = parseModelQuotas({
    models: {
      'gemini-3.1-pro-high': { displayName: 'Gemini 3.1 Pro', quotaInfo: { remainingFraction: 0.4, resetTime: 1760000000 } },
      other: { quotaInfo: {} },
    },
  }, { importantModels: ['gemini-3.1-pro-high'] });
  assert.equal(parts.length, 1);
  assert.equal(parts[0].name, 'Gemini 3.1 Pro');
  assert.equal(parts[0].remainingPercentage, 40);
});

// ── 全链路：本地 mock Google 回调 + 换票端点 + userinfo，验证 state 绑定与入库形态 ──

let mockGoogle;
let baseUrl;
let calls;

beforeEach(async () => {
  _resetForTests();
  calls = [];
  mockGoogle = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ url: req.url, body });
      if (req.url.startsWith('/token')) {
        const f = new URLSearchParams(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'ya29.test', refresh_token: '1//rt', expires_in: 3600, grant_type: f.get('grant_type') }));
      } else if (req.url.startsWith('/userinfo')) {
        if (req.headers.authorization !== 'Bearer ya29.test') {
          res.writeHead(401); res.end(); return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ sub: '1234567890', name: 'Tester', email: 'tester@example.com' }));
      } else {
        res.writeHead(404); res.end();
      }
    });
  });
  await new Promise((resolve) => mockGoogle.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${mockGoogle.address().port}`;
});

afterEach(() => {
  _resetForTests();
  mockGoogle.closeAllConnections?.();
  mockGoogle.close();
});

test('登录闭环：state 核验 + 换票 + userinfo → 账号输入只进 CD', async () => {
  const start = await startAntigravityLogin({
    ports: [0],
    portHint: null,
    stateHint: 'st-test-1',
    userinfoFetchImpl: async (url, opts) => {
      const res = await fetch(baseUrl + '/userinfo', { headers: opts.headers });
      return { ok: res.ok, status: res.status, json: async () => res.json() };
    },
    fetchImpl: async (url, fields) => {
      const res = await fetch(baseUrl + '/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields),
      });
      return { ok: res.ok, status: res.status, body: await res.json(), text: '' };
    },
  });
  const u = new URL(start.url);
  assert.match(u.searchParams.get('redirect_uri'), /^http:\/\/localhost:\d+\/callback$/);
  const state = u.searchParams.get('state');
  const port = new URL(u.searchParams.get('redirect_uri')).port;
  // 绑定 127.0.0.1 但 URL 是 localhost（Google 回环口径），测试里用 127.0.0.1 等价直连
  await new Promise((resolve) => {
    const check = () => fetch(`http://127.0.0.1:${port}/callback?ping=1`).then(() => resolve()).catch(() => setTimeout(check, 20));
    check();
  });
  const fire = (q) => fetch(`http://127.0.0.1:${port}/callback?${q}`);

  assert.equal((await pollAntigravityLogin(start.data)).status, 'pending');
  const probe = await fire('foo=bar');
  assert.equal(probe.status, 200);
  assert.equal(await probe.text(), 'ok');

  const callback = await fire(`code=ac-1&state=${encodeURIComponent(state)}`);
  await callback.text();
  const result = await pollAntigravityLogin(start.data);
  assert.equal(result.status, 'ok');
  assert.equal(result.input.provider, 'antigravity');
  assert.equal(result.input.token, 'ya29.test');
  assert.equal(result.input.refreshToken, '1//rt');
  assert.equal(result.input.uid, '1234567890');
  assert.equal(result.input.email, 'tester@example.com');
  assert.equal(result.input.source, 'browser');
  assert.equal(result.input.meta.loginVia, 'oauth-authcode');
  const exchange = calls.find((c) => c.url === '/token');
  assert.equal(new URLSearchParams(exchange.body).get('grant_type'), 'authorization_code');
});

test('登录安全：state 不匹配时拒绝换票', async () => {
  let exchangeCalls = 0;
  const start = await startAntigravityLogin({
    ports: [0],
    portHint: null,
    stateHint: 'st-test-2',
    fetchImpl: async () => { exchangeCalls++; return { ok: true, status: 200, body: { access_token: 'x' }, text: '' }; },
  });
  const u = new URL(start.url);
  const port = new URL(u.searchParams.get('redirect_uri')).port;
  await new Promise((resolve) => {
    const check = () => fetch(`http://127.0.0.1:${port}/callback?ping=1`)
      .then(async (r) => { await r.arrayBuffer(); resolve(); })
      .catch(() => setTimeout(check, 20));
    check();
  });
  const bad = await fetch(`http://127.0.0.1:${port}/callback?code=ac-1&state=wrong`);
  await bad.arrayBuffer();
  await assert.rejects(() => pollAntigravityLogin(start.data), /state/);
  assert.equal(exchangeCalls, 0);
});

test('额度查询：401 → refresh → 重试成功，onRefresh 回写新 token', async () => {
  let step = 0;
  const ctx = {
    fetchImpl: async (url) => {
      step++;
      if (url.includes('loadCodeAssist')) return { ok: true, status: 200, json: async () => ({ cloudaicompanionProject: { id: 'proj-1' } }) };
      if (url.includes('/token')) return { ok: true, status: 200, body: { access_token: 'ya29.new', expires_in: 1800 } };
      if (step <= 2) return { ok: false, status: 401, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ groups: [{ displayName: 'Gemini Models', buckets: [{ bucketId: '5h', remainingFraction: 0.8 }] }] }) };
    },
    onRefresh: async (creds) => { ctx.refreshed = creds; },
  };
  const account = { provider: 'antigravity', token: 'old', refreshToken: 'rt', meta: { projectId: 'proj-1' } };
  const q = await fetchAntigravityQuota(account, ctx);
  assert.equal(q.parts[0].remainingPercentage, 80);
  assert.equal(ctx.refreshed.token, 'ya29.new');
});

test('自动回调：生产默认换票走代理兜底（直连失败也能入库）', async () => {
  // 复现 2026-12-02 的故障：浏览器授权成功、回调已打到本机，但 CD 直接 fetch
  // oauth2.googleapis.com 失败（fetch failed）。旧代码自动路径把 postForm 当默认
  // fetchImpl 传进 exchangeCode，代理永不出场；粘贴路径不传才走 fetchJsonRace。
  const zc = await import('../src/zcodeClient.js');
  const { _setViaProxyForTests } = zc;
  let exchangeBody = '';
  let proxyHits = 0;
  const originalHome = process.env.CREDITDADDY_HOME;
  const originalProxy = process.env.HTTPS_PROXY;
  process.env.CREDITDADDY_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'creditdaddy-ag-'));
  process.env.HTTPS_PROXY = 'http://127.0.0.1:9';
  zc.setProxyFirst(true);
  _setViaProxyForTests(async (url, opts) => {
    proxyHits++;
    if (String(url).includes('oauth2.googleapis.com/token')) exchangeBody = String(opts.body || '');
    return new Response(JSON.stringify({ access_token: 'ya29.proxy', refresh_token: 'rt-proxy', expires_in: 3600 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  try {
    const start = await startAntigravityLogin({ ports: [0], stateHint: 'st-auto-proxy' });
    const u = new URL(start.url);
    const port = new URL(u.searchParams.get('redirect_uri')).port;
    await new Promise((resolve) => {
      const check = () => fetch(`http://127.0.0.1:${port}/callback?ping=1`)
        .then(async (r) => { await r.arrayBuffer(); resolve(); })
        .catch(() => setTimeout(check, 20));
      check();
    });
    const cb = await fetch(`http://127.0.0.1:${port}/callback?code=ac-auto&state=${encodeURIComponent('st-auto-proxy')}`);
    await cb.arrayBuffer();
    const result = await pollAntigravityLogin(start.data);
    assert.equal(result.status, 'ok');
    assert.equal(result.input.token, 'ya29.proxy');
    assert.equal(result.input.refreshToken, 'rt-proxy');
    assert.match(exchangeBody, /grant_type=authorization_code/, '回调路径必须走代理通道换票，而不是直连 postForm');
    assert.ok(proxyHits > 0, '代理通道确实被调用');
  } finally {
    _setViaProxyForTests(null);
    if (originalProxy === undefined) delete process.env.HTTPS_PROXY; else process.env.HTTPS_PROXY = originalProxy;
    if (originalHome === undefined) delete process.env.CREDITDADDY_HOME; else process.env.CREDITDADDY_HOME = originalHome;
    _resetForTests();
  }
});

test('粘贴回调：完整 localhost URL 换票成功，state 错配被拒', async () => {
  // 换票通道必须注入 fetchImpl：生产默认走 fetchJsonRace（直连 + 代理兜底），直连腿是
  // 真 fetch——GitHub runner 能直连 oauth2.googleapis.com，对假 code 回 400
  // invalid_grant；HTTP 响应算「送达」不会回退代理腿，2026-12-10 CI 四 job 全红就挂在
  // 这条和「重复消费」那条。本机直连 Google 失败才回退，所以本地一直绿。
  // 生产默认链路（粘贴路径同样走代理兜底）由下一条用例钉住。
  let exchangeBody = '';
  const fetchImpl = async (_url, fields) => {
    exchangeBody = new URLSearchParams(fields).toString();
    return { ok: true, status: 200, body: { access_token: 'ya29.pasted', refresh_token: 'rt-paste', expires_in: 3600 }, text: '' };
  };
  const startOk = await startAntigravityLogin({ ports: [0], stateHint: 'state-ok', userinfoFetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ sub: 'u-paste', email: 'paste@example.com' }) }) });
  const u = new URL(startOk.url);
  const redirect = u.searchParams.get('redirect_uri');
  // 错配用例要有另一个存活会话：否则没有 session 可比，粘贴路径会按「重启后补贴」放行
  await startAntigravityLogin({ ports: [0], stateHint: 'state-wrong' });
  try {
    const result = await completeAntigravityFromCallback(`${redirect}?code=ac-paste&state=state-ok`, { fetchImpl });
    assert.equal(result.status, 'ok');
    assert.equal(result.input.token, 'ya29.pasted');
    assert.equal(result.input.uid, 'u-paste');
    assert.match(exchangeBody, /redirect_uri=/);
    assert.match(exchangeBody, /grant_type=authorization_code/);
    await assert.rejects(
      () => completeAntigravityFromCallback(`${redirect}?code=ac-paste&state=wrong`, { fetchImpl }),
      /state/,
    );
  } finally {
    _resetForTests();
  }
});

test('粘贴回调：生产默认换票同样走代理兜底（直连失败也能入库）', async () => {
  // 上一条注入了 fetchImpl，这条专门钉生产默认链路：粘贴路径不传 fetchImpl 时必须走
  // fetchJsonRace 的代理腿（2026-12-02 自动回调路径的教训不能在这条路上回退）。
  // 代理优先 + 死端口代理：代理腿先出场，直连腿不会被尝试，测试不碰真网络。
  const zc = await import('../src/zcodeClient.js');
  const { _setViaProxyForTests } = zc;
  let exchangeBody = '';
  let proxyHits = 0;
  const originalHome = process.env.CREDITDADDY_HOME;
  const originalProxy = process.env.HTTPS_PROXY;
  process.env.CREDITDADDY_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'creditdaddy-ag-paste-'));
  process.env.HTTPS_PROXY = 'http://127.0.0.1:9';
  zc.setProxyFirst(true);
  _setViaProxyForTests(async (url, opts) => {
    proxyHits++;
    if (String(url).includes('oauth2.googleapis.com/token')) exchangeBody = String(opts.body || '');
    return new Response(JSON.stringify({ access_token: 'ya29.proxy', refresh_token: 'rt-proxy', expires_in: 3600 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  try {
    const start = await startAntigravityLogin({ ports: [0], stateHint: 'st-paste-proxy', userinfoFetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ sub: 'u-proxy' }) }) });
    const redirect = new URL(start.url).searchParams.get('redirect_uri');
    const result = await completeAntigravityFromCallback(`${redirect}?code=ac-paste-proxy&state=st-paste-proxy`);
    assert.equal(result.status, 'ok');
    assert.equal(result.input.token, 'ya29.proxy');
    assert.equal(result.input.refreshToken, 'rt-proxy');
    assert.match(exchangeBody, /grant_type=authorization_code/, '粘贴路径必须走代理通道换票');
    assert.ok(proxyHits > 0, '代理通道确实被调用');
  } finally {
    _setViaProxyForTests(null);
    if (originalProxy === undefined) delete process.env.HTTPS_PROXY; else process.env.HTTPS_PROXY = originalProxy;
    if (originalHome === undefined) delete process.env.CREDITDADDY_HOME; else process.env.CREDITDADDY_HOME = originalHome;
    _resetForTests();
  }
});

test('组合桶：Gemini 逐模型桶按最保守剩余聚合成 5h / 每周两行', () => {
  const now = Date.now();
  const parts = parseGeminiQuota({
    buckets: [
      { modelId: 'gemini-3.1-pro-high', remainingFraction: 0.8, resetTime: new Date(now + 2 * 3600_000).toISOString() },
      { modelId: 'gemini-3.8-flash-high', remainingFraction: 0.4, resetTime: new Date(now + 2 * 3600_000).toISOString() },
      { modelId: 'gemini-3.8-flash-medium', remainingFraction: 0.9, resetTime: new Date(now + 20 * 3600_000).toISOString() },
      { modelId: 'claude-sonnet-5-5', remainingFraction: 0.05 },
    ],
  }, now);
  assert.equal(parts.length, 2);
  assert.equal(parts[0].name, 'Gemini Models · 5 小时窗口');
  assert.equal(parts[0].remainingPercentage, 40, '同窗口取最保守剩余');
  assert.equal(parts[1].name, 'Gemini Models · 每周窗口');
  assert.equal(parts[1].remainingPercentage, 90);
});

test('消费级共享项目：loadCodeAssist 无 project 时用 aicode-consumers 仍能取额度', async () => {
  let sawProject = '';
  const ctx = {
    fetchImpl: async (url, opts) => {
      const body = opts?.body || '';
      if (url.includes('loadCodeAssist')) return { ok: true, status: 200, json: async () => ({ allowedTiers: [{ isDefault: true, id: 'standard-tier' }] }) };
      if (url.includes('/token')) return { ok: true, status: 200, body: { access_token: 'new', expires_in: 1800 } };
      if (url.includes('retrieveUserQuotaSummary')) {
        sawProject = JSON.parse(body).project;
        return { ok: true, status: 200, json: async () => ({ groups: [{ displayName: 'Claude and GPT models', buckets: [{ bucketId: '5h', remainingFraction: 0.7 }] }] }) };
      }
      if (url.includes('retrieveUserQuota')) {
        return { ok: true, status: 200, json: async () => ({ buckets: [{ modelId: 'gemini-3.1-pro-high', remainingFraction: 0.5, resetTime: new Date(Date.now() + 2 * 3600_000).toISOString() }] }) };
      }
      return { ok: false, status: 404 };
    },
    onMeta: async (m) => { ctx.meta = m; },
  };
  const q = await fetchAntigravityQuota({ provider: 'antigravity', token: 'tok', refreshToken: null, meta: {} }, ctx);
  assert.equal(sawProject, 'aicode-consumers');
  assert.equal(ctx.meta.consumerFallback, true);
  assert.equal(q.parts.length, 2, 'Claude 组 + Gemini 组合桶都在');
  assert.ok(q.parts.some((p) => p.name === 'Gemini Models · 5 小时窗口' && p.remainingPercentage === 50));
});

test('重复消费：粘贴回调先换票后，自动回调不再拿同一 code 报 invalid_grant', async () => {
  // 两条换票入口都注入 fetchImpl（自动回调经 startAntigravityLogin、粘贴经
  // completeAntigravityFromCallback 的第二参）：生产默认链路的直连腿是真 fetch，
  // runner 上会真打到 Google，测试不拿真网络当桩（见上一条用例的注释）。
  let exchangeCalls = 0;
  const fetchImpl = async (url) => {
    if (String(url).includes('/token')) exchangeCalls++;
    return { ok: true, status: 200, body: { access_token: 'ya29.pasted', refresh_token: 'rt-paste', expires_in: 3600 }, text: '' };
  };
  const start = await startAntigravityLogin({ ports: [0], stateHint: 'st-paste-then-auto', fetchImpl, userinfoFetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }) });
  const u = new URL(start.url);
  const port = new URL(u.searchParams.get('redirect_uri')).port;
  try {
    await completeAntigravityFromCallback(`http://localhost:${port}/callback?code=ac-reused`, { fetchImpl });
    assert.equal(exchangeCalls, 1);
    await new Promise((resolve) => {
      const check = () => fetch(`http://127.0.0.1:${port}/callback?ping=1`).then(async r => { await r.arrayBuffer(); resolve(); }).catch(() => setTimeout(check, 20));
      check();
    });
    const cb = await fetch(`http://127.0.0.1:${port}/callback?code=ac-reused&state=st-paste-then-auto`);
    await cb.arrayBuffer();
    const result = await pollAntigravityLogin(start.data);
    assert.equal(result.status, 'ok');
    assert.equal(result.input.codeAlreadyUsed, true);
    assert.equal(exchangeCalls, 1, '同一 code 第二次换票不该打给 Google（否则必报 invalid_grant）');
  } finally {
    _resetForTests();
  }
});

test('面板挂点：反重力导航用官方 A 图标，不是手写占位星形', () => {
  const root = process.cwd();
  const panel = fs.readFileSync(path.join(root, 'src/panel.html'), 'utf8');
  const icons = JSON.parse(fs.readFileSync(path.join(root, 'src/prodIcons.json'), 'utf8'));
  const nav = panel.match(/data-view="antigravity"[^>]*><img src="([^"]+)"/);
  assert.ok(nav, '导航反重力按钮应该用 <img> 官方图标，而不是 <svg> 占位星');
  assert.equal(nav[1], icons.antigravity, '导航图标与 prodIcons.json 官方 A 标逐字不一致');
  const inline = panel.match(/const PROD_ICONS = ({.*?});/s);
  assert.ok(inline && JSON.parse(inline[1]).antigravity === icons.antigravity, 'PROD_ICONS 缺同一图标');
});

test('面板状态：重新授权/粘贴回调时清掉上一次的失败提示', () => {
  const root = process.cwd();
  const s = fs.readFileSync(path.join(root, 'src/panel.html'), 'utf8');
  const start = s.indexOf('async function deviceLogin()');
  const poll = s.indexOf('async function pollDevice(', start);
  const paste = s.indexOf("$('btn-dev-callback').onclick", poll);
  assert.ok(start >= 0 && poll > start && paste > poll, '登录段顺序异常');
  assert.ok(s.slice(start, poll).includes("$('dev-status').textContent = '';"), '发起新授权没清旧报错');
  assert.ok(s.slice(poll, paste + 900).includes("$('dev-status').textContent = '';"), '粘贴回调没清旧报错');
});

test('隔离红线：antigravity 独立产品线、不签到、绝不进 10Router 同步映射', () => {
  assert.equal(productOf('antigravity'), 'antigravity');
  assert.equal(mapProviderId('antigravity'), null);
  const impl = productImpl('antigravity');
  assert.equal(typeof impl.quota, 'function');
  assert.equal(typeof impl.verify, 'function');
  assert.equal(impl.checkin, undefined);
});

test('Trial 方案过滤：summary 虚报 Claude/GPT 100% 且 models 全 disabled 时仅保留 Gemini 2 项', async () => {
  const trialModels = {
    models: {
      'gemini-3-flash': { displayName: 'Gemini 3 Flash', modelProvider: 'MODEL_PROVIDER_GOOGLE', quotaInfo: { remainingFraction: 0.82 } },
      'claude-sonnet-5-5-disabled': { displayName: 'Claude Sonnet 5.5', disabled: true, modelProvider: 'MODEL_PROVIDER_ANTHROPIC' },
      'claude-opus-5-5-disabled': { displayName: 'Claude Opus 5.5', disabled: true, modelProvider: 'MODEL_PROVIDER_ANTHROPIC' },
    },
  };
  assert.equal(hasAvailableThirdPartyModel(trialModels), false);
  assert.equal(hasAvailableThirdPartyModel({}), null);
  assert.equal(hasAvailableThirdPartyModel({
    models: {
      'claude-sonnet-5-5': { displayName: 'Claude Sonnet 5.5', modelProvider: 'MODEL_PROVIDER_ANTHROPIC', quotaInfo: { remainingFraction: 0.6 } },
    },
  }), true);

  const summaryPayload = {
    groups: [
      {
        displayName: 'Gemini Models',
        buckets: [
          { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.8, resetTime: '2027-01-01T06:00:00Z' },
          { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.3, resetTime: '2027-01-04T13:00:00Z' },
        ],
      },
      {
        displayName: 'Claude and GPT models',
        buckets: [
          { bucketId: '3p-5h', window: '5h', remainingFraction: 1, resetTime: '2027-01-01T06:43:30Z' },
          { bucketId: '3p-weekly', window: 'weekly', remainingFraction: 1, resetTime: '2027-01-08T01:43:30Z' },
        ],
      },
    ],
  };

  let savedMeta = null;
  const qTrial = await fetchAntigravityQuota(
    { provider: 'antigravity', token: 'tok', refreshToken: null, meta: {} },
    {
      fetchImpl: async (url) => {
        if (url.includes('loadCodeAssist')) {
          return {
            ok: true, status: 200,
            json: async () => ({
              cloudaicompanionProject: 'proj-1',
              currentTier: { id: 'free-tier', name: 'Antigravity' },
              paidTier: { id: 'g1-pro-tier', name: 'Google AI Pro · Trial', description: 'Google AI Pro · Trial' },
            }),
          };
        }
        if (url.includes('retrieveUserQuotaSummary')) return { ok: true, status: 200, json: async () => summaryPayload };
        if (url.includes('fetchAvailableModels')) return { ok: true, status: 200, json: async () => trialModels };
        return { ok: false, status: 404 };
      },
      onMeta: async (m) => { savedMeta = m; },
    },
  );
  assert.equal(savedMeta.tier, 'Google AI Pro · Trial');
  assert.equal(savedMeta.tierId, 'g1-pro-tier');
  assert.equal(savedMeta.planLabel, 'Pro · Trial');
  assert.equal(savedMeta.isTrial, true);
  assert.equal(qTrial.plan, 'Google AI Pro · Trial');
  assert.equal(qTrial.planLabel, 'Pro · Trial');
  assert.equal(qTrial.tierId, 'g1-pro-tier');
  assert.equal(qTrial.isTrial, true);
  assert.equal(qTrial.parts.length, 2, 'Trial 方案只返回官方实际的 2 项 Gemini 限额');
  assert.ok(qTrial.parts.every((p) => p.name.startsWith('Gemini Models')));
  assert.equal(qTrial.remainingPercentage, 55, '平均值 (80+30)/2=55 不再被虚假 100% 拉高');
});

test('完整付费 Pro/Ultra 与 models 临时失败：付费号保留 4 项，models 失败但明确 Trial 仍过滤', async () => {
  const summaryPayload = {
    groups: [
      {
        displayName: 'Gemini Models',
        buckets: [
          { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.9, resetTime: '2027-01-01T06:00:00Z' },
          { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.5, resetTime: '2027-01-04T13:00:00Z' },
        ],
      },
      {
        displayName: 'Claude and GPT models',
        buckets: [
          { bucketId: '3p-5h', window: '5h', remainingFraction: 0.7, resetTime: '2027-01-01T06:43:30Z' },
          { bucketId: '3p-weekly', window: 'weekly', remainingFraction: 0.4, resetTime: '2027-01-08T01:43:30Z' },
        ],
      },
    ],
  };

  // 1) 完整付费号：models 含可用 Claude 模型 → 完整保留 4 项
  const qPaid = await fetchAntigravityQuota(
    { provider: 'antigravity', token: 'tok', refreshToken: null, meta: { projectId: 'proj-paid', tier: 'Google AI Pro' } },
    {
      fetchImpl: async (url) => {
        if (url.includes('retrieveUserQuotaSummary')) return { ok: true, status: 200, json: async () => summaryPayload };
        if (url.includes('fetchAvailableModels')) {
          return {
            ok: true, status: 200,
            json: async () => ({
              models: {
                'gemini-3-flash': { displayName: 'Gemini 3 Flash', modelProvider: 'MODEL_PROVIDER_GOOGLE', quotaInfo: { remainingFraction: 0.9 } },
                'claude-sonnet-5-5': { displayName: 'Claude Sonnet 5.5', modelProvider: 'MODEL_PROVIDER_ANTHROPIC', quotaInfo: { remainingFraction: 0.7 } },
              },
            }),
          };
        }
        return { ok: false, status: 404 };
      },
    },
  );
  assert.equal(qPaid.parts.length, 4, '完整付费号保留 Gemini + Claude/GPT 共 4 项');

  // 2) models 接口临时 500，但 meta.tier 明确是 Trial → 仍过滤第三方组
  const qTrialFallback = await fetchAntigravityQuota(
    { provider: 'antigravity', token: 'tok', refreshToken: null, meta: { projectId: 'proj-trial', tier: 'Google AI Pro · Trial' } },
    {
      fetchImpl: async (url) => {
        if (url.includes('retrieveUserQuotaSummary')) return { ok: true, status: 200, json: async () => summaryPayload };
        if (url.includes('fetchAvailableModels')) return { ok: false, status: 500 };
        return { ok: false, status: 404 };
      },
    },
  );
  assert.equal(qTrialFallback.parts.length, 2, 'models 失败但已知 Trial 时仍过滤 Claude/GPT 假组');
});

test('套餐规格归一化与老账号补齐：Trial / Pro / Ultra / Free 与 publicAccount 结构化字段', async () => {
  assert.deepEqual(
    normalizeAntigravityPlan({
      currentTier: { id: 'free-tier', name: 'Antigravity' },
      paidTier: { id: 'g1-pro-tier', name: 'Google AI Pro · Trial', description: 'Google AI Pro · Trial' },
    }),
    { tier: 'Google AI Pro · Trial', tierId: 'g1-pro-tier', planLabel: 'Pro · Trial', isTrial: true },
  );
  assert.deepEqual(
    normalizeAntigravityPlan({
      currentTier: { id: 'free-tier', name: 'Antigravity' },
      paidTier: { id: 'g1-pro-tier', name: 'Google AI Pro' },
    }),
    { tier: 'Google AI Pro', tierId: 'g1-pro-tier', planLabel: 'Pro', isTrial: false },
  );
  assert.deepEqual(
    normalizeAntigravityPlan({
      currentTier: { id: 'free-tier', name: 'Antigravity' },
      paidTier: { id: 'g1-ultra-tier', name: 'Google AI Ultra' },
    }),
    { tier: 'Google AI Ultra', tierId: 'g1-ultra-tier', planLabel: 'Ultra', isTrial: false },
  );
  assert.deepEqual(
    normalizeAntigravityPlan({
      currentTier: { id: 'free-tier', name: 'Antigravity' },
    }),
    { tier: 'Free', tierId: 'free-tier', planLabel: 'Free', isTrial: false },
  );

  // 老账号已有 projectId 但无 planLabel → 自动补拉 loadCodeAssist 并回写结构化字段
  let savedMeta = null;
  const q = await fetchAntigravityQuota(
    { provider: 'antigravity', token: 'tok', refreshToken: null, meta: { projectId: 'proj-old', tier: null } },
    {
      fetchImpl: async (url) => {
        if (url.includes('loadCodeAssist')) {
          return {
            ok: true, status: 200,
            json: async () => ({
              cloudaicompanionProject: 'proj-old',
              currentTier: { id: 'free-tier', name: 'Antigravity' },
              paidTier: { id: 'g1-ultra-tier', name: 'Google AI Ultra' },
            }),
          };
        }
        if (url.includes('retrieveUserQuotaSummary')) {
          return { ok: true, status: 200, json: async () => ({ groups: [{ displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.9 }] }] }) };
        }
        return { ok: false, status: 404 };
      },
      onMeta: async (m) => { savedMeta = m; },
    },
  );
  assert.equal(savedMeta.planLabel, 'Ultra');
  assert.equal(savedMeta.tierId, 'g1-ultra-tier');
  assert.equal(savedMeta.isTrial, false);
  assert.equal(savedMeta.consumerFallback, undefined, '已有 projectId 补拉时不应覆盖 consumerFallback');
  assert.equal(q.planLabel, 'Ultra');

  const { publicAccount } = await import('../src/store.js');
  const pub = publicAccount({
    id: 'ag1', provider: 'antigravity', token: 'ya29.test',
    meta: { tier: 'Google AI Pro · Trial', tierId: 'g1-pro-tier', planLabel: 'Pro · Trial', isTrial: true },
  });
  assert.equal(pub.agTier, 'Google AI Pro · Trial');
  assert.equal(pub.agPlanLabel, 'Pro · Trial');
  assert.equal(pub.agTierId, 'g1-pro-tier');
  assert.equal(pub.agIsTrial, true);
  const pubNonAg = publicAccount({ id: 'q1', provider: 'qoder', token: 't', meta: { tier: 'Pro' } });
  assert.equal(pubNonAg.agPlanLabel, null);
  assert.equal(pubNonAg.agIsTrial, false);
});
