import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkinLingxi, fetchLingxiStatus, lingxiIdentityFromCookie, maskLingxiUid, LINGXI_TASKS_URL, LINGXI_BALANCE_URL, LINGXI_BASE } from '../src/lingxiClient.js';

// 七天一轮：每天 reward 100，第七天 200（#53 提案者实测口径）
const CYCLE_REWARDS = [100, 100, 100, 100, 100, 100, 200];
const daysOf = (claimedCount) =>
  Array.from({ length: 7 }, (_, i) => ({ claimed: i < claimedCount, reward: CYCLE_REWARDS[i] }));

function taskBody({ status = 'available', rewardAmount = 100, days = null } = {}) {
  const daily = { task_key: 'daily_check_in', status, reward_amount: rewardAmount };
  if (days) daily.extra = { check_in_days: days };
  return { result: 'ok', data: { tasks: [daily] } };
}

function mockFetch({ tasksBody, claimBody, claimStatus = 200, balanceBody } = {}) {
  return async (url) => {
    if (url === LINGXI_TASKS_URL) return { status: 200, ok: true, text: async () => JSON.stringify(tasksBody) };
    if (String(url).startsWith(`${LINGXI_BASE}/api/public/v1/tasks/daily_check_in/claim`)) {
      return { status: claimStatus, ok: claimStatus === 200, text: async () => JSON.stringify(claimBody) };
    }
    if (url === LINGXI_BALANCE_URL) return { status: 200, ok: true, text: async () => JSON.stringify(balanceBody || { data: { total_balance: 1100 } }) };
    throw new Error(`unexpected url: ${url}`);
  };
}

const account = { meta: { cookieSiteSession: { cookie: 'wps_sid=test' } } };

test('连签第 3 天：当天额 +100，不吃 claim 返回的周期累计 300', async () => {
  const r = await checkinLingxi(account, { fetchImpl: mockFetch({
    tasksBody: taskBody({ days: daysOf(2) }),
    claimBody: { result: 'ok', data: { total_claimed_credits: 300 } },
  }) });
  assert.equal(r.status, 'checked-in');
  assert.equal(r.claimedAmount, 100);
  assert.equal(r.amount, 100);
  assert.match(r.message, /\+100 灵点/);
});

test('第七天：当天额 +200（reward_amount 仍是 100，当日奖励在 check_in_days[6]）', async () => {
  const r = await checkinLingxi(account, { fetchImpl: mockFetch({
    tasksBody: taskBody({ days: daysOf(6) }),
    claimBody: { result: 'ok', data: { total_claimed_credits: 800 } },
  }) });
  assert.equal(r.status, 'checked-in');
  assert.equal(r.claimedAmount, 200);
  assert.match(r.message, /\+200 灵点/);
});

test('没有 check_in_days 时退 reward_amount，绝不虚报周期累计', async () => {
  const r = await checkinLingxi(account, { fetchImpl: mockFetch({
    tasksBody: taskBody({}),
    claimBody: { result: 'ok', data: { total_claimed_credits: 500 } },
  }) });
  assert.equal(r.claimedAmount, 100);
});

test('already 路径同样按当日奖励报数（第七天「今日已签到（+200 灵点）」）', async () => {
  const r = await checkinLingxi(account, { fetchImpl: mockFetch({
    tasksBody: taskBody({ status: 'claimed', days: daysOf(6) }),
  }) });
  assert.equal(r.status, 'already');
  assert.equal(r.amount, 200);
  assert.match(r.message, /今日已签到（\+200 灵点）/);
});

test('fetchLingxiStatus 提取 streakDays / dayReward，余额旁路失败不推翻 auth', async () => {
  const st = await fetchLingxiStatus('wps_sid=test', { fetchImpl: mockFetch({
    tasksBody: taskBody({ days: daysOf(2) }),
  }) });
  assert.equal(st.auth, true);
  assert.equal(st.checkedIn, false);
  assert.equal(st.streakDays, 2);
  assert.equal(st.dayReward, 100);
  assert.equal(st.balance, 1100);
});

test('claimed 状态（已签过）时绝不 POST claim', async () => {
  let claimed = false;
  const fetchImpl = async (url) => {
    if (String(url).includes('/claim')) { claimed = true; return { status: 200, ok: true, text: async () => '{}' }; }
    if (url === LINGXI_TASKS_URL) return { status: 200, ok: true, text: async () => JSON.stringify(taskBody({ status: 'claimed', days: daysOf(3) })) };
    return { status: 200, ok: true, text: async () => JSON.stringify({ data: { total_balance: 1100 } }) };
  };
  const r = await checkinLingxi(account, { fetchImpl });
  assert.equal(r.status, 'already');
  assert.equal(claimed, false);
});

test('lingxiIdentityFromCookie：uid cookie 即身份（多号归户键）', () => {
  assert.equal(lingxiIdentityFromCookie('wps_sid=abc; uid=1927484201; kso_sid=xyz'), '1927484201');
  assert.equal(lingxiIdentityFromCookie('uid=1'), '1');
  // 值非纯数字 → 不是 WPS uid cookie，拒绝（防误把别的站的 uid 当身份）
  assert.equal(lingxiIdentityFromCookie('uid=abc123'), null);
  assert.equal(lingxiIdentityFromCookie('uid='), null);
  assert.equal(lingxiIdentityFromCookie(''), null);
  assert.equal(lingxiIdentityFromCookie('wps_sid=abc'), null);
  // 分隔符容错：uid= 前导空格 / 无空格分号
  assert.equal(lingxiIdentityFromCookie('a=1;uid=42'), '42');
});

test('maskLingxiUid：≥7 位前3后3、4~6 位前1后1、更短全掩（手机号同款口径）', () => {
  assert.equal(maskLingxiUid('1927751197'), '192****197');
  assert.equal(maskLingxiUid('469061671'), '469****671');
  assert.equal(maskLingxiUid(1927751197), '192****197');
  assert.equal(maskLingxiUid('123456'), '1****6');
  assert.equal(maskLingxiUid('123'), '****');
  assert.equal(maskLingxiUid(''), '****');
  assert.equal(maskLingxiUid(null), '****');
});

// 面板挂点：cookie 会话签到线（灵犀 / Meoo / 豆包）没有独立产品页，
// 仪表盘最近记录/需要处理必须跳 #free，添加弹窗必须引导到网页版/粘贴捕获，
// 不能留下过滤后空白的「浏览器登录」页签（Qoder 授权链接误生成）。
test('面板挂点：cookie 会话线跳 #free、添加弹窗改引导账号会话页', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const panel = fs.readFileSync(path.join(root, 'src/panel.html'), 'utf8');
  const setMatch = /const COOKIE_SESSION_PRODUCTS = new Set\(\[([^\]]*)\]\)/.exec(panel);
  assert.ok(setMatch, 'COOKIE_SESSION_PRODUCTS 未定义');
  for (const id of ['lingxi', 'meoo', 'doubao']) assert.ok(setMatch[1].includes(`'${id}'`), `cookie 会话线缺 ${id}`);
  assert.ok(/const entryView = \(v\) => COOKIE_SESSION_PRODUCTS\.has\(v\) \? 'free' : v/.test(panel), '缺 entryView 跳转归一化');
  assert.ok(/const base = \{ view: entryView\(a\.product\)/.test(panel), '需要处理行没走 entryView');
  assert.ok(/data-view="' \+ entryView\(a\.product\)/.test(panel), '最近记录行没走 entryView');
  assert.ok(/function goView\(v\) \{\r?\n  v = entryView\(v\);/.test(panel), 'goView 未归一化 → hash 直达 #lingxi 仍空白');
  const add = /function openAdd\(product\) \{[\s\S]*?\n  const isLoomy/.exec(panel);
  assert.ok(add, 'openAdd 未找到');
  assert.ok(/if \(COOKIE_SESSION_PRODUCTS\.has\(product\)\) \{[\s\S]*?goView\('free'\)[\s\S]*?return;/.test(add[0]), '添加弹窗没引导到账号会话页');
  assert.ok(!/添加账号 → 网页登录/.test(panel), '灵犀空态仍误导去添加账号的网页登录页签');
  const dict = JSON.parse(fs.readFileSync(path.join(root, 'src/i18n/en.json'), 'utf8'));
  assert.ok(Object.keys(dict).some((k) => k.startsWith('请到「账号会话」页点')), '引导文案缺词典 key');
});
