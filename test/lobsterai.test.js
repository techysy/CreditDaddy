/**
 * LobsterAI（有道龙虾）产品线回归钉（协议源自官方桌面端 + Duseus/10router feat/lobsterai-oauth，
 * 2026-12-04 真号实测）。全部走 fetch 桩，绝不打真上游、绝不碰真凭据：
 *   - 注册：PROVIDERS / productOf / PROVIDER_LABEL / productImpl 三入口 / 浏览器登录 FLOWS
 *   - 登录：门户 hash 路由拼参（只认 127.0.0.1 + /auth/callback + 显式端口）、回调解析
 *     （含门户解码 return_to 后 code/state 落在裸 '#' 之后的形状）、粘贴兜底与本机监听两条路、
 *     state 校验、40102 授权码过期人话化
 *   - 凭据纪律：access 未到期直接用；到期用账号自己的 rt 刷新（双轮换整对经 onRefresh 回写）；
 *     撞 40100 只兜底刷新一次再重试一次；rt 已死 → auth 错误（面板显示「续期失败」）
 *   - 签到：slot → context 状态门控（已签绝不打 check_in）、check_in 请求体、replayed、无活动
 *   - 额度：免费积分 + 奖励池合并余额、过期免费池归零、签到状态行、读不到 quota 抛错不报 0
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 账号库隔离到临时目录（e2e 用例会真的 addAccount），绝不碰真机 ~/.creditdaddy
const TMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-lobsterai-'));
process.env.CREDITDADDY_HOME = TMP_HOME;

const { PROVIDERS, PROVIDER_LABEL, productOf } = await import('../src/constants.js');
const { productImpl } = await import('../src/providers.js');
const { LOGIN_KINDS, submitDeviceCallback, startDeviceFlow, pollDeviceFlow } = await import('../src/authDevice.js');
const { loadAccounts } = await import('../src/store.js');
const C = await import('../src/lobsteraiClient.js');
const A = await import('../src/lobsteraiAuth.js');

// ── 桩 ──
function jwt(claims) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b({ alg: 'HS256', typ: 'JWT' })}.${b(claims)}.sig`;
}
const nowS = () => Math.floor(Date.now() / 1000);
const freshAccess = (sub = 'u-1') => jwt({ sub, yid: 'y-1', type: 'access', accountMode: 'personal', iat: nowS(), exp: nowS() + 30 * 86400 });
const staleAccess = (sub = 'u-1') => jwt({ sub, type: 'access', iat: nowS() - 31 * 86400, exp: nowS() - 60 });

const resp = (status, payload) => ({ status, ok: status >= 200 && status < 300, json: async () => payload });
const ok = (data) => resp(200, { code: 0, message: 'ok', data });
function mockFetch(routes) {
  const calls = [];
  const impl = async (url, init = {}) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
    const key = Object.keys(routes).find((k) => url.includes(k));
    if (!key) throw new Error('unrouted url: ' + url);
    const r = routes[key];
    return typeof r === 'function' ? r(url, init, calls) : r;
  };
  impl.calls = calls;
  return impl;
}
const SLOT = ok({ activity: { activityCode: 'daily-check-in-evergreen-prod-20260814', activityType: 'daily_check_in', configRevision: 1, cardTitle: '每日积分礼' } });
const QUOTA = ok({ planName: '免费版', freeCreditsTotal: 300, freeCreditsUsed: 0.05, freeCreditsRemaining: 299.95, freeCreditsExpiresAt: '2026-12-18', freeCreditsExpired: false, hasPaidCredits: false });
const REWARD = ok({ totalCredits: 100, usedCredits: 0, remainingCredits: 100 });

// ── 注册 ──
test('产品线注册：PROVIDERS / productOf / 标签 / 三入口 / 浏览器登录 kind', () => {
  assert.ok(PROVIDERS.includes('lobsterai'));
  assert.equal(productOf('lobsterai'), 'lobsterai');
  assert.match(PROVIDER_LABEL.lobsterai, /LobsterAI/);
  const impl = productImpl('lobsterai');
  for (const k of ['checkin', 'quota', 'verify']) assert.equal(typeof impl[k], 'function', k);
  assert.ok(LOGIN_KINDS.includes('lobsterai'));
});

test('身份头：桌面端 UA + 版本 + 能力头；Bearer 只在有 token 时带', () => {
  const h = C.lobsteraiHeaders('tok');
  assert.match(h['User-Agent'], /LobsterAI\/\d{4}\.\d+\.\d+ .*Electron\//);
  assert.equal(h['X-LobsterAI-Client-Version'], C.LOBSTERAI_CLIENT_VERSION);
  assert.match(h['X-LobsterAI-Client-Capabilities'], /virtual-models-v1/);
  assert.equal(h.Authorization, 'Bearer tok');
  assert.equal('Authorization' in C.lobsteraiHeaders(null), false);
});

// ── 登录 ──
test('门户登录 URL：参数进 hash 路由；redirect_uri 恰为 http://127.0.0.1:<port>/auth/callback（不带 return_to）', () => {
  const url = A.buildLobsteraiLoginUrl({ port: 41234, state: 'st1' });
  assert.ok(url.startsWith('https://lobsterai.youdao.com/portal#/login?'));
  const q = new URLSearchParams(new URL(url).hash.split('?')[1]);
  assert.equal(q.get('source'), 'electron');
  assert.equal(q.get('redirect_uri'), 'http://127.0.0.1:41234/auth/callback');
  assert.equal(q.get('state'), 'st1');
});

test('回调解析：普通回调 / 门户解码 return_to 后落在裸 # 之后 / 裸码 / error', () => {
  assert.deepEqual(C.parseLobsteraiCallback('http://127.0.0.1:443/auth/callback?code=abc-123&state=s1'), { code: 'abc-123', state: 's1', error: null });
  const weird = 'http://127.0.0.1:443/auth/callback?return_to=https://lobsterai.youdao.com/portal#/login?source=electron&electronLogin=success&accountMode=personal&code=9f2c-uuid&state=s2';
  const r = C.parseLobsteraiCallback(weird);
  assert.equal(r.code, '9f2c-uuid');
  assert.equal(r.state, 's2');
  assert.deepEqual(C.parseLobsteraiCallback('  9f2c-uuid  '), { code: '9f2c-uuid', state: null, error: null });
  assert.equal(C.parseLobsteraiCallback('http://127.0.0.1:1/auth/callback?error=access_denied').error, 'access_denied');
  assert.equal(C.parseLobsteraiCallback('').code, null);
});

test('粘贴兜底：格式错 / state 不符同步报错；正确地址 → poll 换票得到账号入参（不含明文手机号）', async () => {
  const start = await A.startLobsteraiLogin('lobsterai', { listen: false });
  const { loginId } = start.data;
  const state = new URLSearchParams(new URL(start.url).hash.split('?')[1]).get('state');
  assert.throws(() => A.submitLobsteraiCallback(loginId, 'http://127.0.0.1:1/auth/callback?foo=1'), /回调地址|授权码/);
  assert.throws(() => A.submitLobsteraiCallback(loginId, 'http://127.0.0.1:1/auth/callback?code=c1&state=WRONG'), /state/);
  assert.throws(() => A.submitLobsteraiCallback(loginId, 'c1'), /回调地址/);          // 裸码无 state 可校验，拒绝
  assert.throws(() => A.submitLobsteraiCallback(loginId, 'evil://x/auth/callback?code=c1&state=' + state), /回调地址/);
  assert.throws(() => A.submitLobsteraiCallback(loginId, `http://127.0.0.1:1/auth/callback?code=c1`), /state/);  // 缺 state 拒绝
  assert.deepEqual(await A.pollLobsteraiLogin({ loginId }), { status: 'pending' });
  A.submitLobsteraiCallback(loginId, `http://127.0.0.1:1/auth/callback?code=c1&state=${state}`);
  const access = freshAccess('u-77');
  const f = mockFetch({
    '/api/auth/exchange': (url, init) => {
      assert.deepEqual(JSON.parse(init.body), { authCode: 'c1' });
      return ok({ accessToken: access, refreshToken: 'rt-1', user: { userId: 'u-77', nickname: '龙虾用户', phone: '13800001234', accountMode: 'personal' }, quota: { planName: '免费版' } });
    },
  });
  const r = await A.pollLobsteraiLogin({ loginId }, { fetchImpl: f });
  assert.equal(r.status, 'ok');
  assert.equal(r.input.provider, 'lobsterai');
  assert.equal(r.input.token, access);
  assert.equal(r.input.refreshToken, 'rt-1');
  assert.equal(r.input.uid, 'u-77');
  assert.equal(r.input.name, '龙虾用户');
  assert.equal(r.input.meta.phone, '138****1234');
  assert.ok(Date.parse(r.input.expiresAt) > Date.now() + 29 * 86400e3);
  assert.equal(JSON.stringify(r.input).includes('13800001234'), false);
  await assert.rejects(A.pollLobsteraiLogin({ loginId }), /会话不存在/);   // 一次性
});

test('换票失败不销毁会话：网络抖动后下一次轮询拿同一个授权码重试成功', async () => {
  const start = await A.startLobsteraiLogin('lobsterai', { listen: false });
  const { loginId } = start.data;
  const state = new URLSearchParams(new URL(start.url).hash.split('?')[1]).get('state');
  A.submitLobsteraiCallback(loginId, `http://127.0.0.1:1/auth/callback?code=c-retry&state=${state}`);
  let calls = 0;
  const f = mockFetch({
    '/api/auth/exchange': (url, init) => {
      calls++;
      assert.deepEqual(JSON.parse(init.body), { authCode: 'c-retry' }, '重试必须还是同一个授权码');
      if (calls === 1) throw new TypeError('fetch failed');   // 第一次换票网络抖动
      return ok({ accessToken: freshAccess('u-retry'), refreshToken: 'rt-retry', user: { userId: 'u-retry', nickname: '重试用户', accountMode: 'personal' } });
    },
  });
  await assert.rejects(A.pollLobsteraiLogin({ loginId }, { fetchImpl: f }), /服务器连不上/);
  const r = await A.pollLobsteraiLogin({ loginId }, { fetchImpl: f });
  assert.equal(r.status, 'ok');
  assert.equal(r.input.uid, 'u-retry');
  assert.equal(calls, 2);
  await assert.rejects(A.pollLobsteraiLogin({ loginId }), /会话不存在/, '换票成功后才销毁');
});

test('换票 40102（授权码过期）→ 人话错误，提示重新发起', async () => {
  const f = mockFetch({ '/api/auth/exchange': resp(200, { code: 40102, message: 'invalid auth code' }) });
  await assert.rejects(C.exchangeLobsteraiCode('c-old', { fetchImpl: f }), /授权码无效或已过期/);
});

test('本机回调监听：浏览器跳回 127.0.0.1:<port>/auth/callback 即完成（同机场景），返回统一 SVG 成功页', async () => {
  const start = await A.startLobsteraiLogin('lobsterai');
  const q = new URLSearchParams(new URL(start.url).hash.split('?')[1]);
  const cb = new URL(q.get('redirect_uri'));
  assert.equal(cb.hostname, '127.0.0.1');
  const getPage = (query) => new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${cb.port}/auth/callback?${query}`, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, contentType: res.headers['content-type'], body }));
    }).on('error', reject);
  });
  // state 不匹配：回 400 + 警告 SVG 页，不污染 session
  const bad = await getPage('code=c-evil&state=WRONG');
  assert.equal(bad.status, 400);
  assert.match(bad.contentType, /text\/html/);
  assert.match(bad.body, /<svg[^>]*>[\s\S]*#f59e0b/);
  assert.match(bad.body, /授权请求校验失败/);
  // 合法回调：回 200 + 成功 SVG 页（不再出现旧纯文本 LobsterAI ✓）
  const resp = await getPage(`code=c-local&state=${q.get('state')}`);
  assert.equal(resp.status, 200);
  assert.match(resp.contentType, /text\/html/);
  assert.match(resp.body, /<title>LobsterAI<\/title>/);
  assert.match(resp.body, /<svg[^>]*>[\s\S]*#22c55e/);
  assert.match(resp.body, /授权成功/);
  assert.doesNotMatch(resp.body, /LobsterAI ✓|received the sign-in/);
  const f = mockFetch({ '/api/auth/exchange': ok({ accessToken: freshAccess('u-9'), refreshToken: 'rt-9', user: { userId: 'u-9' } }) });
  const r = await A.pollLobsteraiLogin(start.data, { fetchImpl: f });
  assert.equal(r.status, 'ok');
  assert.equal(f.calls[0].body.authCode, 'c-local');
});

test('authDevice.submitDeviceCallback：未知会话如实报错', () => {
  assert.throws(() => submitDeviceCallback('no-such-session', 'http://127.0.0.1:1/auth/callback?code=x'), /不存在或已过期/);
});

// ── 凭据纪律 ──
test('access 未到期直接用，不刷新', async () => {
  const f = mockFetch({ '/api/user/quota': QUOTA, '/api/invitation/reward-credits': REWARD, '/slot': SLOT, '/context': ok({ state: { claimedToday: false, claimedDays: 0, rewardCredits: 100 }, actions: ['check_in'] }) });
  let refreshed = 0;
  const account = { provider: 'lobsterai', token: freshAccess(), refreshToken: 'rt' };
  await C.fetchLobsteraiQuotaForAccount(account, { fetchImpl: f, onRefresh: () => { refreshed++; } });
  assert.equal(refreshed, 0);
  assert.equal(f.calls.some((c) => c.url.includes('/api/auth/refresh')), false);
  assert.match(f.calls[0].init.headers.Authorization, /^Bearer /);
});

test('access 到期 → 用账号自己的 rt 刷新，新的一对整对经 onRefresh 回写并用于后续调用', async () => {
  const newAccess = freshAccess();
  const f = mockFetch({
    '/api/auth/refresh': (url, init) => { assert.deepEqual(JSON.parse(init.body), { refreshToken: 'rt-old' }); return ok({ accessToken: newAccess, refreshToken: 'rt-new' }); },
    '/api/user/quota': QUOTA, '/api/invitation/reward-credits': REWARD, '/slot': SLOT,
    '/context': ok({ state: { claimedToday: true, claimedDays: 3, rewardCredits: 100 }, actions: [] }),
  });
  const saved = [];
  const account = { provider: 'lobsterai', token: staleAccess(), refreshToken: 'rt-old' };
  await C.fetchLobsteraiQuotaForAccount(account, { fetchImpl: f, onRefresh: (c) => saved.push(c) });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].token, newAccess);
  assert.equal(saved[0].refreshToken, 'rt-new');
  assert.equal(account.refreshToken, 'rt-new');
  const quotaCall = f.calls.find((c) => c.url.includes('/api/user/quota'));
  assert.equal(quotaCall.init.headers.Authorization, 'Bearer ' + newAccess);
});

test('rt 已死（40100）→ auth 错误（面板据此显示续期失败），不重试', async () => {
  const f = mockFetch({ '/api/auth/refresh': resp(200, { code: 40100, message: '登录已过期' }) });
  const account = { provider: 'lobsterai', token: staleAccess(), refreshToken: 'rt-dead' };
  await assert.rejects(C.fetchLobsteraiQuotaForAccount(account, { fetchImpl: f }), (e) => e.auth === true);
  assert.equal(f.calls.length, 1);
});

test('未到期 access 被上游判失效（quota 回 HTTP 200 code -1）→ 刷新一次再重试一次；刷出来的也失效就停', async () => {
  const fresh2 = freshAccess();
  let quotaHits = 0;
  const f = mockFetch({
    '/api/auth/refresh': ok({ accessToken: fresh2, refreshToken: 'rt-2' }),
    '/api/user/quota': () => { quotaHits++; return resp(200, { code: -1, message: '未登录' }); },
  });
  const account = { provider: 'lobsterai', token: freshAccess(), refreshToken: 'rt-1' };
  await assert.rejects(C.fetchLobsteraiQuotaForAccount(account, { fetchImpl: f }), (e) => e.auth === true);
  assert.equal(quotaHits, 2);
  assert.equal(f.calls.filter((c) => c.url.includes('/api/auth/refresh')).length, 1);
});

// ── 签到 ──
test('签到状态门控：claimedToday=true → already，绝不 POST check_in；连签回当前累计', async () => {
  const f = mockFetch({ '/slot': SLOT, '/context': ok({ state: { claimedToday: true, claimedDays: 4, rewardCredits: 100 }, actions: [] }), '/api/user/quota': QUOTA, '/api/invitation/reward-credits': REWARD });
  const r = await productImpl('lobsterai').checkin({ provider: 'lobsterai', token: freshAccess(), refreshToken: 'rt' }, { fetchImpl: f });
  assert.equal(r.status, 'already');
  assert.equal(r.streakDays, 4);
  assert.equal(f.calls.some((c) => (c.init.method || 'GET') === 'POST'), false);
});

test('签到：slot 解析活动码（不写死）→ POST check_in {configRevision, idempotencyKey, payload:{}} → checked-in +100，回写 balanceAfter', async () => {
  const f = mockFetch({
    '/slot': (url) => {
      const q = new URL(url).searchParams;
      assert.equal(q.get('placement'), 'desktop_sidebar');
      assert.equal(q.get('containerApiVersion'), '2');
      assert.equal(q.get('platform'), 'win32');
      return ok({ activity: { activityCode: 'some-new-code', activityType: 'daily_check_in', configRevision: 7 } });
    },
    '/some-new-code/context': ok({ state: { claimedToday: false, claimedDays: 2, rewardCredits: 100 }, actions: ['check_in'] }),
    '/some-new-code/actions/check_in': (url, init) => {
      const b = JSON.parse(init.body);
      assert.equal(b.configRevision, 7);
      assert.match(b.idempotencyKey, /^[0-9a-f-]{36}$/);
      assert.deepEqual(b.payload, {});
      return ok({ replayed: false, result: { creditsGranted: 100, claimedDays: 3, expiresAt: '2027-01-03T03:36:00Z' } });
    },
    '/api/user/quota': QUOTA, '/api/invitation/reward-credits': REWARD,
  });
  const r = await productImpl('lobsterai').checkin({ provider: 'lobsterai', token: freshAccess(), refreshToken: 'rt' }, { fetchImpl: f });
  assert.equal(r.status, 'checked-in');
  assert.equal(r.claimedAmount, 100);
  assert.equal(r.streakDays, 2);           // 调度器对 checked-in 再 +1 → 3
  assert.equal(r.balanceAfter, 399.95);    // 免费 299.95 + 奖励池 100
  assert.match(r.message, /2027-01-03/);
});

test('签到：replayed=true → already（不重复计分）；无活动 / 不可签 → no-activity', async () => {
  const f1 = mockFetch({
    '/slot': SLOT, '/context': ok({ state: { claimedToday: false, claimedDays: 1 }, actions: ['check_in'] }),
    '/actions/check_in': ok({ replayed: true, result: { creditsGranted: 100, claimedDays: 2 } }),
    '/api/user/quota': QUOTA, '/api/invitation/reward-credits': REWARD,
  });
  const r1 = await C.checkinLobsterai({ provider: 'lobsterai', token: freshAccess(), refreshToken: 'rt' }, { fetchImpl: f1 });
  assert.equal(r1.status, 'already');
  assert.equal(r1.claimedAmount, undefined);
  const f2 = mockFetch({ '/slot': ok({ activity: null }) });
  assert.equal((await C.checkinLobsterai({ provider: 'lobsterai', token: freshAccess(), refreshToken: 'rt' }, { fetchImpl: f2 })).status, 'no-activity');
  const f3 = mockFetch({ '/slot': SLOT, '/context': ok({ state: { claimedToday: false }, actions: [] }) });
  assert.equal((await C.checkinLobsterai({ provider: 'lobsterai', token: freshAccess(), refreshToken: 'rt' }, { fetchImpl: f3 })).status, 'no-activity');
});

// ── 额度 ──
test('额度：免费积分 + 奖励池合并余额；明细含免费积分（带到期日）/ 奖励积分 / 每日签到', () => {
  const q = C.normalizeLobsteraiQuota(QUOTA_DATA(), { total: 100, used: 0, remaining: 100 }, { claimedToday: true, claimedDays: 1, rewardCredits: 100 });
  assert.equal(q.unit, '积分');
  assert.equal(q.remaining, 399.95);
  assert.equal(q.total, 399.95);
  assert.equal(q.exceeded, false);
  assert.equal(q.plan, '免费版');
  assert.equal(q.planExpiresAt, null);
  const names = q.parts.map((p) => p.name);
  assert.deepEqual(names, ['免费积分', '奖励积分（签到/邀请）', '每日签到']);
  assert.equal(q.parts[0].expiresAt, '2026-12-18T15:59:59.000Z');
  assert.equal(q.parts[2].remaining, 100);
});
function QUOTA_DATA(extra = {}) { return { planName: '免费版', freeCreditsTotal: 300, freeCreditsUsed: 0.05, freeCreditsRemaining: 299.95, freeCreditsExpiresAt: '2026-12-18', freeCreditsExpired: false, hasPaidCredits: false, ...extra }; }

test('额度：免费池过期归零；奖励池为 0 不出明细行；全空 → exceeded/empty', () => {
  const q = C.normalizeLobsteraiQuota(QUOTA_DATA({ freeCreditsExpired: true }), { total: 0, used: 0, remaining: 0 }, null);
  assert.equal(q.remaining, 0);
  assert.equal(q.exceeded, true);
  assert.equal(q.empty, true);
  assert.deepEqual(q.parts.map((p) => p.name), ['免费积分']);
});

test('额度：奖励池 / 签到状态读失败只省略对应行；quota 本身读不到 → 抛错不报 0', async () => {
  const f = mockFetch({ '/api/user/quota': QUOTA, '/api/invitation/reward-credits': resp(502, null), '/slot': resp(500, null) });
  const q = await C.fetchLobsteraiQuotaForAccount({ provider: 'lobsterai', token: freshAccess(), refreshToken: 'rt' }, { fetchImpl: f });
  assert.equal(q.remaining, 299.95);
  assert.deepEqual(q.parts.map((p) => p.name), ['免费积分']);
  const f2 = mockFetch({ '/api/user/quota': resp(500, { code: 500, message: 'boom' }) });
  await assert.rejects(C.fetchLobsteraiQuotaForAccount({ provider: 'lobsterai', token: freshAccess(), refreshToken: 'rt' }, { fetchImpl: f2 }), /quota/);
});

test('邀请：只读 progress（+ 奖励池），不调用 POST /api/invitation/code；阶段口径取接口值', async () => {
  const f = mockFetch({
    '/api/invitation/progress': ok({ invitationCode: 'ABC123', invitedCount: 1, currentStage: 1, stage1Threshold: 3, stage1RewardCredits: 1000, stage1ExtraRewardCredits: 100, stage1Completed: false, perInviteRewardCredits: 300, totalRewardCredits: 300 }),
    '/api/invitation/reward-credits': REWARD,
  });
  const r = await C.fetchLobsteraiInviteForAccount({ provider: 'lobsterai', token: freshAccess(), refreshToken: 'rt' }, { fetchImpl: f });
  assert.equal(r.myCode, 'ABC123');
  assert.equal(r.nextThreshold, 3);
  assert.equal(r.nextReward, 1000);
  assert.equal(r.rewardCredits.remaining, 100);
  assert.equal(f.calls.some((c) => c.url.includes('/api/invitation/code')), false);
  assert.equal(f.calls.some((c) => (c.init.method || 'GET') !== 'GET'), false);
});

test('e2e：浏览器登录骨架 start → 粘贴回调 → poll 换票入库（同 uid 再登一次只更新凭据）', async () => {
  const access = freshAccess('u-e2e');
  C._setFetchForTests(mockFetch({ '/api/auth/exchange': ok({ accessToken: access, refreshToken: 'rt-e2e', user: { userId: 'u-e2e', nickname: 'E2E' } }) }));
  try {
    const flow = await startDeviceFlow('lobsterai');
    const state = new URLSearchParams(new URL(flow.url).hash.split('?')[1]).get('state');
    assert.deepEqual(await pollDeviceFlow(flow.sessionId), { status: 'pending' });
    submitDeviceCallback(flow.sessionId, `http://127.0.0.1:9/auth/callback?code=c-e2e&state=${state}`);
    const r = await pollDeviceFlow(flow.sessionId);
    assert.equal(r.status, 'ok', JSON.stringify(r));
    assert.equal(r.already, false);
    assert.equal(r.account.provider, 'lobsterai');
    const saved = (await loadAccounts()).filter((a) => a.provider === 'lobsterai');
    assert.equal(saved.length, 1);
    assert.equal(saved[0].uid, 'u-e2e');
    assert.equal(saved[0].refreshToken, 'rt-e2e');
    // 同账号再登一次：去重为更新
    const flow2 = await startDeviceFlow('lobsterai');
    const state2 = new URLSearchParams(new URL(flow2.url).hash.split('?')[1]).get('state');
    submitDeviceCallback(flow2.sessionId, `http://127.0.0.1:9/auth/callback?code=c-e2e2&state=${state2}`);
    const r2 = await pollDeviceFlow(flow2.sessionId);
    assert.equal(r2.status, 'ok');
    assert.equal(r2.already, true);
    assert.equal((await loadAccounts()).filter((a) => a.provider === 'lobsterai').length, 1);
  } finally {
    C._setFetchForTests(null);
  }
});

// ── 开屏登录礼（desktop_startup_modal / containerApiVersion 3 / one_time_credit_reward → claim）──
const DAILY_SLOT = { activityCode: 'daily-code', activityType: 'daily_check_in', configRevision: 1 };
const STARTUP_SLOT = { activityCode: 'login-gift-code', activityType: 'one_time_credit_reward', placement: 'desktop_startup_modal', configRevision: 4 };
function slotRouter({ daily = DAILY_SLOT, startup = null } = {}) {
  return (url) => {
    const q = new URL(url).searchParams;
    if (q.get('placement') === 'desktop_startup_modal') {
      assert.equal(q.get('containerApiVersion'), '3');
      assert.equal(q.get('platform'), 'win32');
      return ok(startup ? { slotState: 'available', activity: startup } : { slotState: 'empty', serverTime: '2026-12-04T05:40:00Z' });
    }
    assert.equal(q.get('placement'), 'desktop_sidebar');
    return ok(daily ? { slotState: 'available', activity: daily } : { slotState: 'empty' });
  };
}
const acct = () => ({ provider: 'lobsterai', token: freshAccess(), refreshToken: 'rt' });

test('登录礼：开屏 slot 为空（当前线上常态）→ 完全 no-op，不打 claim，结果与只签到一致', async () => {
  const f = mockFetch({
    '/slot': slotRouter(),
    '/daily-code/context': ok({ state: { claimedToday: true, claimedDays: 5 }, actions: [] }),
    '/api/user/quota': QUOTA, '/api/invitation/reward-credits': REWARD,
  });
  const r = await C.checkinLobsterai(acct(), { fetchImpl: f });
  assert.equal(r.status, 'already');
  assert.equal(r.startupBonus, undefined);
  assert.ok(f.calls.some((c) => c.url.includes('placement=desktop_startup_modal')), '必须探一次开屏 slot');
  assert.equal(f.calls.some((c) => c.url.includes('/actions/')), false);
});

test('登录礼：开屏活动可领 → POST /actions/claim {configRevision, idempotencyKey, payload:{}}，积分与签到合计', async () => {
  const f = mockFetch({
    '/slot': slotRouter({ startup: STARTUP_SLOT }),
    '/daily-code/context': ok({ state: { claimedToday: false, claimedDays: 2, rewardCredits: 100 }, actions: ['check_in'] }),
    '/daily-code/actions/check_in': ok({ replayed: false, result: { creditsGranted: 100, claimedDays: 3 } }),
    '/login-gift-code/context': ok({ lifecycleState: 'active', state: { claimed: false, claimable: true, rewardCredits: 500 }, actions: ['claim'] }),
    '/login-gift-code/actions/claim': (url, init) => {
      const b = JSON.parse(init.body);
      assert.equal(b.configRevision, 4);
      assert.match(b.idempotencyKey, /^[0-9a-f-]{36}$/);
      assert.deepEqual(b.payload, {});
      return ok({ replayed: false, result: { creditsGranted: 500, expiresAt: '2027-01-03T00:00:00Z' } });
    },
    '/api/user/quota': QUOTA, '/api/invitation/reward-credits': REWARD,
  });
  const r = await C.checkinLobsterai(acct(), { fetchImpl: f });
  assert.equal(r.status, 'checked-in');
  assert.equal(r.claimedAmount, 600);
  assert.equal(r.streakDays, 2);
  assert.deepEqual(r.startupBonus, { status: 'claimed', points: 500 });
  assert.match(r.message, /开屏登录礼 \+500/);
});

test('登录礼：每日已签、只领到登录礼 → checked-in（积分=登录礼），连签不被多加一天', async () => {
  const f = mockFetch({
    '/slot': slotRouter({ startup: STARTUP_SLOT }),
    '/daily-code/context': ok({ state: { claimedToday: true, claimedDays: 6 }, actions: [] }),
    '/login-gift-code/context': ok({ lifecycleState: 'active', state: { claimed: false, claimable: true, rewardCredits: 300 }, actions: ['claim'] }),
    '/login-gift-code/actions/claim': ok({ replayed: false, result: { creditsGranted: 300 } }),
    '/api/user/quota': QUOTA, '/api/invitation/reward-credits': REWARD,
  });
  const r = await C.checkinLobsterai(acct(), { fetchImpl: f });
  assert.equal(r.status, 'checked-in');
  assert.equal(r.claimedAmount, 300);
  assert.equal(r.streakDays, 5);   // 调度器 +1 → 6，与真实累计一致
});

test('登录礼门控：已领 / 非 active / 不可领 绝不打 claim；claim 回 51104 → already；其它失败不连累签到', async () => {
  const base = { '/daily-code/context': ok({ state: { claimedToday: true, claimedDays: 1 }, actions: [] }), '/api/user/quota': QUOTA, '/api/invitation/reward-credits': REWARD };
  for (const [state, lifecycleState, actions] of [[{ claimed: true, claimable: false }, 'active', []], [{ claimed: false, claimable: true }, 'ended', ['claim']], [{ claimed: false, claimable: false }, 'active', []]]) {
    const f = mockFetch({ ...base, '/slot': slotRouter({ startup: STARTUP_SLOT }), '/login-gift-code/context': ok({ lifecycleState, state, actions }) });
    const r = await C.checkinLobsterai(acct(), { fetchImpl: f });
    assert.equal(r.status, 'already');
    assert.equal(f.calls.some((c) => c.url.includes('/actions/claim')), false, JSON.stringify(state) + lifecycleState);
  }
  const f51104 = mockFetch({ ...base, '/slot': slotRouter({ startup: STARTUP_SLOT }),
    '/login-gift-code/context': ok({ lifecycleState: 'active', state: { claimed: false, claimable: true }, actions: ['claim'] }),
    '/login-gift-code/actions/claim': resp(200, { code: 51104, message: 'already claimed' }) });
  assert.equal((await C.checkinLobsterai(acct(), { fetchImpl: f51104 })).startupBonus.status, 'already');
  const fErr = mockFetch({ ...base, '/slot': slotRouter({ startup: STARTUP_SLOT }), '/login-gift-code/context': resp(500, null) });
  const rErr = await C.checkinLobsterai(acct(), { fetchImpl: fErr });
  assert.equal(rErr.status, 'already');
  assert.equal(rErr.startupBonus.status, 'error');
});



// ── 面板挂点：图标三处字节一致（导航内联 / PROD_ICONS / prodIcons.json）──
test('LobsterAI 挂点：图标三处逐字节一致 + 面板注册齐全', () => {
  const png = fs.readFileSync(path.join(process.cwd(), 'src/assets/providers/lobsterai.png'));
  const dataUrl = 'data:image/png;base64,' + png.toString('base64');
  const panel = fs.readFileSync(path.join(process.cwd(), 'src/panel.html'), 'utf8');
  const nav = panel.match(/data-view="lobsterai"[^>]*><img src="([^"]+)"/);
  assert.ok(nav, '导航按钮缺 lobsterai');
  assert.equal(nav[1], dataUrl);
  const inline = panel.match(/const PROD_ICONS = (\{.*?\});/s);
  assert.ok(inline);
  assert.equal(JSON.parse(inline[1].replace(/,(?=\s*})/g, '')).lobsterai, dataUrl);
  const json = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'src/prodIcons.json'), 'utf8'));
  assert.equal(json.lobsterai, dataUrl);
  assert.equal(png.readUInt32BE(16), 64);
  assert.equal(png.readUInt32BE(20), 64);
  assert.match(panel, /const LOBSTERAI_INVITE_POOL = \['tjFw3Y', 'k9lGBg'\]/);
  assert.match(panel, /id="dev-lobsterai-invite-field"/);
  assert.match(panel, /data-lb-quick-copy/);
});

// ── 调度器接线：当日已签也不能整轮跳过 LobsterAI，否则当天才挂出的开屏礼永远探不到 ──
test('调度器：LobsterAI 当日已签仍进 checkin，开屏礼当天可领时照样拿到', async () => {
  const savedHome = process.env.CREDITDADDY_HOME;
  const savedFetch = globalThis.fetch;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-lobsterai-tick-'));
  process.env.CREDITDADDY_HOME = home;
  C._setFetchForTests(mockFetch({
    '/slot': slotRouter({ daily: null, startup: STARTUP_SLOT }),
    '/daily-code/context': ok({ state: { claimedToday: true, claimedDays: 4 }, actions: [] }),
    '/login-gift-code/context': ok({ lifecycleState: 'active', state: { claimed: false, claimable: true, rewardCredits: 250 }, actions: ['claim'] }),
    '/login-gift-code/actions/claim': ok({ replayed: false, result: { creditsGranted: 250 } }),
    '/api/user/quota': QUOTA, '/api/invitation/reward-credits': REWARD,
  }));
  try {
    const store = await import('../src/store.js');
    const { runCheckinTick } = await import('../src/checkin.js');
    await store.saveAccounts([{ id: 'lb-tick', provider: 'lobsterai', name: 'LobsterAI', token: freshAccess(), refreshToken: 'rt', meta: {} }]);
    const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
    await store.withState((st) => { st.qoderDailyDone = { 'lb-tick': today }; });
    const r = await runCheckinTick({ skipIfCheckedToday: true, includeZcode: false });
    assert.equal(r.results.length, 1);
    assert.equal(r.results[0].status, 'checked-in', JSON.stringify(r.results[0]));
    assert.equal(r.results[0].claimedAmount, 250);
    assert.equal((await store.loadAccounts())[0].lastResult?.amount, 250);
  } finally {
    C._setFetchForTests(null);
    globalThis.fetch = savedFetch;
    process.env.CREDITDADDY_HOME = savedHome;
    fs.rmSync(home, { recursive: true, force: true });
  }
});
