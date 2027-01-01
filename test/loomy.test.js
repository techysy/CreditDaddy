import test from 'node:test';
import assert from 'node:assert/strict';
import { LOOMY_AUTH_CONFIG } from '../src/loomyAuth.js';
import { detectLoomy, readCredential } from '../src/loomyLocal.js';
import { productImpl } from '../src/providers.js';
import { TENROUTER_PROVIDER_MAP } from '../src/tenrouterAccounts.js';

test('Loomy 供应商产品线与同步配置', () => {
  assert.equal(typeof productImpl('loomy'), 'object');
  assert.equal(TENROUTER_PROVIDER_MAP.loomy, 'loomy');
});

test('Loomy 统一认证配置常量存在', () => {
  assert.equal(LOOMY_AUTH_CONFIG.baseUrl, 'https://account.xfinfr.com');
  assert.equal(LOOMY_AUTH_CONFIG.appId, 'GM3LOOMY');
  assert.ok(LOOMY_AUTH_CONFIG.accessKeyId);
  assert.ok(LOOMY_AUTH_CONFIG.accessKeySecret);
});

test('Loomy 本机探测（Windows 本地环境）', () => {
  const d = detectLoomy();
  assert.equal(typeof d.clientInstalled, 'boolean');
  assert.equal(typeof d.running, 'boolean');
  assert.equal(typeof d.signedIn, 'boolean');
});

test('Loomy 注册接口与身份校验已接入（新手机号一条龙）', async () => {
  const auth = await import('../src/loomyAuth.js');
  assert.equal(typeof auth.registerLoomyByPhone, 'function');
  assert.equal(typeof auth.fetchLoomyIdentity, 'function');
  // 参数校验先行：不合法手机号在出网前就拒绝
  await assert.rejects(() => auth.registerLoomyByPhone({ phone: '12345', code: '123456' }), /手机号格式/);
  await assert.rejects(() => auth.registerLoomyByPhone({ phone: '13100000000', code: '' }), /验证码/);
});

test('Loomy 积分口径：normalizePointsBalance 映射永久/每日赠送（records V1 真实字段）', async () => {
  const { normalizePointsBalance } = await import('../src/loomyClient.js');
  // 客户端 records 响应 data.data 实际字段：balance / dailyBalance / dailyLimitPoints / dailyConsumedPoints
  const q = normalizePointsBalance({ data: { balance: 10500, dailyBalance: 3506, dailyLimitPoints: 5000, dailyConsumedPoints: 1494, list: [], total: 0 } });
  assert.equal(q.unit, '积分');
  assert.equal(q.remaining, 14006);
  // 总额是容量口径（永久 + 每日上限），进度条才有 used 段；remaining 是余额口径
  assert.equal(q.total, 15500);
  assert.equal(q.used, 1494);
  const names = q.parts.map((p) => p.name);
  assert.ok(names.includes('永久积分'));
  assert.ok(names.includes('每日赠送积分'));
  const daily = q.parts.find((p) => p.name === '每日赠送积分');
  assert.equal(daily.remaining, 3506);
  assert.equal(daily.used, 1494);
  assert.equal(daily.recurring, true);
  // 旧字段别名仍兼容
  const legacy = normalizePointsBalance({ data: { permanentPoints: 100, dailyPoints: 40, dailyLimit: 500 } });
  assert.equal(legacy.remaining, 140);
  // 空数据 → empty 口径（绝不再拿模型数量冒充积分）
  const empty = normalizePointsBalance({ data: {} });
  assert.equal(empty.empty, true);
});

test('#42：dailyConsumedPoints=0 如实直读——不再倒推出幻影「已用」', async () => {
  const { normalizePointsBalance } = await import('../src/loomyClient.js');
  const q = normalizePointsBalance({ data: { balance: 100, dailyBalance: 3000, dailyConsumedPoints: 0, dailyLimitPoints: 5000 } });
  const daily = q.parts.find((p) => p.name === '每日赠送积分');
  assert.equal(daily.used, 0, '服务端如实上报 0 消耗，不得回退成 5000-3000=2000');
  assert.equal(daily.remaining, 3000);
  assert.equal(q.used, 0, '顶层已用同口径');
  assert.equal(q.remaining, 3100);
  // 缺字段时仍按 dailyLimit - daily 倒推（旧路径不变）
  const q2 = normalizePointsBalance({ data: { balance: 10500, dailyBalance: 3506, dailyLimitPoints: 5000 } });
  assert.equal(q2.parts.find((p) => p.name === '每日赠送积分').used, 1494);
});

test('Loomy 2.0 积分口径：normalizePointsBalance 支持 Workspace points-summary（已签到 / 待签到 / 未开启）', async () => {
  const { normalizePointsBalance } = await import('../src/loomyClient.js');
  const claimed = normalizePointsBalance({
    permanent: 22107,
    daily: 5000,
    dailyCheckIn: { status: 'claimed', amount: 5000, businessDate: '2026-12-08', resetsAt: '2026-12-08T16:00:00.000Z' },
  });
  assert.equal(claimed.remaining, 27107);
  assert.equal(claimed.total, 27107);
  assert.equal(claimed.used, 0);
  assert.equal(claimed.checkin.done, true);
  assert.equal(claimed.parts.find((p) => p.name === '永久积分').remaining, 22107);
  assert.equal(claimed.parts.find((p) => p.name === '每日赠送积分').remaining, 5000);
  // 每日赠送是每日刷新的额度，行上不该再挂具体「重置时间」（看着像到期，误导）；
  // 但 checkin.resetsAt 仍保留给签到调度用
  assert.equal(claimed.parts.find((p) => p.name === '每日赠送积分').expiresAt, null);
  assert.equal(claimed.checkin.resetsAt, '2026-12-08T16:00:00.000Z');

  // 未签到且每日积分 0：不倒推出「已用 5000」幻影进度条
  const available = normalizePointsBalance({
    permanent: 22107,
    daily: 0,
    dailyCheckIn: { status: 'available', amount: 5000, businessDate: '2026-12-08', resetsAt: '2026-12-08T16:00:00.000Z' },
  });
  assert.equal(available.remaining, 22107);
  assert.equal(available.used, 0);
  assert.equal(available.checkin.done, false);
  assert.equal(available.checkin.status, 'available');
  assert.equal(available.parts.some((p) => p.name === '每日赠送积分'), false);
});

test('Loomy 2.0 积分查询：Workspace auth/points-summary 主路径及未建档 first-login 重试', async () => {
  const { fetchLoomyPoints } = await import('../src/loomyClient.js');
  const calls = [];
  const realFetch = globalThis.fetch;
  let sumCount = 0;
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    calls.push({ url: u, method: opts.method || 'GET', headers: opts.headers || {} });
    if (u.includes('/api/workspace/auth/points-summary')) {
      sumCount++;
      if (sumCount === 1) {
        return new Response(JSON.stringify({ success: true, data: { permanent: null, daily: null } }));
      }
      return new Response(JSON.stringify({
        success: true,
        data: {
          permanent: 1000,
          daily: 5000,
          dailyCheckIn: { status: 'claimed', amount: 5000, businessDate: '2026-12-08', resetsAt: '2026-12-08T16:00:00.000Z' },
        },
      }));
    }
    if (u.includes('/api/workspace/points/first-login')) {
      return new Response(JSON.stringify({ success: true, data: { alreadyProcessed: false } }));
    }
    throw new Error('unexpected url ' + u);
  };
  try {
    const q = await fetchLoomyPoints({ token: 'sess-v2', meta: {} });
    assert.equal(q.remaining, 6000);
    assert.equal(calls.filter((c) => c.url.includes('/api/workspace/points/first-login')).length, 1);
    assert.equal(calls[0].headers['X-Loomy-Client'], 'loomy-desktop/2.0.0');
  } finally { globalThis.fetch = realFetch; }
});

test('Loomy 积分查询（V1 兼容兜底）：records 直接成功时只打一次接口', async () => {
  const { fetchLoomyPoints } = await import('../src/loomyClient.js');
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method || 'GET' });
    if (String(url).includes('/api/v1/points/records')) {
      return new Response(JSON.stringify({ code: '000000', desc: '成功', data: { balance: 10500, dailyBalance: 3506, dailyLimitPoints: 5000, dailyConsumedPoints: 1494, list: [], total: 0 } }));
    }
    throw new Error('unexpected url ' + url);
  };
  try {
    const q = await fetchLoomyPoints({ token: 'sess-x', meta: { pointsBaseUrl: 'https://loomyad.xunfei.cn' } });
    assert.equal(q.remaining, 14006);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.includes('/api/v1/points/records?pageNo=1&pageSize=1&recordType=all'));
    assert.equal(calls[0].method, 'GET');
  } finally { globalThis.fetch = realFetch; }
});

test('Loomy 积分查询（V1 兼容兜底）：100002 时按客户端协议补 first-login 后重试', async () => {
  const { fetchLoomyPoints } = await import('../src/loomyClient.js');
  const calls = [];
  const realFetch = globalThis.fetch;
  let recordsCount = 0;
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    calls.push({ url: u, method: opts.method || 'GET' });
    if (u.includes('/api/v1/points/records')) {
      recordsCount++;
      if (recordsCount === 1) return new Response(JSON.stringify({ code: '100002', desc: '未登录或登录已失效' }));
      return new Response(JSON.stringify({ code: '000000', desc: '成功', data: { balance: 800, dailyBalance: 0, dailyLimitPoints: 5000, list: [], total: 0 } }));
    }
    if (u.includes('/api/v1/points/first-login')) {
      assert.equal(opts.method, 'POST');
      return new Response(JSON.stringify({ code: '000000', desc: '成功', data: {} }));
    }
    throw new Error('unexpected url ' + u);
  };
  try {
    const q = await fetchLoomyPoints({ token: 'sess-x', meta: { pointsBaseUrl: 'https://loomyad.xunfei.cn' } });
    assert.equal(q.parts.find((p) => p.name === '永久积分').remaining, 800);
    assert.equal(q.parts.find((p) => p.name === '每日赠送积分').remaining, 0);
    assert.ok(calls.some((c) => c.url.includes('/api/v1/points/first-login')), '应补调 first-login 初始化');
  } finally { globalThis.fetch = realFetch; }
});

test('Loomy 2.0 手动每日签到（checkinLoomy）：状态门控、领取成功、已签到、风控验证码与跨日重试', async () => {
  const { checkinLoomy } = await import('../src/loomyClient.js');
  const realFetch = globalThis.fetch;
  try {
    // 1) available → POST daily-check-in → checked-in (+5000)
    let phase = 0;
    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/api/workspace/auth/points-summary')) {
        phase++;
        return new Response(JSON.stringify({
          success: true,
          data: phase === 1
            ? { permanent: 2000, daily: 0, dailyCheckIn: { status: 'available', amount: 5000, businessDate: '2026-12-08', resetsAt: '2026-12-08T16:00:00.000Z' } }
            : { permanent: 2000, daily: 5000, dailyCheckIn: { status: 'claimed', amount: 5000, businessDate: '2026-12-08', resetsAt: '2026-12-08T16:00:00.000Z' } },
        }));
      }
      if (u.includes('/api/workspace/points/daily-check-in')) {
        assert.equal(opts.method, 'POST');
        assert.equal(JSON.parse(opts.body).businessDate, '2026-12-08');
        return new Response(JSON.stringify({
          success: true,
          data: { dailyCheckIn: { status: 'claimed', amount: 5000, businessDate: '2026-12-08', resetsAt: '2026-12-08T16:00:00.000Z' } },
        }));
      }
      throw new Error('unexpected ' + u);
    };
    const r1 = await checkinLoomy({ token: 'tok-1' });
    assert.equal(r1.status, 'checked-in');
    assert.equal(r1.claimedAmount, 5000);
    assert.equal(r1.balanceAfter, 7000);

    // 2) claimed → already（不打 POST）
    let postHit = false;
    globalThis.fetch = async (url, opts = {}) => {
      if ((opts.method || 'GET') === 'POST') postHit = true;
      return new Response(JSON.stringify({
        success: true,
        data: { permanent: 2000, daily: 5000, dailyCheckIn: { status: 'claimed', amount: 5000, businessDate: '2026-12-08', resetsAt: '2026-12-08T16:00:00.000Z' } },
      }));
    };
    const r2 = await checkinLoomy({ token: 'tok-1' });
    assert.equal(r2.status, 'already');
    assert.equal(postHit, false);

    // 3) FREE_REWARD_VERIFICATION_REQUIRED → limited + needVerify + 引导在客户端内手动完成安全验证后刷新同步
    globalThis.fetch = async (url) => {
      if (String(url).includes('points-summary')) {
        return new Response(JSON.stringify({
          success: true,
          data: { permanent: 0, daily: 0, dailyCheckIn: { status: 'available', amount: 5000, businessDate: '2026-12-08', resetsAt: '2026-12-08T16:00:00.000Z' } },
        }));
      }
      return new Response(JSON.stringify({ success: false, code: 'FREE_REWARD_VERIFICATION_REQUIRED', error: '需人机验证' }), { status: 409 });
    };
    const r3 = await checkinLoomy({ token: 'tok-1' });
    assert.equal(r3.status, 'limited');
    assert.equal(r3.needVerify, true);
    assert.equal(r3.riskBlocked, false);
    assert.equal(r3.claimState.status, 'available');
    assert.match(r3.message, /安全验证/);

    // 4) 401 UNAUTHENTICATED → authExpired
    globalThis.fetch = async () => new Response(JSON.stringify({ success: false, code: 'UNAUTHENTICATED', error: '请先登录' }), { status: 401 });
    const r4 = await checkinLoomy({ token: 'tok-1' });
    assert.equal(r4.status, 'failed');
    assert.equal(r4.authExpired, true);
  } finally { globalThis.fetch = realFetch; }
});

test('Loomy 2.0 签到挂点：providers.js 与 panel.html CHECKIN_PRODUCTS 均已接入', async () => {
  const fs = await import('node:fs');
  const impl = productImpl('loomy');
  assert.equal(typeof impl.checkin, 'function');
  const panel = fs.readFileSync(new URL('../src/panel.html', import.meta.url), 'utf8');
  const m = panel.match(/const CHECKIN_PRODUCTS = new Set\(\[([^\]]+)\]\)/);
  assert.ok(m && /'loomy'/.test(m[1]), 'panel.html CHECKIN_PRODUCTS 必须包含 loomy');
});

test('ZCode 不再依赖硬编码活动 ID——兜底清单必须为空', async () => {
  // 2026-11-04 定论：活动 ID 会换代（1102 → gb-1104），硬编码必然过期，
  // 正确来源是 marketing/touch 的 deliveries（见 fetchMarketingClaimPlans）。
  // 这条用例防止有人再把 planId 写回清单里。
  const { ZCODE_KNOWN_CLAIM_PLANS } = await import('../src/zcodeClient.js');
  assert.ok(Array.isArray(ZCODE_KNOWN_CLAIM_PLANS), '必须是数组');
  assert.equal(ZCODE_KNOWN_CLAIM_PLANS.length, 0, '不得再硬编码任何活动 ID');
});

test('marketing/touch 投放解析：递归收集 claim_zcode_plan 的 plan_id 与权益', async () => {
  // 直接测解析器（网络层用 node:http，globalThis.fetch 的 mock 覆盖不到，故不做端到端 mock）
  const { collectClaimActions, collectPlanMeta } = await import('../src/zcodeClient.js');
  const delivery = {
    campaign_id: 'c1', resource_position: 'banner',
    banner: {
      buttons: [
        { action: { type: 'close' } },
        { action: { type: 'claim_zcode_plan', args: { plan_id: 'zcode-v3-start-plan-gb-1104' } } },
      ],
      background: { args: { zcode_plan: {
        plan_id: 'zcode-v3-start-plan-gb-1104', name: 'ZCODE GLOBAL BUILD', priority: 111,
        // 2026-12 起按客户端同款口径只认 meter==='model_usage'（按次额度不算 Token）
        entitlements: [{ show_name: 'GLM-5.3-Flash', grant_units: 300000000, period: 'one_time', meter: 'model_usage' }],
      } } },
    },
    success_popup: {
      hero: { args: { zcode_plan: { plan_id: 'zcode-v3-start-plan-gb-1104', name: 'ZCODE GLOBAL BUILD' } } },
    },
  };
  const ids = new Set();
  const metas = new Map();
  collectClaimActions(delivery, ids);
  collectPlanMeta(delivery, metas);
  assert.deepEqual([...ids], ['zcode-v3-start-plan-gb-1104'], '应递归找到 claim_zcode_plan 的 plan_id');
  const meta = metas.get('zcode-v3-start-plan-gb-1104');
  assert.ok(meta, '应收集到 zcode_plan 元数据');
  assert.equal(meta.name, 'ZCODE GLOBAL BUILD');
  assert.ok(meta.grants.join('').includes('GLM-5.3-Flash'), '应带出权益名称');
  assert.ok(meta.grants.join('').includes('亿'), '应把 3 亿 token 格式化');
});

test('Loomy 邀请码：激活状态映射 + 绑定参数校验与成功路径', async () => {
  const { fetchLoomyActivation, bindLoomyInviteCode } = await import('../src/loomyClient.js');
  await assert.rejects(() => bindLoomyInviteCode({ token: 'x', meta: {} }, '   '), /缺少邀请码/);
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    calls.push({ u, m: opts.method || 'GET', b: opts.body });
    if (u.includes('/api/v1/points/activation')) {
      if ((opts.method || 'GET') === 'GET') return new Response(JSON.stringify({ code: '000000', desc: '成功', data: { activated: false } }));
      return new Response(JSON.stringify({ code: '000000', desc: '成功', data: {} }));
    }
    throw new Error('unexpected ' + u);
  };
  try {
    const st = await fetchLoomyActivation({ token: 's', meta: {} });
    assert.deepEqual(st, { activated: false, appliedInvitationCode: null });
    const r = await bindLoomyInviteCode({ token: 's', meta: {} }, '  8yzch5 ');
    assert.equal(r.bound, true);
    const posted = calls.find((c) => c.m === 'POST');
    assert.equal(JSON.parse(posted.b).inviteCode, '8yzch5', 'trim 但不改大小写');
    globalThis.fetch = async () => new Response(JSON.stringify({ code: '000000', desc: '成功', data: { activated: true, appliedInvitationCode: '8YZCH5' } }));
    const st2 = await fetchLoomyActivation({ token: 's', meta: {} });
    assert.equal(st2.activated, true);
    assert.equal(st2.appliedInvitationCode, '8YZCH5');
  } finally { globalThis.fetch = realFetch; }
});

test('Loomy 账号支持切换（canSwitch）', async () => {
  const { publicAccount } = await import('../src/store.js');
  const view = publicAccount({ provider: 'loomy', token: 'x'.repeat(20), meta: { phone: '13100003656' } });
  assert.equal(view.canSwitch, true);
});

test('currentLoomyUid 读凭据 userid——面板「客户端当前」徽章按 uid 比对', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { currentLoomyUid } = await import('../src/loomyLocal.js');
  const fixture = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'loomy-uid-')), 'auth-session.json');
  fs.writeFileSync(fixture, JSON.stringify({ session: 's'.repeat(32), userid: '261030162018707426', phone: '13100003656', updatedAt: 1 }));
  const prev = process.env.LOOMY_CREDENTIAL_FILE;
  process.env.LOOMY_CREDENTIAL_FILE = fixture;
  try {
    assert.equal(currentLoomyUid(), '261030162018707426');
    fs.writeFileSync(fixture, JSON.stringify({ session: 's'.repeat(32) }));
    assert.equal(currentLoomyUid(), null, '缺 userid 时应返回 null（徽章退化为不亮而不是误亮）');
  } finally {
    if (prev === undefined) delete process.env.LOOMY_CREDENTIAL_FILE; else process.env.LOOMY_CREDENTIAL_FILE = prev;
    fs.rmSync(path.dirname(fixture), { recursive: true, force: true });
  }
});

test('hardSwitchLoomy：写入凭据并复核落定；已活跃时不动文件', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { hardSwitchLoomy, readCredential } = await import('../src/loomyLocal.js');
  const fixture = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'loomy-sw-')), 'auth-session.json');
  fs.writeFileSync(fixture, JSON.stringify({ session: 'a'.repeat(32), userid: 'uid-a', phone: '13100003656', updatedAt: 1 }));
  const prev = process.env.LOOMY_CREDENTIAL_FILE;
  process.env.LOOMY_CREDENTIAL_FILE = fixture;
  try {
    const r = await hardSwitchLoomy({ token: 'b'.repeat(32), uid: 'uid-b', meta: { phone: '18700009058' } }, { requireClient: false });
    assert.equal(r.switched, true);
    assert.equal(r.verified, true, '写入后延时复核应落定（无回写者时一次通过）');
    assert.equal(readCredential().session, 'b'.repeat(32));
    assert.equal(readCredential().userid, 'uid-b');
    const again = await hardSwitchLoomy({ token: 'b'.repeat(32), uid: 'uid-b' }, { requireClient: false });
    assert.equal(again.alreadyActive, true);
    assert.equal(again.switched, false);
  } finally {
    if (prev === undefined) delete process.env.LOOMY_CREDENTIAL_FILE; else process.env.LOOMY_CREDENTIAL_FILE = prev;
    fs.rmSync(path.dirname(fixture), { recursive: true, force: true });
  }
});

test('hardSwitchLoomy：凭据文件缺失（客户端内退出登录清空）也能直接写入目标账号', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { hardSwitchLoomy, readCredential } = await import('../src/loomyLocal.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomy-sw-empty-'));
  const fixture = path.join(dir, 'auth-session.json');   // 故意不存在
  const prev = process.env.LOOMY_CREDENTIAL_FILE;
  process.env.LOOMY_CREDENTIAL_FILE = fixture;
  try {
    const r = await hardSwitchLoomy({ token: 'c'.repeat(32), uid: 'uid-c', meta: { phone: '18700009058' } }, { requireClient: false });
    assert.equal(r.switched, true);
    assert.equal(r.verified, true);
    assert.equal(readCredential().session, 'c'.repeat(32));
    assert.equal(readCredential().userid, 'uid-c');
    assert.equal(readCredential().phone, '18700009058');
  } finally {
    if (prev === undefined) delete process.env.LOOMY_CREDENTIAL_FILE; else process.env.LOOMY_CREDENTIAL_FILE = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hardSwitchLoomy：目标无 uid 拒绝切换——绝不借用旧凭据的 userid 配新 session', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { hardSwitchLoomy, readCredential } = await import('../src/loomyLocal.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomy-sw-nouid-'));
  const fixture = path.join(dir, 'auth-session.json');
  fs.writeFileSync(fixture, JSON.stringify({ session: 'a'.repeat(32), userid: 'uid-a', phone: '13100003656', updatedAt: 1 }));
  const prev = process.env.LOOMY_CREDENTIAL_FILE;
  process.env.LOOMY_CREDENTIAL_FILE = fixture;
  try {
    await assert.rejects(
      () => hardSwitchLoomy({ token: 'd'.repeat(32), meta: {} }, { requireClient: false }),
      /缺少 userid/);
    // 复核失败路径不得留下半写凭据：旧身份必须原样
    assert.equal(readCredential().session, 'a'.repeat(32));
    assert.equal(readCredential().userid, 'uid-a');
  } finally {
    if (prev === undefined) delete process.env.LOOMY_CREDENTIAL_FILE; else process.env.LOOMY_CREDENTIAL_FILE = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hardSwitchLoomy：未装客户端时报 LOOMY_NOT_INSTALLED 而非假成功', async () => {
  const { hardSwitchLoomy, candidateClientPath } = await import('../src/loomyLocal.js');
  if (candidateClientPath()) return;   // 本机真有客户端（开发机常态）：守卫不触发，跳过本用例
  await assert.rejects(
    () => hardSwitchLoomy({ token: 'e'.repeat(32), uid: 'uid-e' }, { requireClient: true }),
    (e) => e.loomyNotInstalled === true);
});

test('Loomy 2.0 本机导入：读取 ~/.loomy 加密 session.enc + profile.json + device-id', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { detectLoomy, currentLoomyUid, liveToAccount, _setCodecForTests } = await import('../src/loomyLocal.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomy-v2-'));
  const prevV2 = process.env.LOOMY_V2_DATA_DIR;
  const prevCred = process.env.LOOMY_CREDENTIAL_FILE;
  delete process.env.LOOMY_CREDENTIAL_FILE;
  process.env.LOOMY_V2_DATA_DIR = dir;
  _setCodecForTests({
    decrypt: (buf) => buf.toString('utf8'),
  });
  try {
    fs.mkdirSync(path.join(dir, 'Cache', 'official-models'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'Cache', 'auth'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'device-id'), 'dev-loomy-v2-123');
    fs.writeFileSync(path.join(dir, 'Cache', 'auth', 'profile.json'), JSON.stringify({
      version: 2,
      account: { userId: '261030162018707426', serviceUrl: 'https://loomy.xunfei.cn' },
      identity: { maskedPhone: '131****3656' },
      profile: { nickname: '测试用户' },
    }));
    const expMs = Date.now() + 14 * 86400e3;
    fs.writeFileSync(path.join(dir, 'Cache', 'official-models', 'session.enc'), JSON.stringify({
      version: 2,
      account: { userId: '261030162018707426', serviceUrl: 'https://loomy.xunfei.cn' },
      checkedAt: Date.now(),
      value: {
        userId: '261030162018707426',
        session: 's'.repeat(32),
        baseUrl: 'https://loomyad.xunfei.cn/api/v1',
        expiresAt: expMs,
      },
    }));

    const det = detectLoomy();
    assert.equal(det.isV2, true);
    assert.equal(det.signedIn, true);
    assert.equal(det.credential.userid, '261030162018707426');
    assert.equal(currentLoomyUid(), '261030162018707426');

    const acc = await liveToAccount();
    assert.equal(acc.provider, 'loomy');
    assert.equal(acc.token, 's'.repeat(32));
    assert.equal(acc.uid, '261030162018707426');
    assert.equal(acc.name, 'Loomy (测试用户)');
    assert.equal(acc.meta.loomyVersion, 2);
    assert.equal(acc.meta.deviceId, 'dev-loomy-v2-123');
    assert.equal(acc.meta.maskedPhone, '131****3656');
  } finally {
    _setCodecForTests(null);
    if (prevV2 === undefined) delete process.env.LOOMY_V2_DATA_DIR; else process.env.LOOMY_V2_DATA_DIR = prevV2;
    if (prevCred !== undefined) process.env.LOOMY_CREDENTIAL_FILE = prevCred;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Loomy 签到徽章日界：/api/status 的 todayByProduct.loomy 与签到落库同源', async () => {
  // 面板按 todayByProduct[product] 比对徽章；缺键时回退 state.today（Qoder 的 10 点界），
  // 而签到轮按 dayKey(now, 'loomy') 落库（0 点界）——每天 0–10 点徽章翻不成「今日已领」。
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

  // 静态交叉核对：面板会按 todayByProduct[product] 比对徽章的每个产品，daemon 都必须有键
  const panel = fs.readFileSync(path.join(root, 'src/panel.html'), 'utf8');
  const daemonSrc = fs.readFileSync(path.join(root, 'src/daemon.js'), 'utf8');
  const setOf = (name) => {
    const m = new RegExp(`const ${name} = new Set\\(\\[([^\\]]*)\\]\\)`).exec(panel);
    assert.ok(m, `panel.html 里找不到 ${name}`);
    return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
  };
  const block = /todayByProduct:\s*\{([\s\S]*?)\n\s*\},/.exec(daemonSrc);
  assert.ok(block, 'daemon.js 里找不到 todayByProduct');
  const keys = new Set([...block[1].matchAll(/^\s*([a-z]+):\s*dayKey\(/gm)].map((x) => x[1]));
  for (const prod of [...setOf('CHECKIN_PRODUCTS'), ...setOf('FREE_CHECKIN_SITES')]) {
    assert.ok(keys.has(prod), `todayByProduct 缺 ${prod} 键——面板会回退 Qoder 的 10 点日界，0–10 点徽章翻不成「今日已领」`);
  }

  // 动态核对：/api/status 真的回这个键，且与签到轮落库同源
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'creditdaddy-loomy-daykey-'));
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ panelKey: '', panelKeyHash: '' }));
  fs.writeFileSync(path.join(home, 'accounts.json'), '[]');
  const savedHome = process.env.CREDITDADDY_HOME;
  process.env.CREDITDADDY_HOME = home;
  try {
    const { dayKey } = await import('../src/checkin.js');
    const daemon = await import('../src/daemon.js');
    const { server, port } = await daemon.startDaemon(0, '127.0.0.1');
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/status`);
      const status = await res.json();
      assert.equal(status.todayByProduct.loomy, dayKey(Date.now(), 'loomy'), 'Loomy 日界必须与签到轮落库同源');
      assert.equal(status.todayByProduct.qoder, dayKey(Date.now(), 'qoder'));
    } finally { server.close(); }
  } finally {
    if (savedHome === undefined) delete process.env.CREDITDADDY_HOME; else process.env.CREDITDADDY_HOME = savedHome;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('Loomy 2.0 切号：读取与写回 loomy_web_session / profile.json / session.enc 并支持已活跃跳过与缺会话拦截', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const crypto = await import('node:crypto');
  const { DatabaseSync } = await import('node:sqlite');
  const {
    liveToAccount, hardSwitchLoomy, currentLoomyUid, readV2WebSession, readV2Credential,
    encryptV2CookieValue, _setCodecForTests, _setMasterKeyForTests,
  } = await import('../src/loomyLocal.js');
  const { publicAccount } = await import('../src/store.js');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomy-v2-sw-'));
  const prevV2 = process.env.LOOMY_V2_DATA_DIR;
  const prevCred = process.env.LOOMY_CREDENTIAL_FILE;
  delete process.env.LOOMY_CREDENTIAL_FILE;
  process.env.LOOMY_V2_DATA_DIR = dir;

  const masterKey = crypto.randomBytes(32);
  _setMasterKeyForTests(masterKey);
  _setCodecForTests({
    decrypt: (buf) => buf.toString('utf8'),
    encrypt: (txt) => Buffer.from(txt, 'utf8'),
  });

  try {
    const cookiesDir = path.join(dir, 'Partitions', 'loomy-auth', 'Network');
    fs.mkdirSync(cookiesDir, { recursive: true });
    fs.mkdirSync(path.join(dir, 'Cache', 'official-models'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'Cache', 'auth'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'device-id'), 'dev-v2-test');

    // 初始化 Loomy 2.0 Chromium Cookies 表结构（账号 A）
    const cookiesPath = path.join(cookiesDir, 'Cookies');
    const db = new DatabaseSync(cookiesPath);
    db.exec(`
      CREATE TABLE cookies(
        creation_utc INTEGER NOT NULL, host_key TEXT NOT NULL, top_frame_site_key TEXT NOT NULL,
        name TEXT NOT NULL, value TEXT NOT NULL, encrypted_value BLOB NOT NULL,
        path TEXT NOT NULL, expires_utc INTEGER NOT NULL, is_secure INTEGER NOT NULL,
        is_httponly INTEGER NOT NULL, last_access_utc INTEGER NOT NULL, has_expires INTEGER NOT NULL,
        is_persistent INTEGER NOT NULL, priority INTEGER NOT NULL, samesite INTEGER NOT NULL,
        source_scheme INTEGER NOT NULL, source_port INTEGER NOT NULL, last_update_utc INTEGER NOT NULL,
        source_type INTEGER NOT NULL, has_cross_site_ancestor INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX cookies_unique_index ON cookies(host_key, top_frame_site_key, has_cross_site_ancestor, name, path, source_scheme, source_port);
    `);
    const nowWin = BigInt(Date.now()) * 1000n + 11644473600000000n;
    const expWin = nowWin + 30n * 86400n * 1000000n;
    const encA = encryptV2CookieValue('web-cookie-A', 'loomy.xunfei.cn', masterKey);
    db.prepare(`
      INSERT INTO cookies VALUES (?, 'loomy.xunfei.cn', '', 'loomy_web_session', '', ?, '/', ?, 1, 1, ?, 1, 1, 1, 1, 2, 443, ?, 1, 1)
    `).run(nowWin, encA, expWin, nowWin, nowWin);
    db.close();

    fs.writeFileSync(path.join(dir, 'Cache', 'auth', 'profile.json'), JSON.stringify({
      version: 1,
      account: { userId: 'uid-A' },
      identity: { maskedPhone: '131****0001' },
      profile: { nickname: '账号A' },
    }));
    fs.writeFileSync(path.join(dir, 'Cache', 'official-models', 'session.enc'), JSON.stringify({
      version: 2,
      account: { userId: 'uid-A' },
      value: { userId: 'uid-A', session: 'sess-A', expiresAt: Date.now() + 86400e3 },
    }));
    fs.writeFileSync(path.join(dir, 'Cache', 'official-models', 'models.json'), '[]');
    fs.writeFileSync(path.join(dir, 'Cache', 'auth', 'avatar.json'), '{}');

    // 1) liveToAccount 同时捕获 session.enc 与加密 cookie loomy_web_session
    const accA = await liveToAccount();
    assert.equal(accA.uid, 'uid-A');
    assert.equal(accA.meta.loomyWebSession.cookie, 'web-cookie-A');
    assert.equal(accA.meta.loomyWebSession.hostKey, 'loomy.xunfei.cn');
    const pubA = publicAccount(accA);
    assert.equal(pubA.hasLoomyWebSession, true);
    assert.equal(JSON.stringify(pubA).includes('web-cookie-A'), false, 'publicAccount 绝不下发网页 Cookie 明文');

    // 2) 缺 loomyWebSession 的账号（如短信直登）被明确拒绝
    await assert.rejects(
      () => hardSwitchLoomy({ provider: 'loomy', token: 'sess-sms', uid: 'uid-sms', meta: {} }, { requireClient: false }),
      (e) => e.loomyNeedWebSession === true
    );

    // 3) 切到账号 B（含新 loomyWebSession），应写入 Cookies / profile.json / session.enc 并清缓存
    const accB = {
      provider: 'loomy',
      token: 'sess-B',
      uid: 'uid-B',
      expiresAt: new Date(Date.now() + 7 * 86400e3).toISOString(),
      meta: {
        maskedPhone: '188****0002',
        nickname: '账号B',
        loomyWebSession: {
          cookie: 'web-cookie-B',
          hostKey: 'loomy.xunfei.cn',
          expiresUtc: String(expWin + 86400n * 1000000n),
        },
      },
    };
    const resB = await hardSwitchLoomy(accB, { requireClient: false });
    assert.equal(resB.switched, true);
    assert.equal(resB.verified, true);
    assert.equal(currentLoomyUid(), 'uid-B');
    assert.equal((await readV2WebSession()).cookie, 'web-cookie-B');
    assert.equal((await readV2Credential()).session, 'sess-B');
    assert.equal(fs.existsSync(path.join(dir, 'Cache', 'official-models', 'models.json')), false, '切换后应清理旧模型缓存');
    assert.equal(fs.existsSync(path.join(dir, 'Cache', 'auth', 'avatar.json')), false, '切换后应清理旧头像缓存');

    // 4) 已是账号 B 时再次切换 → alreadyActive: true
    const again = await hardSwitchLoomy(accB, { requireClient: false });
    assert.equal(again.alreadyActive, true);
    assert.equal(again.switched, false);

    // 5) 微信扫码入库形态的 meta（daemon 只写 cookie + capturedAt，没有 hostKey / expiresUtc）也能切入
    const accC = {
      provider: 'loomy',
      token: 'sess-C',
      uid: 'uid-C',
      meta: { loomyVersion: 2, loomyWebSession: { cookie: 'web-cookie-C', capturedAt: new Date().toISOString() } },
    };
    const resC = await hardSwitchLoomy(accC, { requireClient: false });
    assert.equal(resC.switched, true);
    assert.equal(resC.verified, true);
    assert.equal((await readV2WebSession()).cookie, 'web-cookie-C');
    assert.equal((await readV2WebSession()).hostKey, 'loomy.xunfei.cn', '缺 hostKey 时落到默认官网域');
  } finally {
    _setMasterKeyForTests(null);
    _setCodecForTests(null);
    if (prevV2 === undefined) delete process.env.LOOMY_V2_DATA_DIR; else process.env.LOOMY_V2_DATA_DIR = prevV2;
    if (prevCred !== undefined) process.env.LOOMY_CREDENTIAL_FILE = prevCred;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('面板短信直登（issue #93）：Loomy 与 AutoClaw 连续登录成功后按钮必须复位且清理状态', async () => {
  const fs = await import('node:fs');
  const vm = await import('node:vm');
  const html = fs.readFileSync(new URL('../src/panel.html', import.meta.url), 'utf8');

  const startMark = '// ── 讯飞 Loomy 手机号直登 ──';
  const endMark = '// ── AutoClaw 国内版（+86）短信直登';
  const loomyStart = html.indexOf(startMark);
  const acStart = html.indexOf(endMark);
  const acEnd = html.indexOf('// Qoder 卡片徽章：', acStart);
  assert.ok(loomyStart >= 0 && acStart > loomyStart && acEnd > acStart, '未找到短信直登脚本段');

  // 只截取两段短信直登代码块（跳过中间的微信扫码段）
  const loomyBlock = html.slice(loomyStart, html.indexOf('// 回填写码：', loomyStart));
  const acBlock = html.slice(acStart, acEnd);

  const els = new Map();
  const makeEl = (id) => {
    const el = {
      id,
      value: '',
      disabled: false,
      textContent: id.includes('login') ? '登录并导入' : '获取验证码',
      style: { display: '' },
      listeners: {},
      addEventListener(ev, fn) { this.listeners[ev] = fn; },
      async trigger(ev) { if (this.listeners[ev]) return this.listeners[ev](); },
    };
    els.set(id, el);
    return el;
  };
  const $ = (id) => els.get(id) || makeEl(id);
  const apiCalls = [];
  let shouldFail = false;

  const sandbox = {
    $,
    T: (s) => s,
    toast: () => {},
    closeModal: () => {},
    loadAccounts: async () => {},
    render: () => {},
    clearInterval: () => {},
    setInterval: () => 1,
    api: async (url, opts) => {
      apiCalls.push({ url, json: opts?.json });
      if (url.endsWith('/sms/send')) return { msgid: `msg-${apiCalls.length}` };
      if (shouldFail) throw new Error('验证码错误');
      return { ok: true, duplicate: false };
    },
  };
  vm.runInNewContext(`${loomyBlock}\n${acBlock}`, sandbox);

  // Loomy：第 1 个账号成功 → 按钮必须复位、loomyMsgId 必须清空 → 第 2 个账号可正常提交
  $('loomy-phone').value = '13800000001';
  await $('btn-loomy-sms').trigger('click');
  $('loomy-code').value = '123456';
  await $('btn-loomy-login').trigger('click');
  assert.equal($('btn-loomy-login').disabled, false, 'Loomy 第 1 次登录成功后按钮仍被禁用');
  assert.equal($('btn-loomy-login').textContent, '登录并导入', 'Loomy 第 1 次登录成功后按钮文案未复位');
  assert.equal(vm.runInNewContext('loomyMsgId', sandbox), '', 'Loomy 登录成功后应清空 loomyMsgId');

  // 未重发验证码直接再点登录应被拦截（不发脏请求）
  const beforeStale = apiCalls.length;
  $('loomy-phone').value = '13800000002';
  $('loomy-code').value = '654321';
  await $('btn-loomy-login').trigger('click');
  assert.equal(apiCalls.length, beforeStale, 'Loomy 清空 loomyMsgId 后不应拿旧 msgid 提交');

  // 发第 2 个验证码并登录（先失败一次再成功）
  await $('btn-loomy-sms').trigger('click');
  shouldFail = true;
  await $('btn-loomy-login').trigger('click');
  assert.equal($('btn-loomy-login').disabled, false, 'Loomy 登录失败后按钮应可重试');
  assert.equal($('btn-loomy-login').textContent, '登录并导入');
  shouldFail = false;
  await $('btn-loomy-login').trigger('click');
  assert.equal($('btn-loomy-login').disabled, false, 'Loomy 第 2 次登录成功后按钮仍被禁用');
  assert.equal($('btn-loomy-login').textContent, '登录并导入');

  // AutoClaw：连续 2 个账号登录成功后按钮必须复位
  $('ac-phone').value = '13900000001';
  await $('btn-ac-sms').trigger('click');
  $('ac-code').value = '111111';
  await $('btn-ac-login').trigger('click');
  assert.equal($('btn-ac-login').disabled, false, 'AutoClaw 第 1 次登录成功后按钮仍被禁用');
  assert.equal($('btn-ac-login').textContent, '登录并导入', 'AutoClaw 第 1 次登录成功后按钮文案未复位');

  $('ac-phone').value = '13900000002';
  await $('btn-ac-sms').trigger('click');
  $('ac-code').value = '222222';
  await $('btn-ac-login').trigger('click');
  assert.equal($('btn-ac-login').disabled, false, 'AutoClaw 第 2 次登录成功后按钮仍被禁用');
  assert.equal($('btn-ac-login').textContent, '登录并导入');
});

test('Loomy 需人工验证识别：匹配错误码与文案，不误伤普通错误', async () => {
  const { isLoomyVerifyRequiredError } = await import('../src/loomyClient.js');
  assert.equal(isLoomyVerifyRequiredError({ serverCode: 'FREE_REWARD_VERIFICATION_REQUIRED', message: 'foo' }), true);
  assert.equal(isLoomyVerifyRequiredError({ serverCode: 'CAPTCHA_REQUIRED', message: '' }), true);
  assert.equal(isLoomyVerifyRequiredError({ serverCode: 'GEETEST_FAIL', message: '' }), true);
  assert.equal(isLoomyVerifyRequiredError({ message: '请拖动滑块完成拼图' }), true);
  assert.equal(isLoomyVerifyRequiredError({ message: 'Security verification required' }), true);
  assert.equal(isLoomyVerifyRequiredError({ message: '触发极验安全验证' }), true);
  assert.equal(isLoomyVerifyRequiredError({ serverCode: 'UNAUTHENTICATED', message: '请先登录' }), false);
  assert.equal(isLoomyVerifyRequiredError({ serverCode: 'FREE_REWARD_REJECTED', message: '暂不满足条件' }), false);
  assert.equal(isLoomyVerifyRequiredError({ message: 'Loomy 接口网络失败: timeout' }), false);
  assert.equal(isLoomyVerifyRequiredError(null), false);
});

test('Loomy 需人工验证闭环：自动轮停止重复重试，手动/额度刷新看到上游 claimed 后自动清除', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const prevHome = process.env.CREDITDADDY_HOME;
  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'loomy-verify-flow-'));
  process.env.CREDITDADDY_HOME = tmpHome;

  const realFetch = globalThis.fetch;
  try {
    const { saveAccounts, loadAccounts, loadState, saveState, publicAccount } = await import('../src/store.js');
    const { runCheckinTick, dayKey } = await import('../src/checkin.js');
    const today = dayKey(Date.now(), 'loomy');

    await saveAccounts([{ id: 'lm-verify-1', provider: 'loomy', name: 'Loomy 测试号', token: 'tok-v', meta: {} }]);
    await saveState({});

    // 1) 首轮自动签到遭遇 FREE_REWARD_VERIFICATION_REQUIRED → 落 limited + needVerify，不记当日已签 memo
    let postCount = 0;
    let upstreamStatus = 'available';
    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/api/workspace/auth/points-summary')) {
        return new Response(JSON.stringify({
          success: true,
          data: {
            permanent: 1000,
            daily: upstreamStatus === 'claimed' ? 2000 : 0,
            dailyCheckIn: { status: upstreamStatus, amount: 2000, businessDate: today, resetsAt: `${today}T16:00:00.000Z` },
          },
        }));
      }
      if (u.includes('/api/workspace/points/daily-check-in')) {
        postCount++;
        return new Response(JSON.stringify({ success: false, code: 'FREE_REWARD_VERIFICATION_REQUIRED', error: '请完成安全验证' }), { status: 409 });
      }
      throw new Error('unexpected ' + u);
    };

    const r1 = await runCheckinTick({ provider: 'loomy', skipIfCheckedToday: true, includeZcode: false });
    assert.equal(r1.results[0].status, 'limited');
    assert.equal(r1.results[0].needVerify, true);
    assert.equal(postCount, 1);

    const accAfter1 = (await loadAccounts())[0];
    assert.equal(accAfter1.lastResult.status, 'limited');
    assert.equal(accAfter1.lastResult.needVerify, true);
    assert.equal(accAfter1.meta.loomyClaim.status, 'available');
    const st1 = await loadState();
    assert.notEqual(st1.qoderDailyDone?.['lm-verify-1'], today, '需人工验证不得写入当日已领 memo');

    const pub1 = publicAccount(accAfter1);
    assert.equal(pub1.loomyClaim.status, 'available');

    // 2) 第二轮自动签到：当天已标记 needVerify → 直接跳过，绝不再发 POST 触发风控
    const r2 = await runCheckinTick({ provider: 'loomy', skipIfCheckedToday: true, includeZcode: false });
    assert.equal(r2.results[0].status, 'limited');
    assert.equal(r2.results[0].needVerify, true);
    assert.equal(r2.results[0].cooldownSkipped, true);
    assert.equal(postCount, 1, '自动轮不得在同日重复 POST daily-check-in');

    // 3) 用户在 Loomy 客户端手动完成验证并领取 → 上游变为 claimed → 刷新额度自动清除 needVerify
    upstreamStatus = 'claimed';
    const q = await productImpl('loomy').quota(accAfter1);
    assert.equal(q.checkin.done, true);
    const accAfterQuota = (await loadAccounts())[0];
    assert.equal(accAfterQuota.meta.loomyClaim.status, 'claimed');
    assert.equal(accAfterQuota.lastResult.status, 'already');
    assert.equal(accAfterQuota.lastResult.needVerify, undefined, '上游确认已领后应自动清除 needVerify');

    // 4) 已确认 claimed 后再跑手动签到 → 本地快路径直接 already，零 POST
    const r3 = await runCheckinTick({ onlyAccountId: 'lm-verify-1', skipIfCheckedToday: false, includeZcode: false });
    assert.equal(r3.results[0].status, 'already');
    assert.equal(postCount, 1);
  } finally {
    globalThis.fetch = realFetch;
    if (prevHome === undefined) delete process.env.CREDITDADDY_HOME; else process.env.CREDITDADDY_HOME = prevHome;
    await fs.rm(tmpHome, { recursive: true, force: true });
  }
});

test('panel.html：Loomy 待人工验证徽标、需要处理去验证入口与 toast 词条映射', async () => {
  const fs = await import('node:fs');
  const html = fs.readFileSync(new URL('../src/panel.html', import.meta.url), 'utf8');
  assert.ok(html.includes("if (a.product === 'loomy')"), 'statusOf 应独立处理 Loomy 上游签到状态');
  assert.ok(html.includes("text: T('待人工验证')"), '卡片与需要处理应使用「待人工验证」徽标');
  assert.ok(html.includes('data-act="open-loomy"'), '卡片应提供一键打开 Loomy 客户端按钮');
  assert.ok(html.includes('data-open-loomy="1"'), '需要处理列表应提供一键「去验证」按钮');
  assert.ok(html.includes("'need-verify': T('待人工验证')"), 'checkinStatusText 应映射 need-verify');
  assert.ok(html.includes('window.creditdaddy.openLoomyClient()'), '去验证按钮应复用现有 openLoomyClient');
  assert.ok(html.includes('需在 Loomy 窗口完成安全验证后刷新同步'), '应明确提示验证后刷新同步');
});
