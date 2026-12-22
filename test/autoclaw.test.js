/**
 * AutoClaw（智谱澳龙 / AutoGLM）产品线回归测试。
 *
 * 覆盖：协议纯函数（region 判别 / 签名头 / JWT 到期）、签到三态、refresh 的 400002 退路与
 * 双 host 判定、wallets 额度形状、本机凭据收割（临时目录 + 注入 codec，绝不碰真机数据）、
 * 以及「注册挂点全套」——历史上 dumate / croli 两次漏注册事故定的清单。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 数据目录隔离必须在**任何 store 模块被 import 之前**设好——store.js 的 dataDir() 是
// 惰性读环境变量的，但账号落库的用例会把记录写进 process.env.CREDITDADDY_HOME，
// 不隔离就会污染用户真实账号库（本仓库最贵的事故类型）。
process.env.CREDITDADDY_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'creditdaddy-ac-'));
// 本机 AutoClaw 数据目录也要挡：detect/收割用例绝不能读真机 %APPDATA%\autoclaw
process.env.AUTOCLAW_DATA_DIR = path.join(process.env.CREDITDADDY_HOME, 'no-autoclaw');

import {
  AUTOCLAW_DAILY_SIGNIN_TASK,
  AUTOCLAW_GLOBAL_HOST,
  AUTOCLAW_CN_HOST,
  AUTOCLAW_PATHS,
  autoclawPost,
  autoclawRegionOfToken,
  autoclawRegionFor,
  autoclawHostOrder,
  autoclawSourceId,
  autoclawSignHeaders,
  autoclawBizHeaders,
  autoclawTokenFields,
  autoclawExpiresAtMs,
  autoclawTokenUsable,
  autoclawDisplayName,
  maskAutoclawPhone,
  bareToken,
  jwtClaim,
  explainAutoclawCode,
  isAutoclawDeadLogin,
  refreshAutoclawCredentials,
  claimAutoclawDailySignin,
  fetchAutoclawCheckinCard,
  claimAutoclawCheckinCard,
  autoclawCardSignedInToday,
  autoclawCardReward,
  autoclawCheckinFailReason,
  fetchAutoclawWallets,
  fetchAutoclawTasks,
  fetchAutoclawSigninStatus,
  fetchAutoclawExpiringInstances,
  fetchAutoclawLedgers,
  bucketByExpiry,
  autoclawLedgerSignedInToday,
  normalizeAutoclawQuota,
  checkinAutoclaw,
  resolveAutoclawAuth,
  autoclawLocalBelongsTo,
  AUTOCLAW_INVITE_ACTIVITY,
  AUTOCLAW_INVITE_PAGE_URL,
  autoclawInviteActivityUrl,
  AUTOCLAW_CN_PHONE_RE,
  fetchAutoclawInviteStatus,
  fetchAutoclawInviteActivities,
  bindAutoclawInviteCode,
  normalizeAutoclawInvite,
  autoclawSecToIso,
  autoclawSmsCodeValue,
  cleanAutoclawCnPhone,
  sendAutoclawCnSmsCode,
  loginAutoclawCnBySms,
} from '../src/autoclawClient.js';
import {
  autoclawCdDeviceId,
  autoclawCdSmsDeviceId,
  accountDeviceId,
  sendAutoclawSms,
  loginAutoclawSms,
  isAutoclawCdOwned,
  _setMachineGuidForTests,
} from '../src/autoclawAuth.js';
import {
  detectAutoclaw,
  decryptAutoclawAuth,
  liveToAccount,
  currentAutoclawUid,
  autoclawDataDir,
  autoclawDataDirV2,
  authFile,
  AUTOCLAW_EXE,
  candidateClientPaths,
  autoclawRunningCached,
  _setDetectForTests,
  _setCodecForTests,
  _resetAutoclawLocalCache,
} from '../src/autoclawLocal.js';
import { PROVIDERS, PROVIDER_LABEL, productOf } from '../src/constants.js';
import { productImpl } from '../src/providers.js';
import { dayKey } from '../src/checkin.js';
import { _setSnapshotForTests, _resetProcForTests } from '../src/winProc.js';

// ── 测试工具 ──

/** 造一枚只含指定 claim 的假 JWT（不验签） */
const mkJwt = (claims) => {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${enc({ alg: 'none' })}.${enc(claims)}.sig`;
};

const CN_CLAIMS = { user_id: 935428, source_id: 'agentaccess_token', device_id: 'a'.repeat(64), exp: Math.floor(Date.now() / 1000) + 86400, iat: Math.floor(Date.now() / 1000) };
const INTL_CLAIMS = { user_id: 42, source_id: 'zai_oauth', device_id: 'b'.repeat(64), exp: Math.floor(Date.now() / 1000) + 86400, iat: Math.floor(Date.now() / 1000) };

const okRes = (body, status = 200) => ({
  status,
  ok: status >= 200 && status < 300,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

/** 按 URL + path 分发的 mock fetch，记录调用 */
function mockFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null, headers: init.headers || {} });
    for (const [match, handler] of routes) {
      if (String(url).includes(match)) {
        const r = typeof handler === 'function' ? handler({ url: String(url), init }) : handler;
        if (r) return r;
      }
    }
    return okRes({ code: 404, msg: 'no route' });
  };
  fn.calls = calls;
  return fn;
}

// ── 1. 协议纯函数 ──

test('AutoClaw region 判别：source_id 以 agent 开头 = 国内短信号', () => {
  assert.equal(autoclawRegionOfToken(mkJwt(CN_CLAIMS)), 'cn');
  assert.equal(autoclawRegionOfToken(mkJwt({ ...CN_CLAIMS, source_id: 'agentrefresh_token' })), 'cn');
  assert.equal(autoclawRegionOfToken(mkJwt(INTL_CLAIMS)), 'intl');
  assert.equal(autoclawRegionOfToken('not-a-jwt'), null);
  assert.equal(autoclawRegionOfToken(''), null);

  // provider 兜底：token 解不出时才看 provider id
  assert.equal(autoclawRegionFor('autoclaw-cn', {}), 'cn');
  assert.equal(autoclawRegionFor('autoclaw', {}), 'intl');
  // token claim 优先于 provider id（本机号误挂到国际线也能纠正）
  assert.equal(autoclawRegionFor('autoclaw', { accessToken: mkJwt(CN_CLAIMS) }), 'cn');

  // 请求体 source_id 必须跟随 region：发常量 'autoclaw' 会把 CN 号出签铸成 intl 家族，
  // 而 region 判定又按同一前缀认区域 → 打错域名 401（issue #78 根因，2026-12-07 实测）
  assert.equal(autoclawSourceId('cn'), 'agent');
  assert.equal(autoclawSourceId('intl'), 'autoclaw');
  assert.equal(autoclawSourceId(), 'autoclaw', '解不出 region 时按 intl 兜底，绝不猜成 agent');
  // 出签家族 → region 判定必须自洽：agent* = cn、autoclaw* = intl
  assert.equal(autoclawRegionOfToken(mkJwt({ ...CN_CLAIMS, source_id: 'agentaccess_token' })), 'cn');
  assert.equal(autoclawRegionOfToken(mkJwt({ ...CN_CLAIMS, source_id: 'autoclawaccess_token' })), 'intl');

  assert.deepEqual(autoclawHostOrder('cn'), [AUTOCLAW_CN_HOST, AUTOCLAW_GLOBAL_HOST]);
  assert.deepEqual(autoclawHostOrder('intl'), [AUTOCLAW_GLOBAL_HOST, AUTOCLAW_CN_HOST]);
});

test('AutoClaw 签名头 = md5(appId&ts&appKey)，且时间戳来自传入时刻', () => {
  const nowMs = 1_764_000_000_000;
  const h = autoclawSignHeaders(nowMs);
  const ts = String(Math.floor(nowMs / 1000));
  assert.equal(h['X-Auth-Appid'], '100003');
  assert.equal(h['X-Auth-TimeStamp'], ts);
  assert.equal(h['X-Auth-Sign'], crypto.createHash('md5').update(`100003&${ts}&38d2391985e2369a5fb8227d8e6cd5e5`).digest('hex'));
});

test('AutoClaw 账号面头：显式 UA + 双线各自的 X-Channel/X-Version', () => {
  const cn = autoclawBizHeaders('cn', 'tok');
  assert.equal(cn['User-Agent'], 'AutoClaw/2.6.0');
  assert.equal(cn['X-Channel'], 'official');
  assert.equal(cn.Authorization, 'Bearer tok');
  const intl = autoclawBizHeaders('intl');
  assert.equal(intl['User-Agent'], 'AutoClaw/1.18.1');
  assert.equal(intl['X-Channel'], 'AutoClaw4');
  assert.equal(intl.Authorization, undefined);
});

test('AutoClaw token 工具：去 Bearer / JWT 到期 / 提前量判可用', () => {
  assert.equal(bareToken('Bearer Bearer abc'), 'abc');
  const now = Date.now();
  const fresh = mkJwt({ exp: Math.floor(now / 1000) + 3600 });
  const stale = mkJwt({ exp: Math.floor(now / 1000) + 60 });   // 60s < 10min 提前量
  assert.equal(jwtClaim(fresh, 'exp') > 0, true);
  assert.equal(autoclawTokenUsable(fresh, now), true);
  assert.equal(autoclawTokenUsable(stale, now), false);
  assert.equal(autoclawTokenUsable('garbage', now), false);
  assert.equal(autoclawExpiresAtMs('garbage'), null);

  const f = autoclawTokenFields({ access_token: `Bearer ${fresh}`, refresh_token: 'rt', user_id: 7 });
  assert.equal(f.accessToken, fresh);
  assert.equal(f.userId, '7');
  assert.ok(Date.parse(f.expiresAt) > now);
});

test('AutoClaw 显示名与手机号脱敏：绝不原样外显', () => {
  assert.equal(maskAutoclawPhone('13112343656'), '131****3656');
  assert.equal(maskAutoclawPhone('131****3656'), '131****3656');   // 已是脱敏形态原样返回
  assert.equal(maskAutoclawPhone(''), null);
  assert.equal(autoclawDisplayName({ user_name: '用户3656' }), '用户3656');
  assert.equal(autoclawDisplayName({ user_phone: '13112343656' }), '131****3656');
  assert.equal(autoclawDisplayName(null, 'fallback'), 'fallback');
});

test('AutoClaw 业务码：解释 + 死链判定', () => {
  assert.equal(explainAutoclawCode(400000), '登录已失效，请重新登录');
  assert.equal(explainAutoclawCode(999999), null);
  // 400000 是 /refresh 对死链（HTTP 200）的回答
  assert.equal(isAutoclawDeadLogin({ code: 400000 }), true);
  assert.equal(isAutoclawDeadLogin({ status: 401 }), true);
  assert.equal(isAutoclawDeadLogin({ code: 400002 }), false);   // 签名校验失败 ≠ 死链
  assert.equal(isAutoclawDeadLogin({ message: 'invalid_grant' }), true);
});

// ── 2. 签到三态 ──

test('AutoClaw 签到：成功 / 已签 / 失败三态', async () => {
  const at = mkJwt(CN_CLAIMS);

  const claimedFetch = mockFetch([[AUTOCLAW_PATHS.taskComplete, () => okRes({
    code: 0, data: { success: true, reward_points: 200, continuous_days: 3 },
  })]]);
  const c = await claimAutoclawDailySignin(at, { region: 'cn', deviceId: 'd'.repeat(64), fetchImpl: claimedFetch });
  assert.equal(c.claimed, true);
  assert.equal(c.points, 200);
  assert.equal(c.streak, 3);
  // 请求体必带 task_id + source_id + device_id（缺 device_id → 400001）
  // ⚠ source_id 必须跟随 region：CN 号发 'autoclaw' 会把出签铸成 intl 家族（issue #78）
  const body = claimedFetch.calls[0].body;
  assert.equal(body.task_id, AUTOCLAW_DAILY_SIGNIN_TASK);
  assert.equal(body.task_id, 'daily_signin');
  assert.equal(body.source_id, 'agent');
  assert.equal(body.source_id, autoclawSourceId('cn'));
  assert.equal(body.device_id, 'd'.repeat(64));

  const alreadyFetch = mockFetch([[AUTOCLAW_PATHS.taskComplete, () => okRes({ code: 0, data: { already_completed: true } })]]);
  const a = await claimAutoclawDailySignin(at, { region: 'cn', deviceId: 'd', fetchImpl: alreadyFetch });
  assert.equal(a.claimed, false);
  assert.equal(a.already, true);

  const failFetch = mockFetch([[AUTOCLAW_PATHS.taskComplete, () => okRes({ code: 0, data: { success: false, message: '活动已结束' } })]]);
  const f = await claimAutoclawDailySignin(at, { region: 'cn', deviceId: 'd', fetchImpl: failFetch });
  assert.equal(f.claimed, false);
  assert.equal(f.already, false);
  assert.equal(f.message, '活动已结束');

  // 401 → 抛 auth 错误（供上层按「凭据失效」处理）
  const deadFetch = mockFetch([[AUTOCLAW_PATHS.taskComplete, () => okRes('', 401)]]);
  await assert.rejects(
    () => claimAutoclawDailySignin(at, { region: 'cn', deviceId: 'd', fetchImpl: deadFetch }),
    (e) => e.auth === true && e.signIn === 'expired',
  );
});

test('AutoClaw 签到：网络异常不抛，回 failed 让调度器下一轮重试', async () => {
  const boom = async () => { throw new Error('ECONNRESET'); };
  const r = await claimAutoclawDailySignin(mkJwt(CN_CLAIMS), { region: 'cn', deviceId: 'd', fetchImpl: boom });
  assert.equal(r.claimed, false);
  assert.match(r.message, /ECONNRESET/);
});

// ── 3. 刷新：400002 退路 + 双 host 判定 ──

test('AutoClaw 刷新：第一跳 400002 时退到 agent-refresh', async () => {
  const newAt = mkJwt({ ...CN_CLAIMS, iat: Math.floor(Date.now() / 1000) });
  // refresh(/userapi/v1/refresh) 与 refreshAlt(/userapi/v1/agent-refresh) 不是子串关系，
  // 路由按共同前缀命中、handler 内用精确尾判区分两跳
  const f = mockFetch([['/userapi/v1/', ({ url }) => (url.endsWith(AUTOCLAW_PATHS.refreshAlt)
    ? okRes({ code: 0, data: { access_token: newAt, refresh_token: mkJwt({ ...CN_CLAIMS, source_id: 'agentrefresh_token' }) } })
    : okRes({ code: 400002, msg: '签名校验未通过' }))]]);
  const r = await refreshAutoclawCredentials(mkJwt({ ...CN_CLAIMS, source_id: 'agentrefresh_token' }), {
    deviceId: 'd'.repeat(64), fetchImpl: f,
  });
  assert.equal(r.accessToken, newAt);
  assert.ok(r.refreshToken);
  const paths = f.calls.map((c) => new URL(c.url).pathname);
  assert.deepEqual(paths, [AUTOCLAW_PATHS.refresh, AUTOCLAW_PATHS.refreshAlt]);
  // 都打在自家域上（CN token → CN host 优先）
  assert.ok(f.calls.every((c) => c.url.startsWith(AUTOCLAW_CN_HOST)));
  // ⚠ 请求体 source_id 必须跟随 token 家族：CN 号发 'autoclaw' 会被上游铸成 intl 家族，
  //   新 access 判到国际域 → 打错域名 401（issue #78）。两跳都钉。
  assert.ok(f.calls.every((c) => c.body.source_id === 'agent'), 'CN 刷新必须发 source_id=agent');
  assert.ok(f.calls.every((c) => c.body.device_id === 'd'.repeat(64)));
});

test('AutoClaw 刷新：intl 号发 autoclaw，绝不跟着变成 agent', async () => {
  const f = mockFetch([[AUTOCLAW_GLOBAL_HOST, () => okRes({ code: 0, data: {
    access_token: mkJwt(INTL_CLAIMS), refresh_token: mkJwt({ ...INTL_CLAIMS, source_id: 'zai_refresh' }),
  } })]]);
  const r = await refreshAutoclawCredentials(mkJwt({ ...INTL_CLAIMS, source_id: 'zai_refresh' }), {
    deviceId: 'b'.repeat(64), fetchImpl: f,
  });
  assert.ok(r && r.accessToken, 'intl 号刷新应成功');
  assert.equal(f.calls[0].body.source_id, 'autoclaw', 'intl 号维持原常量');
  assert.equal(f.calls[0].body.refresh_token, mkJwt({ ...INTL_CLAIMS, source_id: 'zai_refresh' }));
});

test('AutoClaw 刷新：400002 之外不试第二跳；自家域全败后再换对侧域', async () => {
  const f = mockFetch([
    // 自家域（CN）两跳都回 400001（参数缺失，不是 400002）→ 第一跳失败就该结束本域
    [AUTOCLAW_CN_HOST, () => okRes({ code: 400001, msg: '参数缺失' })],
    [AUTOCLAW_GLOBAL_HOST, () => okRes({ code: 0, data: { access_token: mkJwt(INTL_CLAIMS), refresh_token: 'rt2' } })],
  ]);
  const r = await refreshAutoclawCredentials(mkJwt({ ...CN_CLAIMS, source_id: 'agentrefresh_token' }), { deviceId: 'd', fetchImpl: f });
  assert.ok(r && r.accessToken, 'CN 域被拒后应落到国际域并成功');
  const hosts = f.calls.map((c) => new URL(c.url).origin);
  // CN token 先打 CN 域（只一跳），再打国际域
  assert.deepEqual(hosts, [AUTOCLAW_CN_HOST, AUTOCLAW_GLOBAL_HOST]);
  assert.equal(f.calls[0].url, `${AUTOCLAW_CN_HOST}${AUTOCLAW_PATHS.refresh}`, '非 400002 不该退到 agent-refresh');
});

test('AutoClaw 刷新：所有 host 都判死才返回 invalid_grant', async () => {
  const dead = mockFetch([[AUTOCLAW_CN_HOST, () => okRes({ code: 400000, msg: '用户未登录' })],
    [AUTOCLAW_GLOBAL_HOST, () => okRes({ code: 400000, msg: '用户未登录' })]]);
  const r = await refreshAutoclawCredentials(mkJwt({ ...CN_CLAIMS, source_id: 'agentrefresh_token' }), { deviceId: 'd', fetchImpl: dead });
  assert.deepEqual(r, { error: 'invalid_grant' });

  // 一侧瞬时失败（非死链）→ 不判死，返回 null 让上层下一轮重试
  const flaky = mockFetch([
    [AUTOCLAW_CN_HOST, () => okRes('', 500)],
    [AUTOCLAW_GLOBAL_HOST, () => okRes({ code: 400000 })],
  ]);
  const r2 = await refreshAutoclawCredentials(mkJwt({ ...CN_CLAIMS, source_id: 'agentrefresh_token' }), { deviceId: 'd', fetchImpl: flaky });
  assert.equal(r2, null);
});

test('AutoClaw 刷新：没有 device_id 时不打网络，直接判死', async () => {
  const f = mockFetch([]);
  // rt 里没有 device_id claim，调用方也不传 → 打不进账号面
  const r = await refreshAutoclawCredentials(mkJwt({ user_id: 1, source_id: 'agentrefresh_token' }), { fetchImpl: f });
  assert.deepEqual(r, { error: 'invalid_grant' });
  assert.equal(f.calls.length, 0);
});

// ── 4. 额度：wallets 形状 + task list ──

const WALLETS = {
  code: 0,
  data: {
    total_balance: 20150,
    wallets: [
      { public_wallet_type: 'reward', balance: 20000 },
      { public_wallet_type: 'daily', balance: 150 },
      { public_wallet_type: 'fuel_pack', balance: 0 },   // 零余额不列
      { public_wallet_type: 'other', balance: 12 },      // 已知类型走标签表「其他积分」
      { public_wallet_type: 'promotion', display_name: '活动积分', balance: 5 },   // 未知类型回落 display_name
    ],
  },
};

test('AutoClaw 账号面：本域回 410000「用户未登录」时自动换到 zhipuai.cn 域', async () => {
  // 2026-12-18 实锤：OAuth 家族 token（source_id=autoclaw*）在 autoglm.ai 被判
  // code 410000，但同一枚 token 在 zhipuai.cn 正常读到余额。CD 旧口径只打一个域，
  // 把国内加速域签发的号全判死（截图里的「积分读取失败：用户未登录」）。
  const at = mkJwt(INTL_CLAIMS);
  const f = mockFetch([
    [AUTOCLAW_GLOBAL_HOST + AUTOCLAW_PATHS.wallets, () => okRes({ code: 410000, msg: '用户未登录，请重新登录' })],
    [AUTOCLAW_CN_HOST + AUTOCLAW_PATHS.wallets, () => okRes(WALLETS)],
  ]);
  const wallets = await fetchAutoclawWallets(at, { region: 'intl', fetchImpl: f });
  assert.equal(wallets.total_balance, WALLETS.data.total_balance);
  const hosts = f.calls.map((c) => new URL(c.url).origin);
  assert.deepEqual(hosts, [AUTOCLAW_GLOBAL_HOST, AUTOCLAW_CN_HOST], '先本域，判死后才换域');
});

test('AutoClaw 账号面：非「域不认 token」的业务码不换域（避免吞真错误）', async () => {
  const at = mkJwt(CN_CLAIMS);
  const f = mockFetch([
    [AUTOCLAW_CN_HOST + AUTOCLAW_PATHS.wallets, () => okRes({ code: 500000, msg: '资产服务异常' })],
  ]);
  await assert.rejects(
    () => fetchAutoclawWallets(at, { region: 'cn', fetchImpl: f }),
    (e) => /资产服务异常/.test(e.message),
  );
  assert.equal(f.calls.length, 1, '500000 是真实业务错误，不该继续换域白打');
});

test('AutoClaw 额度：钱包总额作主行，非零分类作明细', async () => {
  const at = mkJwt(CN_CLAIMS);
  const f = mockFetch([
    [AUTOCLAW_PATHS.wallets, () => okRes(WALLETS)],
    [AUTOCLAW_PATHS.taskList, () => okRes({ data: [{ task_id: 'daily_signin', status: 'completed', reward_points: 200 }] })],
  ]);
  const wallets = await fetchAutoclawWallets(at, { region: 'cn', fetchImpl: f });
  const tasks = await fetchAutoclawTasks(at, { region: 'cn', fetchImpl: f });
  assert.equal(tasks.length, 1);
  const signin = await fetchAutoclawSigninStatus(at, { region: 'cn', fetchImpl: f });
  assert.equal(signin.done, true);

  const q = normalizeAutoclawQuota(wallets, signin);
  assert.equal(q.unit, '积分');
  assert.equal(q.total, 20150);
  assert.equal(q.remaining, 20150);
  assert.equal(q.used, 0);          // 纯积分账面：上游不提供已用口径
  assert.equal(q.empty, false);
  const names = q.parts.map((p) => p.name);
  assert.ok(names.includes('奖励积分'));
  assert.ok(names.includes('每日积分'));
  assert.ok(names.includes('活动积分'), '未知类型的 display_name 兜底生效');
  assert.ok(!names.includes('加油包积分'), '零余额钱包不列');
  assert.ok(names.includes('每日签到'));
});

// ── 3b. 逐包到期桶（2026-11-29 事故：9,396 当晚 23:59:59 归零而卡面全绿） ──

/** 真机实测形状（2026-11-29 CN 线）：每周限时激励 / 每日签到 / 新用户 7 天发放各一条实例 */
const EXPIRING_TODAY = Math.floor(Date.now() / 1000) + 3600;                       // 1 小时后（今天内）
const EXPIRING_WEEK = Math.floor(Date.now() / 1000) + 5 * 86400;                   // 5 天后
const EXPIRING_PAST = Math.floor(Date.now() / 1000) - 26 * 3600;                   // 26 小时前（昨天日界，已过期）

test('AutoClaw 到期桶：台账读不到 / 无实例时回落分类钱包行（旧形状）', () => {
  const q1 = normalizeAutoclawQuota(WALLETS.data, null, null, false);
  assert.ok(q1.parts.some((p) => p.name === '奖励积分'));
  const q2 = normalizeAutoclawQuota(WALLETS.data, null, { instances: [] }, false);
  assert.ok(q2.parts.some((p) => p.name === '奖励积分'));
});


test('AutoClaw 逐包到期端点：路径常量与真机实测一致（2026-11-29 实锤）', () => {
  assert.equal(AUTOCLAW_PATHS.pointsExpiringInstances, '/agent-assetmgr/api/v1/points/expiring-instances?biz_app_id=autoclaw');
  assert.equal(AUTOCLAW_PATHS.ledgers, '/agent-assetmgr/api/v1/ledgers_std');
});

test('AutoClaw 逐包到期拉取：window/page_size 参数就位 + page_token 翻页收敛', async () => {
  const at = mkJwt(CN_CLAIMS);
  let page = 0;
  const f = mockFetch([
    ['expiring-instances', ({ url }) => {
      page += 1;
      if (page === 1) {
        assert.ok(url.includes('window_seconds=') && url.includes('page_size='), 'window / page_size 必带');
        return okRes({ code: 0, data: { instances: [{ balance: 1, expires_at: EXPIRING_WEEK, status: 'active' }], next_page_token: 'tok1' } });
      }
      assert.ok(url.includes('page_token=tok1'), '第二跳带 page_token');
      return okRes({ code: 0, data: { instances: [{ balance: 2, expires_at: EXPIRING_WEEK, status: 'active' }], next_page_token: '' } });
    }],
  ]);
  const d = await fetchAutoclawExpiringInstances(at, { region: 'cn', fetchImpl: f });
  assert.equal(d.instances.length, 2, '两页实例收敛进一个数组');
});


test('AutoClaw 额度：task-list 裸 { data: [...] } 无 code 也算成功', async () => {
  const at = mkJwt(CN_CLAIMS);
  const f = mockFetch([[AUTOCLAW_PATHS.taskList, () => okRes({ data: [] })]]);
  const tasks = await fetchAutoclawTasks(at, { region: 'cn', fetchImpl: f });
  assert.deepEqual(tasks, []);
});

test('AutoClaw 额度：读不到要抛错，绝不报 0', async () => {
  const at = mkJwt(CN_CLAIMS);
  const f = mockFetch([[AUTOCLAW_PATHS.wallets, () => okRes({ code: 500000, msg: '资产服务异常' })]]);
  await assert.rejects(() => fetchAutoclawWallets(at, { region: 'cn', fetchImpl: f }), /资产服务异常/);

  // 401 = 登录失效，带 auth 标记给上层
  const dead = mockFetch([[AUTOCLAW_PATHS.wallets, () => okRes('', 401)]]);
  await assert.rejects(() => fetchAutoclawWallets(at, { region: 'cn', fetchImpl: dead }), (e) => e.signIn === 'expired' && e.auth === true);
});

// ── 4b. 逐实例到期：官方页逐笔到期语义（2026-11-29「今晚死 1 万不可见」事故） ──

// 形状照 2026-11-29 CN 域实测：epoch 秒 expires_at、同日多实例、next_page_token。
// ⚠ 时刻按官方形状造（北京时间 23:59:59+08:00，锚当天/后 5 天的北京日界相对生成）——
//   钉死 2026-11-29 的桶第二天就成「已过期」被剔除；now+3600 在北京凌晨跑会落到 UTC
//   前一日、被 23:59:59+08:00 判据误剔（bucketByExpiry 按官方形状设计，别拿任意时刻喂它）
const cnEndOfDaySec = (offsetDays = 0) => {
  const day = new Date(Date.now() + 8 * 3600e3 + offsetDays * 86400e3).toISOString().slice(0, 10);
  return Math.floor(Date.parse(`${day}T23:59:59+08:00`) / 1000);
};
const EXP_TODAY_SEC = cnEndOfDaySec(0);
const EXP_FUTURE_SEC = cnEndOfDaySec(5);   // 同日三笔各差几十秒，测「桶时刻取最早一笔」
const EXP_INSTANCES = {
  code: 0,
  data: {
    server_time: Math.floor(Date.now() / 1000),
    summary: { expiring_points: 19896, instance_count: 4, nearest_expires_at: EXP_TODAY_SEC },
    instances: [
      { wallet_id: 'wlt_a', wallet_scope: 'campaign', balance: 9396, expires_at: EXP_TODAY_SEC, status: 'active' },
      { wallet_id: 'wlt_b', wallet_scope: 'campaign', balance: 10000, expires_at: EXP_FUTURE_SEC - 300, status: 'active' },
      { wallet_id: 'wlt_c', wallet_scope: 'campaign', balance: 300, expires_at: EXP_FUTURE_SEC - 200, status: 'active' },
      { wallet_id: 'wlt_d', wallet_scope: 'annual', balance: 200, expires_at: EXP_FUTURE_SEC - 100, status: 'active' },
    ],
  },
};
const dayOfSec = (s) => new Date(s * 1000).toISOString().slice(0, 10);

test('AutoClaw 到期桶：同日并格、过期剔除、按日升序', () => {
  const rows = bucketByExpiry(EXP_INSTANCES.data.instances);
  assert.deepEqual(rows.map((r) => r.day), [dayOfSec(EXP_TODAY_SEC), dayOfSec(EXP_FUTURE_SEC - 300)]);
  assert.equal(rows[0].balance, 9396);
  assert.equal(rows[1].balance, 10500);
  assert.equal(rows[1].packs, 3);
  assert.equal(rows[1].expireAt, new Date((EXP_FUTURE_SEC - 300) * 1000).toISOString(), '桶时刻取当日最早一笔');
});

test('AutoClaw 到期桶：窗口外的钱补「远期积分」残差行，明细恒等于大数', () => {
  const q = normalizeAutoclawQuota(WALLETS.data, null, EXP_INSTANCES.data);
  // 分类行被桶替代（同一笔钱只切一次）
  const names = q.parts.map((p) => p.name);
  assert.ok(!names.includes('奖励积分'), '桶在场时分类行退场');
  // 桶和 19896 < 大数 20150 → 254 走无到期残差行
  const residual = q.parts.find((p) => p.name === '远期积分');
  assert.ok(residual, '窗口外的钱要有残差行');
  assert.equal(residual.remaining, 20150 - 19896);
  // 最早到期行带真实 ISO（面板 soonest 倒计时/分段条的数据源）
  const soon = q.parts.filter((p) => p.expiresAt).sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))[0];
  assert.equal(new Date(soon.expiresAt).getTime(), EXP_TODAY_SEC * 1000);
});

test('AutoClaw 到期桶：桶和覆盖大数时不出残差行', () => {
  const w = { ...WALLETS.data, total_balance: 19896 };
  const q = normalizeAutoclawQuota(w, null, EXP_INSTANCES.data);
  assert.ok(!q.parts.some((p) => p.name === '远期积分'));
});

test('AutoClaw 到期桶：读不到回落分类行（旧形态兜底）', () => {
  const q = normalizeAutoclawQuota(WALLETS.data, null, null);
  const names = q.parts.map((p) => p.name);
  assert.ok(names.includes('奖励积分') && names.includes('其他积分'), '分类行兜底在场');
  assert.ok(!names.some((n) => n === '到期积分'), '无桶数据不出桶行');
});

test('AutoClaw 到期桶：instances 端点失败不拖垮额度卡', async () => {
  const at = mkJwt(CN_CLAIMS);
  const f = mockFetch([
    [AUTOCLAW_PATHS.wallets, () => okRes(WALLETS)],
    [AUTOCLAW_PATHS.pointsExpiringInstances, () => okRes({ code: 500000, msg: '资产服务异常' })],
    [AUTOCLAW_PATHS.taskList, () => okRes({ data: [] })],
  ]);
  const q = await (async () => {
    const w = await fetchAutoclawWallets(at, { region: 'cn', fetchImpl: f });
    let expiring = null;
    try { expiring = await fetchAutoclawExpiringInstances(at, { region: 'cn', fetchImpl: f }); } catch { /* optional */ }
    return normalizeAutoclawQuota(w, null, expiring);
  })();
  assert.equal(q.total, 20150);
  assert.ok(q.parts.some((p) => p.name === '奖励积分'), '降级回分类行');
});

test('AutoClaw 台账路径用 ? 起 query，不是 &（反解错误会让签到兜底永远 404）', async () => {
  // 2026-12-18 实锤：ledgers_std 路径本身无 query，`&asset_type=...` 被上游当路径一部分
  // 直接 404，台账兜底从来没生效过；改成 `?asset_type=...` 才读到当天签到入账。
  const at = mkJwt(CN_CLAIMS);
  const f = mockFetch([['/agent-assetmgr/api/v1/ledgers_std?asset_type=point', () => okRes({ code: 0, data: { entries: [
    { mutation_type: 'credit', amount: 300, description: '每日签到奖励', occurred_at: `${new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)}T01:00:00+08:00` },
  ] } })]]);
  const ledgers = await fetchAutoclawLedgers(at, { region: 'cn', fetchImpl: f });
  assert.equal(ledgers.entries.length, 1);
  assert.ok(f.calls[0].url.includes('/ledgers_std?asset_type=point'), 'query 必须走 ?');
  assert.ok(!f.calls[0].url.includes('ledgers_std&'), '不能是 & 直接拼在路径后');
});

test('AutoClaw 签到状态：task 行滞后时以台账当日 credit 行兜底翻正', async () => {
  const at = mkJwt(CN_CLAIMS);
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const f = mockFetch([
    [AUTOCLAW_PATHS.taskList, () => okRes({ data: [{ task_id: 'daily_signin', status: 'incomplete', reward_points: 200 }] })],
    [AUTOCLAW_PATHS.ledgers, () => okRes({ code: 0, data: { entries: [
      { mutation_type: 'debit', amount: -10, description: 'AutoClaw Auto模型消耗积分', metadata: { reason: 'model_usage' }, occurred_at: `${today}T02:43:06+08:00` },
      { mutation_type: 'credit', amount: 300, description: '每日签到奖励', occurred_at: `${today}T01:06:03+08:00` },
      { mutation_type: 'credit', amount: 200, description: '每日签到', occurred_at: `${today}T01:07:09+08:00` },
    ] } })],
  ]);
  const s = await fetchAutoclawSigninStatus(at, { region: 'cn', fetchImpl: f });
  assert.equal(s.done, true, '台账当日「每日签到」credit 行证明当天已闭环');
});

test('AutoClaw 签到状态：连签加成行也算签到；昨日台账不翻今日', async () => {
  // 2026-12-18 实测：当天只有「每日签到奖励 +300」一笔（上游改了入账形状），
  // 只认精确「每日签到」会把已签到成功的号判成未签 → 两种描述都算今天已签
  assert.equal(autoclawLedgerSignedInToday([
    { mutation_type: 'credit', amount: 300, description: '每日签到奖励', occurred_at: '2026-11-29T01:06:03+08:00' },
  ], new Date('2026-11-29T10:00:00+08:00').getTime()), true);
  // 「每日签到」在昨日 → 不算今日
  assert.equal(autoclawLedgerSignedInToday([
    { mutation_type: 'credit', amount: 200, description: '每日签到', occurred_at: '2026-11-28T01:06:03+08:00' },
  ], new Date('2026-11-29T10:00:00+08:00').getTime()), false);
  // 无台账数据 → 维持 false（台账只见历史，无行≠未签）
  assert.equal(autoclawLedgerSignedInToday([], new Date('2026-11-29T10:00:00+08:00').getTime()), false);
});

// ── 5. 本机收割（临时目录 + 注入 codec，隔离真机） ──

/** 用真 AES-GCM 造一份 v10 密文，验真解密路径（不依赖 DPAPI） */
function makeTempAutoclawDir({ accessToken, refreshToken, deviceId = 'f'.repeat(64), userInfo }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoclaw-local-'));
  const key = crypto.randomBytes(32);
  const enc = (text) => {
    const nonce = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key, nonce);
    const ct = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    return 'enc:' + Buffer.concat([Buffer.from('v10'), nonce, ct, c.getAuthTag()]).toString('base64');
  };
  fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({
    deviceId,
    updatedAt: Date.now(),
    token: enc(accessToken),
    refreshToken: enc(refreshToken),
    userInfo,
  }), 'utf8');
  const codec = {
    decrypt: (data) => {
      assert.equal(data.subarray(0, 3).toString(), 'v10');
      const d = crypto.createDecipheriv('aes-256-gcm', key, data.subarray(3, 15));
      d.setAuthTag(data.subarray(data.length - 16));
      return Buffer.concat([d.update(data.subarray(15, data.length - 16)), d.final()]).toString('utf8');
    },
    encrypt: () => { throw new Error('收割只读，不应调用 encrypt'); },
  };
  return { dir, codec };
}

const withTempAutoclaw = async (opts, fn) => {
  const { dir, codec } = makeTempAutoclawDir(opts);
  const prev = process.env.AUTOCLAW_DATA_DIR;
  process.env.AUTOCLAW_DATA_DIR = dir;
  _resetAutoclawLocalCache();
  _setCodecForTests(codec);
  try { return await fn(dir); } finally {
    _setCodecForTests(null);
    _setDetectForTests(null);
    _resetAutoclawLocalCache();
    if (prev === undefined) delete process.env.AUTOCLAW_DATA_DIR; else process.env.AUTOCLAW_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

const USER_INFO = {
  user_id: 'de9420098da0caf886d022670e32c2e4',
  user_name: '用户3656',
  user_phone: '131****3656',
  id: 935428,
  account_type: 'personal',
  product: 'autoclaw',
  is_guest: false,
};

test('AutoClaw 本机收割：解出 JWT 并按 source_id 归到国内线', async () => {
  await withTempAutoclaw({
    accessToken: mkJwt(CN_CLAIMS),
    refreshToken: mkJwt({ ...CN_CLAIMS, source_id: 'agentrefresh_token' }),
    userInfo: USER_INFO,
  }, async () => {
    const cred = await decryptAutoclawAuth();
    assert.equal(cred.accessToken, mkJwt(CN_CLAIMS));
    assert.equal(cred.deviceId, 'f'.repeat(64));

    const acc = await liveToAccount();
    assert.equal(acc.provider, 'autoclaw-cn', 'source_id=agent* 必须归国内线');
    assert.equal(acc.uid, '935428');
    assert.equal(acc.name, '用户3656');
    assert.equal(acc.source, 'local-app');
    assert.equal(acc.meta.autoclawRegion, 'cn');
    assert.equal(acc.meta.phone, '131****3656', '手机号按掩码口径走');
    assert.equal(acc.meta.autoclawDeviceId, 'f'.repeat(64));
    assert.ok(acc.refreshToken);
    assert.ok(Date.parse(acc.expiresAt) > Date.now());
  });
});

test('AutoClaw 本机收割：国际号归到国际线', async () => {
  await withTempAutoclaw({
    accessToken: mkJwt(INTL_CLAIMS),
    refreshToken: mkJwt({ ...INTL_CLAIMS, source_id: 'zai_refresh' }),
    userInfo: { ...USER_INFO, id: 42, user_name: 'IntlUser', user_phone: '' },
  }, async () => {
    const acc = await liveToAccount();
    assert.equal(acc.provider, 'autoclaw');
    assert.equal(acc.meta.autoclawRegion, 'intl');
    assert.equal(acc.name, 'IntlUser');
  });
});

test('AutoClaw 本机探测：未登录/解密失败一律回落「无凭据」，不抛', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoclaw-empty-'));
  const prev = process.env.AUTOCLAW_DATA_DIR;
  process.env.AUTOCLAW_DATA_DIR = dir;
  _resetAutoclawLocalCache();
  try {
    assert.equal(await liveToAccount(), null);
    const det = detectAutoclaw();
    assert.equal(det.exists, false);
    assert.equal(det.signedIn, false);
    assert.equal(currentAutoclawUid(), null);
    assert.equal(autoclawDataDir(), dir);
    assert.equal(authFile(), path.join(dir, 'auth.json'));
    // 2.x 目录覆盖语义（1.8.5-test.2 首轮 npm test 实锤的隔离洞）：只设 AUTOCLAW_DATA_DIR
    // 即视为「显式指定数据目录」，绝不能再兜底到真实 %APPDATA%\AutoClaw-official——
    // 否则这条用例会用 DPAPI 解出**本机真实账号**并打进断言输出
    assert.equal(autoclawDataDirV2(), null, 'AUTOCLAW_DATA_DIR 存在时不得回落真实 v2 目录');
    assert.equal(currentAutoclawUid(), null, '空目录覆盖下不得读到本机真实账号 uid');
  } finally {
    _resetAutoclawLocalCache();
    if (prev === undefined) delete process.env.AUTOCLAW_DATA_DIR; else process.env.AUTOCLAW_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AutoClaw 2.x 本机凭据：按 active account 解密 credentials.enc 并规范化导入（只读）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoclaw-v2-'));
  const prevDir = process.env.AUTOCLAW_V2_DATA_DIR;
  const prevLegacy = process.env.AUTOCLAW_DATA_DIR;
  const prevCodec = process.platform;
  const key = 'b'.repeat(64);
  const accountDir = path.join(dir, 'accounts', key);
  fs.mkdirSync(path.join(dir, 'device'), { recursive: true });
  fs.mkdirSync(accountDir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'device', 'active-product-account.json'), JSON.stringify({ accountKey: key }));
  fs.writeFileSync(path.join(dir, 'device', 'device-id.json'), JSON.stringify({ deviceId: 'f'.repeat(64) }));
  fs.writeFileSync(path.join(accountDir, 'account-profile.json'), JSON.stringify({ product: 'autoclaw', profile: { numericUserId: 935428, accountId: 'u935428', displayName: '用户3656', phone: '131****3656', accountType: 'personal', updatedAt: 1795762881 } }));
  process.env.AUTOCLAW_V2_DATA_DIR = dir;
  process.env.AUTOCLAW_DATA_DIR = path.join(dir, 'legacy-nope');
  try {
    const bytes = Buffer.from(JSON.stringify({ accessToken: mkJwt(CN_CLAIMS), refreshToken: mkJwt({ ...CN_CLAIMS, source_id: 'agentrefresh_token' }) }));
    fs.writeFileSync(path.join(accountDir, 'account-credentials.enc'), bytes);
    _setCodecForTests({ decrypt: (data) => data });
    _resetAutoclawLocalCache();
    assert.equal(currentAutoclawUid(), '935428');
    const account = await liveToAccount();
    assert.equal(account.provider, 'autoclaw-cn');
    assert.equal(account.uid, '935428');
    assert.equal(account.name, '用户3656');
    assert.equal(account.meta.autoclawDeviceId, 'f'.repeat(64));
    assert.equal(fs.readFileSync(path.join(accountDir, 'account-credentials.enc')).equals(bytes), true, '不得写回客户端凭据');
  } finally {
    _setCodecForTests(null);
    _resetAutoclawLocalCache();
    if (prevDir === undefined) delete process.env.AUTOCLAW_V2_DATA_DIR; else process.env.AUTOCLAW_V2_DATA_DIR = prevDir;
    if (prevLegacy === undefined) delete process.env.AUTOCLAW_DATA_DIR; else process.env.AUTOCLAW_DATA_DIR = prevLegacy;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AutoClaw 检测注入钩子：注入后不再读真机目录（qwenwork 事故同款护栏）', () => {
  const sentinel = { provider: 'autoclaw', exists: false, signedIn: false, injected: true };
  _setDetectForTests(() => sentinel);
  try {
    assert.equal(detectAutoclaw().injected, true);
  } finally { _setDetectForTests(null); }
});

// ── 6. 凭据编排：本机优先，CD 只兜底 ──

test('resolveAutoclawAuth：账号库 access 有效时直接用，不读本机不刷新', async () => {
  const at = mkJwt(CN_CLAIMS);
  await withTempAutoclaw({ accessToken: at, refreshToken: mkJwt({ ...CN_CLAIMS, source_id: 'agentrefresh_token' }), userInfo: USER_INFO }, async () => {
    const f = mockFetch([]);
    const r = await resolveAutoclawAuth({ provider: 'autoclaw-cn', token: at, refreshToken: null }, { fetchImpl: f });
    assert.equal(r.from, 'account');
    assert.equal(f.calls.length, 0, '有效期内不该打任何网络');
  });
});

test('resolveAutoclawAuth：账号库过期时对齐本机最新登录（零副作用，不烧 rt）', async () => {
  const freshLocal = mkJwt({ ...CN_CLAIMS, exp: Math.floor(Date.now() / 1000) + 86400 });
  const staleAcct = mkJwt({ ...CN_CLAIMS, exp: Math.floor(Date.now() / 1000) + 60 });   // 已进提前量窗口
  await withTempAutoclaw({ accessToken: freshLocal, refreshToken: mkJwt({ ...CN_CLAIMS, source_id: 'agentrefresh_token' }), userInfo: USER_INFO }, async () => {
    const f = mockFetch([]);
    const saved = [];
    // 真实形态：本机导入的账号一定带 uid 与 meta.autoclawDeviceId（归属校验靠它们）
    const r = await resolveAutoclawAuth(
      {
        provider: 'autoclaw-cn', token: staleAcct, refreshToken: mkJwt({ ...CN_CLAIMS, source_id: 'agentrefresh_token' }),
        uid: '935428', meta: { autoclawDeviceId: 'f'.repeat(64) },
      },
      { fetchImpl: f, onRefresh: async (c) => saved.push(c) },
    );
    assert.equal(r.from, 'local');
    assert.equal(r.accessToken, freshLocal);
    assert.equal(f.calls.length, 0, '对齐本机不消耗 refresh token');
    assert.equal(saved.length, 1, '要把客户端这一对回写账号库，否则下次只能拿死链去刷');
    assert.equal(saved[0].token, freshLocal);
  });
});

test('resolveAutoclawAuth：客户端换登了别的号时绝不串凭据', async () => {
  // 本机文件里是「另一个号」（deviceId / uid 都不同），账号行是原号
  const otherAt = mkJwt({ ...CN_CLAIMS, user_id: 111111 });
  const otherRt = mkJwt({ ...CN_CLAIMS, source_id: 'agentrefresh_token', user_id: 111111 });
  await withTempAutoclaw({ accessToken: otherAt, refreshToken: otherRt, deviceId: '9'.repeat(64), userInfo: { ...USER_INFO, id: 111111 } }, async () => {
    const myStale = mkJwt({ ...CN_CLAIMS, exp: Math.floor(Date.now() / 1000) + 60 });
    const myRt = mkJwt({ ...CN_CLAIMS, source_id: 'agentrefresh_token' });
    const refreshed = mkJwt({ ...CN_CLAIMS, exp: Math.floor(Date.now() / 1000) + 86400 });
    const f = mockFetch([[AUTOCLAW_PATHS.refresh, () => okRes({ code: 0, data: { access_token: refreshed, refresh_token: myRt } })]]);
    const saved = [];
    const r = await resolveAutoclawAuth(
      {
        provider: 'autoclaw-cn', token: myStale, refreshToken: myRt, uid: '935428',
        // 原号的设备号（与自己 token 的 claim 一致），与本机文件的 '9'×64 对不上
        meta: { autoclawDeviceId: 'a'.repeat(64) },
      },
      { fetchImpl: f, onRefresh: async (c) => saved.push(c) },
    );
    assert.equal(r.from, 'refreshed', '不能借用别人的号，只能用自己的 rt 去刷');
    assert.equal(r.accessToken, refreshed);
    // 设备号取「这个账号自己的 token 绑定」（CN_CLAIMS.device_id = 'a'×64），
    // 绝不能是别人那个本机文件的 '9'×64——服务端拿它复核设备
    assert.equal(r.deviceId, 'a'.repeat(64));
    assert.equal(f.calls[0].body.device_id, 'a'.repeat(64));
    assert.equal(f.calls[0].body.refresh_token, myRt, '刷新只能用自己那条 rt');
  });
});

test('autoclawLocalBelongsTo：设备号优先，其次 uid，都对不上就不借用', () => {
  const local = { accessToken: mkJwt(CN_CLAIMS), refreshToken: mkJwt(CN_CLAIMS), deviceId: 'a'.repeat(64) };
  assert.equal(autoclawLocalBelongsTo(local, { uid: '935428', meta: { autoclawDeviceId: 'a'.repeat(64) } }), true);
  assert.equal(autoclawLocalBelongsTo(local, { uid: '935428', meta: {} }), true, '无设备号记录时按 uid');
  assert.equal(autoclawLocalBelongsTo(local, { uid: '999999', meta: {} }), false, 'uid 不同 = 换了号');
  assert.equal(autoclawLocalBelongsTo(local, { uid: '935428', meta: { autoclawDeviceId: 'b'.repeat(64) } }), false, '设备号不同优先判否');
  assert.equal(autoclawLocalBelongsTo(local, { uid: null, meta: {} }), false, '无从比对时宁可不借');
  assert.equal(autoclawLocalBelongsTo(null, { uid: '1' }), false);
});

test('resolveAutoclawAuth：两边都过期 → CD 代刷并回写', async () => {
  const stale = mkJwt({ ...CN_CLAIMS, exp: Math.floor(Date.now() / 1000) + 60 });
  const refreshedAt = mkJwt({ ...CN_CLAIMS, exp: Math.floor(Date.now() / 1000) + 86400 });
  const f = mockFetch([[AUTOCLAW_PATHS.refresh, () => okRes({ code: 0, data: { access_token: refreshedAt, refresh_token: mkJwt({ ...CN_CLAIMS, source_id: 'agentrefresh_token' }) } })]]);
  await withTempAutoclaw({ accessToken: stale, refreshToken: mkJwt({ ...CN_CLAIMS, source_id: 'agentrefresh_token' }), userInfo: USER_INFO }, async () => {
    const saved = [];
    const r = await resolveAutoclawAuth(
      { provider: 'autoclaw-cn', token: stale, refreshToken: mkJwt({ ...CN_CLAIMS, source_id: 'agentrefresh_token' }) },
      { fetchImpl: f, onRefresh: async (c) => saved.push(c) },
    );
    assert.equal(r.from, 'refreshed');
    assert.equal(r.accessToken, refreshedAt);
    assert.equal(saved.length, 1);
  });
});

test('resolveAutoclawAuth：没有任何凭据时抛 auth 错误（可操作指引）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoclaw-none-'));
  const prev = process.env.AUTOCLAW_DATA_DIR;
  process.env.AUTOCLAW_DATA_DIR = dir;
  _resetAutoclawLocalCache();
  try {
    await assert.rejects(
      () => resolveAutoclawAuth({ provider: 'autoclaw-cn', token: '', refreshToken: '' }, {}),
      (e) => e.auth === true && /本机导入/.test(e.message),
    );
  } finally {
    _resetAutoclawLocalCache();
    if (prev === undefined) delete process.env.AUTOCLAW_DATA_DIR; else process.env.AUTOCLAW_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── 7. checkinAutoclaw 整体：status 与 balanceAfter 落库字段 ──

test('AutoClaw 新版签到卡：路径/幂等体/业务码映射（2026-12-22 反解客户端）', async () => {
  // 路径用字面量钉住：mock 路由引用同一常量，若只改常量测试也会跟着绿，抓不到协议回退
  assert.equal(AUTOCLAW_PATHS.checkinCard, '/asset-operation/api/v2/checkin/card');
  assert.equal(AUTOCLAW_PATHS.checkinClaim, '/asset-operation/api/v2/checkin/claim');
  const at = mkJwt(CN_CLAIMS);
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const f = mockFetch([
    // 卡面未领 → claim 成功 → 再读卡拿连签天数
    [AUTOCLAW_PATHS.checkinCard, () => okRes({ code: 0, data: {
      biz_date: today, card_visible: true, claim_status: 'unclaimed', claimed_amount: 0,
      daily: { amount: 300, streak: { current_streak_days: 2 } },
    } })],
    [AUTOCLAW_PATHS.checkinClaim, () => okRes({ code: 0, data: {
      result: 'success', claimed_amount: 300, items: [{ reward_source: 'daily', status: 'granted', replayed: false }],
    } })],
  ]);
  const card = await fetchAutoclawCheckinCard(at, { region: 'cn', fetchImpl: f });
  assert.equal(card.card_visible, true);
  assert.equal(autoclawCardSignedInToday(card), false);
  assert.equal(autoclawCardReward(card).points, 0);
  const r = await claimAutoclawCheckinCard(at, { region: 'cn', fetchImpl: f });
  assert.equal(r.claimed, true);
  assert.equal(r.points, 300);
  assert.equal(r.streak, 2, '连签天数从新卡的 current_streak_days 取');
  const claim = f.calls.find((c) => c.url.includes(AUTOCLAW_PATHS.checkinClaim));
  assert.ok(claim);
  assert.match(claim.body.client_request_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-/, 'client_request_id 必须是 UUID v4 幂等键');
  assert.ok(claim.headers['X-Request-ID'], '客户端新端点带 X-Request-ID');
  assert.equal(autoclawCheckinFailReason(650304), 'already_claimed');
  assert.equal(autoclawCheckinFailReason(410000), 'unauthenticated');
});

test('AutoClaw 签到卡：业务日按北京时间、幂等重放=already、隐藏卡回 null', async () => {
  const now = new Date('2026-12-22T10:00:00+08:00').getTime();
  assert.equal(autoclawCardSignedInToday({
    biz_date: '2026-12-22', claim_status: 'claimed', claimed_items: [{ reward_source: 'daily', status: 'granted' }],
  }, now), true);
  assert.equal(autoclawCardSignedInToday({
    biz_date: '2026-12-21', claim_status: 'claimed', claimed_items: [{ reward_source: 'daily', status: 'granted' }],
  }, now), false, '昨天的卡不能翻成今天已签');
  assert.equal(autoclawCardSignedInToday({ biz_date: '2026-12-22', claim_status: 'unclaimed', claimed_items: [] }, now), false);

  const at = mkJwt(CN_CLAIMS);
  const f = mockFetch([
    [AUTOCLAW_PATHS.checkinCard, () => okRes({ code: 0, data: { card_visible: false } })],
    [AUTOCLAW_PATHS.checkinClaim, () => okRes({ code: 0, data: {
      result: 'success', claimed_amount: 300, items: [{ reward_source: 'daily', status: 'granted', replayed: true }],
    } })],
  ]);
  assert.equal(await fetchAutoclawCheckinCard(at, { region: 'cn', fetchImpl: f }), null, 'card_visible=false 视为无活动');
  const r = await claimAutoclawCheckinCard(at, { region: 'cn', fetchImpl: f });
  assert.equal(r.already, true, 'items 全 replayed 是幂等重放，报已签到而不是又发积分');
});

test('checkinAutoclaw：新卡已领直接 already，不打 claim（含积分/连签/balanceAfter）', async () => {
  const at = mkJwt(CN_CLAIMS);
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const f = mockFetch([
    [AUTOCLAW_PATHS.checkinCard, () => okRes({ code: 0, data: {
      biz_date: today, card_visible: true, claim_status: 'claimed', claimed_amount: 300,
      daily: { amount: 300, streak: { current_streak_days: 2 } },
    } })],
    [AUTOCLAW_PATHS.wallets, () => okRes(WALLETS)],
  ]);
  await withTempAutoclaw({ accessToken: at, refreshToken: mkJwt({ ...CN_CLAIMS, source_id: 'agentrefresh_token' }), userInfo: USER_INFO }, async () => {
    const out = await checkinAutoclaw({ provider: 'autoclaw-cn', token: at }, { fetchImpl: f });
    assert.equal(out.status, 'already');
    assert.equal(out.claimedAmount, 300);
    assert.equal(out.streakDays, 2);
    assert.equal(out.balanceAfter, 20150);
    assert.ok(!f.calls.some((c) => c.url.includes(AUTOCLAW_PATHS.checkinClaim)), '已领不再打 claim');
  });
});

test('checkinAutoclaw：新版领取得 checked-in，claimedAmount / streakDays / balanceAfter 落库字段齐全', async () => {
  const at = mkJwt(CN_CLAIMS);
  let cardPhase = 0;
  const f = mockFetch([
    [AUTOCLAW_PATHS.checkinCard, () => okRes({ code: 0, data: { biz_date: new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10), card_visible: true, claim_status: cardPhase ? 'claimed' : 'unclaimed', claimed_amount: cardPhase ? 300 : 0, daily: { amount: 300, streak: { current_streak_days: 2 } } } })],
    [AUTOCLAW_PATHS.checkinClaim, () => { cardPhase = 1; return okRes({ code: 0, data: { result: 'success', claimed_amount: 300, items: [{ reward_source: 'daily', status: 'granted', replayed: false }] } }); }],
    [AUTOCLAW_PATHS.wallets, () => okRes(WALLETS)],
  ]);
  await withTempAutoclaw({ accessToken: at, refreshToken: mkJwt({ ...CN_CLAIMS, source_id: 'agentrefresh_token' }), userInfo: USER_INFO }, async () => {
    const out = await checkinAutoclaw({ provider: 'autoclaw-cn', token: at }, { fetchImpl: f });
    assert.equal(out.status, 'checked-in');
    assert.equal(out.claimedAmount, 300);
    // 调度器对 checked-in 会再 +1 显示，所以这里回传 streak-1
    assert.equal(out.streakDays, 1);
    assert.equal(out.balanceAfter, 20150);
  });
});

test('checkinAutoclaw：新端点失败才退旧 task-complete；旧端点 404 时错误带 HTTP 状态', async () => {
  const at = mkJwt(CN_CLAIMS);
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const f = mockFetch([
    [AUTOCLAW_PATHS.checkinCard, () => okRes({ code: 0, data: { biz_date: today, card_visible: true, claim_status: 'unclaimed', claimed_amount: 0 } })],
    ['/agent-assetmgr/api/v1/ledgers_std?', () => okRes({ code: 0, data: { entries: [
      { mutation_type: 'debit', amount: -10, description: '模型消耗', occurred_at: `${today}T03:00:00+08:00` },
    ] } })],
    [AUTOCLAW_PATHS.wallets, () => okRes(WALLETS)],
    // 新端点在传输层就失败（接口再变/被网关挡掉）→ 才允许退旧 task-complete
    [AUTOCLAW_PATHS.checkinClaim, async () => { throw new Error('fetch failed'); }],
    [AUTOCLAW_PATHS.taskComplete, () => okRes('404 page not found', 404)],
  ]);
  await withTempAutoclaw({ accessToken: at, refreshToken: mkJwt({ ...CN_CLAIMS, source_id: 'agentrefresh_token' }), userInfo: USER_INFO }, async () => {
    const out = await checkinAutoclaw({ provider: 'autoclaw-cn', token: at }, { fetchImpl: f });
    assert.equal(out.status, 'failed');
    assert.match(out.error, /HTTP 404/, '旧端点 404 也要带状态，便于判定是接口下线而非账号问题');
    assert.ok(f.calls.some((c) => c.url.includes(AUTOCLAW_PATHS.checkinClaim)), '先打新端点');
    assert.ok(f.calls.some((c) => c.url.includes(AUTOCLAW_PATHS.taskComplete)), '新端点失败后退旧端点');
  });
});

test('checkinAutoclaw：新端点 650304 直接 already，不打旧端点', async () => {
  const at = mkJwt(CN_CLAIMS);
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const f = mockFetch([
    [AUTOCLAW_PATHS.checkinCard, () => okRes({ code: 0, data: { biz_date: today, card_visible: true, claim_status: 'unclaimed', claimed_amount: 0 } })],
    [AUTOCLAW_PATHS.checkinClaim, () => okRes({ code: 650304, msg: 'already claimed' })],
    [AUTOCLAW_PATHS.wallets, () => okRes(WALLETS)],
  ]);
  await withTempAutoclaw({ accessToken: at, refreshToken: mkJwt({ ...CN_CLAIMS, source_id: 'agentrefresh_token' }), userInfo: USER_INFO }, async () => {
    const out = await checkinAutoclaw({ provider: 'autoclaw-cn', token: at }, { fetchImpl: f });
    assert.equal(out.status, 'already');
    assert.ok(!f.calls.some((c) => c.url.includes(AUTOCLAW_PATHS.taskComplete)), '新端点明确已领就不再打旧端点');
  });
});

test('checkinAutoclaw：台账显示今天已签到时直接 already，不再打 404 端点', async () => {
  const at = mkJwt(CN_CLAIMS);
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const f = mockFetch([
    ['/agent-assetmgr/api/v1/ledgers_std?', () => okRes({ code: 0, data: { entries: [
      { mutation_type: 'credit', amount: 300, description: '每日签到奖励', occurred_at: `${today}T01:06:03+08:00` },
    ] } })],
    [AUTOCLAW_PATHS.wallets, () => okRes(WALLETS)],
    [AUTOCLAW_PATHS.taskComplete, () => okRes('404 page not found', 404)],
  ]);
  await withTempAutoclaw({ accessToken: at, refreshToken: mkJwt({ ...CN_CLAIMS, source_id: 'agentrefresh_token' }), userInfo: USER_INFO }, async () => {
    const out = await checkinAutoclaw({ provider: 'autoclaw-cn', token: at }, { fetchImpl: f });
    assert.equal(out.status, 'already', '台账已入账就报已签到，别让卡面挂假失败');
    assert.equal(out.balanceAfter, 20150);
    assert.ok(!f.calls.some((c) => c.url.includes(AUTOCLAW_PATHS.taskComplete)), '已签到不应再打 404 端点');
  });
});

// ── 8. 注册挂点全套（dumate / croli 两次漏注册事故定的清单） ──

test('AutoClaw 挂点：constants / productOf / PROVIDER_LABEL', () => {
  assert.ok(PROVIDERS.includes('autoclaw'), 'PROVIDERS 缺 autoclaw');
  assert.ok(PROVIDERS.includes('autoclaw-cn'), 'PROVIDERS 缺 autoclaw-cn');
  assert.equal(productOf('autoclaw'), 'autoclaw');
  assert.equal(productOf('autoclaw-cn'), 'autoclaw', '双线必须归一到同一个产品');
  assert.equal(PROVIDER_LABEL.autoclaw, 'AutoClaw 国际版');
  assert.equal(PROVIDER_LABEL['autoclaw-cn'], 'AutoClaw 国内版');
});

test('AutoClaw 挂点：providers.js 表里有 checkin / quota / verify', () => {
  const impl = productImpl('autoclaw');
  assert.ok(impl, 'productImpl(autoclaw) 未注册');
  assert.equal(typeof impl.checkin, 'function');
  assert.equal(typeof impl.quota, 'function');
  assert.equal(typeof impl.verify, 'function');
  // 双线共用一个实现
  assert.equal(productImpl('autoclaw-cn'), impl);
});

test('AutoClaw 挂点：签到业务日按北京时间 0 点翻日（与上游口径一致）', () => {
  // 2026-11-26T17:00:00Z = 北京时间 11-27 01:00 → 业务日应是 11-27
  const t = Date.parse('2026-11-26T17:00:00Z');
  assert.equal(dayKey(t, 'autoclaw'), '2026-11-27');
  assert.equal(dayKey(t, 'autoclaw-cn'), '2026-11-27');
  assert.equal(dayKey(t, 'autoclaw'), dayKey(t, 'workbuddy'), '同为 0 点翻日，能与既有保留窗口对齐');
});

// ⚠ 这条曾断言「映射表里刻意缺席」——2026-11-26 用户拍定口径 (a) 后语义改了：
// 映射表**有**这两行（10R 有同名原生渠道），但同步侧只放行 CD 短信登录的小号；
// 本机收割号仍被硬挡（三副本互杀那条理由不变）。所以断言从「缺席」改成
// 「在场 + 按来源拦截」，安全线的实质没变。
test('AutoClaw 挂点：映射表在场，但本机收割号绝不进同步（三副本互杀安全线）', async () => {
  const { TENROUTER_PROVIDER_MAP, mapProviderId, syncAccountsTo10r } = await import('../src/tenrouterAccounts.js');
  const { canSyncAutoclawAccount } = await import('../src/autoclawClient.js');
  assert.equal(TENROUTER_PROVIDER_MAP.autoclaw, 'autoclaw');
  assert.equal(TENROUTER_PROVIDER_MAP['autoclaw-cn'], 'autoclaw-cn');
  assert.equal(mapProviderId('autoclaw'), 'autoclaw');

  // 判据本身：本机收割（local-app）一律 false；CD 短信登录的号 true
  assert.equal(canSyncAutoclawAccount({ provider: 'autoclaw-cn', source: 'local-app' }), false);
  assert.equal(canSyncAutoclawAccount({ provider: 'autoclaw-cn', meta: {} }), false);
  assert.equal(canSyncAutoclawAccount({ provider: 'autoclaw-cn', source: 'sms-login' }), true);
  assert.equal(canSyncAutoclawAccount({ provider: 'autoclaw-cn', meta: { autoclawCdOwned: true } }), true);
  assert.equal(canSyncAutoclawAccount({ provider: 'qoder', source: 'sms-login' }), false, '别的产品不受本判据影响');

  // 行为断言（本机号）：即使映射在场，也必须被挡下来，且错误里点名原因
  await assert.rejects(
    () => syncAccountsTo10r({
      endpoint: 'http://127.0.0.1:1', key: 'sk-test',
      accounts: [{ id: 'x1', provider: 'autoclaw-cn', token: 'tok', name: '用户3656', source: 'local-app', meta: {} }],
    }),
    /没有可同步的账号.*AutoClaw 本机账号/,
  );
});

test('AutoClaw 小号重推：只认 CD 独占账号，rt 剥空、access 变了才推', async () => {
  const { resyncAutoclawAccess, _resetAutoclawResyncForTests } = await import('../src/tenrouterAccounts.js');
  _resetAutoclawResyncForTests();
  const cfg = { endpoint: 'http://127.0.0.1:1', key: 'sk-test', accountSync: { enabled: true, providers: [] } };

  // 只有本机号 → 无事可推（绝不把它塞进同步集合）
  const localOnly = await resyncAutoclawAccess(cfg, [
    { id: 'h1', provider: 'autoclaw-cn', token: 'tok-local', source: 'local-app', meta: {} },
  ]);
  assert.equal(localOnly.pushed, false);
  assert.equal(localOnly.reason, 'no-cd-owned-account');

  // 总开关关掉 → 直接短路（连判据都不走）
  assert.equal(await resyncAutoclawAccess({ ...cfg, accountSync: { enabled: false, providers: [] } }, []), null);
  // 白名单只勾了别的渠道 → 短路
  assert.equal(await resyncAutoclawAccess({ ...cfg, accountSync: { enabled: true, providers: ['qoder'] } }, []), null);
  _resetAutoclawResyncForTests();
});

test('AutoClaw 挂点：不做换号（store.canSwitch 不该给这条线开）', async () => {
  const { publicAccount } = await import('../src/store.js');
  const pub = publicAccount({
    id: 'x1', provider: 'autoclaw-cn', name: '用户3656', token: 'tok', uid: '935428',
    meta: { autoclawRegion: 'cn' }, createdAt: new Date().toISOString(),
  });
  assert.equal(pub.canSwitch, false, 'AutoClaw 只读收割，面板不该出现切换按钮');
  assert.equal(pub.product, 'autoclaw');
});

test('AutoClaw 挂点：图标三处逐字节一致', () => {
  const root = ROOT;
  const png = fs.readFileSync(path.join(root, 'src/assets/providers/autoclaw.png'));
  const dataUrl = 'data:image/png;base64,' + png.toString('base64');
  const panel = fs.readFileSync(path.join(root, 'src/panel.html'), 'utf8');
  // 导航内联 img
  const nav = panel.match(/data-view="autoclaw"[^>]*><img src="([^"]+)"/);
  assert.ok(nav, '导航按钮缺 autoclaw');
  assert.equal(nav[1], dataUrl);
  // PROD_ICONS 内联字面量
  const icons = panel.match(/const PROD_ICONS = (\{.*?\});/s);
  const parsed = JSON.parse(icons[1].replace(/,(?=\s*})/g, ''));
  assert.equal(parsed.autoclaw, dataUrl);
  // prodIcons.json
  const json = JSON.parse(fs.readFileSync(path.join(root, 'src/prodIcons.json'), 'utf8'));
  assert.equal(json.autoclaw, dataUrl);
  // 图标是 48×48 透明底 PNG（面板 22px 显示，够用）
  assert.equal(png.readUInt32BE(16), 48);
  assert.equal(png.readUInt32BE(20), 48);
});

test('AutoClaw 挂点：面板 VIEWS / PROV / CHECKIN_PRODUCTS / cnt 计数器齐全', () => {
  const root = ROOT;
  const panel = fs.readFileSync(path.join(root, 'src/panel.html'), 'utf8');
  const views = panel.match(/const VIEWS = \[([^\]]*)\]/);
  assert.ok(views && views[1].includes("'autoclaw'"), 'VIEWS 缺 autoclaw → 点导航没反应且不报错');
  assert.ok(/<span class="cnt" id="cnt-autoclaw">/.test(panel), 'cnt-autoclaw 计数器缺失 → render 直接抛 TypeError');
  assert.ok(/const PRODUCTS = \[[\s\S]*?\{ id: 'autoclaw'/.test(panel), 'PRODUCTS 缺 autoclaw');
  assert.ok(/const COMPONENTS = \[[\s\S]*?\{ id: 'autoclaw'/.test(panel), 'COMPONENTS 缺 autoclaw（设置里关不掉）');
  assert.ok(/autoclaw: \{ prod: 'autoclaw', prodLabel: 'AutoClaw'/.test(panel), 'PROV 缺 autoclaw');
  assert.ok(/'autoclaw-cn': \{ prod: 'autoclaw', prodLabel: 'AutoClaw'/.test(panel), 'PROV 缺 autoclaw-cn（双线徽章少一半）');
  assert.ok(/'autoclaw'\]/.test(panel), 'CHECKIN_PRODUCTS 缺 autoclaw');
  assert.ok(/EMPTY_TIP = \{[\s\S]*?autoclaw:/.test(panel), 'EMPTY_TIP 缺 autoclaw → 空态渲染 undefined');
  assert.ok(/LOCAL_HINT = \{[\s\S]*?autoclaw:/.test(panel), 'LOCAL_HINT 缺 autoclaw');
  // 渠道同步表：口径 (a) 后**要列** autoclaw 双线（10R 有同名原生渠道），但 pushable:false
  //（额度卡由 10R 连接自身出卡，CD 再推纯属重复）。可同步性本身在同步侧按来源拦截，
  // 不靠这张表——这张表只管「渠道卡片长什么样」。
  const amBlock = panel.match(/const AM_CHANNELS = \[[\s\S]*?\n\];/);
  assert.ok(amBlock, 'AM_CHANNELS 未找到');
  assert.ok(/provider: 'autoclaw', label: 'AutoClaw 国际版', syncable: true, pushable: false/.test(amBlock[0]), 'AM_CHANNELS 该列 autoclaw（syncable+pushable:false）');
  assert.ok(/provider: 'autoclaw-cn', label: 'AutoClaw 国内版', syncable: true, pushable: false/.test(amBlock[0]), 'AM_CHANNELS 该列 autoclaw-cn');
  assert.ok(/openAutoclawClient/.test(panel), '面板缺「打开客户端」按钮链路');
  assert.ok(/act-open/.test(panel) && /ac-actions/.test(panel), '产品页头部动作区未挂 autoclaw');
  // 邀请码两个按钮 + 短信直登页签（本轮新增，漏挂 = 有后端没入口，croli/dumate 同款事故）
  assert.ok(/data-act="invite"[^>]*填写好友邀请码/.test(panel), '账号卡缺「填写邀请码」按钮');
  assert.ok(/data-act="my-invite"[^>]*我的邀请码（查看本账号的专属邀请码/.test(panel), '账号卡缺「我的邀请码」按钮');
  assert.ok(/a\.product === 'autoclaw' \? autoclawInvite/.test(panel) && /a\.product === 'autoclaw' \? autoclawMyInvite/.test(panel), 'invite/my-invite 分发缺 autoclaw 分支');
  assert.ok(/data-pane="ac-sms"/.test(panel) && /btn-ac-sms/.test(panel) && /btn-ac-login/.test(panel), '缺 AutoClaw 短信直登页签');
  assert.ok(/'ac-sms': product === 'autoclaw'/.test(panel), 'openAdd 没按产品放开 ac-sms 页签');
});

test('AutoClaw 挂点：daemon 短信直登 + 邀请码路由都在', async () => {
  const daemon = fs.readFileSync(path.join(ROOT, 'src/daemon.js'), 'utf8');
  assert.ok(/\/api\/autoclaw-cn\/sms\/send/.test(daemon), '缺短信发码路由');
  assert.ok(/\/api\/autoclaw-cn\/sms\/login/.test(daemon), '缺短信登录路由');
  // 路由写在源码里是转义过的正则（`\/autoclaw\/invite$`），用 includes 比再套一层正则清楚
  assert.ok(daemon.includes('autoclaw\\/my-invite-code'), '缺「我的邀请码」路由');
  assert.ok(daemon.includes('autoclaw\\/invite'), '缺「填写邀请码」路由');
});

test('AutoClaw 挂点：桌面壳 IPC 的 load 必须在其作用域内有绑定（「load is not defined」回归）', () => {
  // 1.8.5-test.2 装机实锤：点「打开客户端」弹红条 `load is not defined`。
  // 上一条用例只 grep「main.js 里出现了 candidateClientPath()」，坏代码照样命中 = 空转断言。
  // 真正的判据是**标识符在该调用点能否解析到绑定**：boot() 里的 `const load` 是它的局部
  // 变量，registerAuthWindowIpc 看不到——跨函数复制调用时必带绑定，否则运行期 ReferenceError。
  const main = fs.readFileSync(path.join(ROOT, 'desktop/main.js'), 'utf8');
  const fnIdx = main.indexOf('function registerAuthWindowIpc()');
  const hIdx = main.indexOf("ipcMain.handle('open-autoclaw-client'");
  assert.ok(fnIdx > 0 && hIdx > fnIdx, 'open-autoclaw-client 处理器必须还在 registerAuthWindowIpc 内');
  const nextHandler = main.indexOf('ipcMain.handle(', hIdx + 10);
  const body = main.slice(hIdx, nextHandler > 0 ? nextHandler : main.length);
  const uses = [...body.matchAll(/\bload\(/g)];
  assert.ok(uses.length, '处理器已不用 load（改用别的加载方式时，请同步更新本用例的判据）');
  for (const u of uses) {
    const boundInFn = /(?:const|let|var)\s+load\s*=|function\s+load\s*\(/.test(main.slice(fnIdx, hIdx + u.index));
    // 模块级绑定顶格写（boot() 里那份缩进两格，不算模块级）
    const boundAtModule = /^(?:const|let|var)\s+load\s*=|^function\s+load\s*\(/m.test(main.slice(0, fnIdx));
    assert.ok(boundInFn || boundAtModule,
      `open-autoclaw-client 里第 ${uses.indexOf(u) + 1} 处 load() 无绑定 → 运行期 ReferenceError，客户端打不开`);
  }
  // 修法的口径也钉住：模块级单一加载器，boot() 与 IPC 共用同一份（别再各写一份路径名单）
  assert.ok(/^const loadServerModule = /m.test(main), '应有模块级 loadServerModule 作为服务端模块的唯一加载入口');
});

test('AutoClaw 挂点：桌面壳 IPC 与 preload 桥接都在', () => {
  const root = ROOT;
  const main = fs.readFileSync(path.join(root, 'desktop/main.js'), 'utf8');
  const preload = fs.readFileSync(path.join(root, 'desktop/preload.js'), 'utf8');
  assert.ok(/ipcMain\.handle\('open-autoclaw-client'/.test(main));
  assert.ok(/candidateClientPath\(\)/.test(main), 'IPC 应复用客户端路径探测');
  assert.ok(/openAutoclawClient: \(\) => ipcRenderer\.invoke\('open-autoclaw-client'\)/.test(preload));
});

test('内置窗 browse 模式：浏览 ≠ 登录（标题/深链/不收割三点语义钉）', () => {
  // 邀请/活动页浏览入口依赖 desktop/main.js 的 browse 形态（2026-11-28）。三点承诺：
  //  1) 标题不写「登录」（用「页面（仅查看）」），既有登录窗标题行为不动；
  //  2) 非 http(s) 深链交系统协议处理器（shell.openExternal），不显示「授权已完成」；
  //  3) 不挂任何凭据收割路径（container capture / token sniffer / cookie 收割）。
  // 源码形状断言（同 cookiesites 的 IPC 正则镜像口径）：重构删语义时这里先红。
  const main = fs.readFileSync(path.join(ROOT, 'desktop/main.js'), 'utf8');
  assert.match(main, /async function openIncognitoWindow\(url, \{ persistKey, browse = false \} = \{\}\)/, 'openIncognitoWindow 该收 browse 参数');
  assert.match(main, /openIncognitoWindow\(url, \{ persistKey, browse \}\)/, 'IPC 应把 browse 透传给开窗函数');
  assert.match(main, /title: browse \? Tt\('页面（仅查看）'\)/, '浏览窗标题走非登录语义');
  assert.match(main, /authWin\.on\('page-title-updated', \(e\) => e\.preventDefault\(\)\)/, '浏览窗标题要钉住，别让网页 document.title 顶掉「仅查看」');
  // 登录窗（!browse）三条挂载路径都在 if (!browse) 后面
  assert.match(main, /if \(!browse\) attachContainerCapture\(authWin\.webContents\)/);
  assert.match(main, /if \(!browse\) \{\s*\n\s*attachAuthTokenSniffer/);
  assert.match(main, /if \(browse\) \{\s*\n\s*if \(!isPersist\) ses\.clearStorageData/, '浏览窗关窗即清但绝不收割');
  // will-navigate：browse 分支走 shell.openExternal，登录分支保持 authDonePage
  assert.match(main, /if \(browse\) \{[\s\S]{0,300}browseOpenScheme\(navUrl\)[\s\S]{0,200}browseLinkPage\(navUrl, launched\)/, '深链要交系统协议处理器并显示「将拉起客户端」');
  // 白名单纪律：允许清单只收 CD 已接入产品线的自有 scheme——绝不能把任意 scheme 都丢给
  // shell.openExternal（Windows 上 search-ms: / ms-msdt: 有真实滥用先例）
  assert.match(main, /const BROWSE_SCHEMES = new Set\(\[.{0,300}\]\)/, '浏览窗代拉协议必须走白名单');
  assert.ok(!/shell\.openExternal\(String\(navUrl \|\| ''\)\)/.test(main.replace(/\/\/[^\n]*/g, '')), '深链路径不允许绕过白名单直调 openExternal');
  assert.match(main, /} else \{\s*\n\s*authDonePage\(\);\s*\n\s*\}\s*\n\s*\}\);/, '登录窗深链行为保持原样（授权完成页）');
});

test('面板邀请弹窗「打开活动页」入口接线（AutoClaw 用 daemon 下发 URL，其余用官方页常量）', () => {
  const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');
  // 浏览封装必须走 browse:true；退回 window.open 的路也保留（纯浏览器访问面板）
  assert.match(panel, /openAuthWindow\(url, \{ browse: true \}\)/, '面板浏览入口要带 browse:true');
  // AutoClaw 弹窗：三个分支（活动生效/不在生效期/无码）都渲染入口，URL 用 daemon 下发的 activityUrl
  const fn = panel.slice(panel.indexOf('async function autoclawMyInvite'), panel.indexOf('// ── DuMate 扫码登录'));
  assert.equal((fn.match(/bindInvitePage\(listEl, r\.activityUrl\)/g) || []).length, 3, '三个分支（生效/不在生效/无码）各绑一次');
  assert.ok((fn.match(/pageRow \? '<div style="margin-top:8px">'/g) || []).length >= 2, '不在生效期/无码两个分支都要拼上入口（读不到口径时让用户自己核实）');
  // Loomy/DuMate/QuWork 的官方页常量在分享文案里早有出处，入口复用同一地址
  assert.match(panel, /const LOOMY_INVITE_PAGE = 'https:\/\/loomy\.xunfei\.cn\/download'/);
  assert.match(panel, /const DUMATE_INVITE_PAGE = 'https:\/\/www\.dumate\.cn\/\?track=yqyl'/);
  assert.match(panel, /const QUWORK_INVITE_PAGE = 'https:\/\/www\.quwork\.cn\/'/);
});

test('邀请码推荐池：非空必出推荐、码必出自池内，且只对 autoclaw-cn 账号推荐', () => {
  const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');
  // 池非空（2026-11-29 填入维护者两码后不该再回退成空数组）
  const pool = panel.match(/const AUTOCLAW_INVITE_POOL = \[([^\]]*)\]/);
  assert.ok(pool, 'AUTOCLAW_INVITE_POOL 常量没找到');
  const codes = pool[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean);
  assert.ok(codes.length >= 2, '池空了：推荐行会整个消失，填码前先想清楚');
  for (const c of codes) assert.match(c, /^[A-Z0-9]{8}$/, `池内码 ${c} 不是 8 位大写字母数字（CN 前缀只是示例不是规律，别误伤）`);

  // 推荐门禁：取码必须带 provider === 'autoclaw-cn' 条件——intl 是独立账号
  // 体系，绑 CN 码只会白吃一次失败；把门禁删了池内码就会推给 intl 账号。
  const fn = panel.slice(panel.indexOf('async function autoclawInvite'), panel.indexOf('async function autoclawMyInvite'));
  assert.ok(fn, 'autoclawInvite 函数没找到');
  assert.match(fn, /a\.provider === 'autoclaw-cn'/, '推荐缺 CN 线门禁（intl 账号不该看到 CN 码）');
  // 自码排除（2026-11-30）：池内三码全部来自维护者自家账号，给某账号推荐时若抽中
  // 它自己的码，用户照抄必吃上游 400001（自绑必拒）。推荐池必须先按 acInviteCode 过滤。
  assert.match(fn, /AUTOCLAW_INVITE_POOL\.filter\(\(c\) => c\.toUpperCase\(\) !== own\)/, '推荐池没排除本账号自己的码');
  assert.match(fn, /const own = String\(a\.acInviteCode \|\| ''\)\.toUpperCase\(\)/, '自码比对取值丢了');
  // 推荐文案与 placeholder 都带码，且推荐分支复用既有 T() key（五语词典已覆盖）
  assert.match(fn, /suggested\s*\n\s*\? T\('推荐使用邀请码 \{code\}/, '推荐文案分支丢了');
  assert.match(fn, /placeholder: suggested \? T\('输入邀请码，如 \{code\}'/, 'placeholder 推荐分支丢了');
});

test('额度行签到徽章与动作徽章口径统一：都叫「已领」（2026-11-29 用户拍板——上游签到与入账同一动作）', () => {
  const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');
  assert.match(panel, /q\.checkin\.streak > 1 \? T\('今日已领（连签 \{n\} 天）'/, '额度行徽章缺「今日已领（连签 {n} 天）」悬停文案');
  assert.match(panel, /q\.checkin\.done \? T\('今日已领'\) : T\('今日未领'\)/, '额度行徽章缺「已领/未领」对偶文案');
  assert.ok(!/T\('今日已签'\)/.test(panel), '额度行还在用旧「今日已签」（与动作徽章口径不一致）；词典旧词条是 workbuddy 消息在用，别顺手删词典');
});

test('AutoClaw 挂点：可执行文件名与数据目录约定', () => {
  assert.equal(AUTOCLAW_EXE, 'AutoClaw.exe');
  const prevPlatform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  const prevV2 = process.env.AUTOCLAW_V2_DATA_DIR;
  process.env.AUTOCLAW_V2_DATA_DIR = 'C:\\tmp\\AutoClaw-official';
  // 期望值照 src/autoclawLocal.js 的兜底口径算：Linux/macOS 无 LOCALAPPDATA 时它退 homedir/AppData/Local
  try { assert.equal(candidateClientPaths()[0], path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'AutoClaw2', 'AutoClaw2.exe')); }
  finally {
    if (prevV2 === undefined) delete process.env.AUTOCLAW_V2_DATA_DIR; else process.env.AUTOCLAW_V2_DATA_DIR = prevV2;
    Object.defineProperty(process, 'platform', { value: prevPlatform, configurable: true });
  }
  _setSnapshotForTests(['autoclaw2.exe']);
  try { assert.equal(autoclawRunningCached(), true, '运行检测应识别 AutoClaw2.exe'); } finally { _resetProcForTests(); }
  // 数据目录 env 钩子存在（测试与自定义安装用）
  const prev = process.env.AUTOCLAW_DATA_DIR;
  process.env.AUTOCLAW_DATA_DIR = 'C:\\tmp\\autoclaw-test';
  try { assert.equal(autoclawDataDir(), 'C:\\tmp\\autoclaw-test'); } finally {
    if (prev === undefined) delete process.env.AUTOCLAW_DATA_DIR; else process.env.AUTOCLAW_DATA_DIR = prev;
  }
});

// ── 邀请码（fission-v2）：端点反解自客户端 app.asar，10Router 全无实现 ──

test('邀请码：status 打 cn 账号域，参数带 activity_id + business，头仍要签名那套', async () => {
  const fetchImpl = mockFetch([['/fission-v2/status', okRes({ code: 0, data: { activity: {}, share: {}, bind: {}, stats: {} } })]]);
  await fetchAutoclawInviteStatus('tok', { region: 'cn', deviceId: 'd'.repeat(64), fetchImpl });
  const call = fetchImpl.calls[0];
  assert.ok(call.url.startsWith(AUTOCLAW_CN_HOST), '应打 cn 账号域');
  assert.ok(call.url.includes('activity_id=' + AUTOCLAW_INVITE_ACTIVITY));
  assert.ok(call.url.includes('business=autoclaw'));
  assert.equal(call.method, 'GET');
  assert.equal(call.headers['User-Agent'], 'AutoClaw/2.6.0');
  assert.equal(call.headers.Authorization, 'Bearer tok');
});

test('邀请码：bind 带 activity_id/invite_code/source_id/device_id，空码不打上游，业务失败抛人话', async () => {
  const fetchImpl = mockFetch([['/fission-v2/bind', okRes({ code: 0, data: { success: true } })]]);
  await bindAutoclawInviteCode('tok', '  CN5RTLJH  ', { region: 'cn', deviceId: 'e'.repeat(64), fetchImpl });
  const body = fetchImpl.calls[0].body;
  assert.equal(body.invite_code, 'CN5RTLJH', '两端空白应被裁掉');
  assert.equal(body.activity_id, AUTOCLAW_INVITE_ACTIVITY);
  assert.equal(body.business, 'autoclaw');
  // bind 也走 autoclawPost：CN 号的 source_id 同样必须跟随 region（issue #78，第三处）
  assert.equal(body.source_id, 'agent');
  assert.equal(body.device_id, 'e'.repeat(64));

  await assert.rejects(
    () => bindAutoclawInviteCode('tok', '   ', { region: 'cn', deviceId: 'e'.repeat(64), fetchImpl }),
    /邀请码不能为空/,
  );
  assert.equal(fetchImpl.calls.length, 1, '空码不该打上游');

  const bad = mockFetch([['/fission-v2/bind', okRes({ code: 400000, msg: '登录已失效' })]]);
  await assert.rejects(
    () => bindAutoclawInviteCode('tok', 'ABC', { region: 'cn', deviceId: 'e'.repeat(64), fetchImpl: bad }),
    /登录已失效/,
  );
});

test('邀请码：bind 无效绑定两类报错翻成人话（自绑英文原文 / 400001 兜底码，2026-11-29 装机实锤）', async () => {
  // 自绑场景 ①：上游回英文原文（unknown code，没进 AUTOCLAW_BUSINESS_CODES，原文直接透出过）
  const own = mockFetch([['/fission-v2/bind', okRes({ code: 400090, msg: 'You cannot bind your own invite code' })]]);
  await assert.rejects(
    () => bindAutoclawInviteCode('tok', 'CN5RTLJH', { region: 'cn', deviceId: 'e'.repeat(64), fetchImpl: own }),
    /不能绑定自己账号的邀请码/,
  );
  // 自绑场景 ②：code 400001——旧文案「请求参数缺失或格式不对」看不出错在哪
  const p400 = mockFetch([['/fission-v2/bind', okRes({ code: 400001, msg: 'params invalid' })]]);
  await assert.rejects(
    () => bindAutoclawInviteCode('tok', 'CN5RTLJH', { region: 'cn', deviceId: 'e'.repeat(64), fetchImpl: p400 }),
    /邀请码绑定被上游拒绝/,
  );
  // 凭据失效不在映射之列（原样抛，auth 标记要走「重新导入」链路）
  const auth = mockFetch([['/fission-v2/bind', okRes({ code: 400000, msg: '登录已失效' })]]);
  await assert.rejects(
    () => bindAutoclawInviteCode('tok', 'CN5RTLJH', { region: 'cn', deviceId: 'e'.repeat(64), fetchImpl: auth }),
    /登录已失效/,
  );
});

test('AutoClaw 邀请弹窗三修回归：rows 声明（卡死根因）+ 账号切换下拉 + 绑码预填与设置可配置', () => {
  const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');
  const fn = panel.slice(panel.indexOf('async function autoclawMyInvite'), panel.indexOf('// ── DuMate 扫码登录'));
  // 卡死根因钉死：1.8.5 装机 API 成功后 rows.push ReferenceError，弹窗永远停在「正在查询…」
  assert.match(fn, /const rows = \[\];/, 'autoclawMyInvite 缺 rows 声明（API 一成功就 ReferenceError，弹窗卡死）');
  // 账号切换：多账号时 hint 区渲染账号下拉；切走要递增代际号防慢请求串台
  assert.match(fn, /ac-invite-account/, '「我的邀请码」弹窗缺账号切换下拉');
  assert.match(fn, /acInviteGen/, '账号切换缺代际号防串台');
  assert.match(fn, /查询失败：\{err\}/, '查询失败没有友好文案');
  assert.match(fn, /T\('重试'\)/, '查询失败缺「重试」按钮');
  // 绑码预填：设置里那份码默认填进输入框；等于本账号自己的码时不预填（自绑必被上游拒）
  const inv = panel.slice(panel.indexOf('async function autoclawInvite'), panel.indexOf('let acInviteGen'));
  assert.match(inv, /state\.acInviteDefault/, '绑码弹窗没有读设置的预填码');
  assert.match(inv, /a\.acInviteCode/, '预填码没有与本账号自己的码比对（自绑该拦）');
  assert.match(inv, /uiPrompt\(T\('为 \{name\} 填写邀请码', \{ name: maskName\(a\.name \|\| id\) \}\), prefill/, 'uiPrompt 未用预填值');
  // 归位到 AutoClaw 产品线：工具栏按钮 #act-invite-cfg + 独立弹窗 #m-ac-invite-cfg + PUT autoclawInviteDefault；
  // 全局设置面板 #m-settings 内不再混放 AutoClaw 邀请码配置
  const settingsBlock = panel.slice(panel.indexOf('id="m-settings"'), panel.indexOf('<!-- 聚合菜单'));
  assert.ok(!/cfg-ac-invite-default/.test(settingsBlock), '全局设置弹窗内不应再保留 AutoClaw 邀请码预填');
  assert.match(panel, /id="ac-actions"[\s\S]{0,120}id="act-invite-cfg"/, 'AutoClaw 产品线工具栏缺「邀请码预填」入口按钮');
  assert.match(panel, /id="m-ac-invite-cfg"[\s\S]{0,600}cfg-ac-invite-default/, 'AutoClaw 邀请码预填弹窗缺输入框');
  assert.match(panel, /autoclawInviteDefault: el\.value\.trim\(\)/, '预填码没有 PUT 到 /api/settings');
  assert.match(panel, /function fillAcInviteDefault/, '预填弹窗缺回填函数');
  assert.match(panel, /function syncAcInviteCfgBtn/, 'AutoClaw 工具栏预填按钮缺状态同步函数');
});

test('AutoClaw 挂点：daemon 设置路由接 autoclawInviteDefault（GET 透出 / PUT 落盘）+ 协议层自绑映射', () => {
  const daemon = fs.readFileSync(path.join(ROOT, 'src/daemon.js'), 'utf8');
  assert.match(daemon, /autoclawInviteDefault: typeof settings\.autoclawInviteDefault/, 'GET /api/settings 未透出预填码');
  assert.match(daemon, /saveSettings\(\{ autoclawInviteDefault: v \}\)/, 'PUT /api/settings 未落盘预填码');
  // 只带预填码的保存请求必须回 200：值已落盘，落进兜底 400 会让面板弹「未携带任何设置字段」红错
  assert.match(daemon, /autoclawInviteDefault: String\(body\.autoclawInviteDefault \?\? ''\)\.trim\(\)/, 'PUT 预填码缺 200 回包分支（面板保存会误报 400）');
  // 协议层自绑映射挂在 bindAutoclawInviteCode（服务端日志与面板 toast 都受益）
  const client = fs.readFileSync(path.join(ROOT, 'src/autoclawClient.js'), 'utf8');
  assert.match(client, /cannot bind your own invite code/i, '协议层未映射自绑英文原文');
  assert.match(client, /=== 400001/, '协议层未映射 400001 兜底码');
});

test('邀请码：normalize 摊平真实 status 形状，缺字段一律 null（读不到 ≠ 是 0）', () => {
  const real = {
    activity: {
      activity_id: 'autoclaw_fission', enabled: true, status: 'active',
      starts_at: 1785235200, ends_at: 1797004800,
      bind_inviter_reward_amount: 1000, bind_inviter_reward_limit: 15,
      bind_inviter_reward_valid_days: 30, bind_invitee_reward_amount: 0,
    },
    share: { invite_code: 'CN5RTLJH', can_share: true, expires_at: 1882010209 },
    bind: { status: 'unbound', can_bind: true },
    stats: { invited_count: 0, rewarded_bind_count: 0, bind_reward_limit: 15, remaining_bind_reward_count: 15 },
  };
  const n = normalizeAutoclawInvite(real);
  assert.equal(n.myCode, 'CN5RTLJH');
  assert.equal(n.bindStatus, 'unbound');
  assert.equal(n.canBind, true);
  assert.equal(n.inviterReward, 1000);
  assert.equal(n.rewardLimit, 15);
  assert.equal(n.remainingRewards, 15);
  assert.equal(n.rewardValidDays, 30);
  assert.equal(n.inviteeReward, 0, '上游当前给被邀请方配 0，文案不能照抄 Loomy 的双方各 +5000');
  assert.equal(n.activityEnabled, true);
  assert.equal(n.activityEndsAt, new Date(1797004800 * 1000).toISOString());

  const empty = normalizeAutoclawInvite(null);
  assert.equal(empty.myCode, null);
  assert.equal(empty.inviterReward, null);
  assert.equal(empty.remainingRewards, null);
  assert.equal(empty.activityEnabled, false);

  assert.equal(autoclawSecToIso(0), null);
  assert.equal(autoclawSecToIso('x'), null);
  assert.equal(autoclawSecToIso(null), null);
});

test('邀请码：真实 status 形状带 data.status 包裹层也摊得平（2026-11-28 误报回归钉）', () => {
  // 真机抓包（2026-11-28）：四块内容在 data.status 下，不是 data 下。
  // 早期实现直读 data.activity → 恒 null → 面板「活动不在生效期（状态 unknown）」，
  // 而上游 activity_id 实际 status:active、2026-12-11 才截止。
  const real = {
    status: {
      activity: { activity_id: 'autoclaw_fission', enabled: true, status: 'active', ends_at: 1797004800 },
      share: { invite_code: 'CN5RTLJH', can_share: true },
      bind: { status: 'unbound', can_bind: true },
      stats: { remaining_bind_reward_count: 15, bind_reward_limit: 15 },
    },
  };
  const n = normalizeAutoclawInvite(real);
  assert.equal(n.myCode, 'CN5RTLJH', '包裹层里的码要读得到');
  assert.equal(n.activityEnabled, true, '活动在生效（误报回归钉）');
  assert.equal(n.activityStatus, 'active');
  assert.equal(n.remainingRewards, 15);
  // 平铺形状（早期笔记记的形状）也必须继续认——上游哪天剥掉包裹层不再翻车
  const flat = normalizeAutoclawInvite({
    activity: { enabled: true, status: 'active' },
    share: { invite_code: 'CNAAAAAA' },
  });
  assert.equal(flat.myCode, 'CNAAAAAA');
  assert.equal(flat.activityEnabled, true);
  // 两层都没有 = 读不到，activityStatus 走 null（面板显示 unknown），绝不猜
  const none = normalizeAutoclawInvite({ code: 0, data: {} });
  assert.equal(none.activityStatus, null);
  assert.equal(none.myCode, null);
});

test('邀请码：活动页 URL 无凭据、格式稳定（token/userId 红线）', () => {
  assert.ok(AUTOCLAW_INVITE_PAGE_URL.startsWith('https://autoglm.zhipuai.cn'));
  const raw = autoclawInviteActivityUrl();
  const u = new URL(raw);
  assert.equal(u.searchParams.get('activity_id'), AUTOCLAW_INVITE_ACTIVITY);
  assert.equal(u.searchParams.get('channel'), 'fission');
  assert.equal(u.searchParams.get('source_location'), 'credits_page');
  // 红线：客户端模板里的 autoglm_token / autoglm_user_id 绝不允许出现在我们拼的 URL 里
  assert.equal(u.searchParams.get('autoglm_token'), null);
  assert.equal(u.searchParams.get('autoglm_user_id'), null);
  assert.ok(!String(autoclawInviteActivityUrl()).includes('token'));
  // intl 上游 conf-get 没配这页（2026-11-28 实测 settings_page 为空）→ 没依据就不给 URL
  assert.equal(autoclawInviteActivityUrl('intl'), null);
  assert.equal(normalizeAutoclawInvite({ status: { activity: { enabled: true, status: 'active' } } }, { region: 'intl' }).activityUrl, null);
  assert.ok(normalizeAutoclawInvite({ status: { activity: { enabled: true, status: 'active' } } }, { region: 'cn' }).activityUrl.includes('autoclaw-invite'));
});

test('邀请码：online-activity-info 只回活动数组，形状不对回空数组', async () => {
  const fetchImpl = mockFetch([['/online-activity-info', okRes({ code: 0, data: { activities: [{ activity_id: 'autoclaw_fission' }] } })]]);
  assert.equal((await fetchAutoclawInviteActivities('tok', { region: 'cn', fetchImpl })).length, 1);
  const bad = mockFetch([['/online-activity-info', okRes({ code: 0, data: {} })]]);
  assert.deepEqual(await fetchAutoclawInviteActivities('tok', { region: 'cn', fetchImpl: bad }), []);
});

// ── 国内版（+86）短信直登：CD 独占的小号 ──

test('短信直登：code 按数字发、登录端点无尾斜杠（307 口径）、手机号去 +86', async () => {
  assert.equal(autoclawSmsCodeValue('123456'), 123456, 'code 必须是数字（字符串上游 400001）');
  assert.equal(autoclawSmsCodeValue(' 123456 '), 123456);
  assert.equal(autoclawSmsCodeValue('12a'), '12a', '非纯数字原样交上游判错，不擅自改');
  assert.equal(autoclawSmsCodeValue('0'), 0);

  assert.equal(cleanAutoclawCnPhone('13112345678'), '13112345678');
  assert.equal(cleanAutoclawCnPhone('+8613112345678'), '13112345678');
  assert.throws(() => cleanAutoclawCnPhone('1311234567'), /手机号格式不正确/);
  assert.throws(() => cleanAutoclawCnPhone('25112345678'), /手机号格式不正确/);
  assert.ok(AUTOCLAW_CN_PHONE_RE.test('13112345678'));

  const fetchImpl = mockFetch([
    ['/agent-send-code', okRes({ code: 0, data: {} })],
    ['/agent-login', okRes({ code: 0, data: {
      access_token: mkJwt({ ...CN_CLAIMS, user_id: 777 }),
      refresh_token: mkJwt(CN_CLAIMS),
      user_id: 777, user_name: '小号',
    } })],
  ]);
  await sendAutoclawCnSmsCode('+8613112345678', { deviceId: 'f'.repeat(64), fetchImpl });
  assert.ok(fetchImpl.calls[0].url.endsWith('/userapi/v1/agent-send-code'));
  assert.equal(fetchImpl.calls[0].body.phone, '13112345678', '必须去掉 +86');

  const r = await loginAutoclawCnBySms({ phone: '13112345678', code: '123456' }, { deviceId: 'f'.repeat(64), fetchImpl });
  const loginCall = fetchImpl.calls[1];
  // 端点形状 2026-11-27 上游改口径（实测）：带尾斜杠现在回 **307 → Location 无斜杠**，
  // 无斜杠直接 200 + 业务 JSON（早期「少斜杠 404」的记录已过期）。CD 的 fetchJsonRace
  // 默认 redirect:'manual'，撞上不跟随就报「账号面返回非 JSON（HTTP 307）」——
  // 短信直登点「登录并导入」必挂（用户实测）。常量改用无斜杠形态，
  // autoclawPost / autoclawGet 另有 fetchPreservingRedirect 做 307/308 原样重放兜底。
  assert.ok(loginCall.url.endsWith('/userapi/v1/agent-login'), '登录端点必须是无尾斜杠形态');
  assert.ok(!/agent-login\/$/.test(loginCall.url), '绝不能再带尾斜杠（会吃 307）');
  assert.strictEqual(loginCall.body.code, 123456, 'code 必须是 JSON 数字');
  assert.equal(loginCall.body.device_id, 'f'.repeat(64));
  assert.equal(r.userId, '777');
  assert.equal(r.phone, '13112345678');
});

// 上游万一再把斜杠口径改回去、或别的端点也开始跳转时的兜底：307/308 必须**同方法同 body**
// 换 URL 重发一次，而不是把「307 + 空 body」报成「账号面返回非 JSON（HTTP 307）」——
// 那正是 2026-11-27 用户点「登录并导入」看到的红条。
test('307/308 原样重放：同方法同 body 跟一次 Location，不再报「非 JSON（HTTP 307）」', async () => {
  const HOST = 'https://autoglm-api.zhipuai.cn';
  const body = JSON.stringify({ phone: '13112345678', code: 123456, source_id: 'x', device_id: 'y' });
  const seen = [];
  const redirectFetch = async (url, init = {}) => {
    seen.push({ url: String(url), method: init.method, body: init.body });
    if (String(url) === `${HOST}/a`) {
      return {
        status: 307, ok: false,
        headers: { get: (k) => (String(k).toLowerCase() === 'location' ? '/b' : null) },
        text: async () => '',
      };
    }
    return okRes({ code: 0, data: { user_id: 777 } });
  };
  const r = await autoclawPost(HOST, '/a', { phone: '13112345678', code: 123456 },
    { region: 'cn', deviceId: 'y', fetchImpl: redirectFetch });
  assert.equal(r.user_id, 777, '跳转后拿到业务 JSON 即成功');
  assert.equal(seen.length, 2, '应重放一次');
  assert.equal(seen[1].url, `${HOST}/b`, '相对 Location 按原 URL 解析');
  assert.equal(seen[1].method, 'POST', '307 必须保持方法');
  assert.equal(seen[1].body, seen[0].body, '307 必须原样带 body（含 device_id/source_id）');

  // 跨域 Location 不跟（上游被劫持/配置错时宁可不重放凭据）
  const crossHost = async (url, init = {}) => ({
    status: 307, ok: false,
    headers: { get: () => 'https://evil.example/b' },
    text: async () => '',
  });
  await assert.rejects(
    () => autoclawPost(HOST, '/a', { phone: '1' }, { region: 'cn', deviceId: 'y', fetchImpl: crossHost }),
    /被重定向但目标不可用/,
    '跨域跳转必须明说而不是静默丢凭据',
  );

  // 自指 Location 不得成环：只跟一次，第二次仍是 307 就报错收口
  let loops = 0;
  const selfLoop = async (url) => {
    loops++;
    return {
      status: 307, ok: false,
      headers: { get: () => '/a' },
      text: async () => '',
    };
  };
  await assert.rejects(
    () => autoclawPost(HOST, '/a', { phone: '1' }, { region: 'cn', deviceId: 'y', fetchImpl: selfLoop }),
    /被重定向但目标不可用/,
  );
  assert.ok(loops <= 3, `跳转不得成环（实际请求 ${loops} 次）`);
});

test('短信直登：device_id 按机器码 + 固定命名空间派生，同机稳定、异种子相异', () => {
  _setMachineGuidForTests('11111111-2222-3333-4444-555555555555');
  try {
    const a = autoclawCdSmsDeviceId();
    assert.equal(autoclawCdSmsDeviceId(), a, '发码与登录必须同一条 → 同机同命名空间要稳定');
    assert.match(a, /^[0-9a-f]{64}$/);
    assert.notEqual(autoclawCdDeviceId('acct-1'), autoclawCdDeviceId('acct-2'));
    _setMachineGuidForTests('99999999-8888-7777-6666-555555555555');
    assert.notEqual(autoclawCdSmsDeviceId(), a, '派生确实吃机器码（落库值才是权威）');
  } finally { _setMachineGuidForTests(null); }
});

// ⚠ 安全线：本机收割号若被当成 CD 登录号合并改写，source 会变 sms-login → 它就"可同步"了，
// 而桌面客户端正登录着同一个号 —— 三副本互杀会被我们自己的判据放行。
test('短信直登：同一号已有本机收割账号时拒绝合并，原行一字不动', async () => {
  const { saveAccounts, loadAccounts } = await import('../src/store.js');
  await saveAccounts([{
    id: 'harvested-1', provider: 'autoclaw-cn', token: 'old', uid: '888888', name: '用户8888',
    refreshToken: 'old-rt', source: 'local-app', meta: { autoclawRegion: 'cn' },
    createdAt: new Date().toISOString(),
  }]);
  const fetchImpl = mockFetch([['/agent-login', okRes({ code: 0, data: {
    access_token: mkJwt({ ...CN_CLAIMS, user_id: 888888 }),
    refresh_token: mkJwt(CN_CLAIMS),
    user_id: 888888,
  } })]]);
  await assert.rejects(
    () => loginAutoclawSms({ phone: '13112345678', code: '123456' }, { fetchImpl }),
    /这个号已经由本机 AutoClaw 客户端管理/,
  );
  const after = (await loadAccounts()).find((a) => a.uid === '888888');
  assert.equal(after.source, 'local-app', '被拒后 source 不能被改写');
  assert.equal(after.token, 'old', '被拒后凭据不能被覆盖');
});

test('短信直登：新号落库 sms-login + autoclawCdOwned，device_id 记的是登录实际用的那条', async () => {
  const { saveAccounts, loadAccounts } = await import('../src/store.js');
  const { canSyncAutoclawAccount } = await import('../src/autoclawClient.js');
  await saveAccounts([]);
  const fetchImpl = mockFetch([['/agent-login', okRes({ code: 0, data: {
    access_token: mkJwt({ ...CN_CLAIMS, user_id: 999001 }),
    refresh_token: mkJwt(CN_CLAIMS),
    user_id: 999001, user_name: 'CD 小号',
  } })]]);
  const r = await loginAutoclawSms({ phone: '13900001111', code: '654321' }, { fetchImpl });
  assert.equal(r.duplicate, false);
  assert.match(r.deviceId, /^[0-9a-f]{64}$/);
  const row = (await loadAccounts()).find((a) => a.uid === '999001');
  assert.equal(row.source, 'sms-login');
  assert.equal(row.meta.autoclawCdOwned, true);
  assert.equal(row.meta.autoclawDeviceId, r.deviceId, '落库 device_id 必须与 JWT 里那条一致');
  assert.equal(row.meta.autoclawRegion, 'cn');
  assert.ok(row.refreshToken, 'rt 留在 CD（同步侧剥空，10R 只拿 access）');
  assert.equal(isAutoclawCdOwned(row), true);
  assert.equal(canSyncAutoclawAccount(row), true);

  // 同号再登录：沿用落库那条，不让上游看到「换设备」
  const again = await loginAutoclawSms({ phone: '13900001111', code: '654321' }, { fetchImpl });
  assert.equal(again.deviceId, r.deviceId);
});

test('accountDeviceId：只认 64 hex，脏值回 null 不猜', () => {
  assert.equal(accountDeviceId({ meta: { autoclawDeviceId: 'a'.repeat(64) } }), 'a'.repeat(64));
  assert.equal(accountDeviceId({ meta: { autoclawDeviceId: 'short' } }), null);
  assert.equal(accountDeviceId({ meta: {} }), null);
  assert.equal(accountDeviceId(null), null);
});

test('换号仍然不做：switchTo 固定报错（只读收割，绝不写回客户端）', async () => {
  const { switchTo } = await import('../src/autoclawLocal.js');
  await assert.rejects(() => switchTo(), /不支持从 CreditDaddy 换号/);
});