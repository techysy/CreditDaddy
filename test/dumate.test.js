import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  parseDumateCookies,
  buildDumateCookieHeader,
  extractDumateCsrfToken,
  extractDumateUserId,
  maskDumateUserId,
  verifyDumateSession,
  checkinDumate,
  fetchDumateQuota,
  fetchDumateIdentity,
  fetchDumateMyInviteCode,
  redeemDumateInviteCode,
  DUMATE_TOKEN_URL,
  DUMATE_LOGIN_BONUS_URL,
  DUMATE_LOGIN_BONUS_INFO_URL,
  DUMATE_DEFAULT_VERSION,
  DUMATE_USER_INFO_URL,
  DUMATE_INVITE_GET_URL,
  DUMATE_INVITE_REDEEM_URL,
} from '../src/dumateClient.js';
import { decryptDumateCookies, encryptDumateCookies, readDumateProfiles, liveToAccount, hardSwitchDumate } from '../src/dumateLocal.js';
import { getSite } from '../src/cookieSites.js';
import { PROVIDERS, productOf } from '../src/constants.js';
import { productImpl } from '../src/providers.js';
import { TENROUTER_PROVIDER_MAP } from '../src/tenrouterAccounts.js';

const COOKIE_HEADER = 'BDUSS=bduss-test-value; bce-user-info=%222026-11-13T05%3A16%3A00Z%7Cuser-1234567%22; bce-sessionid=sess-1';
const COOKIE_ARRAY = [
  { name: 'BDUSS', value: 'bduss-test-value', domain: '.baidu.com' },
  { name: 'bce-user-info', value: '%222026-11-13T05%3A16%3A00Z%7Cuser-1234567%22', domain: '.bce.baidu.com' },
  { name: 'bce-sessionid', value: 'sess-1', domain: 'console.bce.baidu.com' },
];

const res = (status, body) => ({
  status,
  ok: status >= 200 && status < 300,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

test('DuMate Cookie 解析与 CSRF 提取', () => {
  const cookies = parseDumateCookies(COOKIE_HEADER);
  assert.equal(cookies.length, 3);
  assert.equal(cookies[0].name, 'BDUSS');

  const header = buildDumateCookieHeader(COOKIE_ARRAY);
  assert.ok(header.includes('BDUSS=bduss-test-value'));
  assert.ok(header.includes('bce-user-info='));

  const csrf = extractDumateCsrfToken(COOKIE_HEADER);
  assert.equal(csrf, '2026-11-13T05:16:00Z|user-1234567');

  const uid = extractDumateUserId(COOKIE_HEADER);
  assert.equal(uid, 'user-1234567');
  assert.equal(maskDumateUserId(uid), 'use****567');
});

test('DuMate 会话验证：成功换取 token', async () => {
  const mockFetch = async (url) => {
    if (url === DUMATE_TOKEN_URL) {
      return res(200, {
        code: 0,
        success: true,
        result: { token: 'gw-token-xyz', expired_at: '2026-11-14T05:16:00Z' },
      });
    }
    throw new Error('unexpected url');
  };

  const v = await verifyDumateSession(COOKIE_HEADER, { fetchImpl: mockFetch });
  assert.equal(v.auth, true);
  assert.equal(v.ok, true);
  assert.equal(v.token, 'gw-token-xyz');
});

test('DuMate 会话验证：重定向到登录页判定失效', async () => {
  const mockFetch = async () => res(302, '');
  const v = await verifyDumateSession(COOKIE_HEADER, { fetchImpl: mockFetch });
  assert.equal(v.auth, false);
  assert.equal(v.ok, false);
  assert.match(v.error, /登录态已失效/);
});

test('DuMate 每日登录积分签到：成功领取', async () => {
  const mockFetch = async (url, init) => {
    if (url === DUMATE_LOGIN_BONUS_URL) {
      assert.equal(init.method, 'POST');
      assert.equal(init.headers.csrftoken, '2026-11-13T05:16:00Z|user-1234567');
      assert.ok(init.headers.Cookie.includes('BDUSS='));
      // 2026-12-22 实锤：缺 dumate-version / X-Dumate-Client-Type / riskContext 会回 410105
      assert.ok(init.headers['dumate-version'], '应携带 dumate-version 头');
      assert.equal(init.headers['X-Dumate-Client-Type'], 'desktop');
      assert.deepEqual(JSON.parse(init.body), { riskContext: {} });
      return res(200, { code: 0, success: true, result: true });
    }
    throw new Error('unexpected url');
  };

  const account = { meta: { cookieSiteSession: { cookie: COOKIE_HEADER } } };
  const r = await checkinDumate(account, { fetchImpl: mockFetch });
  assert.equal(r.status, 'checked-in');
  assert.match(r.message, /已领取今日登录/);
});

test('DuMate 签到：loginBonusInfo 显示今日已签（hasIssued=true）时直接返回 already，不发 POST', async () => {
  let postCalled = false;
  const mockFetch = async (url, init) => {
    if (url === DUMATE_LOGIN_BONUS_INFO_URL) {
      assert.equal(init.method, 'GET');
      assert.ok(init.headers['dumate-version']);
      return res(200, { code: 0, success: true, result: { totalTimes: 20, totalPoints: 10000, hasIssued: true } });
    }
    if (url === DUMATE_LOGIN_BONUS_URL) {
      postCalled = true;
      return res(200, { code: 0, success: true, result: true });
    }
    throw new Error('unexpected url: ' + url);
  };
  const r = await checkinDumate({ meta: { cookieSiteSession: { cookie: COOKIE_HEADER } } }, { fetchImpl: mockFetch });
  assert.equal(r.status, 'already');
  assert.equal(postCalled, false, '今日已签不应再发 POST loginBonus');
  assert.ok(DUMATE_DEFAULT_VERSION);
});

test('DuMate 签到：罐里缺 bce-user-info → heal 补齐并回写账号库（persistCookieJar）', async () => {
  const saved = [];
  const healRes = res(200, { code: 0, success: true, result: { token: 'gw-heal', expired_at: '2026-11-16T05:16:00Z' } });
  healRes.headers = { getSetCookie: () => ['bce-login-accountid=12345', 'bce-login-display-name=dumate-user', 'bce-device-token=dev-1'] };
  const mockFetch = async (url, init) => {
    if (url === DUMATE_TOKEN_URL) {
      assert.equal(init.method, 'GET');
      return healRes;
    }
    if (url === DUMATE_LOGIN_BONUS_URL) {
      // heal 后的罐必须带上 bce-user-info（csrftoken 源）才能过领取接口
      assert.ok(init.headers.Cookie.includes('bce-user-info=12345'), 'heal 后的罐缺 bce-user-info');
      assert.ok(init.headers.csrftoken, 'heal 后应有 csrftoken');
      return res(200, { code: 0, success: true, result: true });
    }
    throw new Error('unexpected url');
  };

  const account = { meta: { cookieSiteSession: { cookie: 'BDUSS=x; bce-sessionid=y' } } };
  const r = await checkinDumate(account, { fetchImpl: mockFetch, sleep: async () => {}, persistCookieJar: async (h) => saved.push(h) });
  assert.equal(r.status, 'checked-in');
  assert.equal(saved.length, 1, 'heal 出的完整罐应回写一次');
  assert.match(saved[0], /bce-user-info=12345/);

  // 无 persistCookieJar 钩子时不回写（对外接口不强加依赖）
  const saved2 = [];
  const f2 = mockFetch;
  const mockNoPersist = async (url, init) => {
    if (url === DUMATE_TOKEN_URL) return healRes;
    if (url === DUMATE_LOGIN_BONUS_URL) return res(200, { code: 0, success: true, result: true });
    throw new Error('unexpected url');
  };
  const r2 = await checkinDumate({ token: 'BDUSS=x; bce-sessionid=y' }, { fetchImpl: mockNoPersist, sleep: async () => {} });
  assert.equal(r2.status, 'checked-in');
});

test('DuMate 本机凭据：AES-256-GCM（iv||tag||ct）解密 + 个人版过滤 + 导入形状', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dumate-local-'));
  const key = crypto.randomBytes(32);
  const cookies = [
    { name: 'BDUSS', value: 'bduss-x', domain: '.baidu.com', expirationDate: Math.floor(Date.now() / 1000) + 86400 },
    { name: 'bce-user-info', value: '%222026-11-13T05%3A16%3A00Z%7Cuser-1234567%22', domain: '.bce.baidu.com' },
    { name: 'expired', value: 'old', domain: '.baidu.com', expirationDate: 1 },
  ];
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(JSON.stringify(cookies), 'utf8'), c.final()]);
  const enc = Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
  fs.writeFileSync(path.join(dir, '.cookie-key'), key);
  fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({
    cookies: enc,
    activeProviderType: 'bce',
    activeProfileId: 'p1',
    accountProfiles: [
      { profileId: 'p1', loginType: 'bce', bceUserId: 'uid-1', displayName: 'Techysy', encryptedCookies: enc },
      { profileId: 'p2', loginType: 'enterprise', bceUserId: 'ent-1', encryptedCookies: enc },
    ],
  }));
  process.env.DUMATE_DATA_DIR = dir;
  try {
    const dec = decryptDumateCookies(enc, key);
    assert.equal(dec.length, 3);
    const profiles = readDumateProfiles();
    assert.equal(profiles.length, 1, '企业版 profile 不导入');
    assert.equal(profiles[0].uid, 'uid-1');
    assert.equal(profiles[0].cookies.length, 2, '过期 cookie 被过滤');
    assert.ok(profiles[0].cookieHeader.includes('BDUSS=bduss-x'));
    const acc = await liveToAccount();
    assert.equal(acc.provider, 'dumate');
    assert.equal(acc.source, 'local-app');
    assert.equal(acc.uid, 'uid-1');
    assert.match(acc.name, /Techysy/);
    assert.ok(acc.token.includes('bce-user-info='));
  } finally {
    delete process.env.DUMATE_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DuMate 个人版身份 / 我的邀请码 / 兑换接口', async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    if (url === DUMATE_USER_INFO_URL) return res(200, { code: 0, success: true, result: { bceUserId: 'uid-1', displayName: 'Techysy' } });
    if (url === DUMATE_INVITE_GET_URL) return res(200, { code: 0, success: true, result: { invitationCode: 'ZW5ABSJ', type: 'NORMAL', activityId: 'invite_bonus' } });
    if (url === DUMATE_INVITE_REDEEM_URL) return res(200, { code: 0, success: true, message: '兑换成功', result: { granted: true } });
    throw new Error('unexpected url ' + url);
  };
  const id = await fetchDumateIdentity(COOKIE_HEADER, { fetchImpl: mockFetch });
  assert.equal(id.ok, true);
  assert.equal(id.uid, 'uid-1');
  assert.equal(id.displayName, 'Techysy');

  const my = await fetchDumateMyInviteCode(COOKIE_HEADER, { fetchImpl: mockFetch });
  assert.equal(my.ok, true);
  assert.equal(my.code, 'ZW5ABSJ');

  const r = await redeemDumateInviteCode(COOKIE_HEADER, 'ZW5ABSJ', { fetchImpl: mockFetch });
  assert.equal(r.ok, true);
  const redeemCall = calls.find((c) => c.url === DUMATE_INVITE_REDEEM_URL);
  assert.equal(redeemCall.method, 'POST');
  const body = JSON.parse(redeemCall.body);
  assert.equal(body.invitationCode, 'ZW5ABSJ');
  assert.equal(body.source, 'pc');
  assert.ok(body.timezone);
  assert.ok(redeemCall.headers.csrftoken);

  const empty = await redeemDumateInviteCode(COOKIE_HEADER, '  ', { fetchImpl: mockFetch });
  assert.equal(empty.ok, false);
});

test('DuMate 账号切换：加密往返 + 硬切换写 active 槽（杀客户端路径测试注入跳过）', async () => {
  // 加密往返：encrypt → decrypt 还原
  const cookies = [{ name: 'BDUSS', value: 'v1', domain: '.baidu.com' }, { name: 'bce-user-info', value: 'ui', domain: '.bce.baidu.com' }];
  const key = crypto.randomBytes(32);
  const enc = encryptDumateCookies(cookies, key);
  assert.deepEqual(decryptDumateCookies(enc, key), cookies);
  assert.equal(decryptDumateCookies(enc, crypto.randomBytes(32)), null, '错误密钥必须解不开');

  // 双 profile 凭据库：p1 active、p2 目标
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dumate-switch-'));
  const mkCookies = (v) => [
    { name: 'BDUSS', value: 'bduss-' + v, domain: '.baidu.com', expirationDate: Math.floor(Date.now() / 1000) + 86400 },
    { name: 'bce-user-info', value: 'ui-' + v, domain: '.bce.baidu.com' },
  ];
  const p2cookies = mkCookies('p2');
  const enc1 = encryptDumateCookies(mkCookies('p1'), key);
  const enc2 = encryptDumateCookies(p2cookies, key);
  fs.writeFileSync(path.join(dir, '.cookie-key'), key);
  fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({
    cookies: enc1,
    activeProviderType: 'bce',
    activeProfileId: 'p1',
    accountProfiles: [
      { profileId: 'p1', loginType: 'bce', bceUserId: 'uid-1', displayName: 'A', encryptedCookies: enc1 },
      { profileId: 'p2', loginType: 'bce', bceUserId: 'uid-2', displayName: 'B', encryptedCookies: enc2 },
    ],
  }));
  process.env.DUMATE_DATA_DIR = dir;
  try {
    // 目标账号：token = p2 的 Cookie 串（本机导入会带 meta.dumateProfileId）
    const p2Header = readDumateProfiles().find((p) => p.profileId === 'p2').cookieHeader;
    const target = { provider: 'dumate', token: p2Header, uid: 'uid-2', meta: { dumateProfileId: 'p2' } };

    const r = await hardSwitchDumate(target, { requireClient: false });
    assert.equal(r.switched, true);
    assert.equal(r.verified, true, '写入后复核 active 槽已指向 p2');

    const j = JSON.parse(fs.readFileSync(path.join(dir, 'auth.json'), 'utf8'));
    assert.equal(j.activeProfileId, 'p2');
    assert.equal(j.activeProviderType, 'bce');
    // 顶层 cookies 重加密为目标 profile 的 Cookie（客户端启动 setCookieProvider 直接消费）
    assert.deepEqual(decryptDumateCookies(j.cookies, key), p2cookies);

    // 切到当前账号 = 幂等
    const r2 = await hardSwitchDumate(target, { requireClient: false });
    assert.equal(r2.alreadyActive, true);

    // 不在客户端已登录列表的账号（QR/网页会话来的，无 profileId 也无 Cookie 交集）拒绝写入
    const stranger = { provider: 'dumate', token: 'BDUSS=stranger; bce-user-info=zzz', meta: {} };
    await assert.rejects(() => hardSwitchDumate(stranger, { requireClient: false }), /不是本机 DuMate 客户端已登录/);
  } finally {
    delete process.env.DUMATE_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DuMate 供应商登记与 10Router 映射一致性', () => {
  assert.ok(PROVIDERS.includes('dumate'));
  assert.equal(productOf('dumate'), 'dumate');
  assert.equal(TENROUTER_PROVIDER_MAP.dumate, 'dumate');

  // 浏览器登录线（网页会话）与本机导入线并存：站点配置用个人版登录入口
  const site = getSite('dumate');
  assert.ok(site);
  assert.equal(site.provider, 'dumate');
  assert.equal(site.verify, 'api');
  assert.ok(site.loginUrl.includes('from=oa_dumate'), '登录页必须是个人版入口（from=oa_dumate）');

  const impl = productImpl('dumate');
  assert.equal(typeof impl.checkin, 'function');
  assert.equal(typeof impl.quota, 'function');
  // 面板 CHECKIN_PRODUCTS 必须含 dumate，否则产品页不出「立即领取 / 领取全部」与今日已领徽章
  const panel = fs.readFileSync(new URL('../src/panel.html', import.meta.url), 'utf8');
  const m = panel.match(/const CHECKIN_PRODUCTS = new Set\(\[([^\]]*)\]\)/);
  assert.ok(m && /'dumate'/.test(m[1]), 'panel.html 的 CHECKIN_PRODUCTS 必须含 dumate');
});

test('DuMate 积分明细 quota_overview 真实解析', async () => {
  const mockFetch = async () => res(200, {
    code: 0,
    success: true,
    result: {
      isSubscribed: true,
      usedPoints: '0.00',
      totalPoints: '5500.00',
      subscription: [
        {
          packageId: 'sub-1',
          usedPoints: '0.00',
          totalPoints: '5000.00',
          pointsExpireDate: 1795182589,
          packageType: 'plan_experience',
          source: 'event_bonus',
          status: 'active',
        },
      ],
      incremental: [
        {
          packageId: 'inc-1',
          usedPoints: '0.00',
          totalPoints: '500.00',
          pointsExpireDate: 1797091199,
          packageType: 'grant_point',
          source: 'login_bonus',
          status: 'active',
        },
      ],
    },
  });

  const account = { token: COOKIE_HEADER };
  const q = await fetchDumateQuota(account, { fetchImpl: mockFetch });
  assert.equal(q.unit, '积分');
  assert.equal(q.total, 5500);
  assert.equal(q.used, 0);
  assert.equal(q.remaining, 5500);
  assert.equal(q.parts.length, 2);
  assert.equal(q.parts[0].name, '体验版订阅积分');
  assert.equal(q.parts[0].total, 5000);
  assert.equal(q.parts[1].name, '登录赠送积分');
  assert.equal(q.parts[1].total, 500);
  assert.ok(q.expiresAt);

  // 付费套餐徽章：plan_pro/plan_max/plan_team 出（取最高档），plan_experience 不出
  const withPro = async (subscription) => {
    const f2 = async () => res(200, { code: 0, success: true, result: { totalPoints: '10000.00', usedPoints: '0.00', subscription, incremental: [] } });
    return fetchDumateQuota({ token: COOKIE_HEADER }, { fetchImpl: f2 });
  };
  const pro = await withPro([
    { packageType: 'plan_experience', totalPoints: '5000', usedPoints: '0', status: 'active', expireDate: 1795182589 },
    { packageType: 'plan_pro', totalPoints: '5000', usedPoints: '0', status: 'active', expireDate: 1797860989 },
  ]);
  assert.equal(pro.plan, 'PRO');
  assert.ok(pro.planExpiresAt);
  const free = await withPro([
    { packageType: 'plan_experience', totalPoints: '5000', usedPoints: '0', status: 'active', expireDate: 1795182589 },
  ]);
  assert.equal(free.plan, null, '体验版不出付费徽章');
});
