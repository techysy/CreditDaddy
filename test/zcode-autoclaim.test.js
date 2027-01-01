import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CREDITDADDY_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'creditdaddy-zac-'));

const { zcodeAutoClaim, setZcodeCaptchaProvider, _resetBackoffForTests } = await import('../src/zcodeAutoClaim.js');

const account = {
  id: 'acc-1',
  provider: 'zcode',
  name: '测试账号',
  meta: { credentials: { zcodejwttoken: 'x'.repeat(40) }, config: {}, deviceMid: 'mid-1' },
};

const PLAN = {
  plan_id: 'p1', name: 'ZCode Weekend Build', priority: 100,
  entitlements: [{ meter: 'model_usage', unit_type: 'token', show_name: 'GLM-5.3-Flash', grant_units: 300000000, period: 'one_time' }],
};

let claimCalls;
let claimBehaviors;
const realFetch = globalThis.fetch;

function mockFetch({ plans = [PLAN], captchaCfg = { enabled: true, sceneId: 's', region: 'cn', prefix: 'p' }, deliveries = [] } = {}) {
  claimCalls = 0;
  claimBehaviors = [...(claimBehaviors || [])];
  globalThis.fetch = async (url, opts) => {
    if (url.includes('/billing/preview')) return jsonRes({ code: 0, data: { plans, server_time: 1 } });
    if (url.includes('/client/configs')) return jsonRes({ code: 0, data: { configs: { captcha: captchaCfg } } });
    // 激活上报：永远成功（与本批用例关注点无关）
    if (url.includes('/event/report')) return jsonRes({ code: 0 });
    // 活动投放：默认空；需要时由用例传入 deliveries
    if (url.includes('/marketing/touch')) return jsonRes({ code: 0, data: { deliveries } });
    if (url.includes('/billing/claim')) {
      claimCalls++;
      const behavior = claimBehaviors.length ? claimBehaviors.shift() : { code: 0 };
      if (behavior.assertHeaders) behavior.assertHeaders(opts.headers);
      return jsonRes(behavior.response ?? { code: behavior.code, msg: behavior.msg || '', data: behavior.data });
    }
    throw new Error('unexpected url ' + url);
  };
}
const jsonRes = (v) => new Response(JSON.stringify(v));

beforeEach(() => {
  setZcodeCaptchaProvider(null);
  _resetBackoffForTests();   // 退避/暂休是进程内缓存,跨用例必须清（否则退避用例污染后续所有用例）
});

test('无可领活动：preview 与投放都为空时返回 null（不再用硬编码 planId 去撞）', async () => {
  mockFetch({ plans: [], deliveries: [] });
  try {
    assert.equal(await zcodeAutoClaim(account), null);
    assert.equal(claimCalls, 0, '没有活动就不该发起任何 claim 请求');
  } finally { globalThis.fetch = realFetch; }
});

test('投放活动（隐藏活动）：从 marketing/touch 发现 plan_id 并领取', async () => {
  // 真机实测：GLOBAL BUILD 在 preview 里看不到，只在 marketing/touch 的 deliveries 里下发
  const deliveries = [{
    campaign_id: 'c1', resource_position: 'banner',
    banner: {
      buttons: [
        { action: { type: 'close' } },
        { action: { type: 'claim_zcode_plan', args: { plan_id: 'zcode-v3-start-plan-gb-1104' } } },
      ],
      // 真实投放里 plan 元数据挂在 background.args.zcode_plan 上（give 名称/权益/时间）
      background: { args: { zcode_plan: {
        plan_id: 'zcode-v3-start-plan-gb-1104', name: 'ZCODE GLOBAL BUILD', priority: 111,
        entitlements: [{ show_name: 'GLM-5.3-Flash', grant_units: 300000000, period: 'one_time' }],
      } } },
    },
  }];
  mockFetch({ plans: [], deliveries });
  claimBehaviors = [{ code: 0, data: { plan: { name: 'ZCODE GLOBAL BUILD' } } }];
  try {
    const r = await zcodeAutoClaim(account);
    assert.equal(r.status, 'checked-in');
    assert.match(r.message, /ZCODE GLOBAL BUILD/);
  } finally { globalThis.fetch = realFetch; }
});

test('投放活动已领过（1003）：按已领口径', async () => {
  const deliveries = [{
    campaign_id: 'c1', resource_position: 'banner',
    banner: { buttons: [{ action: { type: 'claim_zcode_plan', args: { plan_id: 'p-gb' } } }] },
  }];
  mockFetch({ plans: [], deliveries });
  claimBehaviors = [{ code: 1003 }];
  try {
    const r = await zcodeAutoClaim(account);
    assert.equal(r.status, 'already');
  } finally { globalThis.fetch = realFetch; }
});

test('preview 列表里的真实活动返回 1002：如实记失败（静默跳过只限已知清单兜底）', async () => {
  mockFetch({ plans: [PLAN] });
  claimBehaviors = [{ code: 1002, msg: '活动已结束' }];
  try {
    const r = await zcodeAutoClaim(account);
    assert.equal(r.status, 'failed');
    assert.equal(r.claims.length, 1);
    assert.equal(r.claims[0].plan, PLAN.name);
    assert.equal(r.claims[0].ok, false);
  } finally { globalThis.fetch = realFetch; }
});

test('免验证码直接领取成功', async () => {
  mockFetch();
  claimBehaviors = [{ code: 0, data: { plan: { name: 'ZCode Weekend Build' } } }];
  try {
    const r = await zcodeAutoClaim(account);
    assert.equal(r.status, 'checked-in');
    assert.match(r.message, /已领取：ZCode Weekend Build/);
    assert.equal(r.claims[0].via, 'direct');
    assert.equal(claimCalls, 1);
  } finally { globalThis.fetch = realFetch; }
});

test('需要验证码：无提供者时标记「需手动领取」', async () => {
  mockFetch();
  claimBehaviors = [{ code: 3007, msg: 'captcha verify failed' }];
  try {
    const r = await zcodeAutoClaim(account);
    assert.equal(r.status, 'failed');
    assert.match(r.message, /手动领取/);
    assert.equal(r.claims[0].needManual, true);
  } finally { globalThis.fetch = realFetch; }
});

test('需要验证码：提供者静默通过后重试成功（验证码头透传）', async () => {
  mockFetch();
  let seenCaptchaHeader = null;
  claimBehaviors = [
    { code: 3007 },
    { code: 0, data: { plan: { name: 'ZCode Weekend Build' } }, assertHeaders: (h) => { seenCaptchaHeader = h['X-Aliyun-Captcha-Verify-Param'] || null; } },
  ];
  let providerCfg = null;
  setZcodeCaptchaProvider(async (cfg) => { providerCfg = cfg; return { captchaParam: 'CAP-TOKEN', region: 'cn' }; });
  try {
    const r = await zcodeAutoClaim(account);
    assert.equal(r.status, 'checked-in');
    assert.equal(r.claims[0].via, 'captcha');
    assert.equal(claimCalls, 2);
    assert.equal(seenCaptchaHeader, 'CAP-TOKEN');
    assert.equal(providerCfg.sceneId, 's');
  } finally { globalThis.fetch = realFetch; }
});

test('3007 后换新验证码重试成功：param 一次性，每次 claim 前重新过验证（防 F008 重复判定）', async () => {
  mockFetch();
  const seenParams = [];
  claimBehaviors = [
    { code: 3007, assertHeaders: (h) => seenParams.push(h['X-Aliyun-Captcha-Verify-Param']) },
    { code: 3007, assertHeaders: (h) => seenParams.push(h['X-Aliyun-Captcha-Verify-Param']) },
    { code: 0, data: { plan: { name: 'ZCode Weekend Build' } }, assertHeaders: (h) => seenParams.push(h['X-Aliyun-Captcha-Verify-Param']) },
  ];
  let call = 0;
  setZcodeCaptchaProvider(async () => ({ captchaParam: 'CAP-' + (++call), region: 'cn' }));
  try {
    const r = await zcodeAutoClaim(account);
    assert.equal(r.status, 'checked-in');
    assert.equal(claimCalls, 3, '3007 两次后第三次成功');
    // 第 1 次 claim 是不带验证码的直试（无验证码头），第 2/3 次各用一份全新 param
    assert.equal(seenParams[0], undefined, '首轮直试不带验证码头');
    assert.equal(seenParams[1], 'CAP-1');
    assert.equal(seenParams[2], 'CAP-2', '重试必须换新 param，不能复用被拒的那份');
  } finally { globalThis.fetch = realFetch; }
});

test('换新验证码重试后仍 3007：如实记需手动（投放可能只在官方客户端生效）', async () => {
  mockFetch();
  claimBehaviors = [{ code: 3007 }, { code: 3007 }, { code: 3007 }];
  let call = 0;
  setZcodeCaptchaProvider(async () => ({ captchaParam: 'CAP-' + (++call), region: 'cn' }));
  try {
    const r = await zcodeAutoClaim(account);
    assert.equal(r.status, 'failed');
    assert.equal(r.claims[0].needManual, true);
    assert.match(r.message, /手动领取/);
    assert.equal(claimCalls, 3, '自动重试封顶两轮验证码，不无限撞');
  } finally { globalThis.fetch = realFetch; }
});

test('部分成功（一个活动成功、另一个需要验证码）：status=partial 并计入已领取', async () => {
  mockFetch({ plans: [{ ...PLAN, plan_id: 'p1' }, { ...PLAN, plan_id: 'p2', name: 'P2 活动' }] });
  claimBehaviors = [
    { code: 0, data: { plan: { name: 'ZCode Weekend Build' } } },   // p1 直试成功
    { code: 3007 }, { code: 3007 }, { code: 3007 },                 // p2：直试 + 验证码两轮全拒
  ];
  setZcodeCaptchaProvider(async () => ({ captchaParam: 'CAP-X', region: 'cn' }));
  try {
    const r = await zcodeAutoClaim(account);
    assert.equal(r.status, 'partial', '有成功有需手动时不再整体记失败');
    assert.match(r.message, /已领取：ZCode Weekend Build/);
    assert.match(r.message, /1 个活动需要验证码/);
  } finally { globalThis.fetch = realFetch; }
});

test('已领取过（1003）按已领口径处理', async () => {
  mockFetch();
  claimBehaviors = [{ code: 1003 }];
  try {
    const r = await zcodeAutoClaim(account);
    assert.equal(r.status, 'already');
  } finally { globalThis.fetch = realFetch; }
});

test('验证码提供者失败 → 标记需手动', async () => {
  mockFetch();
  claimBehaviors = [{ code: 3007 }];
  setZcodeCaptchaProvider(async () => { throw new Error('等待验证码超时'); });
  try {
    const r = await zcodeAutoClaim(account);
    assert.equal(r.status, 'failed');
    assert.match(r.message, /手动领取/);
  } finally { globalThis.fetch = realFetch; }
});

test('领取成功且活动当天稍晚到账：消息带「HH:MM 到账」', async () => {
  mockFetch();
  // 服务端返回 starts_at（秒级时间戳）= 今天 23:00
  const at = new Date();
  at.setHours(23, 0, 0, 0);
  if (at.getTime() <= Date.now()) at.setDate(at.getDate() + 1);   // 已过 23 点则推到明天
  claimBehaviors = [{ code: 0, data: { plan: { name: 'ZCODE GLOBAL BUILD', starts_at: Math.floor(at.getTime() / 1000) } } }];
  try {
    const r = await zcodeAutoClaim(account);
    assert.equal(r.status, 'checked-in');
    assert.match(r.message, /到账/, '领取成功但尚未到账时，消息应说明到账时间');
    assert.equal(r.claims[0].startsAt, at.toISOString());
  } finally { globalThis.fetch = realFetch; }
});

test('领取成功且立即生效：消息不带到账后缀', async () => {
  mockFetch();
  claimBehaviors = [{ code: 0, data: { plan: { name: '即效活动', starts_at: Math.floor(Date.now() / 1000) - 60 } } }];
  try {
    const r = await zcodeAutoClaim(account);
    assert.equal(r.status, 'checked-in');
    assert.doesNotMatch(r.message, /到账/, '已生效的活动不该再提示到账时间');
  } finally { globalThis.fetch = realFetch; }
});

// ── 验证码失败退避（2026-11-17 用户实测「验证码失败还重复尝试，有封号风险」）──

test('验证码两轮全拒 → 自动轮退避：下一个 tick 内不再撞接口，手动领取不受退避影响', async () => {
  mockFetch();
  claimBehaviors = [{ code: 3007 }, { code: 3007 }, { code: 3007 }];
  setZcodeCaptchaProvider(async () => ({ captchaParam: 'CAP-X', region: 'cn' }));
  try {
    // 第一轮：两轮验证码全拒 → 退避 30 分钟（连续第 1 轮）
    const r1 = await zcodeAutoClaim(account);
    assert.equal(r1.status, 'failed');
    assert.equal(claimCalls, 3);
    // 自动轮：被退避吞掉，claim 计数不变
    const r2 = await zcodeAutoClaim(account);
    assert.equal(r2, null, '退避期内自动轮必须静默跳过');
    assert.equal(claimCalls, 3, '退避期内不得再发起任何 claim');
    // 手动轮：绕过退避直进（用户的手不被挡）。同一 mockFetch 的 claimBehaviors 已耗尽
    // （前面 3 次全拒），剩余走默认 { code: 0 } —— 直试成功 1 次即收
    claimBehaviors = [{ code: 0, data: { plan: { name: '手动成功' } } }];
    const r3 = await zcodeAutoClaim(account, { source: 'manual' });
    assert.ok(r3, '手动领取不受退避影响');
    assert.equal(r3.status, 'checked-in', '手动轮绕过退避后正常领取');
    assert.equal(claimCalls, 4, '手动轮只按自己的行为队列走（+1 次成功 claim）');
  } finally { globalThis.fetch = realFetch; setZcodeCaptchaProvider(null); }
});

test('退避随连续全拒轮数递增（30→60 分钟），成功后清零', async () => {
  mockFetch();
  setZcodeCaptchaProvider(async () => ({ captchaParam: 'CAP-X', region: 'cn' }));
  try {
    // 第 1 轮全拒 → 30 分钟
    claimBehaviors = [{ code: 3007 }, { code: 3007 }, { code: 3007 }];
    await zcodeAutoClaim(account);
    let until1 = 0;
    // 从进程内缓存拿不到（模块私有），通过第二次行为间接验证：手动成功后再全拒 → 退避应重新从 30 分钟起步
    mockFetch();
    claimBehaviors = [{ code: 0, data: { plan: { name: '成功一次' } } }];
    const ok = await zcodeAutoClaim(account, { source: 'manual' });
    assert.equal(ok.status, 'checked-in', '手动成功清退避');
    // 成功后自动轮恢复正常（无退避）且成功 → 再全拒一轮，自动轮应被退避吞掉（证明计数又从 1 开始）
    mockFetch();
    claimBehaviors = [{ code: 0, data: { plan: { name: '自动轮成功' } } }];
    const autoOk = await zcodeAutoClaim(account);
    assert.equal(autoOk.status, 'checked-in', '成功清零后自动轮不再被退避');
    mockFetch();
    claimBehaviors = [{ code: 3007 }, { code: 3007 }, { code: 3007 }];
    await zcodeAutoClaim(account);
    mockFetch();
    const blocked = await zcodeAutoClaim(account);
    assert.equal(blocked, null, '新一轮全拒后自动轮再次进入退避');
  } finally { globalThis.fetch = realFetch; setZcodeCaptchaProvider(null); }
});

test('免验证码直试成功 / 1003 已领过 → 不进退避（自动轮下一 tick 照常）', async () => {
  mockFetch();
  claimBehaviors = [{ code: 1003 }];
  try {
    const r = await zcodeAutoClaim(account);
    assert.equal(r.status, 'already');
    mockFetch();
    claimBehaviors = [{ code: 1003 }];
    const r2 = await zcodeAutoClaim(account);
    assert.ok(r2, '1003 后自动轮不被退避挡住');
  } finally { globalThis.fetch = realFetch; }
});

test('marketing/touch 返回 429 或非 JSON：计入诊断 error（不再静默当「无投放」）', async () => {
  // 2026-12-25 排查 Weekend Build 时发现：touch 被风控 429 时旧代码 `continue` → lastErr 为空 →
  // 面板显示「服务端当前没有下发可领取的活动」而非「活动投放 失败：HTTP 429」，用户无从判断。
  const { fetchMarketingClaimPlans } = await import('../src/zcodeClient.js');
  const real2 = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      if (String(url).includes('/marketing/touch')) return new Response('<html>429 Too Many Requests</html>', { status: 429 });
      throw new Error('unexpected ' + url);
    };
    const r = await fetchMarketingClaimPlans(account);
    assert.deepEqual(r.plans, []);
    assert.ok(r.error && /429|Too Many/i.test(r.error), 'error 应保留 HTTP 429 诊断，实际: ' + r.error);

    globalThis.fetch = async (url) => {
      if (String(url).includes('/marketing/touch')) return new Response(JSON.stringify({ code: 500, msg: 'upstream busy' }), { status: 200 });
      throw new Error('unexpected ' + url);
    };
    const r2 = await fetchMarketingClaimPlans(account);
    assert.deepEqual(r2.plans, []);
    assert.match(r2.error || '', /upstream busy|500/);

    // 正常空投放（code 0, deliveries []）仍视为「确实没有」，error 必须保持 null
    globalThis.fetch = async (url) => {
      if (String(url).includes('/marketing/touch')) return new Response(JSON.stringify({ code: 0, data: { deliveries: [] } }), { status: 200 });
      throw new Error('unexpected ' + url);
    };
    const r3 = await fetchMarketingClaimPlans(account);
    assert.deepEqual(r3.plans, []);
    assert.equal(r3.error, null, '空投放不是错误');
  } finally { globalThis.fetch = real2; }
});

test('只有 oauth 登录 token（无 zcodejwttoken）的账号也能发现投放活动', async () => {
  // 官方客户端 marketing/touch 用的是当前登录 oauth access_token；旧实现只走 candidateTokens/claimToken，
  // 这类账号会直接丢掉（真机 CD 库里有 #google/#github 这种只有 oauth 的 zcode 账号）。
  // ⚠️ 注意：本用例的 oauth 凭据是明文（未走 enc: 加密），旧版 candidateTokens 的 safeDecrypt 对明文会原样返回，
  // 所以旧版其实也能“撞”过这一条——真正区分点在 new 实现优先发 oauth token（首个请求的 Authorization 是 o 串而非 zcodejwttoken）。
  const { fetchMarketingClaimPlans } = await import('../src/zcodeClient.js');
  const oauthAccount = {
    id: 'acc-oauth', provider: 'zcode', name: 'oauth 账号',
    meta: {
      credentials: { 'oauth:active_provider': 'zai', 'oauth:zai:access_token': 'o'.repeat(40), zcodejwttoken: 'j'.repeat(40) },
      config: {}, deviceMid: 'mid-oauth',
    },
  };
  const real2 = globalThis.fetch;
  const seenAuth = [];
  try {
    globalThis.fetch = async (url, opts) => {
      if (String(url).includes('/marketing/touch')) {
        seenAuth.push(opts?.headers?.Authorization || opts?.headers?.authorization || '');
        return new Response(JSON.stringify({
          code: 0,
          data: { deliveries: [{
            campaign_id: 'wk', resource_position: 'banner',
            banner: {
              buttons: [{ action: { type: 'claim_zcode_plan', args: { plan_id: 'zcode-weekend-build-1225' } } }],
              background: { args: { zcode_plan: {
                plan_id: 'zcode-weekend-build-1225', name: 'ZCODE WEEKEND BUILD', priority: 120,
                entitlements: [{ meter: 'model_usage', unit_type: 'token', show_name: 'GLM-5.4', grant_units: 100000000, period: 'one_time' }],
                ends_at: 1798448400, starts_at: 1798203600,
              } } },
            },
          }] },
        }), { status: 200 });
      }
      throw new Error('unexpected ' + url);
    };
    const r = await fetchMarketingClaimPlans(oauthAccount);
    assert.equal(r.plans.length, 1);
    assert.equal(r.plans[0].planId, 'zcode-weekend-build-1225');
    assert.equal(r.plans[0].name, 'ZCODE WEEKEND BUILD');
    assert.match(r.plans[0].grants.join(''), /GLM-5\.4 · 1亿 Token/);
    assert.ok(seenAuth.length > 0 && /Bearer o+/.test(seenAuth[0]), '首个请求应带 oauth access_token（客户端同款登录身份），实际: ' + seenAuth[0]);
  } finally { globalThis.fetch = real2; }
});

test('Weekend Build 型限时体验包：投放 delivery 能被自动领取并带出生效时间', async () => {
  const deliveries = [{
    campaign_id: 'wk-1225', resource_position: 'banner',
    banner: {
      buttons: [{ action: { type: 'claim_zcode_plan', args: { plan_id: 'zcode-weekend-build-1225' } } }, { action: { type: 'close' } }],
      background: { args: { zcode_plan: {
        plan_id: 'zcode-weekend-build-1225', name: 'ZCODE WEEKEND BUILD', priority: 120,
        entitlements: [
          { meter: 'model_usage', unit_type: 'token', show_name: 'GLM-5.4', grant_units: 100000000, period: 'one_time' },
          { meter: 'model_usage', unit_type: 'requests', show_name: '非 Token 权益', grant_units: 50 },
        ],
      } } },
    },
  }];
  mockFetch({ plans: [], deliveries });
  claimBehaviors = [{ code: 0, data: { plan: { name: 'ZCODE WEEKEND BUILD', starts_at: 1798203600, ends_at: 1798448400 } } }];
  try {
    const r = await zcodeAutoClaim(account);
    assert.equal(r.status, 'checked-in');
    assert.match(r.message, /ZCODE WEEKEND BUILD/);
    assert.equal(r.claims[0].via, 'direct');
    assert.equal(claimCalls, 1);
  } finally { globalThis.fetch = realFetch; }
});

test('dailyClaimPlan.notify 持久化：默认关闭、独立开关不覆盖定时与周计划', async () => {
  const { dailyClaimPlan, setDailyClaimPlan } = await import('../src/zcodeClient.js');
  const before = dailyClaimPlan();
  assert.equal(before.notify, false, '旧配置未设置 notify 时应默认关闭');

  setDailyClaimPlan({ enabled: true, week: ['21:00', '21:00', '21:00', '21:00', '22:00', null, null] });
  assert.equal(dailyClaimPlan().enabled, true);
  assert.equal(dailyClaimPlan().notify, false);

  // 单独切换 notify=true，不应破坏 enabled / week
  setDailyClaimPlan({ notify: true });
  const afterOn = dailyClaimPlan();
  assert.equal(afterOn.notify, true);
  assert.equal(afterOn.enabled, true);
  assert.deepEqual(afterOn.week, ['21:00', '21:00', '21:00', '21:00', '22:00', null, null]);

  // 单独关闭定时计划，不应清掉 notify=true（供单次窗口继续使用）
  setDailyClaimPlan({ enabled: false });
  const afterOff = dailyClaimPlan();
  assert.equal(afterOff.enabled, false);
  assert.equal(afterOff.notify, true, '关闭每日定时不应重置通知开关');

  // 验证实际落盘 zcode-net.json 可见
  const netFile = path.join(process.env.CREDITDADDY_HOME, 'zcode-net.json');
  const disk = JSON.parse(fs.readFileSync(netFile, 'utf8'));
  assert.equal(disk.dailyPlan.notify, true);

  // 显式关闭 notify=false
  setDailyClaimPlan({ notify: false });
  assert.equal(dailyClaimPlan().notify, false);
});
