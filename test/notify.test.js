import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  maskWebhookUrl,
  maskEmail,
  maskAccountName,
  sanitizeLogText,
  validateWebhookUrl,
  validateFeishuWebhookUrl,
  detectWebhookChannel,
  validateDailyTime,
  signFeishuPayload,
  signDingtalkPayload,
  buildFeishuCard,
  buildWebhookRequest,
  loadNotifyConfig,
  saveNotifyConfig,
  publicNotifyConfig,
  sendFeishuCard,
  sendWebhookMessage,
  sendTestNotify,
  NotifyError,
  _setNotifyTestHooks,
  _resetNotifyRateLimitForTests,
} from '../src/notify.js';

import {
  bizDayKey,
  localDayKey,
  buildDailyReportData,
  handleAnomalyFlips,
  checkinResultsToAnomalyEvents,
  notifyZcodeClaimResults,
  nextDailyNotifyRunAt,
  runDailyNotifyNow,
} from '../src/notifyReport.js';

import { withState, loadState } from '../src/store.js';

async function withTempHome(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-notify-test-'));
  const prev = process.env.CREDITDADDY_HOME;
  process.env.CREDITDADDY_HOME = dir;
  _resetNotifyRateLimitForTests();
  try {
    await fn(dir);
  } finally {
    _setNotifyTestHooks({});
    if (prev === undefined) delete process.env.CREDITDADDY_HOME;
    else process.env.CREDITDADDY_HOME = prev;
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('飞书加签算法与官方 HMAC-SHA256 规范一致', () => {
  const secret = 'test-secret-123';
  const ts = 1700000000;
  const expected = crypto.createHmac('sha256', `${ts}\n${secret}`).update('').digest('base64');
  const got = signFeishuPayload(secret, ts);
  assert.deepEqual(got, { timestamp: '1700000000', sign: expected });
});

test('Webhook URL 校验严格拦截非 https / 非官方域名 / 内嵌口令 / SSRF 地址', () => {
  const validCn = 'https://open.feishu.cn/open-apis/bot/v2/hook/abc12345-6789-0000-1111-222233334444';
  const validIntl = 'https://open.larksuite.com/open-apis/bot/v2/hook/abc12345-6789';
  assert.equal(validateFeishuWebhookUrl(validCn), validCn);
  assert.equal(validateFeishuWebhookUrl(validIntl), validIntl);

  const badCases = [
    'http://open.feishu.cn/open-apis/bot/v2/hook/abc',
    'https://evil.example.com/open-apis/bot/v2/hook/abc',
    'https://127.0.0.1/open-apis/bot/v2/hook/abc',
    'https://169.254.169.254/latest/meta-data',
    'https://localhost/open-apis/bot/v2/hook/abc',
    'https://user:pass@open.feishu.cn/open-apis/bot/v2/hook/abc',
    'https://open.feishu.cn/other/path/abc',
    'https://open.feishu.cn/open-apis/bot/v2/hook/',
    'not-a-url',
  ];
  for (const bad of badCases) {
    assert.throws(() => validateFeishuWebhookUrl(bad), NotifyError, `应拦截非法 URL: ${bad}`);
  }
});

test('脱敏工具绝不回显完整 Webhook、密钥、邮箱、手机号', () => {
  const hook = 'https://open.feishu.cn/open-apis/bot/v2/hook/1234567890abcdef';
  const masked = maskWebhookUrl(hook);
  assert.ok(!masked.includes('1234567890abcdef'));
  assert.ok(masked.includes('open.feishu.cn/open-apis/bot/v2/hook/1234…cdef'));

  assert.equal(maskEmail('alice@gmail.com'), 'al***@g***.com');
  assert.equal(maskAccountName('13912345678'), '139****5678');
  assert.equal(maskAccountName('+8613912345678'), '139****5678');
  assert.equal(maskAccountName('dev-account-02'), 'de***02');

  const log = sanitizeLogText(`fail ${hook} secret=my-super-secret`, {
    feishu: { webhookUrl: hook, secret: 'my-super-secret' },
  });
  assert.ok(!log.includes('1234567890abcdef'));
  assert.ok(!log.includes('my-super-secret'));
});

test('配置保存与脱敏回显：留空不覆盖、支持显式清除、时间校验', async () => {
  await withTempHome(async () => {
    assert.throws(() => validateDailyTime('25:99'), NotifyError);
    assert.equal(validateDailyTime('09:30'), '09:30');

    const hook = 'https://open.feishu.cn/open-apis/bot/v2/hook/abcd1234efgh5678';
    await saveNotifyConfig({
      enabled: true,
      dailyReportEnabled: true,
      dailyTime: '08:45',
      alertOnFlip: true,
      maskAccount: true,
      directOnly: true,
      feishu: { enabled: true, webhookUrl: hook, secret: 'sec-value-xyz' },
    });

    const pub = publicNotifyConfig(await loadNotifyConfig());
    assert.equal(pub.enabled, true);
    assert.equal(pub.dailyTime, '08:45');
    assert.equal(pub.directOnly, true);
    assert.equal(pub.feishu.hasWebhookUrl, true);
    assert.equal(pub.feishu.hasSecret, true);
    assert.ok(!JSON.stringify(pub).includes('abcd1234efgh5678'));
    assert.ok(!JSON.stringify(pub).includes('sec-value-xyz'));

    // 留空保存不覆盖已有 Webhook 与 secret
    await saveNotifyConfig({
      dailyTime: '09:15',
      feishu: { webhookUrl: '', secret: '' },
    });
    const afterKeep = await loadNotifyConfig();
    assert.equal(afterKeep.dailyTime, '09:15');
    assert.equal(afterKeep.feishu.webhookUrl, hook);
    assert.equal(afterKeep.feishu.secret, 'sec-value-xyz');

    // 显式清除 secret
    await saveNotifyConfig({ feishu: { clearSecret: true } });
    const afterClear = await loadNotifyConfig();
    assert.equal(afterClear.feishu.secret, '');
    assert.equal(afterClear.feishu.webhookUrl, hook);

    // 开启飞书且无 Webhook 时拒绝
    await assert.rejects(
      () => saveNotifyConfig({ enabled: true, feishu: { enabled: true, clearWebhook: true } }),
      (e) => e instanceof NotifyError && e.code === 'NOT_CONFIGURED'
    );
  });
});

test('发送行为：3xx 重定向拦截、业务码非 0 判定失败、5xx 重试 1 次、限流保护', async () => {
  await withTempHome(async () => {
    const hook = 'https://open.feishu.cn/open-apis/bot/v2/hook/mockhook12345678';
    await saveNotifyConfig({
      enabled: true,
      feishu: { enabled: true, webhookUrl: hook, secret: 's3cr3t' },
    });
    const card = buildFeishuCard({ title: '测试', template: 'blue', markdownBody: 'hi' });

    // 1) 302 重定向必须拦截且不跟随
    _setNotifyTestHooks({
      retryDelayMs: 0,
      fetchImpl: async () => new Response('', { status: 302, headers: { location: 'http://127.0.0.1:47860/api/accounts' } }),
    });
    await assert.rejects(() => sendFeishuCard(card), (e) => e.code === 'REDIRECT_BLOCKED');

    // 2) HTTP 200 但飞书返回 code != 0 → 失败且不重试
    let bizCalls = 0;
    _setNotifyTestHooks({
      retryDelayMs: 0,
      fetchImpl: async () => {
        bizCalls++;
        return new Response(JSON.stringify({ code: 19021, msg: 'sign match fail' }), { status: 200 });
      },
    });
    await assert.rejects(() => sendFeishuCard(card), (e) => e.code === 'FEISHU_ERROR');
    assert.equal(bizCalls, 1);

    // 3) 502 后重试 1 次成功，且携带合法签名与 redirect: manual
    let retryCalls = 0;
    let seenOpts = null;
    let seenBody = null;
    const fixedNow = 1700000000 * 1000;
    _setNotifyTestHooks({
      retryDelayMs: 0,
      nowMs: () => fixedNow,
      fetchImpl: async (url, opts) => {
        retryCalls++;
        seenOpts = opts;
        seenBody = JSON.parse(opts.body);
        if (retryCalls === 1) return new Response('bad gateway', { status: 502 });
        return new Response(JSON.stringify({ code: 0, msg: 'success' }), { status: 200 });
      },
    });
    const res = await sendFeishuCard(card);
    assert.equal(res.ok, true);
    assert.equal(res.attempt, 2);
    assert.equal(seenOpts.redirect, 'manual');
    assert.equal(seenBody.timestamp, '1700000000');
    assert.equal(seenBody.sign, signFeishuPayload('s3cr3t', 1700000000).sign);

    // 4) 滑动窗口限流（每分钟最多 5 次；前面已计入 3 次，再放 2 次成功，第 6 次限流）
    _resetNotifyRateLimitForTests();
    _setNotifyTestHooks({
      retryDelayMs: 0,
      fetchImpl: async () => new Response(JSON.stringify({ code: 0, msg: 'success' }), { status: 200 }),
    });
    for (let i = 0; i < 5; i++) {
      const r = await sendFeishuCard(card);
      assert.equal(r.ok, true);
    }
    await assert.rejects(() => sendFeishuCard(card), (e) => e.code === 'RATE_LIMITED');

    // 测试消息不受限流阻断
    const tRes = await sendTestNotify();
    assert.equal(tRes.ok, true);
  });
});

test('日报跨日界汇总、分单位展示、无金额不显示 +0、载荷零敏感泄露', () => {
  // 北京时间 2027-01-01 09:00（Qoder 10:00 翻日 → 业务日仍为 2026-12-31；其余 00:00 翻日 → 2027-01-01）
  const nowMs = Date.parse('2027-01-01T01:00:00Z');
  assert.equal(bizDayKey(nowMs, 'qoder'), '2026-12-31');
  assert.equal(bizDayKey(nowMs, 'workbuddy'), '2027-01-01');

  const accounts = [
    {
      id: 'q1',
      provider: 'qoder',
      name: 'alice@gmail.com',
      token: 'SECRET_TOKEN_QODER_123456',
      refreshToken: 'SECRET_RT_999999',
      lastResult: { status: 'checked-in', amount: 100, streakDays: 5, at: '2026-12-31T03:00:00Z' },
      meta: { qoderWebSession: { cookie: 'SECRET_COOKIE_ABC' }, qoderWebDead: { at: '2027-01-01T00:00:00Z' } },
    },
    {
      id: 'w1',
      provider: 'workbuddy',
      name: '13912345678',
      token: 'SECRET_TOKEN_WB_888',
      lastResult: { status: 'checked-in', amount: 0, at: '2027-01-01T00:30:00Z' },
      meta: { quotaSnapshot: { total: 2800, isCreditBalance: true, at: '2027-01-01T00:30:00Z' } },
    },
    {
      id: 'd1',
      provider: 'doubao',
      name: 'doubao-main',
      lastResult: { status: 'limited', riskBlocked: true, riskBrief: '触发风控，冷却 15 分钟', at: '2027-01-01T00:40:00Z' },
    },
    {
      id: 'l1',
      provider: 'lingxi',
      name: 'lingxi-01',
      lastResult: { status: 'checked-in', amount: 20, at: '2027-01-01T00:20:00Z' },
    },
    {
      id: 'z1',
      provider: 'zcode',
      name: 'zcode-dead@example.com',
      meta: { lastProbe: { ok: false, status: 'dead', error: '401 Unauthorized' } },
    },
  ];
  const state = {
    qoderDailyDone: { q1: '2026-12-31', w1: '2027-01-01', l1: '2027-01-01' },
  };

  const report = buildDailyReportData({ accounts, state, nowMs, maskAccount: true });
  const text = JSON.stringify(report.card);

  assert.equal(report.stats.totalClaimed, 3);
  assert.equal(report.stats.totalRisk, 1);
  assert.equal(report.stats.totalAuth, 1); // zcode pure quota dead
  assert.equal(report.stats.totalFailed, 0);
  assert.equal(report.card.card.header.template, 'red');
  assert.ok(text.includes('+100 Credits'));
  assert.ok(text.includes('+20 灵点'));
  assert.ok(text.includes('余额 2,800'));
  assert.ok(!text.includes('+0 Credits'), '拿不到金额时不得显示误导性 +0');
  assert.ok(!text.includes('`'), '飞书卡片不得包含裸反引号');
  // 零敏感明文断言
  assert.ok(!text.includes('SECRET_TOKEN_QODER_123456'));
  assert.ok(!text.includes('SECRET_RT_999999'));
  assert.ok(!text.includes('SECRET_COOKIE_ABC'));
  assert.ok(!text.includes('SECRET_TOKEN_WB_888'));
  assert.ok(!text.includes('alice@gmail.com'));
  assert.ok(!text.includes('13912345678'));
  assert.ok(!text.includes('zcode-dead@example.com'));
});

test('截图真实形态：Loomy 需验证、豆包风控精炼、QuWork 登录失效、Qoder 无活动、多号余额汇总、卡片结构合法', () => {
  const nowMs = Date.parse('2027-01-01T02:39:00Z'); // 北京 2027-01-01 10:39
  const todayIso = '2027-01-01T02:00:00Z';
  const accounts = [
    // 办公小浣熊 1/1
    {
      id: 'xhx-1',
      provider: 'xiaohuanxiong',
      name: 'xhx-user',
      lastResult: { status: 'checked-in', amount: 0, at: todayIso },
      meta: { quotaSnapshot: { total: 13300, isCreditBalance: true, at: todayIso } },
    },
    // 豆包 临时风控（旧格式 status: failed + 冗长文案）
    {
      id: 'db-1',
      provider: 'doubao',
      name: '豆包工作号作',
      lastResult: {
        status: 'failed',
        riskBlocked: true,
        message: '豆包官方对这个账号做了临时风控（code 710010702）：不是 CreditDaddy 出错，也不是账号失效；建议过几个小时或明天再签一次',
        at: todayIso,
      },
      meta: { quotaSnapshot: { total: 800, isCreditBalance: true, at: todayIso } },
    },
    // 讯飞 Loomy 2 号需要安全验证（旧格式 status: failed）
    {
      id: 'lm-1',
      provider: 'loomy',
      name: 'Loomy洋',
      lastResult: { status: 'failed', message: '今日签到需要安全验证，请在 Loomy 客户端内手动领取', at: todayIso },
    },
    {
      id: 'lm-2',
      provider: 'loomy',
      name: 'Loomy芋',
      lastResult: { status: 'failed', message: '今日签到需要安全验证，请在 Loomy 客户端内手动领取', at: todayIso },
    },
    // Qoder 国际版 无活动
    {
      id: 'qd-1',
      provider: 'qoder',
      name: 'qoder-intl',
      lastResult: { status: 'no-activity', message: '当前无活动', at: todayIso },
    },
    // QuWork 未授权
    {
      id: 'qw-1',
      provider: 'quwork',
      name: 'QuWork8',
      lastResult: { status: 'failed', message: '无权进行此操作，未登录且未提供有效的认证信息', at: todayIso },
      meta: { quotaSnapshot: { total: 5098.41, isCreditBalance: true, at: todayIso } },
    },
    // WPS 灵犀 3 号余额汇总
    {
      id: 'lx-1',
      provider: 'lingxi',
      name: 'lx-a',
      lastResult: { status: 'already', streakDays: 7, at: todayIso },
      meta: { quotaSnapshot: { total: 4000, isCreditBalance: true, at: '2027-01-01T01:00:00Z' } },
    },
    {
      id: 'lx-2',
      provider: 'lingxi',
      name: 'lx-b',
      lastResult: { status: 'already', streakDays: 7, at: todayIso },
      meta: { quotaSnapshot: { total: 2500, isCreditBalance: true, at: '2027-01-01T01:05:00Z' } },
    },
    {
      id: 'lx-3',
      provider: 'lingxi',
      name: 'lx-c',
      lastResult: { status: 'already', streakDays: 7, at: todayIso },
      meta: { quotaSnapshot: { total: 1500, isCreditBalance: true, at: '2027-01-01T01:10:00Z' } },
    },
    // LobsterAI 2 号，仅 1 号有余额快照 → 明确标注「1/2 号」
    {
      id: 'lb-1',
      provider: 'lobsterai',
      name: 'lb-a',
      lastResult: { status: 'already', streakDays: 26, at: todayIso },
      meta: { quotaSnapshot: { total: 13105.07, isCreditBalance: true, at: todayIso } },
    },
    {
      id: 'lb-2',
      provider: 'lobsterai',
      name: 'lb-b',
      lastResult: { status: 'already', streakDays: 26, at: todayIso },
    },
  ];

  const report = buildDailyReportData({ accounts, state: {}, nowMs, maskAccount: true });
  const card = report.card;
  const serialized = JSON.stringify(card);

  // 1) 状态精准分类
  assert.equal(report.stats.totalClaimed, 6);
  assert.equal(report.stats.totalAuth, 1);
  assert.equal(report.stats.totalRisk, 1);
  assert.equal(report.stats.totalVerify, 2);
  assert.equal(report.stats.totalFailed, 0);
  assert.equal(report.stats.totalNone, 1);
  assert.equal(report.stats.totalNeedAction, 4);
  assert.equal(report.stats.issuesCount, 4);
  assert.equal(card.card.header.template, 'red');

  // 2) 无裸反引号 & 无截断废话
  assert.ok(!serialized.includes('`'), '卡片 JSON 不得包含裸反引号');
  assert.ok(!serialized.includes('不是 CreditDaddy 出错'), '豆包风控废话必须精炼掉');
  assert.ok(serialized.includes('710010702'), '应保留风控错误码');
  assert.ok(serialized.includes('需安全验证，请在客户端手动领取'));
  assert.ok(serialized.includes('未登录或认证无效，请重新登录'));

  // 3) 脱敏账号不包裹在 **...** 内，防止与 *** 冲突
  assert.ok(serialized.includes(`**登录失效** · QuWork / ${maskAccountName('QuWork8')}`));
  assert.ok(serialized.includes(`**临时风控** · 豆包 / ${maskAccountName('豆包工作号作')}`));
  assert.ok(serialized.includes(`**需验证** · 讯飞 Loomy / ${maskAccountName('Loomy洋')}`));
  assert.ok(serialized.includes(`**需验证** · 讯飞 Loomy / ${maskAccountName('Loomy芋')}`));
  for (const el of card.card.elements) {
    if (el.tag !== 'markdown') continue;
    for (const line of el.content.split('\n')) {
      const withoutTags = line.replace(/\*\*(?:登录失效|失败|临时风控|需验证)\*\*/g, '');
      assert.ok(!/\*\*[^*\n]*\*\*\*[^*\n]*\*\*/.test(withoutTags), `脱敏 *** 不得被 **...** 包裹: ${line}`);
    }
  }

  // 4) Qoder 口径清晰
  assert.ok(serialized.includes('0/1 无活动'));
  assert.ok(!serialized.includes('Qoder 国际版**：0/1 已领'));

  // 5) 多号余额汇总口径
  assert.ok(serialized.includes('总余额 8,000'), 'WPS 灵犀 3 号应汇总为总余额 8,000');
  assert.ok(serialized.includes('余额合计 13,105.07（1/2 号）'), '部分账号有快照时应标注覆盖数');
  assert.ok(serialized.includes('余额 13,300'), '单号渠道仍显示余额');

  // 6) 飞书 interactive 卡片结构（column_set / hr / 异常置顶）
  assert.equal(card.msg_type, 'interactive');
  assert.equal(card.card.config.wide_screen_mode, true);
  const els = card.card.elements;
  assert.equal(els[0].tag, 'column_set');
  assert.equal(els[0].flex_mode, 'trisect');
  assert.equal(els[0].columns.length, 3);
  assert.ok(els.some((e) => e.tag === 'hr'));
  assert.ok(els.some((e) => e.tag === 'note'));
  const issueIdx = els.findIndex((e) => e.tag === 'markdown' && e.content.includes('需处理账号'));
  const detailIdx = els.findIndex((e) => e.tag === 'markdown' && e.content.includes('分渠道明细'));
  assert.ok(issueIdx > 0 && detailIdx > issueIdx, '需处理账号区必须位于分渠道明细之前');

  // 7) 通用文本摘要同步一致且无裸反引号
  assert.ok(!report.textSummary.includes('`'));
  assert.ok(report.textSummary.includes('总余额 8,000'));
  assert.ok(report.textSummary.includes('0/1 无活动'));
});

test('全绿场景：无异常时显示今日全部完成，测试消息含推送说明', async () => {
  const nowMs = Date.parse('2027-01-01T02:00:00Z');
  const report = buildDailyReportData({
    accounts: [
      { id: 't1', provider: 'trae', name: 'trae-ok', lastResult: { status: 'checked-in', at: '2027-01-01T01:00:00Z' } },
    ],
    state: {},
    nowMs,
  });
  assert.equal(report.card.card.header.template, 'green');
  const allText = JSON.stringify(report.card);
  assert.ok(allText.includes('今日全部完成'));
  assert.ok(!allText.includes('需处理账号'));

  await withTempHome(async () => {
    const hook = 'https://open.feishu.cn/open-apis/bot/v2/hook/testhook12345678';
    await saveNotifyConfig({
      enabled: true,
      dailyReportEnabled: true,
      dailyTime: '09:30',
      feishu: { enabled: true, webhookUrl: hook },
    });
    let sentBody = null;
    _setNotifyTestHooks({
      retryDelayMs: 0,
      fetchImpl: async (url, opts) => {
        sentBody = JSON.parse(opts.body);
        return new Response(JSON.stringify({ code: 0 }), { status: 200 });
      },
    });
    await sendTestNotify();
    const bodyText = JSON.stringify(sentBody);
    assert.ok(!bodyText.includes('`'));
    assert.ok(bodyText.includes('09:30'));
    assert.ok(bodyText.includes('可随时点击发送今日日报'));
  });
});

test('异常翻转事件精准区分 verify / risk / auth 且无裸反引号', async () => {
  const events = checkinResultsToAnomalyEvents([
    { accountId: 'l1', provider: 'loomy', account: '[讯飞 Loomy] Lo***洋', status: 'failed', message: '今日签到需要安全验证，请在 Loomy 客户端内手动领取' },
    { accountId: 'd1', provider: 'doubao', account: '[豆包] db1', status: 'failed', riskBlocked: true, message: '豆包官方对这个账号做了临时风控（code 710010702）：不是 CreditDaddy 出错' },
    { accountId: 'q1', provider: 'quwork', account: '[QuWork] Qu***8', status: 'failed', message: '无权进行此操作，未登录且未提供有效的认证信息' },
  ]);
  assert.deepEqual(events.map((e) => e.kind), ['verify', 'risk', 'auth']);

  await withTempHome(async () => {
    const hook = 'https://open.feishu.cn/open-apis/bot/v2/hook/flipcheck1234567';
    await saveNotifyConfig({
      enabled: true,
      alertOnFlip: true,
      feishu: { enabled: true, webhookUrl: hook },
    });
    let sentBody = null;
    _setNotifyTestHooks({
      retryDelayMs: 0,
      fetchImpl: async (url, opts) => {
        sentBody = JSON.parse(opts.body);
        return new Response(JSON.stringify({ code: 0 }), { status: 200 });
      },
    });
    const r = await handleAnomalyFlips(events);
    assert.equal(r.sent, true);
    const s = JSON.stringify(sentBody);
    assert.ok(!s.includes('`'));
    assert.ok(s.includes('需验证'));
    assert.ok(s.includes('临时风控'));
    assert.ok(s.includes('登录失效'));
    assert.ok(!s.includes('不是 CreditDaddy 出错'));
  });
});

test('已隐藏产品线严格过滤：总览统计、分渠道明细、需处理账号三处均不出现', () => {
  const nowMs = Date.parse('2027-01-01T02:39:00Z');
  const todayIso = '2027-01-01T02:00:00Z';
  const accounts = [
    {
      id: 'qd-intl',
      provider: 'qoder',
      name: 'hidden-qoder',
      lastResult: { status: 'no-activity', message: '当前无活动', at: todayIso },
      meta: { qoderWebDead: { at: todayIso } },
    },
    {
      id: 'qd-cn',
      provider: 'qoder-cn',
      name: 'hidden-qoder-cn',
      lastResult: { status: 'failed', message: '登录已过期', at: todayIso },
    },
    {
      id: 'ac-1',
      provider: 'autoclaw',
      name: 'hidden-autoclaw',
      lastResult: { status: 'checked-in', amount: 100, at: todayIso },
    },
    {
      id: 'wb-1',
      provider: 'workbuddy',
      name: 'visible-wb',
      lastResult: { status: 'checked-in', amount: 100, at: todayIso },
    },
  ];

  const report = buildDailyReportData({
    accounts,
    state: {},
    hiddenComponents: ['qoder', 'mirasim', 'qwenwork', 'catpaw', 'autoclaw'],
    nowMs,
  });
  const cardText = JSON.stringify(report.card);
  assert.equal(report.stats.totalClaimed, 1);
  assert.equal(report.stats.totalNone, 0);
  assert.equal(report.stats.totalNeedAction, 0);
  assert.equal(report.stats.issuesCount, 0);
  assert.equal(report.card.card.header.template, 'green');
  assert.ok(!cardText.includes('Qoder'));
  assert.ok(!cardText.includes('AutoClaw'));
  assert.ok(cardText.includes('WorkBuddy 国内版'));
  assert.ok(!report.textSummary.includes('Qoder'));
  assert.ok(!report.textSummary.includes('AutoClaw'));
});

test('通用 Webhook 支持飞书 / 钉钉 / 企业微信 / ntfy / 通用 JSON，并保持 SSRF 防护', async () => {
  // 1) URL 校验
  const urls = {
    feishu: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc1234567890',
    dingtalk: 'https://oapi.dingtalk.com/robot/send?access_token=abc123456',
    wecom: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc123456',
    ntfy: 'https://ntfy.sh/creditdaddy-alerts',
    generic: 'https://hooks.example.com/notify/creditdaddy',
  };
  for (const [expected, u] of Object.entries(urls)) {
    assert.equal(validateWebhookUrl(u), u);
    assert.equal(detectWebhookChannel(u), expected);
  }
  assert.throws(() => validateWebhookUrl('http://hooks.example.com/notify'), NotifyError);
  assert.throws(() => validateWebhookUrl('https://127.0.0.1/hook'), NotifyError);
  assert.throws(() => validateWebhookUrl('https://user:pass@hooks.example.com/hook'), NotifyError);
  assert.throws(() => validateWebhookUrl('https://hooks.example.com/'), NotifyError);
  assert.ok(!maskWebhookUrl(urls.dingtalk).includes('abc123456'));

  // 2) 各通道载荷无裸反引号且符合规范
  const msg = {
    title: 'CreditDaddy 每日签到日报 · 01-01',
    markdownBody: '总览：已领 **5** · 需处理 **0** · 无活动 **0**',
    textSummary: '总览：已领 **5** · 需处理 **0** · 无活动 **0**\n\n✅ **WorkBuddy 国内版**：5/5 已领',
    stats: { totalClaimed: 5, totalNeedAction: 0, totalNone: 0 },
  };
  const dtReq = buildWebhookRequest({ url: urls.dingtalk, secret: 'SEC_DT', message: msg, tsMs: 1700000000000 });
  assert.equal(dtReq.channel, 'dingtalk');
  assert.ok(dtReq.url.includes('timestamp=1700000000000'));
  assert.ok(dtReq.url.includes(encodeURIComponent(signDingtalkPayload('SEC_DT', 1700000000000).sign)));
  assert.equal(JSON.parse(dtReq.body).msgtype, 'markdown');
  assert.ok(!dtReq.body.includes('`'));

  const wcReq = buildWebhookRequest({ url: urls.wecom, message: msg });
  assert.equal(wcReq.channel, 'wecom');
  assert.equal(JSON.parse(wcReq.body).msgtype, 'markdown');
  assert.ok(!wcReq.body.includes('`'));

  const ntfyReq = buildWebhookRequest({ url: urls.ntfy, secret: 'tk_abc', message: msg });
  assert.equal(ntfyReq.channel, 'ntfy');
  assert.equal(ntfyReq.headers.Authorization, 'Bearer tk_abc');
  assert.equal(ntfyReq.headers.Markdown, 'yes');
  assert.ok(!ntfyReq.body.includes('`'));

  const genReq = buildWebhookRequest({ url: urls.generic, secret: 'hmac_sec', message: msg, tsMs: 1700000000000 });
  assert.equal(genReq.channel, 'generic');
  assert.ok(genReq.headers['X-CreditDaddy-Signature']);
  assert.equal(JSON.parse(genReq.body).source, 'CreditDaddy');
  assert.equal(JSON.parse(genReq.body).stats.totalClaimed, 5);
  assert.ok(!genReq.body.includes('`'));

  // 3) 钉钉业务错误 errcode != 0 判定失败
  await withTempHome(async () => {
    await saveNotifyConfig({ enabled: true, webhookUrl: urls.dingtalk });
    _setNotifyTestHooks({
      retryDelayMs: 0,
      fetchImpl: async () => new Response(JSON.stringify({ errcode: 310000, errmsg: 'sign not match' }), { status: 200 }),
    });
    await assert.rejects(() => sendWebhookMessage(msg), (e) => e.code === 'WEBHOOK_ERROR');
  });
});

test('ZCode 自动领取结果通知：脱敏、无裸反引号、同日指纹去重、全已领静默', async () => {
  await withTempHome(async () => {
    await saveNotifyConfig({
      enabled: true,
      maskAccount: true,
      webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/zcodehook123456',
    });
    const sent = [];
    _setNotifyTestHooks({
      retryDelayMs: 0,
      fetchImpl: async (url, opts) => {
        sent.push(JSON.parse(opts.body));
        return new Response(JSON.stringify({ code: 0 }), { status: 200 });
      },
    });

    // 全 already 默认不打扰
    const rAlready = await notifyZcodeClaimResults([
      { accountId: 'z1', account: 'alice@gmail.com', provider: 'zcode', status: 'already', message: '今日已领过' },
    ]);
    assert.equal(rAlready.sent, false);
    assert.equal(rAlready.skipped, 'already-only');
    assert.equal(sent.length, 0);

    // 仅失败 / 需手动验证（无成功领取）时不主动打扰
    const rFailOnly = await notifyZcodeClaimResults([
      { accountId: 'z2', account: '13912345678', provider: 'zcode', status: 'failed', message: '有 1 个活动需要验证码，请在面板手动领取' },
    ]);
    assert.equal(rFailOnly.sent, false);
    assert.equal(rFailOnly.skipped, 'no-claim');
    assert.equal(sent.length, 0);

    // 真实领取成功 + 超长需手动验证码文案 → 发送 1 次，且精炼为完整短句不截断
    const batch = [
      { accountId: 'z1', account: 'alice@gmail.com', provider: 'zcode', status: 'checked-in', message: '已领取周活动' },
      { accountId: 'z2', account: '13912345678', provider: 'zcode', status: 'failed', message: '有 2 个活动需要验证码，请在面板手动领取（打开「活动领取」完成人机验证）；若仍报验证码失败，请在官方 ZCode 客户端内领取——服务端对该账号的投放可能只在客户端生效' },
    ];
    const r1 = await notifyZcodeClaimResults(batch);
    assert.equal(r1.sent, true);
    assert.equal(sent.length, 1);
    const bodyText = JSON.stringify(sent[0]);
    assert.ok(!bodyText.includes('`'));
    assert.ok(!bodyText.includes('alice@gmail.com'));
    assert.ok(!bodyText.includes('13912345678'));
    assert.ok(bodyText.includes('已领取'));
    assert.ok(bodyText.includes('需手动验证'));
    assert.ok(bodyText.includes('2 个活动需验证码，请在面板手动领取'));
    assert.ok(!bodyText.includes('若仍报验证码失败'), '超长验证码引导文案应精炼为短句');

    // 相同结果重复触发 → 去重不轰炸
    const r2 = await notifyZcodeClaimResults(batch);
    assert.equal(r2.sent, false);
    assert.equal(r2.skipped, 'duplicate');
    assert.equal(sent.length, 1);
  });
});

test('多通道同时开启：飞书 + 钉钉 + 企微并发推送、单通道失败不影响其余、留空不覆盖各自密钥、可单通道测试', async () => {
  await withTempHome(async () => {
    const feishuUrl = 'https://open.feishu.cn/open-apis/bot/v2/hook/multi-feishu-123456';
    const dingUrl = 'https://oapi.dingtalk.com/robot/send?access_token=multi-ding-123456';
    const wecomUrl = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=multi-wecom-123456';

    await saveNotifyConfig({
      enabled: true,
      dailyReportEnabled: true,
      dailyTime: '09:00',
      channels: [
        { id: 'c_fs', name: '飞书群', type: 'auto', enabled: true, webhookUrl: feishuUrl, secret: 'fs-sec', directOnly: true },
        { id: 'c_dt', name: '钉钉群', type: 'auto', enabled: true, webhookUrl: dingUrl, secret: 'dt-sec', directOnly: false },
        { id: 'c_wc', name: '企微群', type: 'auto', enabled: true, webhookUrl: wecomUrl, secret: '', directOnly: false },
        { id: 'c_off', name: '备用ntfy', type: 'ntfy', enabled: false, webhookUrl: 'https://ntfy.sh/cd-backup', secret: 'ntfy-tok' },
      ],
    });

    // 对外脱敏视图不得回显任何地址或密钥
    const pub = publicNotifyConfig(await loadNotifyConfig());
    assert.equal(pub.channels.length, 4);
    assert.equal(pub.activeChannelCount, 3);
    const pubJson = JSON.stringify(pub);
    assert.ok(!pubJson.includes('multi-feishu-123456'));
    assert.ok(!pubJson.includes('multi-ding-123456'));
    assert.ok(!pubJson.includes('multi-wecom-123456'));
    assert.ok(!pubJson.includes('fs-sec'));
    assert.ok(!pubJson.includes('dt-sec'));
    assert.ok(!pubJson.includes('ntfy-tok'));

    // 留空保存不覆盖各自已有 URL 与 secret
    await saveNotifyConfig({
      channels: [
        { id: 'c_fs', name: '飞书主力群', type: 'auto', enabled: true, directOnly: true },
        { id: 'c_dt', name: '钉钉群', type: 'auto', enabled: true, directOnly: false },
        { id: 'c_wc', name: '企微群', type: 'auto', enabled: true, directOnly: false },
        { id: 'c_off', name: '备用ntfy', type: 'ntfy', enabled: false },
      ],
    });
    const afterKeep = await loadNotifyConfig();
    assert.equal(afterKeep.channels[0].name, '飞书主力群');
    assert.equal(afterKeep.channels[0].webhookUrl, feishuUrl);
    assert.equal(afterKeep.channels[0].secret, 'fs-sec');
    assert.equal(afterKeep.channels[1].webhookUrl, dingUrl);
    assert.equal(afterKeep.channels[1].secret, 'dt-sec');
    assert.equal(afterKeep.channels[2].webhookUrl, wecomUrl);

    // 广播：飞书与企微成功，钉钉失败 → 整体仍成功且不跳过企微，禁用通道不被调用
    const hits = [];
    _setNotifyTestHooks({
      retryDelayMs: 0,
      fetchImpl: async (url, opts) => {
        hits.push({ url, directOnly: opts.directOnly, body: opts.body });
        if (url.includes('dingtalk.com')) {
          return new Response(JSON.stringify({ errcode: 310000, errmsg: 'bad sign' }), { status: 200 });
        }
        return new Response(JSON.stringify({ code: 0, errcode: 0 }), { status: 200 });
      },
    });
    const res = await sendWebhookMessage({
      title: 'CreditDaddy 多通道广播',
      markdownBody: '已领 **3** · 需处理 **0**',
      textSummary: '已领 **3** · 需处理 **0**',
    });
    assert.equal(res.ok, true);
    assert.equal(res.sentCount, 2);
    assert.equal(res.totalCount, 3);
    assert.equal(res.failed.length, 1);
    assert.equal(res.failed[0].id, 'c_dt');
    assert.equal(hits.length, 3);
    assert.ok(!hits.some((h) => h.url.includes('ntfy.sh')), '未启用通道不应被推送');
    assert.equal(hits.find((h) => h.url.includes('feishu.cn')).directOnly, true);

    // 单通道测试只发给目标通道（且留空字段自动回退已存值）
    hits.length = 0;
    const singleTest = await sendTestNotify({ channel: { id: 'c_wc' } });
    assert.equal(singleTest.ok, true);
    assert.equal(singleTest.sentCount, 1);
    assert.equal(hits.length, 1);
    assert.ok(hits[0].url.includes('qyapi.weixin.qq.com'));
  });
});

test('异常状态翻转即时提醒：首次发 1 次、同态不轰炸、恢复重置、再失败重发', async () => {
  await withTempHome(async () => {
    const hook = 'https://open.feishu.cn/open-apis/bot/v2/hook/fliphook12345678';
    await saveNotifyConfig({
      enabled: true,
      alertOnFlip: true,
      feishu: { enabled: true, webhookUrl: hook },
    });
    let sentCount = 0;
    _setNotifyTestHooks({
      retryDelayMs: 0,
      fetchImpl: async () => {
        sentCount++;
        return new Response(JSON.stringify({ code: 0 }), { status: 200 });
      },
    });

    const failEvents = checkinResultsToAnomalyEvents([
      { accountId: 'a1', provider: 'trae', account: '[Trae 国内版] dev@example.com', status: 'failed', error: '401 expired' },
    ]);

    const r1 = await handleAnomalyFlips(failEvents);
    assert.equal(r1.sent, true);
    assert.equal(sentCount, 1);

    // 连续同样失败 → 静默
    const r2 = await handleAnomalyFlips(failEvents);
    assert.equal(r2.sent, false);
    assert.equal(sentCount, 1);

    // 恢复正常 → 清除状态不发消息
    const okEvents = checkinResultsToAnomalyEvents([
      { accountId: 'a1', provider: 'trae', account: '[Trae 国内版] dev@example.com', status: 'checked-in' },
    ]);
    const r3 = await handleAnomalyFlips(okEvents);
    assert.equal(r3.sent, false);
    assert.equal((await loadState()).notifyAnomalyState?.a1, undefined);

    // 再次失败 → 重新提醒
    const r4 = await handleAnomalyFlips(failEvents);
    assert.equal(r4.sent, true);
    assert.equal(sentCount, 2);
  });
});

test('每日定时调度：未到点等待、过点补发一次、同日不重发', async () => {
  await withTempHome(async () => {
    const hook = 'https://open.feishu.cn/open-apis/bot/v2/hook/dailyhook1234567';
    await saveNotifyConfig({
      enabled: true,
      dailyReportEnabled: true,
      dailyTime: '09:00',
      feishu: { enabled: true, webhookUrl: hook },
    });
    await withState((s) => { s.qoderDailyDone = {}; });

    let sentCount = 0;
    _setNotifyTestHooks({
      retryDelayMs: 0,
      fetchImpl: async () => {
        sentCount++;
        return new Response(JSON.stringify({ code: 0 }), { status: 200 });
      },
    });

    const morning = new Date(2027, 0, 1, 8, 30, 0).getTime();
    const after = new Date(2027, 0, 1, 9, 15, 0).getTime();

    const cfgBefore = await loadNotifyConfig();
    const nextBefore = nextDailyNotifyRunAt(morning, cfgBefore);
    assert.equal(new Date(nextBefore).getHours(), 9);
    assert.equal(new Date(nextBefore).getMinutes(), 0);

    // 未到点不发
    const rEarly = await runDailyNotifyNow({ nowMs: morning });
    assert.equal(rEarly.sent, false);
    assert.equal(rEarly.skipped, 'not-due');
    assert.equal(sentCount, 0);

    // 过点补发一次
    const rDue = await runDailyNotifyNow({ nowMs: after });
    assert.equal(rDue.sent, true);
    assert.equal(sentCount, 1);

    const cfgAfter = await loadNotifyConfig();
    assert.equal(cfgAfter.lastDailyRunDay, localDayKey(after));

    // 同日再次触发不重发
    const rDup = await runDailyNotifyNow({ nowMs: after + 10 * 60 * 1000 });
    assert.equal(rDup.sent, false);
    assert.equal(rDup.skipped, 'already-sent');
    assert.equal(sentCount, 1);
  });
});

test('ntfy 中文标题走 RFC 2047 UTF-8 Base64 编码，避免 Node fetch ByteString 崩溃', () => {
  const title = 'CreditDaddy 每日签到日报 · 01-01';
  const req = buildWebhookRequest({
    url: 'https://ntfy.sh/creditdaddy-test',
    channelType: 'ntfy',
    secret: 'tk_ascii_123',
    message: { title, textSummary: '已领 **3**' },
  });
  // 真实 undici Headers 校验（修复前此处必抛 TypeError）
  const hdrs = new Headers(req.headers);
  const raw = hdrs.get('Title');
  assert.match(raw, /^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
  const b64 = raw.slice('=?UTF-8?B?'.length, -2);
  assert.equal(Buffer.from(b64, 'base64').toString('utf8'), title);

  // 纯 ASCII 标题保持原样可读
  const asciiReq = buildWebhookRequest({
    url: 'https://ntfy.sh/creditdaddy-test',
    channelType: 'ntfy',
    message: { title: 'CreditDaddy OK', textSummary: 'ok' },
  });
  assert.equal(new Headers(asciiReq.headers).get('Title'), 'CreditDaddy OK');
});

test('部分通道失败时日报不清空 lastError，并透出 failed / sentCount / totalCount', async () => {
  await withTempHome(async () => {
    await saveNotifyConfig({
      enabled: true,
      dailyReportEnabled: true,
      dailyTime: '09:00',
      channels: [
        { id: 'c_ok', name: '飞书群', type: 'auto', enabled: true, webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/partial-ok-12345' },
        { id: 'c_bad', name: '钉钉群', type: 'auto', enabled: true, webhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=partial-bad-12345' },
      ],
    });
    _setNotifyTestHooks({
      retryDelayMs: 0,
      fetchImpl: async (url) => {
        if (url.includes('dingtalk.com')) {
          return new Response(JSON.stringify({ errcode: 310000, errmsg: 'sign not match' }), { status: 200 });
        }
        return new Response(JSON.stringify({ code: 0 }), { status: 200 });
      },
    });

    const r = await runDailyNotifyNow({ force: true, nowMs: new Date(2027, 0, 1, 10, 0, 0).getTime() });
    assert.equal(r.sent, true);
    assert.equal(r.sentCount, 1);
    assert.equal(r.totalCount, 2);
    assert.equal(r.failed.length, 1);
    assert.equal(r.failed[0].name, '钉钉群');

    const saved = await loadNotifyConfig();
    assert.ok(saved.lastError && saved.lastError.includes('部分通道失败') && saved.lastError.includes('钉钉群'),
      `lastError 应保留部分失败明细，实得: ${saved.lastError}`);
  });
});
