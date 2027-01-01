// 豆包网页会话线测试（issue #32）——接口形状 2026-10-19/20 CDP 实测钉死。
// 干净配置目录：store 等模块按测试隔离初始化。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

process.env.CREDITDADDY_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'creditdaddy-doubao-'));

const dc = await import('../src/doubaoClient.js');

const DETAIL_SIGNED = {
  code: 0,
  data: {
    campaign_code: 'pc_incentive_task_mvp_v3',
    tasks: [
      {
        campaign_code: 'daily_signin',
        task_kind: 'daily_signin',
        task_status: 3,
        daily_checkin: {
          checked_in_today: true,
          continuous_days: 3,
          last_checkin_date: '2026-10-20',
          reward: { reward_amount: 400, reward_type: 'quota_grant' },
          reward_status: 3,
          total_days: 3,
        },
      },
      { campaign_code: 'select_work_fields', task_kind: 'chat_activity', task_status: 1 },
    ],
    progress: { total_amount: 600 },
  },
  msg: '',
};

const DETAIL_UNSIGNED = {
  ...DETAIL_SIGNED,
  data: {
    ...DETAIL_SIGNED.data,
    tasks: [
      {
        ...DETAIL_SIGNED.data.tasks[0],
        task_status: 1,
        daily_checkin: {
          checked_in_today: false,
          continuous_days: 2,
          last_checkin_date: '2026-10-19',
          reward: { reward_amount: 400, reward_type: 'quota_grant' },
          total_days: 2,
        },
      },
    ],
    progress: { total_amount: 400 },
  },
};

const CLAIM_OK = {
  code: 0,
  data: {
    checked_in: true,
    checkin_date: '2026-10-20',
    continuous_days: 3,
    idempotent: false,
    reward_amount: 400,
    reward_code: 'quota_grant',
    reward_status: 3,
    reward_type: 'quota_grant',
  },
  msg: '',
  message: '',
};

const CLAIM_IDEMPOTENT = { ...CLAIM_OK, data: { ...CLAIM_OK.data, idempotent: true } };

const CLAIM_BIZ_WARNING = {
  code: 0,
  data: {
    biz_error: {
      code: 3,
      message: '领取结果确认中，请稍后重试',
      toast_status: 'warning',
    },
    task_status: 0,
  },
  msg: '',
  message: '',
};

const CLAIM_BIZ_ALREADY = {
  code: 0,
  data: {
    biz_error: {
      code: 4,
      message: '已领取',
      toast_status: 'info',
    },
    task_status: 3,
  },
  msg: '',
  message: '',
};

const LOGIN_INVALID = { data: null, code: 710012001, msg: '登录已过期，请重新登录', message: 'login invalid' };

/** 注入 global fetch：fetchJsonRace 直连路径走 globalThis.fetch（无代理场景） */
function stubFetch(handler) {
  const real = globalThis.fetch;
  globalThis.fetch = handler;
  return () => { globalThis.fetch = real; };
}

const mkRes = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });

// issue #90：官方「订阅与额度管理」可用额度余额样例（累计领取 2600，已消耗 2200，剩余 400）
const QUOTA_BALANCE = {
  code: 0,
  msg: '',
  data: {
    groups: [{
      category: 3, title: '赠送',
      items: [
        { category: 3, display_name: '活动赠送额度', total_amount: '200', used_amount: '0', used_percent: 0 },
        { category: 3, display_name: '活动赠送额度', total_amount: '200', used_amount: '0', used_percent: 0 },
      ],
    }],
    summaries: [{ category: 3, title: '赠送', remaining_amount: '400' }],
    total_remaining_amount: '400',
  },
};

/** 按 URL 分流 detail（签到状态）/ quota_balance/detail（可用额度）*/
const byDoubaoUrl = (url, init) => {
  const u = String(url);
  if (u.includes('/quota_balance/detail/')) return mkRes(QUOTA_BALANCE);
  if (u.includes('/detail/')) return mkRes(DETAIL_SIGNED);
  throw new Error('unexpected url ' + u);
};

test('fetchDoubaoStatus：已签场景（checked_in_today=true，连续天数与总额解析）', async () => {
  const seen = [];
  const restore = stubFetch(async (url, init) => {
    const u = String(url);
    seen.push({ url: u, method: init.method, body: init.body, headers: init.headers });
    return byDoubaoUrl(u, init);
  });
  try {
    const st = await dc.fetchDoubaoStatus('sid=ABC');
    assert.equal(st.auth, true);
    assert.equal(st.code, 0);
    assert.equal(st.checkin.checkedIn, true);
    assert.equal(st.checkin.continuousDays, 3);
    assert.equal(st.checkin.lastDate, '2026-10-20');
    assert.equal(st.checkin.rewardAmount, 400);
    assert.equal(st.totalAmount, 400, '体验额度取官方可用余额，不是累计领取 600');
    assert.equal(st.totalEarned, 600, '累计领取点数单独留档');
    assert.equal(seen.length, 2, 'detail 查签到 + quota_balance/detail 查余额');
    const detail = seen.find((s) => s.url.includes('/campaign/v3/detail/'));
    const balance = seen.find((s) => s.url.includes('/quota_balance/detail/'));
    assert.ok(detail && balance);
    assert.equal(detail.method, 'POST');
    assert.deepEqual(JSON.parse(detail.body), { campaign_group_code: 'pc_incentive_task_mvp_v3' });
    assert.deepEqual(JSON.parse(balance.body), { product_line: 'membership' });
    assert.equal(balance.headers.Cookie, 'sid=ABC');
  } finally { restore(); }
});

test('fetchDoubaoStatus：会话失效（code 710012001 → auth=false）', async () => {
  const restore = stubFetch(async () => mkRes(LOGIN_INVALID));
  try {
    const st = await dc.fetchDoubaoStatus('bad');
    assert.equal(st.auth, false);
    assert.equal(st.code, 710012001);
    assert.equal(st.checkin, null);
  } finally { restore(); }
});

test('checkinDoubao：未签 → landing/checkin 成功（+400 额度，连续天数 +1）', async () => {
  const calls = [];
  let claimPayload = null;
  const restore = stubFetch(async (url, init) => {
    calls.push(String(url));
    if (String(url).includes('/quota_balance/detail/')) return mkRes(QUOTA_BALANCE);
    if (String(url).includes('/detail/')) return mkRes(DETAIL_UNSIGNED);
    if (url.includes('/landing/checkin')) {
      claimPayload = JSON.parse(init.body);
      return mkRes(CLAIM_OK);
    }
    throw new Error('unexpected url ' + url);
  });
  try {
    const r = await dc.checkinDoubao({ id: 'db1', name: '豆包A', provider: 'doubao', meta: { cookieSiteSession: { cookie: 'sid=X' } } });
    assert.equal(r.status, 'checked-in');
    assert.equal(r.claimedAmount, 400);
    assert.match(r.message, /连续 3 天/);
    assert.equal(calls.length, 3, '先 detail + quota_balance/detail 后 checkin');
    assert.deepEqual(claimPayload, { scene: 'pc_incentive_task_mvp_v3' });
  } finally { restore(); }
});

test('checkinDoubao：已签 → already（不打 claim）', async () => {
  const calls = [];
  const restore = stubFetch(async (url) => {
    calls.push(String(url));
    if (String(url).includes('/quota_balance/detail/')) return mkRes(QUOTA_BALANCE);
    return mkRes(DETAIL_SIGNED);
  });
  try {
    const r = await dc.checkinDoubao({ id: 'db1', name: '豆包A', provider: 'doubao', meta: { cookieSiteSession: { cookie: 'sid=X' } } });
    assert.equal(r.status, 'already');
    assert.equal(calls.length, 2, 'detail + quota_balance/detail 查完即返回');
  } finally { restore(); }
});

test('checkinDoubao：claim 返回 idempotent=true → already（服务端幂等去重）', async () => {
  const restore = stubFetch(async (url) => {
    if (String(url).includes('/quota_balance/detail/')) return mkRes(QUOTA_BALANCE);
    if (String(url).includes('/detail/')) return mkRes(DETAIL_UNSIGNED);
    return mkRes(CLAIM_IDEMPOTENT);
  });
  try {
    const r = await dc.checkinDoubao({ id: 'db1', name: '豆包A', provider: 'doubao', meta: { cookieSiteSession: { cookie: 'sid=X' } } });
    assert.equal(r.status, 'already');
    assert.match(r.message, /幂等/);
  } finally { restore(); }
});

test('checkinDoubao：claim 返回 biz_error code 3 → failed 且展示业务友好文案', async () => {
  const restore = stubFetch(async (url) => {
    if (String(url).includes('/quota_balance/detail/')) return mkRes(QUOTA_BALANCE);
    if (String(url).includes('/detail/')) return mkRes(DETAIL_UNSIGNED);
    return mkRes(CLAIM_BIZ_WARNING);
  });
  try {
    const r = await dc.checkinDoubao({ id: 'db1', name: '豆包A', provider: 'doubao', meta: { cookieSiteSession: { cookie: 'sid=X' } } });
    assert.equal(r.status, 'failed');
    assert.match(r.message, /领取结果确认中/);
  } finally { restore(); }
});

test('checkinDoubao：claim 返回 biz_error code 4 → already（服务端已发放）', async () => {
  const restore = stubFetch(async (url) => {
    if (String(url).includes('/quota_balance/detail/')) return mkRes(QUOTA_BALANCE);
    if (String(url).includes('/detail/')) return mkRes(DETAIL_UNSIGNED);
    return mkRes(CLAIM_BIZ_ALREADY);
  });
  try {
    const r = await dc.checkinDoubao({ id: 'db1', name: '豆包A', provider: 'doubao', meta: { cookieSiteSession: { cookie: 'sid=X' } } });
    assert.equal(r.status, 'already');
    assert.match(r.message, /已发放/);
  } finally { restore(); }
});

test('checkinDoubao：会话失效抛 auth 错误（调用方按凭据失效引导重新捕获）', async () => {
  const restore = stubFetch(async () => mkRes(LOGIN_INVALID));
  try {
    await assert.rejects(
      dc.checkinDoubao({ id: 'db1', name: '豆包A', provider: 'doubao', meta: { cookieSiteSession: { cookie: 'bad' } } }),
      (e) => e.auth === true && /重新登录/.test(e.message),
    );
  } finally { restore(); }
});

test('checkinDoubao：无签到任务 → no-activity（活动未开放 / 飞书企业号）', async () => {
  const restore = stubFetch(async () => mkRes({ code: 0, data: { tasks: [{ task_kind: 'chat_activity', task_status: 1 }], progress: { total_amount: 0 } } }));
  try {
    const r = await dc.checkinDoubao({ id: 'db1', name: '豆包A', provider: 'doubao', meta: { cookieSiteSession: { cookie: 'sid=X' } } });
    assert.equal(r.status, 'no-activity');
    assert.match(r.message, /无签到任务/);
  } finally { restore(); }
});

test('doubao 进 providers 注册表：checkin / quota 可分发', async () => {
  const { productImpl } = await import('../src/providers.js');
  const impl = productImpl('doubao');
  assert.equal(impl.label, '豆包');
  assert.equal(typeof impl.checkin, 'function');
  assert.equal(typeof impl.quota, 'function');
});

test('cookieSites 配置表的 provider 全部在 PROVIDERS 白名单（豆包收割上报被 store 校验拒的回归钉子）', async () => {
  const { COOKIE_SITES } = await import('../src/cookieSites.js');
  const { PROVIDERS } = await import('../src/constants.js');
  for (const site of COOKIE_SITES) {
    assert.ok(PROVIDERS.includes(site.provider), `站点 ${site.id} 的 provider "${site.provider}" 不在 PROVIDERS 白名单——收割上报会被 store 拒绝`);
  }
  const doubao = COOKIE_SITES.find((s) => s.id === 'doubao');
  assert.ok(doubao, 'doubao 站点必须存在');
  assert.equal(doubao.entryOnly, undefined, 'doubao 已恢复为完整产品线，不得为 entryOnly');
  assert.equal(doubao.verify, 'api', 'doubao 验证模式为 api');
});

test('doubaoClient：支持 account.token 作为会话 Cookie 兜底', async () => {
  const restore = stubFetch(async (url) => {
    if (String(url).includes('/quota_balance/detail/')) return mkRes(QUOTA_BALANCE);
    if (String(url).includes('/detail/')) return mkRes(DETAIL_SIGNED);
    throw new Error('unexpected url');
  });
  try {
    const r = await dc.checkinDoubao({ id: 'db2', name: '豆包B', provider: 'doubao', token: 'sid=TOKEN_BASED' });
    assert.equal(r.status, 'already');
  } finally { restore(); }
});

test('doubaoLocal：decryptCookieValue 正确解密 v10 并剥离 32B Binding 头', async () => {
  const { decryptCookieValue } = await import('../src/doubaoLocal.js');
  const mockKey = crypto.randomBytes(32);
  const nonce = crypto.randomBytes(12);
  const plainText = 'sessionid_value_123456';
  const prefix32 = crypto.randomBytes(32);
  const payload = Buffer.concat([prefix32, Buffer.from(plainText, 'utf8')]);

  const cipher = crypto.createCipheriv('aes-256-gcm', mockKey, nonce);
  const ct = Buffer.concat([cipher.update(payload), cipher.final()]);
  const tag = cipher.getAuthTag();
  const rawEncrypted = Buffer.concat([Buffer.from('v10'), nonce, ct, tag]);

  const dec = decryptCookieValue(rawEncrypted, mockKey);
  assert.equal(dec, plainText, '解密后应正确剥离 32B 头并还原明文 Cookie');
});

test('doubaoLocal：detectDoubao 结构完整且为纯同步执行', async () => {
  const { detectDoubao } = await import('../src/doubaoLocal.js');
  const d = detectDoubao();
  assert.equal(typeof d, 'object');
  assert.equal(typeof d.exists, 'boolean');
  assert.equal(typeof d.clientInstalled, 'boolean');
  assert.equal(typeof d.running, 'boolean');
  assert.equal(typeof d.dataDir, 'string');
});

test('doubaoLocal：extractDoubaoUid 优先匹配活跃 sessionid 对应的 multi_sids 条目', async () => {
  const { extractDoubaoUid } = await import('../src/doubaoLocal.js');
  const multi = encodeURIComponent('111111:sid_old|222222:sid_other|333333:sid_active|444444:sid_extra');
  assert.equal(
    extractDoubaoUid(`multi_sids=${multi}; sessionid=sid_active; sid_tt=sid_active; uid_tt=999999`),
    '333333',
    '多账号共存时应按 sessionid 精确匹配活跃 UID 而非盲取第 1 条'
  );
  assert.equal(
    extractDoubaoUid(`multi_sids=${multi}; uid_tt=999999`),
    '111111',
    '无 sessionid 时回退 multi_sids 首项'
  );
  assert.equal(extractDoubaoUid('uid_tt=999999'), '999999', '无 multi_sids 时回退 uid_tt');
});

test('checkinDoubao：携带桌面设备上下文时使用 582478/pc_client 参数与 csrf 头', async () => {
  const seen = [];
  const restore = stubFetch(async (url, init) => {
    seen.push({ url: String(url), headers: init.headers });
    if (String(url).includes('/quota_balance/detail/')) return mkRes(QUOTA_BALANCE);
    if (String(url).includes('/detail/')) return mkRes(DETAIL_UNSIGNED);
    if (url.includes('/landing/checkin')) return mkRes(CLAIM_OK);
    throw new Error('unexpected url ' + url);
  });
  try {
    const r = await dc.checkinDoubao({
      id: 'db_pc',
      name: '豆包 (工作)',
      provider: 'doubao',
      uid: '333333',
      meta: {
        doubaoDevice: { deviceId: '3581551264702008', installId: '1998259083587290', pcVersion: '2.37.16' },
        cookieSiteSession: { cookie: 'sessionid=sid_active; passport_csrf_token=csrf_abc' },
      },
    });
    assert.equal(r.status, 'checked-in');
    assert.equal(seen.length, 3, 'detail + quota_balance/detail + landing/checkin');
    for (const req of seen) {
      const u = new URL(req.url);
      assert.equal(u.searchParams.get('aid'), '582478');
      assert.equal(u.searchParams.get('client_platform'), 'pc_client');
      assert.equal(u.searchParams.get('device_id'), '3581551264702008');
      assert.equal(u.searchParams.get('fp'), 'verify_3581551264702008');
      assert.equal(u.searchParams.get('iid'), '1998259083587290');
      assert.equal(req.headers['x-tt-passport-csrf-token'], 'csrf_abc');
      assert.match(req.headers['User-Agent'], /SamanthaDoubao\/2\.37\.16/);
    }
  } finally { restore(); }
});

test('checkinDoubao：服务端返回 710010702 / checked_in=false → failed 且提示明确', async () => {
  let restore = stubFetch(async (url) => {
    if (String(url).includes('/quota_balance/detail/')) return mkRes(QUOTA_BALANCE);
    if (String(url).includes('/detail/')) return mkRes(DETAIL_UNSIGNED);
    return mkRes({ data: null, code: 710010702, msg: '系统错误', message: 'system error' });
  });
  try {
    const r1 = await dc.checkinDoubao({ id: 'db1', name: '豆包A', provider: 'doubao', token: 'sid=X' }, { localFallback: false });
    assert.equal(r1.status, 'failed');
    assert.match(r1.message, /710010702/);
  } finally { restore(); }

  restore = stubFetch(async (url) => {
    if (String(url).includes('/quota_balance/detail/')) return mkRes(QUOTA_BALANCE);
    if (String(url).includes('/detail/')) return mkRes(DETAIL_UNSIGNED);
    return mkRes({ code: 0, data: { checked_in: false }, msg: '' });
  });
  try {
    const r2 = await dc.checkinDoubao({ id: 'db1', name: '豆包A', provider: 'doubao', token: 'sid=X' });
    assert.equal(r2.status, 'failed');
    assert.match(r2.message, /未确认签到完成/);
  } finally { restore(); }
});

test('checkinDoubao：服务端返回 710010702 时自动通过本机客户端自动化突破签到', async () => {
  const { _setCdpForTests } = await import('../src/doubaoLocal.js');
  let restore = stubFetch(async (url) => {
    if (String(url).includes('/quota_balance/detail/')) return mkRes(QUOTA_BALANCE);
    if (String(url).includes('/detail/')) return mkRes(DETAIL_UNSIGNED);
    return mkRes({ data: null, code: 710010702, msg: '系统错误', message: 'system error' });
  });
  let seenRewardAmount = null;
  _setCdpForTests(async (opts) => {
    seenRewardAmount = opts?.rewardAmount;
    return {
      status: 'checked-in',
      claimedAmount: opts?.rewardAmount || 400,
      message: `通过豆包客户端完成签到，+${opts?.rewardAmount || 400} 额度`,
    };
  });
  try {
    const r = await dc.checkinDoubao({ id: 'db1', name: '豆包A', provider: 'doubao', token: 'sid=X' });
    assert.equal(seenRewardAmount, 400, '风控代点应透传 detail 的 rewardAmount');
    assert.equal(r.status, 'checked-in');
    assert.equal(r.claimedAmount, 400);
    assert.match(r.message, /通过豆包客户端完成签到，\+400 额度/);
  } finally {
    restore();
    _setCdpForTests(null);
  }
});

// ── 豆包风控话术（2026-11-28 用户反馈：「豆包 cdp 好像有时候也不能签到，自己手动点也不能签到」）──
// 旧提示「请打开豆包客户端完成今日签到」「请在豆包窗口中点击「立即签到」」把用户推向手动这条路，
// 而 710010702 是豆包官方对该账号的临时拦截——CD 代点和用户手点会被一起拦掉。用户照提示点了没反应，
// 只能判定「CD 坏了」，于是不停重试（频繁重试正是加重风控的行为）。以下用例把新口径钉死：
//   ① 说清「官方临时风控、不是 CD 出错、不是账号失效」；
//   ② 明说手动点也多半点不动、别反复试，并给出「过几小时/明天再试」；
//   ③ 每条 CDP 兜底失败分支都要带 reason + 可行动 message；
//   ④ 旧的误导性话术不得再出现在任何返回值里。

const RISK_BODY = { data: null, code: 710010702, msg: '系统错误', message: 'system error' };

/** 风控场景跑一次签到：CDP 兜底结果由 cdpRet 注入（null = 不打代点通道） */
async function riskCheckin(cdpRet, opts = {}) {
  const { _setCdpForTests } = await import('../src/doubaoLocal.js');
  const restore = stubFetch(async (url) => (String(url).includes('/quota_balance/detail/') ? mkRes(QUOTA_BALANCE) : (String(url).includes('/detail/') ? mkRes(DETAIL_UNSIGNED) : mkRes(RISK_BODY))));
  if (cdpRet) _setCdpForTests(async () => cdpRet);
  try {
    return await dc.checkinDoubao({ id: opts.id || 'db_risk', name: '豆包A', provider: 'doubao', token: 'sid=X' }, opts.options || {});
  } finally {
    restore();
    if (cdpRet) _setCdpForTests(null);
  }
}

/** 面板与词典都不该再出现的误导句（手动点在风控期同样无效） */
function assertNoMisleadingLead(msg, where) {
  assert.ok(!/请打开豆包客户端完成今日签到/.test(msg), `${where}：不得再让用户「打开豆包客户端完成今日签到」`);
  assert.ok(!/请在豆包窗口中点击「立即签到」/.test(msg), `${where}：不得再把手动点击当成可行出路`);
  assert.ok(!/客户端正在运行，请在豆包窗口中点击/.test(msg), `${where}：旧的「运行中请手动点」话术已废弃`);
}

test('风控双失败：提示讲清官方临时风控 + 手动点也拦 + 稍后再试别反复点，旧误导话术不再出现', async () => {
  const r = await riskCheckin({ status: 'failed', reason: 'result_unconfirmed' });
  assert.equal(r.status, 'failed');
  assert.equal(r.riskBlocked, true, '必须带 riskBlocked 标记（面板据此改徽章措辞与 toast）');
  assert.match(r.message, /豆包官方/, '要说清是谁在拦');
  assert.match(r.message, /临时风控/, '定性成临时拦截，不是永久失效');
  assert.match(r.message, /不是 CreditDaddy 出错/, '摘掉「CD 的 bug」这个误解');
  assert.match(r.message, /不是账号失效|也不是账号失效/, '同上：别让误判成账号被封');
  assert.match(r.message, /手动点.*也多半点不动|你自己.*也是同一结果/, '明说手动这条路同样被拦');
  assert.match(r.message, /过几个小时或明天再签|过几个小时或明天再试/, '给出真正可行的下一步');
  assert.match(r.message, /反复点不会更快通过|别再反复点|别反复点/, '劝阻加重风控的重试');
  assertNoMisleadingLead(r.message, '风控双失败 message');
});

test('风控失败：CDP 各失败分支都返回带 reason 的可行动文案，并拼进完整提示', async () => {
  const { doubaoCdpFailHint } = await import('../src/doubaoLocal.js');
  const branches = [
    ['platform_not_supported', /只在 Windows 上支持/],
    ['client_not_installed', /没找到豆包桌面客户端/],
    ['running_without_cdp', /不是 CreditDaddy 带调试端口拉起/],
    ['cdp_start_timeout', /调试通道仍没就绪/],
    ['chat_page_not_found', /没有打开聊天页/],
    ['cdp_connect_failed', /调试通道握手失败/],
    ['button_not_found', /没有「立即签到」按钮/],
    ['result_unconfirmed', /页面没回签成功/],
    ['page_risk_blocked', /页面直接回了风控/],
  ];
  for (const [reason, re] of branches) {
    const hint = doubaoCdpFailHint(reason);
    assert.ok(hint, `${reason} 必须有文案（空串=面板只能显示状态码）`);
    assert.match(hint, re, `${reason} 文案要指向这一步的卡点`);
    const r = await riskCheckin({ status: 'failed', reason });
    assert.equal(r.status, 'failed');
    assert.ok(r.message.includes(hint), `${reason} 的分支文案必须出现在最终 message 里，实际：${r.message}`);
    assertNoMisleadingLead(r.message, `${reason} message`);
    assertNoMisleadingLead(r.riskBrief, `${reason} riskBrief`);
  }
  assert.equal(doubaoCdpFailHint('not_a_real_reason'), '', '未知 reason 回空串（调用方按「只讲风控」降级）');
});

test('风控失败：客户端在跑但没带调试端口时，额外给出「完全退出豆包再点」的代点指引', async () => {
  const r = await riskCheckin({ status: 'unsupported', reason: 'running_without_cdp' });
  assert.equal(r.status, 'failed');
  assert.match(r.message, /完全退出豆包客户端/, '要让「完全退出」这个动作写明（含托盘，否则进程还在）');
  assert.match(r.message, /系统托盘也退干净/, '托盘残留是用户最常漏的一步');
  assert.match(r.message, /带调试端口拉起/, '说明退出后 CD 能自己接管代点');
});

test('风控失败：toast 用短口径 riskBrief（带今日已试次数，不催促），完整说明留在 message', async () => {
  // 计数落在 state.json 的 doubaoRiskBlocked，按天累计——面板拿 riskBrief 直接显示，
  // 不再自己编「N 次」这种编不出来的数字
  const id = 'db_brief_' + crypto.randomUUID();
  const first = await riskCheckin({ status: 'failed', reason: 'button_not_found' }, { id });
  assert.match(first.riskBrief, /今天已试 1 次/, `首次应有次数：${first.riskBrief}`);
  assert.match(first.riskBrief, /别反复点/);
  assert.ok(first.riskBrief.length < first.message.length, 'riskBrief 必须比 message 短（toast 活四秒）');

  const second = await riskCheckin({ status: 'failed', reason: 'button_not_found' }, { id });
  assert.match(second.riskBrief, /今天已试 2 次/, '同日第二次要累加，不能还是 1');

  // 第三次起补上「别再点了 + 多日如此去找官方」的升级口径（次数从 state.json 读，与平台无关）
  const third = await riskCheckin({ status: 'failed', reason: 'button_not_found' }, { id });
  assert.equal(third.riskAttemptsToday, 3, 'riskAttemptsToday 透出计数供面板兜底');
  assert.match(third.message, /今天已经试了 3 次都没签上/, `≥3 次要劝阻：${third.message}`);
  assert.match(third.message, /豆包官方渠道反馈/, '连续失败要把出路指向官方，而不是让用户继续跟 CD 较劲');

  const state = JSON.parse(fs.readFileSync(path.join(process.env.CREDITDADDY_HOME, 'state.json'), 'utf8'));
  assert.equal(state.doubaoRiskBlocked.accounts[id], 3, '计数按「账号 × 天」落 state.json（供事后回看与次日归零）');
  assert.match(state.doubaoRiskBlocked.day, /^\d{4}-\d{2}-\d{2}$/);

  // 另一个号被拦时不得继承这个号的次数（多号同时风控是常态）
  const other = await riskCheckin({ status: 'failed', reason: 'button_not_found' }, { id: id + '_other' });
  assert.match(other.riskBrief, /今天已试 1 次/, `别的号应从 1 起算，实际：${other.riskBrief}`);
});

test('风控失败：localFallback:false 时不打代点通道，只给风控本身的话术', async () => {
  const { _setCdpForTests } = await import('../src/doubaoLocal.js');
  let called = 0;
  _setCdpForTests(async () => { called++; return { status: 'failed', reason: 'result_unconfirmed' }; });
  const restore = stubFetch(async (url) => (String(url).includes('/quota_balance/detail/') ? mkRes(QUOTA_BALANCE) : (String(url).includes('/detail/') ? mkRes(DETAIL_UNSIGNED) : mkRes(RISK_BODY))));
  try {
    const r = await dc.checkinDoubao(
      { id: 'db_nofb', name: '豆包A', provider: 'doubao', token: 'sid=X' },
      { localFallback: false },
    );
    assert.equal(called, 0, '调用方明确不要兜底时不许偷偷拉起客户端');
    assert.equal(r.riskBlocked, true);
    assert.match(r.message, /豆包官方/);
    assertNoMisleadingLead(r.message, 'localFallback:false message');
  } finally {
    restore();
    _setCdpForTests(null);
  }
});

// 风控结果必须落进账号 lastResult 并透到 /api/accounts/:id/checkin 响应——toast 只活四秒，
// 用户事后回看豆包卡片时必须还能读到「是官方风控、手动点也点不动、别反复试」
// （2026-11-28 用户反馈的原始痛点：提示一闪而过，回头只能再点一次）。
test('风控结果落 lastResult（riskBlocked/riskBrief 随行）且签到接口响应透出同样字段', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'creditdaddy-doubao-risk-'));
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ panelKey: '', panelKeyHash: '' }));
  const accId = 'db-risk-e2e';
  fs.writeFileSync(path.join(home, 'accounts.json'), JSON.stringify([{
    id: accId, name: '豆包 (风控)', provider: 'doubao', uid: '2939432207653085', token: '',
    meta: { cookieSiteSession: { cookie: 'sessionid=riskabc; uid=2939432207653085', capturedAt: '2026-11-28T01:00:00.000Z' }, cookieSiteId: 'doubao' },
    lastResult: null, lastCheckin: null, createdAt: '2026-11-28T01:00:00.000Z',
  }], null, 2));

  const savedHome = process.env.CREDITDADDY_HOME;
  process.env.CREDITDADDY_HOME = home;
  const real = globalThis.fetch;
  const { _setCdpForTests } = await import('../src/doubaoLocal.js');
  _setCdpForTests(async () => ({ status: 'failed', reason: 'result_unconfirmed' }));
  let daemon;
  try {
    globalThis.fetch = async (url) => (String(url).includes('/quota_balance/detail/') ? mkRes(QUOTA_BALANCE) : (String(url).includes('/detail/') ? mkRes(DETAIL_UNSIGNED) : mkRes(RISK_BODY)));
    daemon = await import('../src/daemon.js');
    const { server, port } = await daemon.startDaemon(0, '127.0.0.1');
    try {
      const call = async (method, p) => {
        const res = await real(`http://127.0.0.1:${port}${p}`, { method, headers: { 'Content-Type': 'application/json' } });
        return { status: res.status, body: await res.json().catch(() => ({})) };
      };

      const rp = await call('POST', `/api/accounts/${accId}/checkin`);
      const r = rp.body.results && rp.body.results[0];
      assert.equal(r.status, 'failed');
      assert.equal(r.riskBlocked, true, '签到接口响应必须带 riskBlocked（面板 toast 由此切短口径）');
      assert.match(r.riskBrief, /今天已试/, 'riskBrief 带次数');
      assert.match(r.message, /豆包官方/, '完整说明随 message 走');

      const row = JSON.parse(fs.readFileSync(path.join(home, 'accounts.json'), 'utf8')).find((a) => a.id === accId);
      assert.equal(row.lastResult.status, 'failed');
      assert.equal(row.lastResult.riskBlocked, true, '风控事实必须落 lastResult——徽章与卡片说明靠它，不能只在 toast 里活四秒');
      assert.match(row.lastResult.riskBrief, /今天已试/, 'riskBrief 落盘，面板刷新后仍拿得到');
      assert.match(row.lastResult.message, /豆包官方/, '完整话术落盘');
    } finally {
      await new Promise((res) => server.close(res));
    }
  } finally {
    _setCdpForTests(null);
    globalThis.fetch = real;
    process.env.CREDITDADDY_HOME = savedHome;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ── 面板徽章「未领取」与「已签到」矛盾的根因回归（2026-11-27 用户实测）──
// 现象：日志已打出「豆包 就地重探通过（累计 2200 点，签到已签）」，账号行徽章仍是「未领取」，
// 两者互相矛盾且看着像「签到不生效」。根因两条，本用例各钉一条：
//   ① daemon 的重探路径读到上游 checkedIn=true 只写进日志，不落 lastResult / qoderDailyDone
//      ——账号行 lastResult 恒 null，面板 statusOf 只能落到兜底「未领取」；
//   ② /api/status 的 todayByProduct 缺 doubao 键，面板回退 state.today（Qoder 的 10 点翻日界），
//      而签到轮落库按 0 点界（dayKey(provider)）——每天 0–10 点两处必然错开，
//      即便补了 ① 也翻不成「今日已领」。
// 全程 stub globalThis.fetch，绝不真打上游（detail 接口返回 DETAIL_SIGNED 样例）。
test('重探读到上游已签 → 落 lastResult(already) + todayDone，且 /api/status 的 doubao 日界与落库同源', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'creditdaddy-doubao-badge-'));
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ panelKey: '', panelKeyHash: '' }));
  const accId = 'db-badge-1';
  fs.writeFileSync(path.join(home, 'accounts.json'), JSON.stringify([{
    id: accId, name: '豆包 (工作)', provider: 'doubao', uid: '2939432207653084', token: '',
    meta: { cookieSiteSession: { cookie: 'sessionid=abc; uid=2939432207653084', capturedAt: '2026-11-27T03:26:34.000Z' }, cookieSiteId: 'doubao' },
    lastResult: null, lastCheckin: null, createdAt: '2026-11-27T03:26:34.000Z',
  }], null, 2));

  const savedHome = process.env.CREDITDADDY_HOME;
  process.env.CREDITDADDY_HOME = home;
  const real = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push(String(url));
    if (String(url).includes('/quota_balance/detail/')) return mkRes(QUOTA_BALANCE);
    if (String(url).includes('/detail/')) return mkRes(DETAIL_SIGNED);
    return mkRes({ code: 0 });
  };
  let daemon;
  try {
    daemon = await import('../src/daemon.js');
    const { server, port } = await daemon.startDaemon(0, '127.0.0.1');
    try {
      const call = async (method, p, body) => {
        const res = await real(`http://127.0.0.1:${port}${p}`, {
          method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
        });
        return { status: res.status, body: await res.json().catch(() => ({})) };
      };

      const rp = await call('POST', '/api/cookie-sites/doubao/reprobe', { accountId: accId });
      assert.equal(rp.status, 200, '重探应成功：' + JSON.stringify(rp.body));
      assert.equal(rp.body.results[0].ok, true, '上游会话有效');
      assert.equal(rp.body.results[0].balance, 400, '体验额度按官方可用余额回填（非累计领取 600）');

      const row = JSON.parse(fs.readFileSync(path.join(home, 'accounts.json'), 'utf8')).find((a) => a.id === accId);
      assert.equal(row.lastResult?.status, 'already',
        '上游已签必须落 lastResult=already——此前恒 null，面板徽章停在「未领取」与日志矛盾');
      assert.match(row.lastResult.message, /已签到/);
      assert.equal(row.lastResult.amount, 400, '签到发放额随上游 reward 落库（徽章带 +N）');
      assert.ok(row.lastCheckin, 'lastCheckin 补记');

      const st = JSON.parse(fs.readFileSync(path.join(home, 'state.json'), 'utf8'));
      assert.ok(st.qoderDailyDone?.[accId], 'todayDone 必须补记该账号的签到业务日');

      const status = await call('GET', '/api/status');
      assert.equal(status.body.todayByProduct.doubao, st.qoderDailyDone[accId],
        '面板按 todayByProduct[product] 比对徽章，两处日界必须同源（缺 doubao 键时回退 Qoder 10 点界，0–10 点必然错开）');

      // 未签场景不得反填 failed（真实失败结果不能被一次重探冲掉）
      globalThis.fetch = async (url) => (String(url).includes('/quota_balance/detail/') ? mkRes(QUOTA_BALANCE) : (String(url).includes('/detail/') ? mkRes(DETAIL_UNSIGNED) : mkRes({ code: 0 })));
      await call('POST', '/api/cookie-sites/doubao/reprobe', { accountId: accId });
      const row2 = JSON.parse(fs.readFileSync(path.join(home, 'accounts.json'), 'utf8')).find((a) => a.id === accId);
      assert.equal(row2.lastResult.status, 'already', '未签时保留上一次结果，不写 failed');
    } finally {
      await new Promise((r) => server.close(r));
    }
  } finally {
    globalThis.fetch = real;
    process.env.CREDITDADDY_HOME = savedHome;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// issue #90 回归：可用额度必须取 quota_balance/detail，绝不能拿活动累计领取点数冒充余额
test('fetchDoubaoStatus：累计领取 2600 / 余额 400 时总余额读 400，不回退到累计点数', async () => {
  const restore = stubFetch(async (url) => {
    const u = String(url);
    if (u.includes('/quota_balance/detail/')) return mkRes(QUOTA_BALANCE);
    if (u.includes('/campaign/v3/detail/')) return mkRes({ ...DETAIL_SIGNED, data: { ...DETAIL_SIGNED.data, progress: { total_amount: 2600 } } });
    throw new Error('unexpected url ' + u);
  });
  try {
    const st = await dc.fetchDoubaoStatus('sid=ABC');
    assert.equal(st.totalAmount, 400, '展示给用户的体验额度 = 官方可用额度');
    assert.equal(st.totalEarned, 2600, '累计领取点数仅作诊断留档');
    assert.equal(st.checkin.rewardAmount, 400);
  } finally { restore(); }
});

test('fetchDoubaoQuotaBalance：余额接口失败 / 登录失效时返回 null，不拿累计点数兜底', async () => {
  let restore = stubFetch(async () => mkRes({ code: 710012001, data: null, msg: '登录已过期' }));
  try {
    assert.equal(await dc.fetchDoubaoQuotaBalance('bad'), null);
  } finally { restore(); }
  restore = stubFetch(async () => new Response('not json', { status: 200 }));
  try {
    assert.equal(await dc.fetchDoubaoQuotaBalance('sid=ABC'), null);
  } finally { restore(); }
});

test('fetchDoubaoQuotaBalance：无 total_remaining_amount 时按逐包 total_amount - used_amount 求和', async () => {
  const restore = stubFetch(async () => mkRes({
    code: 0,
    data: {
      groups: [{ category: 3, items: [
        { total_amount: '200', used_amount: '50' },
        { total_amount: '400', used_amount: '100' },
      ] }],
    },
  }));
  try {
    assert.equal(await dc.fetchDoubaoQuotaBalance('sid=ABC'), 450);
  } finally { restore(); }
});

test('fetchDoubaoQuotaBalance：千分位逗号 "1,366" + 活动赠送/每日签到混合 + 过期过滤', async () => {
  const mixedPayload = {
    code: 0,
    msg: '',
    data: {
      groups: [{
        category: 3,
        title: '赠送',
        items: [
          { category: 3, display_name: '活动赠送额度', end_time: 1798728522494, total_amount: '200', used_amount: '0' },
          { category: 3, display_name: '活动赠送额度', end_time: 1798817139898, total_amount: '200', used_amount: '0' },
          { category: 3, display_name: '每日签到赠送', end_time: 1801055130105, total_amount: '400', used_amount: '0' },
          { category: 3, display_name: '每日签到赠送', end_time: 1801216938660, total_amount: '200', used_amount: '0' },
          { category: 3, display_name: '活动赠送额度', end_time: 1801217265155, total_amount: '166', used_amount: '0' },
          { category: 3, display_name: '每日签到赠送', end_time: 1801299530242, total_amount: '200', used_amount: '0' },
        ],
      }],
      summaries: [{ category: 3, remaining_amount: '1,366', title: '赠送' }],
      total_remaining_amount: '1,366',
    },
  };
  const beforeFirstExpiry = 1798728522494 - 60_000;
  const afterFirstExpiry = 1798728522494 + 60_000;

  let restore = stubFetch(async () => mkRes(mixedPayload));
  try {
    assert.equal(await dc.fetchDoubaoQuotaBalance('sid=ABC', '', null, { now: beforeFirstExpiry }), 1366, '全部未过期应返回 1366');
    assert.equal(await dc.fetchDoubaoQuotaBalance('sid=ABC', '', null, { now: afterFirstExpiry }), 1166, '汇总含已过期包时应剔除过期 200');
  } finally { restore(); }

  // 服务端汇总已剔除过期包时不得重复扣减
  restore = stubFetch(async () => mkRes({
    ...mixedPayload,
    data: { ...mixedPayload.data, total_remaining_amount: '1,166' },
  }));
  try {
    assert.equal(await dc.fetchDoubaoQuotaBalance('sid=ABC', '', null, { now: afterFirstExpiry }), 1166, '不得重复扣减已从汇总剔除的过期包');
  } finally { restore(); }

  // 汇总不可解析/缺失 + 明细含千分位、部分已用、超用钳制、已过期（含 10 位秒时间戳）
  restore = stubFetch(async () => mkRes({
    code: 0,
    data: {
      total_remaining_amount: '--',
      groups: [{
        category: 3,
        items: [
          { display_name: '活动赠送额度', end_time: Math.floor(afterFirstExpiry / 1000) - 120, total_amount: '200', used_amount: '0' },
          { display_name: '活动赠送额度', end_time: afterFirstExpiry + 86_400_000, total_amount: '1,000', used_amount: '250' },
          { display_name: '每日签到赠送', end_time: afterFirstExpiry + 86_400_000, total_amount: '400', used_amount: '500' },
          { display_name: '每日签到赠送', end_time: 0, total_amount: '166', used_amount: '0' },
        ],
      }],
    },
  }));
  try {
    assert.equal(await dc.fetchDoubaoQuotaBalance('sid=ABC', '', null, { now: afterFirstExpiry }), 916, '回退逐包求和：剔除过期 200，剩余 750 + 0 + 166 = 916');
  } finally { restore(); }

  // 全部过期时返回 0，不返回 null
  restore = stubFetch(async () => mkRes({
    code: 0,
    data: {
      groups: [{ category: 3, items: [{ end_time: 1798728522494, total_amount: '200', used_amount: '0' }] }],
    },
  }));
  try {
    assert.equal(await dc.fetchDoubaoQuotaBalance('sid=ABC', '', null, { now: afterFirstExpiry }), 0);
  } finally { restore(); }

  // 汇总与明细均缺失/不可解析时返回 null
  restore = stubFetch(async () => mkRes({ code: 0, data: { total_remaining_amount: 'N/A', groups: [] } }));
  try {
    assert.equal(await dc.fetchDoubaoQuotaBalance('sid=ABC'), null);
  } finally { restore(); }
});

test('fetchDoubaoStatus：千分位余额 "1,366" 与累计领取 3566 同时正确解析', async () => {
  const restore = stubFetch(async (url) => {
    const u = String(url);
    if (u.includes('/quota_balance/detail/')) {
      return mkRes({ code: 0, data: { total_remaining_amount: '1,366', groups: [] } });
    }
    if (u.includes('/campaign/v3/detail/')) {
      return mkRes({ ...DETAIL_SIGNED, data: { ...DETAIL_SIGNED.data, progress: { total_amount: 3566 } } });
    }
    throw new Error('unexpected url ' + u);
  });
  try {
    const st = await dc.fetchDoubaoStatus('sid=ABC');
    assert.equal(st.totalAmount, 1366);
    assert.equal(st.totalEarned, 3566);
  } finally { restore(); }
});

test('providers.doubao.quota：余额不可用时抛 quotaUnavailable，不展示累计点数', async () => {
  const { productImpl } = await import('../src/providers.js');
  const restore = stubFetch(async (url) => {
    const u = String(url);
    if (u.includes('/quota_balance/detail/')) return new Response('not json', { status: 200 });
    if (u.includes('/campaign/v3/detail/')) return mkRes({ ...DETAIL_SIGNED, data: { ...DETAIL_SIGNED.data, progress: { total_amount: 2600 } } });
    throw new Error('unexpected url ' + u);
  });
  try {
    await assert.rejects(
      () => productImpl('doubao').quota({ id: 'db1', name: '豆包A', provider: 'doubao', token: 'sid=ABC' }),
      (e) => e.quotaUnavailable === true
    );
  } finally { restore(); }
});

test('checkinDoubao：detail 与 claim 均缺 reward_amount 时兜底 200', async () => {
  const restore = stubFetch(async (url) => {
    const u = String(url);
    if (u.includes('/quota_balance/detail/')) return mkRes(QUOTA_BALANCE);
    if (u.includes('/detail/')) return mkRes({
      code: 0,
      data: {
        tasks: [{ task_kind: 'daily_signin', daily_checkin: { checked_in_today: false, continuous_days: 1 } }],
        progress: { total_amount: 400 },
      },
    });
    if (u.includes('/landing/checkin')) return mkRes({ code: 0, data: { checked_in: true, continuous_days: 2 } });
    throw new Error('unexpected url ' + u);
  });
  try {
    const r = await dc.checkinDoubao({ id: 'db_fallback', name: '豆包A', provider: 'doubao', token: 'sid=X' });
    assert.equal(r.status, 'checked-in');
    assert.equal(r.claimedAmount, 200);
    assert.match(r.message, /\+200 额度/);
  } finally { restore(); }
});

test('豆包轮签防风控：账号间随机停顿 4–12s（注入 sleep），memoized 跳过不停顿', async () => {
  const { runCheckinTick, _setCheckinSleepForTests, dayKey } = await import('../src/checkin.js');
  const { saveAccounts, withState } = await import('../src/store.js');
  const sleeps = [];
  _setCheckinSleepForTests(async (ms) => { sleeps.push(ms); }, () => 0.5);
  const savedHome = process.env.CREDITDADDY_HOME;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'creditdaddy-db-pool-'));
  process.env.CREDITDADDY_HOME = home;
  const restore = stubFetch(async (url) => {
    const u = String(url);
    if (u.includes('/quota_balance/detail/')) return mkRes(QUOTA_BALANCE);
    if (u.includes('/detail/')) return mkRes(DETAIL_UNSIGNED);
    if (u.includes('/landing/checkin')) return mkRes(CLAIM_OK);
    throw new Error('unexpected url ' + u);
  });
  try {
    const today = dayKey(Date.now(), 'doubao');
    await saveAccounts([
      { id: 'db_memo', name: '豆包已签', provider: 'doubao', token: 'sid=M', lastResult: null },
      { id: 'db_1', name: '豆包1', provider: 'doubao', token: 'sid=1', lastResult: null },
      { id: 'db_2', name: '豆包2', provider: 'doubao', token: 'sid=2', lastResult: null },
      { id: 'db_3', name: '豆包3', provider: 'doubao', token: 'sid=3', lastResult: null },
    ]);
    await withState((s) => { s.qoderDailyDone = { db_memo: today }; s.doubaoCooldownUntil = 0; s.doubaoRiskBlocked = null; });

    const r = await runCheckinTick({ product: 'doubao', skipIfCheckedToday: true, includeZcode: false });
    assert.equal(r.results.length, 4);
    assert.equal(r.results[0].memoized, true, '已签号应走本地记忆跳过');
    assert.equal(r.results[0].status, 'already', 'memoized 跳过应保持 already 状态');
    assert.ok(r.results[0].message && !/^already$/i.test(r.results[0].message), `memoized 跳过应附带可读 message 而非英文枚举，实际：${r.results[0].message}`);
    assert.equal(r.results[1].status, 'checked-in');
    assert.equal(r.results[2].status, 'checked-in');
    assert.equal(r.results[3].status, 'checked-in');
    // 只有 db_1→db_2 与 db_2→db_3 之间各停顿一次，memoized 后不停顿
    assert.equal(sleeps.length, 2, `期望停顿 2 次，实际 ${JSON.stringify(sleeps)}`);
    for (const ms of sleeps) assert.ok(ms >= 4000 && ms <= 12000, `停顿必须在 4–12s 范围内，实际 ${ms}`);
  } finally {
    restore();
    _setCheckinSleepForTests(null, null);
    process.env.CREDITDADDY_HOME = savedHome;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('豆包轮签防风控：命中 710010702 即停剩余豆包账号、落 15 分钟冷却，且手动单账号不被冷却拦截', async () => {
  const { runCheckinTick, _setCheckinSleepForTests, dayKey } = await import('../src/checkin.js');
  const { saveAccounts, loadAccounts, loadState, withState } = await import('../src/store.js');
  const { _setCdpForTests } = await import('../src/doubaoLocal.js');
  const sleeps = [];
  let checkinCalls = 0;
  _setCheckinSleepForTests(async (ms) => { sleeps.push(ms); }, () => 0);
  _setCdpForTests(async () => ({ status: 'failed', reason: 'result_unconfirmed' }));
  const savedHome = process.env.CREDITDADDY_HOME;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'creditdaddy-db-riskstop-'));
  process.env.CREDITDADDY_HOME = home;
  const restore = stubFetch(async (url) => {
    const u = String(url);
    if (u.includes('/quota_balance/detail/')) return mkRes(QUOTA_BALANCE);
    if (u.includes('/detail/')) return mkRes(DETAIL_UNSIGNED);
    if (u.includes('/landing/checkin')) { checkinCalls++; return mkRes(RISK_BODY); }
    throw new Error('unexpected url ' + u);
  });
  try {
    const prior = { status: 'no-activity', message: '旧状态', amount: 0, at: '2026-12-27T01:00:00.000Z' };
    await saveAccounts([
      { id: 'db_a', name: '豆包A', provider: 'doubao', token: 'sid=A', lastResult: null },
      { id: 'db_b', name: '豆包B', provider: 'doubao', token: 'sid=B', lastResult: prior },
    ]);
    await withState((s) => { s.qoderDailyDone = {}; s.doubaoCooldownUntil = 0; s.doubaoRiskBlocked = null; });

    const r1 = await runCheckinTick({ product: 'doubao', skipIfCheckedToday: true, includeZcode: false });
    assert.equal(checkinCalls, 1, '首号命中风控后不得继续请求第二个豆包账号');
    assert.equal(sleeps.length, 0, '首号失败即停，后续跳过前不得白等');
    assert.equal(r1.results[0].riskBlocked, true);
    assert.equal(r1.results[1].cooldownSkipped, true);
    assert.equal(r1.results[1].status, 'limited');
    assert.match(r1.summary, /风控暂停 1/, `汇总应单独计入风控暂停，实际：${r1.summary}`);
    assert.ok(!/本机限领/.test(r1.summary), `豆包风控暂停不得误计为本机限领，实际：${r1.summary}`);

    // 被跳过的 db_b 不得记入今日已完成 memo，也不得覆盖原本的 lastResult
    const st1 = await loadState();
    assert.equal(st1.qoderDailyDone?.db_b, undefined, '冷却跳过不得写成今日已办完');
    assert.ok(st1.doubaoCooldownUntil > Date.now() + 10 * 60 * 1000, '必须落盘约 15 分钟冷却截止时间');
    const accs1 = await loadAccounts();
    assert.equal(accs1.find((a) => a.id === 'db_b').lastResult?.status, 'no-activity', '被跳过账号的原有 lastResult 必须保留');

    // 冷却期内自动轮：两个账号都直接跳过，0 次上游请求
    const r2 = await runCheckinTick({ product: 'doubao', skipIfCheckedToday: true, includeZcode: false });
    assert.equal(checkinCalls, 1, '冷却期内自动轮不得再打豆包签到接口');
    assert.ok(r2.results.every((x) => x.cooldownSkipped === true));
    assert.match(r2.summary, /风控暂停 2/, `冷却期汇总应计入风控暂停 2，实际：${r2.summary}`);
    assert.ok(!/本机限领/.test(r2.summary));

    // 冷却期内手动单账号（onlyAccountId）：不受自动轮冷却拦截
    const r3 = await runCheckinTick({ onlyAccountId: 'db_b', skipIfCheckedToday: false });
    assert.equal(checkinCalls, 2, '手动单账号必须绕过自动轮冷却');
    assert.equal(r3.results[0].accountId, 'db_b');
    assert.equal(r3.results[0].cooldownSkipped, undefined);

    // 单账号当天已风控 ≥3 次：自动轮跳过，手动单账号仍放行（db_b 排首位，单独验证日上限而非本轮停签）
    const today = dayKey(Date.now(), 'doubao');
    await saveAccounts([
      { id: 'db_b', name: '豆包B', provider: 'doubao', token: 'sid=B', lastResult: prior },
      { id: 'db_a', name: '豆包A', provider: 'doubao', token: 'sid=A', lastResult: null },
    ]);
    await withState((s) => {
      s.doubaoCooldownUntil = 0;
      s.doubaoRiskBlocked = { day: today, accounts: { db_b: 3 }, at: new Date().toISOString() };
    });
    const r4 = await runCheckinTick({ product: 'doubao', skipIfCheckedToday: true, includeZcode: false });
    const rb4 = r4.results.find((x) => x.accountId === 'db_b');
    assert.equal(rb4.cooldownSkipped, true, '自动轮单账号风控满 3 次应跳过');
    assert.match(rb4.message, /3 次/);
    const r5 = await runCheckinTick({ onlyAccountId: 'db_b', skipIfCheckedToday: false });
    assert.equal(r5.results[0].cooldownSkipped, undefined, '手动单账号不受自动轮日上限拦截');
    assert.equal(checkinCalls, 4, 'r4 中 db_a 自动轮一次 + r5 中 db_b 手动一次');
  } finally {
    restore();
    _setCdpForTests(null);
    _setCheckinSleepForTests(null, null);
    process.env.CREDITDADDY_HOME = savedHome;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('statusLogText：日志兜底将英文状态枚举映射为中文词条，避免出现 领取失败:failed', async () => {
  const { statusLogText } = await import('../src/checkin.js');
  assert.equal(statusLogText('failed', { forFail: true }), '未知原因');
  assert.equal(statusLogText('failed'), '领取失败');
  for (const s of ['checked-in', 'already', 'partial', 'limited', 'no-activity', 'skipped', 'expired', 'ok']) {
    const txt = statusLogText(s);
    assert.ok(txt && txt !== s, `枚举 ${s} 不应原样漏出：${txt}`);
  }
});
