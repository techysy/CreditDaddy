/**
 * ZCode 体验包接口已下架（2026-12-26，1.9.0-test.19）：原网关回归用例（开关门 / 验证码缓存 /
 * 账号轮换与失败分类）随网关一并退场，这里只留「下架生效」断言：
 *   - handleGateway 恒回 410，不再打上游、不读账号、不轮换；
 *   - gatewayStatus 只回下架形状（enabled / lan 恒 false），settings 里残留旧开关也不复活；
 *   - clearQuotaMark / forgetAccount 下架后仍可安全调用。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

process.env.CREDITDADDY_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-gw-retired-'));

const store = await import('../src/store.js');
const gw = await import('../src/zcodeGateway.js');

function fakeReq(method = 'POST', remoteAddress = '127.0.0.1') {
  const req = new EventEmitter();
  req.method = method;
  req.socket = { remoteAddress };
  req.headers = {};
  return req;
}
function captureRes() {
  return {
    status: 0, body: '', headers: null,
    writeHead(code, hdrs) { this.status = code; this.headers = hdrs; return this; },
    end(chunk) { if (chunk) this.body += chunk.toString(); return this; },
    write(chunk) { this.body += chunk.toString(); return true; },
    once() {}, on() {},
  };
}

test('handleGateway 恒回 410 + 下架说明，绝不打上游（即使 settings 里旧开关还开着）', async () => {
  await store.saveSettings({ zcodeGateway: true, zcodeGatewayLan: true, zcodeGatewayAllow: ['192.168.31.101'] });
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { calls.push(String(url)); throw new Error('下架后不应打上游'); };
  try {
    for (const [method, route] of [['POST', {}], ['GET', { models: true }]]) {
      const res = captureRes();
      const handled = await gw.handleGateway(fakeReq(method), res, route);
      assert.equal(handled, true);
      assert.equal(res.status, 410);
      const body = JSON.parse(res.body);
      assert.equal(body.code, 'ZCODE_GATEWAY_RETIRED');
      assert.match(body.error, /已下架/);
    }
    assert.equal(calls.length, 0, '下架后不得有任何上游请求');
  } finally { globalThis.fetch = realFetch; }
});

test('gatewayStatus 只回下架形状：enabled / lan 恒 false，旧开关不复活', async () => {
  const st = await gw.gatewayStatus();
  assert.equal(st.retired, true);
  assert.equal(st.enabled, false);
  assert.equal(st.lan, false);
  assert.deepEqual(st.allow, []);
  assert.equal(st.legacySettings.zcodeGateway, true, '如实反映 settings 里残留的旧开关');
  assert.match(st.note, /已下架/);
});

test('clearQuotaMark / forgetAccount 下架后仍可安全调用且不改写 state.json', async () => {
  await store.saveState({ zcodeGatewayExhausted: { acc1: { remaining: 0, at: Date.now() } } });
  await gw.clearQuotaMark('acc1');
  const after = await store.loadState();
  assert.ok(after.zcodeGatewayExhausted?.acc1, '残留耗尽标记不再被网关逻辑改写');
  gw.forgetAccount('acc1');
  gw.forgetAccount('never-existed');
});

test('导入 / 导出图标重绘（2026-12-26）：导入=文档+向上进箭头，导出=文档+向下出箭头，设置备份入口不再借用导出图标', async () => {
  const fs2 = await import('node:fs');
  const panel = fs2.readFileSync(new URL('../src/panel.html', import.meta.url), 'utf8');
  const up = /upload: svg\('([^']+)'\)/.exec(panel);
  const down = /download: svg\('([^']+)'\)/.exec(panel);
  assert.ok(up && down, 'I.upload / I.download 定义在场');
  assert.match(up[1], /^<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"\/>/, '导入图标是文档轮廓');
  assert.match(up[1], /M12 18v-7.*M9 14l3-3 3 3/, '导入图标箭头指进文档（向上）');
  assert.match(down[1], /M12 11v7.*M9 15l3 3 3-3/, '导出图标箭头指离文档（向下）');
  assert.doesNotMatch(panel, /withIcon\('hm-backup', I\.download\)/, '设置→备份与恢复快捷入口不再复用导出图标');
});
