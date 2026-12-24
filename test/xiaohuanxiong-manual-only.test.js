/**
 * 小浣熊签到改为「手动专用」的回归钉：
 *   runCheckinTick 的自动入口（定时轮 / 引导轮 / CLI 全量）绝不调用小浣熊签到；
 *   手动单领（onlyAccountId）与面板「领取全部」（manual:true）仍然照常调用。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

process.env.CREDITDADDY_HOME = await fs.mkdtemp(path.join(os.tmpdir(), 'xhx-manual-test-'));

const { runCheckinTick } = await import('../src/checkin.js');
const { saveAccounts, saveState } = await import('../src/store.js');
const xhx = await import('../src/xiaohuanxiongClient.js');

const JWT = 'hdr.payload.sig';
const okRes = (body) => ({ ok: true, status: 200, json: async () => body });

let calls = [];
function installProvider() {
  calls = [];
  xhx.setXhxCaptchaProvider(async () => ({ captchaParam: 'CAPTCHA-PARAM' }));
  globalThis.fetch = async (url, init) => {
    calls.push(String(url));
    if (url.includes('setting_info')) return okRes({ code: 0, data: { daily_point_claim: { enabled: true, status: 'claimable' } } });
    if (url.includes('prepare')) return okRes({ code: 0, data: { claim_token: 'CT1', points: 100 } });
    if (url.includes('/daily-claim')) return okRes({ code: 0, data: { status: 'claimed', granted_points: 100, available_points: 3100 } });
    throw new Error('unexpected ' + url);
  };
}

test.beforeEach(async () => {
  await saveAccounts([{ id: 'xhx-1', provider: 'xiaohuanxiong', name: '小浣熊', token: JWT }]);
  await saveState({});   // 清掉上一条用例的当日已领记忆
  installProvider();
});
test.after(() => { xhx.setXhxCaptchaProvider(null); });

test('自动全量轮：不请求小浣熊的任何签到端点，也不弹滑块', async () => {
  for (const opts of [{}, { skipIfCheckedToday: true }, { product: 'xiaohuanxiong' }, { provider: 'xiaohuanxiong' }]) {
    calls = [];
    const r = await runCheckinTick(opts);
    assert.equal(r.results.length, 0, '自动轮不应选中 xiaohuanxiong');
    assert.equal(calls.length, 0, '自动轮不应请求 setting_info/prepare/claim');
  }
});

test('手动单领：账号卡「立即领取」仍会完成签到', async () => {
  const r = await runCheckinTick({ onlyAccountId: 'xhx-1', skipIfCheckedToday: false });
  assert.equal(r.results[0].status, 'checked-in');
  assert.ok(calls.some((u) => u.includes('/daily-claim')), '应真的打到领取端点');
});

test('手动领取全部：manual:true 仍会完成签到', async () => {
  const r = await runCheckinTick({ manual: true, skipIfCheckedToday: false });
  assert.equal(r.results[0].status, 'checked-in');
  assert.ok(calls.some((u) => u.includes('/daily-claim')));
});
