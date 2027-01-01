/**
 * 全局自动签到产品线微调（排除列表）单测：
 *   - 默认全选向后兼容（settings 缺字段时所有全局自动签到产品线都参与）
 *   - 排除单个 / 多个产品线后全局定时自动轮次跳过对应产品线并返回 skipped 计数
 *   - 手动触发（manual: true 或 onlyAccountId）不受排除列表影响，仍可正常签到
 *   - 非法 / 下架（croli）/ 独立排程（zcode、xiaohuanxiong）/ 重复 ID 自动过滤与去重
 *   - GET/PUT /api/settings 校验、持久化与回包形状
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

process.env.CREDITDADDY_HOME = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-auto-ck-prods-'));

const { GLOBAL_AUTO_CHECKIN_PRODUCTS, normalizeAutoCheckinExcludedProducts } = await import('../src/constants.js');
const { runCheckinTick, getSchedulerInfo } = await import('../src/checkin.js');
const { saveAccounts, saveState, saveSettings, loadSettings } = await import('../src/store.js');
const { startDaemon } = await import('../src/daemon.js');
const { buildBackupPayload, applyBackup } = await import('../src/webdavBackup.js');

const origFetch = globalThis.fetch;
let fetchHits = [];

function installMockFetch() {
  fetchHits = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    fetchHits.push(u);
    if (u.includes('openapi.qoder.')) {
      if (u.includes('/campaigns?')) {
        return { ok: true, status: 200, json: async () => ({ data: [{ id: 'c1', name: 'Daily', status: 'CLAIMABLE', rewardAmount: 50 }] }) };
      }
      if (u.includes('/claim')) {
        return { ok: true, status: 200, json: async () => ({ data: { claimed: true, rewardAmount: 50 } }) };
      }
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    if (u.includes('doubao.com')) {
      return { ok: true, status: 200, json: async () => ({ code: 0, data: { is_checked_in: true, reward_amount: 200 } }) };
    }
    if (u.includes('lingxi.kdocs.cn')) {
      return { ok: true, status: 200, json: async () => ({ result: 'ok', data: { task_list: [] } }) };
    }
    return { ok: true, status: 200, json: async () => ({ code: 0, data: {} }) };
  };
}

test.beforeEach(async () => {
  await saveSettings({ autoCheckin: true, checkinIntervalMin: 120, autoCheckinExcludedProducts: [] });
  await saveState({});
  await saveAccounts([
    { id: 'q-1', provider: 'qoder', name: 'Qoder 账号', token: 'dt-qoder-test' },
    { id: 'd-1', provider: 'doubao', name: '豆包账号', token: 'cookie-doubao', meta: { cookieSiteSession: { cookie: 'sessionid=abc' } } },
    { id: 'l-1', provider: 'lingxi', name: '灵犀账号', token: 'cookie-lingxi', meta: { cookieSiteSession: { cookie: 'wps_sid=xyz' } } },
  ]);
  installMockFetch();
});

test.after(() => {
  globalThis.fetch = origFetch;
});

test('normalizeAutoCheckinExcludedProducts：去重、去空、过滤非法/下架/独立排程产品线', () => {
  assert.deepEqual(normalizeAutoCheckinExcludedProducts(undefined), []);
  assert.deepEqual(normalizeAutoCheckinExcludedProducts('qoder'), []);
  assert.deepEqual(
    normalizeAutoCheckinExcludedProducts([
      ' qoder ',
      'qoder',
      'doubao',
      'zcode',          // 独立排程
      'xiaohuanxiong',  // 独立排程
      'croli',          // 已下架
      'unknown',        // 非法 id
      'antigravity',    // 无签到
      123,
      null,
      'lingxi',
    ]),
    ['qoder', 'doubao', 'lingxi'],
  );
  assert.ok(!GLOBAL_AUTO_CHECKIN_PRODUCTS.includes('zcode'));
  assert.ok(!GLOBAL_AUTO_CHECKIN_PRODUCTS.includes('xiaohuanxiong'));
  assert.ok(!GLOBAL_AUTO_CHECKIN_PRODUCTS.includes('croli'));
  assert.equal(GLOBAL_AUTO_CHECKIN_PRODUCTS.length, 12);
});

test('默认未配置排除列表（向后兼容）：全部全局产品线参与自动签到', async () => {
  await saveSettings({ autoCheckin: true, checkinIntervalMin: 120 });
  const info = await getSchedulerInfo();
  assert.deepEqual(info.excludedProducts, []);
  assert.equal(info.availableProducts.length, 12);

  const r = await runCheckinTick({ skipIfCheckedToday: true, includeZcode: false });
  assert.equal(r.results.length, 3, 'qoder / doubao / lingxi 均应参与自动轮');
  assert.equal(r.skipped, undefined);
});

test('排除单个产品线后：全局自动轮跳过该线并返回 skipped，不影响其他线', async () => {
  await saveSettings({ autoCheckinExcludedProducts: ['qoder'] });
  const r = await runCheckinTick({ skipIfCheckedToday: true, includeZcode: false });
  assert.equal(r.skipped, 1);
  assert.deepEqual(r.results.map((x) => x.provider).sort(), ['doubao', 'lingxi']);
  assert.ok(!fetchHits.some((u) => u.includes('openapi.qoder.')), '不应请求被排除的 qoder 端点');
});

test('排除多个产品线乃至全部产品线：不报错且准确计 skipped', async () => {
  await saveSettings({ autoCheckinExcludedProducts: ['qoder', 'doubao'] });
  const r1 = await runCheckinTick({ skipIfCheckedToday: true, includeZcode: false });
  assert.equal(r1.skipped, 2);
  assert.deepEqual(r1.results.map((x) => x.provider), ['lingxi']);

  await saveSettings({ autoCheckinExcludedProducts: ['qoder', 'doubao', 'lingxi'] });
  fetchHits = [];
  const r2 = await runCheckinTick({ skipIfCheckedToday: true, includeZcode: false });
  assert.equal(r2.results.length, 0);
  assert.equal(r2.skipped, 3);
  assert.equal(r2.summary, '没有匹配的账号');
  assert.equal(fetchHits.length, 0);
});

test('手动单领与手动领取全部：不受排除列表影响，仍可正常签到', async () => {
  await saveSettings({ autoCheckinExcludedProducts: ['qoder', 'doubao', 'lingxi'] });

  const single = await runCheckinTick({ onlyAccountId: 'q-1', skipIfCheckedToday: false });
  assert.equal(single.results.length, 1);
  assert.equal(single.results[0].provider, 'qoder');
  assert.equal(single.skipped, undefined);

  await saveState({});
  const all = await runCheckinTick({ manual: true, skipIfCheckedToday: false });
  assert.equal(all.results.length, 3);
  assert.equal(all.skipped, undefined);
});

test('GET/PUT /api/settings：校验非数组报 400，合法数组过滤去重并落盘', async () => {
  const { server, port } = await startDaemon(0, '127.0.0.1');
  try {
    const base = `http://127.0.0.1:${port}`;
    const bad = await origFetch(`${base}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoCheckinExcludedProducts: 'qoder' }),
    });
    assert.equal(bad.status, 400);

    const put = await origFetch(`${base}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        autoCheckinExcludedProducts: ['qoder', 'qoder', 'croli', 'zcode', 'xiaohuanxiong', 'bad', 42, 'meoo'],
      }),
    });
    assert.equal(put.status, 200);
    const putJson = await put.json();
    assert.equal(putJson.ok, true);
    assert.deepEqual(putJson.autoCheckinExcludedProducts, ['qoder', 'meoo']);

    const get = await origFetch(`${base}/api/settings`);
    assert.equal(get.status, 200);
    const getJson = await get.json();
    assert.deepEqual(getJson.autoCheckinExcludedProducts, ['qoder', 'meoo']);

    const stored = await loadSettings();
    assert.deepEqual(stored.autoCheckinExcludedProducts, ['qoder', 'meoo']);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('WebDAV 备份/恢复：保留并清洗 autoCheckinExcludedProducts，拒绝非数组', async () => {
  await saveSettings({ autoCheckinExcludedProducts: ['doubao', 'meoo'] });
  const payload = await buildBackupPayload();
  assert.deepEqual(payload.settings.autoCheckinExcludedProducts, ['doubao', 'meoo']);

  await saveSettings({ autoCheckinExcludedProducts: [] });
  await applyBackup({
    ...payload,
    settings: { ...payload.settings, autoCheckinExcludedProducts: ['doubao', 'croli', 'zcode', 'doubao'] },
  });
  const after = await loadSettings();
  assert.deepEqual(after.autoCheckinExcludedProducts, ['doubao']);

  await assert.rejects(
    () => applyBackup({ ...payload, settings: { autoCheckinExcludedProducts: 'invalid' } }),
    /autoCheckinExcludedProducts/,
  );
});
