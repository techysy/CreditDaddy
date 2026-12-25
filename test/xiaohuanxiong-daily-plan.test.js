/**
 * 办公小浣熊「每日定时签到」（1.9.0）回归钉：
 *   - 计划读写（xhxDailyPlan / setXhxDailyPlan / markXhxDailyRan）落 zcode-net.json 的 xhxPlan 段，
 *     与 ZCode 的 dailyPlan 互不影响；
 *   - xhxNextPlanRunAt：今天未到点→今天到点；今天已过未跑→1h 内补跑；今天已跑→明天同刻；
 *   - 自动全量轮仍不碰小浣熊（既有口径不变），scheduled:true 的定时轮才放行；
 *   - 无验证码 provider（NAS/CLI）时 scheduled 轮如实标失败并提示去桌面版/手动，不谎报「需手动」；
 *   - daemon GET/PUT /api/xiaohuanxiong/plan 读写计划。
 * 全部注入 fetch / 临时 HOME，无网络。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

process.env.CREDITDADDY_HOME = await fs.mkdtemp(path.join(os.tmpdir(), 'xhx-plan-test-'));

const { runCheckinTick, xhxNextPlanRunAt, xhxDailyPlanInfo } = await import('../src/checkin.js');
const { saveAccounts, loadSettings, saveSettings, saveState } = await import('../src/store.js');
const zc = await import('../src/zcodeClient.js');
const xhx = await import('../src/xiaohuanxiongClient.js');

const JWT = 'hdr.payload.sig';
const okRes = (body) => ({ ok: true, status: 200, json: async () => body });
const realFetch = globalThis.fetch;

let calls = [];
function installProvider(withProvider = true) {
  calls = [];
  xhx.setXhxCaptchaProvider(withProvider ? async () => ({ captchaParam: 'CAPTCHA-PARAM' }) : null);
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith('http://127.0.0.1:') || u.startsWith('http://localhost:')) return realFetch(url, init);   // 本机 daemon 直通
    calls.push(u);
    if (u.includes('setting_info')) return okRes({ code: 0, data: { daily_point_claim: { enabled: true, status: 'claimable' } } });
    if (u.includes('prepare')) return okRes({ code: 0, data: { claim_token: 'CT1', points: 100 } });
    if (u.includes('/daily-claim')) return okRes({ code: 0, data: { status: 'claimed', granted_points: 100, available_points: 3100 } });
    throw new Error('unexpected ' + u);
  };
}

test.beforeEach(async () => {
  await saveAccounts([{ id: 'xhx-1', provider: 'xiaohuanxiong', name: '小浣熊', token: JWT }]);
  await saveState({});   // 清掉上一条用例的当日已领记忆
  // 关掉全局自动签到（避免测试里其它定时逻辑干扰；定时轮是显式调 runCheckinTick 测的）
  await saveSettings({ autoCheckin: false });
  installProvider(true);
});
test.after(() => { xhx.setXhxCaptchaProvider(null); });

test('计划读写：默认关闭 09:00，落 xhxPlan 段，不影响 ZCode dailyPlan', () => {
  const p0 = zc.xhxDailyPlan();
  assert.equal(p0.enabled, false);
  assert.equal(p0.time, '09:00');
  zc.setXhxDailyPlan({ enabled: true, time: '20:30' });
  const p1 = zc.xhxDailyPlan();
  assert.equal(p1.enabled, true);
  assert.equal(p1.time, '20:30');
  // ZCode 的每日计划不受影响
  assert.equal(zc.dailyClaimPlan().enabled, false);
  // 非法时刻被拒
  assert.throws(() => zc.setXhxDailyPlan({ enabled: true, time: '25:99' }), /HH:MM/);
  // 取消
  zc.setXhxDailyPlan({ enabled: false });
  assert.equal(zc.xhxDailyPlan().enabled, false);
  // 清理回默认
  zc.setXhxDailyPlan({ enabled: false, time: '09:00' });
  zc.markXhxDailyRan('');
});

test('xhxNextPlanRunAt：今天未到点→今天；已过未跑→1h 内补跑；今天已跑→明天', () => {
  zc.setXhxDailyPlan({ enabled: false, time: '09:00' });
  assert.equal(xhxNextPlanRunAt(Date.UTC(2026, 11, 24, 1, 0)), null, '未开启应为 null');
  zc.setXhxDailyPlan({ enabled: true, time: '09:00' });
  const d = new Date(2026, 11, 24, 8, 0, 0); // 本地 8:00，未到 9:00
  const at = xhxNextPlanRunAt(d.getTime());
  assert.equal(new Date(at).getHours(), 9);
  assert.equal(new Date(at).getMinutes(), 0);
  const late = new Date(2026, 11, 24, 10, 0, 0).getTime(); // 已过 9:00 未跑
  const at2 = xhxNextPlanRunAt(late);
  assert.ok(at2 - late <= 60 * 60 * 1000 + 1000 && at2 > late, '已过未跑应在 1h 内补跑');
  // 今天已跑 → 明天 9:00
  const todayKey = (() => { const x = new Date(late); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; })();
  zc.markXhxDailyRan(todayKey);
  const at3 = xhxNextPlanRunAt(late);
  const t3 = new Date(at3);
  assert.equal(t3.getHours(), 9);
  assert.equal(t3.getDate(), new Date(late).getDate() + 1);
  zc.setXhxDailyPlan({ enabled: false, time: '09:00' });
  zc.markXhxDailyRan('');
});

test('自动全量轮仍不碰小浣熊；scheduled:true 的定时轮才放行并能领到', async () => {
  calls = [];
  const rAuto = await runCheckinTick({});
  assert.equal(rAuto.results.length, 0, '普通自动轮不应选中 xiaohuanxiong');
  assert.equal(calls.length, 0);
  const rSch = await runCheckinTick({ product: 'xiaohuanxiong', skipIfCheckedToday: true, includeZcode: false, scheduled: true });
  assert.equal(rSch.results.length, 1);
  assert.equal(rSch.results[0].provider, 'xiaohuanxiong');
  assert.equal(rSch.results[0].status, 'checked-in');
  assert.ok(calls.some((u) => u.includes('/daily-claim')), '应真的打到领取端点');
});

test('无验证码 provider（NAS/CLI）时 scheduled 轮如实标失败并提示桌面版/手动，不谎报', async () => {
  installProvider(false);
  const r = await runCheckinTick({ product: 'xiaohuanxiong', skipIfCheckedToday: false, includeZcode: false, scheduled: true });
  assert.equal(r.results.length, 1);
  assert.equal(r.results[0].status, 'failed');
  assert.match(String(r.results[0].message || r.results[0].error || ''), /滑块/);
  // 手动单领在无 provider 时仍是 limited（既有口径不变）
  const rm = await runCheckinTick({ onlyAccountId: 'xhx-1', skipIfCheckedToday: false });
  assert.equal(rm.results[0].status, 'limited');
});

test('到点动作：已过时刻未跑 → 触发一次并记账；同日再调不重复；未到点不触发；关闭不触发', async () => {
  const { runXhxScheduledCheckin } = await import('../src/checkin.js');
  zc.setXhxDailyPlan({ enabled: true, time: '09:00' });
  zc.markXhxDailyRan('');
  const day = new Date(2026, 11, 24, 8, 0, 0).getTime();   // 未到 9:00
  assert.equal(await runXhxScheduledCheckin(day), null, '未到点不应触发');
  calls = [];
  const due = new Date(2026, 11, 24, 10, 0, 0).getTime();  // 已过 9:00
  // 清掉上一条用例留下的当日已领记忆（skipIfCheckedToday: true 会按 memo 跳过）
  await saveState({});
  const r1 = await runXhxScheduledCheckin(due);
  assert.ok(r1 && r1.results.length === 1 && r1.results[0].status === 'checked-in', '到点应触发一轮并领到');
  assert.ok(calls.some((u) => u.includes('/daily-claim')));
  const r2 = await runXhxScheduledCheckin(due);
  assert.equal(r2, null, '同日已跑不应重复触发');
  zc.setXhxDailyPlan({ enabled: false, time: '09:00' });
  zc.markXhxDailyRan('');
  assert.equal(await runXhxScheduledCheckin(due), null, '关闭后不应触发');
  zc.setXhxDailyPlan({ enabled: false, time: '09:00' });
  zc.markXhxDailyRan('');
});

// 2026-12-25 用户拍板：定时到点「自动领，被拦就弹一次滑块让人工过」——一次，不是两次。
// 旧逻辑在验证码被拒后还会再要一轮（且把上游 1000204=今日已领 误当「需验证码」），
// 于是到点弹完一次没拖过又弹第二次，人在旁边也被吵两次。
test('定时轮到点被滑块拦下 → 只弹一次，不再要第二次验证码', async () => {
  let capCount = 0, claimCount = 0;
  xhx.setXhxCaptchaProvider(async () => { capCount++; return { captchaParam: 'CAP-' + capCount }; });
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('setting_info')) return okRes({ code: 0, data: { daily_point_claim: { enabled: true, status: 'claimable' } } });
    if (u.includes('prepare')) return okRes({ code: 0, data: { claim_token: 'CT1', points: 300 } });
    claimCount++;
    return okRes({ code: 1000201, message: 'captcha_invalid' });
  };
  const r = await runCheckinTick({ product: 'xiaohuanxiong', skipIfCheckedToday: false, includeZcode: false, scheduled: true });
  assert.equal(r.results[0].status, 'limited', '被拦下如实给「待人工」，不谎报已领也不报失败');
  assert.equal(capCount, 1, '定时轮只弹一次滑块');
  assert.equal(claimCount, 1, '只发一次 claim');
  installProvider(true);
});

test('手动轮被拦下仍可重试一轮（与定时轮不同口径，用户在面板前等着）', async () => {
  let capCount = 0, claimCount = 0;
  xhx.setXhxCaptchaProvider(async () => { capCount++; return { captchaParam: 'CAP-' + capCount }; });
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('setting_info')) return okRes({ code: 0, data: { daily_point_claim: { enabled: true, status: 'claimable' } } });
    if (u.includes('prepare')) return okRes({ code: 0, data: { claim_token: 'CT1', points: 300 } });
    claimCount++;
    return okRes({ code: claimCount === 1 ? 1000201 : 0, ...(claimCount === 1 ? { message: 'captcha_invalid' } : { data: { status: 'claimed', granted_points: 300, available_points: 9279 } }) });
  };
  const r = await runCheckinTick({ onlyAccountId: 'xhx-1', skipIfCheckedToday: false });
  assert.equal(r.results[0].status, 'checked-in');
  assert.equal(capCount, 2, '手动轮被拒后换一张验证码再试一轮');
  installProvider(true);
});

test('本日已领后，点「立即领取」/「领取全部」不重复打上游 prepare/弹滑块', async () => {
  // 先领一次：成功状态随本轮落 meta.xhxClaim（上游权威口径，面板徽章读同一份）
  const r1 = await runCheckinTick({ onlyAccountId: 'xhx-1', skipIfCheckedToday: false });
  assert.equal(r1.results[0].status, 'checked-in');
  assert.ok(calls.length > 0, '首轮应真打上游');
  // 再点单领 / 手动领取全部：本地 xhxClaim 快路径直接短路，零上游请求、零滑块
  for (const opts of [{ onlyAccountId: 'xhx-1', skipIfCheckedToday: false }, { manual: true, skipIfCheckedToday: false }]) {
    calls = [];
    const r = await runCheckinTick(opts);
    assert.equal(r.results.length, 1);
    assert.equal(r.results[0].status, 'already', '本日已领应直接返回 already');
    assert.equal(calls.length, 0, '不应再打 setting_info/prepare/claim，也不弹滑块');
  }
});

// 1.9.0-test 期间「滑块没过」也被写进 state.json 的当日已签记忆（limited 记账），
// 于是当天真正可领的号被本地记忆挡死、点「立即签到」直接回「今日已领」——
// 小浣熊的已领判定改走上游 setting_info / meta.xhxClaim 后，这份记忆必须不再参与。
test('旧污染记忆（state.json 记了今日已签）不得挡住真正可领的号', async () => {
  const { loadState, saveState } = await import('../src/store.js');
  const st = await loadState();
  st.qoderDailyDone = { ...(st.qoderDailyDone || {}), 'xhx-1': new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10) };
  await saveState(st);
  calls = [];
  const r = await runCheckinTick({ onlyAccountId: 'xhx-1', skipIfCheckedToday: true });
  assert.equal(r.results[0].status, 'checked-in', '上游说可领就必须真去领，不能被本地记忆短路');
  assert.ok(calls.some((u) => u.includes('/daily-claim')), '应真打到领取端点');
});

test('滑块没过 → 不再写当日已签记忆（明天/稍后还能继续领）', async () => {
  xhx.setXhxCaptchaProvider(async () => ({ captchaParam: 'BAD' }));
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('setting_info')) return okRes({ code: 0, data: { daily_point_claim: { enabled: true, status: 'claimable' } } });
    if (u.includes('prepare')) return okRes({ code: 0, data: { claim_token: 'CT1', points: 300 } });
    return okRes({ code: 1000201, message: 'captcha_invalid' });
  };
  const r = await runCheckinTick({ onlyAccountId: 'xhx-1', skipIfCheckedToday: false });
  assert.equal(r.results[0].status, 'limited');
  const { loadState } = await import('../src/store.js');
  const st = await loadState();
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  assert.notEqual(st.qoderDailyDone && st.qoderDailyDone['xhx-1'], today, '验证码没过不得记成今日已领');
  installProvider(true);
});

test('daemon /api/xiaohuanxiong/plan：GET 读 / PUT 存并回 dailyPlan', async () => {
  const daemon = await import('../src/daemon.js');
  const { server, port } = await daemon.startDaemon(0, '127.0.0.1');
  try {
    const base = `http://127.0.0.1:${port}`;
    const g0 = await (await fetch(base + '/api/xiaohuanxiong/plan')).json();
    assert.equal(g0.dailyPlan.enabled, false);
    const put = await fetch(base + '/api/xiaohuanxiong/plan', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dailyPlan: { enabled: true, time: '20:00' } }) });
    assert.equal(put.status, 200);
    const pj = await put.json();
    assert.equal(pj.dailyPlan.enabled, true);
    assert.equal(pj.dailyPlan.time, '20:00');
    assert.ok(pj.dailyPlan.nextRunAt, '保存后应回下次触发时刻');
    const g1 = await (await fetch(base + '/api/xiaohuanxiong/plan')).json();
    assert.equal(g1.dailyPlan.enabled, true);
    // 非法时刻 400
    const bad = await fetch(base + '/api/xiaohuanxiong/plan', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dailyPlan: { enabled: true, time: '99:99' } }) });
    assert.equal(bad.status, 400);
    // status 里带 scheduler.xiaohuanxiong.dailyPlan
    const st = await (await fetch(base + '/api/status')).json();
    assert.equal(st.scheduler.xiaohuanxiong.dailyPlan.enabled, true);
    assert.equal(st.scheduler.xiaohuanxiong.dailyPlan.time, '20:00');
    // 清理：取消计划
    await fetch(base + '/api/xiaohuanxiong/plan', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dailyPlan: { enabled: false } }) });
  } finally {
    await new Promise((r) => server.close(r));
    const logger = await import('../src/logger.js');
    logger.closeArchiveStream && logger.closeArchiveStream();
  }
});
