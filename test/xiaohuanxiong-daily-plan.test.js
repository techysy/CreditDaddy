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

test('本日已领后，点「立即领取」/「领取全部」不重复打上游 prepare/弹滑块', async () => {
  // 先领一次，state.json 记下当日已领
  const r1 = await runCheckinTick({ onlyAccountId: 'xhx-1', skipIfCheckedToday: false });
  assert.equal(r1.results[0].status, 'checked-in');
  const callsAfterFirst = calls.length;
  assert.ok(callsAfterFirst > 0);
  // 再点单领 / 手动领取全部：本地业务日记忆直接短路，零上游请求
  for (const opts of [{ onlyAccountId: 'xhx-1', skipIfCheckedToday: false }, { manual: true, skipIfCheckedToday: false }]) {
    calls = [];
    const r = await runCheckinTick(opts);
    assert.equal(r.results.length, 1);
    assert.equal(r.results[0].status, 'already', '本日已领应直接返回 already');
    assert.equal(r.results[0].memoized, true);
    assert.equal(calls.length, 0, '不应再打 prepare/claim，也不弹滑块');
  }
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
