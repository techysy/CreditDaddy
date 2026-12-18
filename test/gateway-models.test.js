/**
 * issue #82：三条本地 Anthropic 兼容网关各自的 GET /v1/models。
 * 两层验证：
 *   ① daemon 真实路由（起真实 HTTP 服务，钉住 daemon.js 的路径注册与 405/503 语义）；
 *   ② 各网关模块级（fakeReq 的 socket.remoteAddress 模拟局域网来源，钉住 LAN 白名单与回环放行）。
 * 模型清单是静态能力表：不请求上游、不要求已登录账号，但仍继承网关开关与 LAN 白名单。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

process.env.CREDITDADDY_HOME = await fs.mkdtemp(path.join(os.tmpdir(), 'gateway-models-test-'));

const { startDaemon } = await import('../src/daemon.js');
const { saveSettings, loadSettings } = await import('../src/store.js');
const { closeArchiveStream } = await import('../src/logger.js');
const minimaxGw = await import('../src/minimaxGateway.js');
const zcodeGw = await import('../src/zcodeGateway.js');
const traeGw = await import('../src/traeGateway.js');

const MODULES = {
  minimax: { mod: minimaxGw, setting: 'minimaxGateway' },
  zcode: { mod: zcodeGw, setting: 'zcodeGateway' },
  trae: { mod: traeGw, setting: 'traeGateway' },
};

const CASES = [
  { name: 'minimax', expected: minimaxGw.GATEWAY_MODELS },
  { name: 'zcode', expected: zcodeGw.GATEWAY_MODELS },
  { name: 'trae', expected: traeGw.GATEWAY_MODELS },
];

// ── ① daemon 真实路由 ────────────────────────────────────────────────

const { server, port } = await startDaemon(0, '127.0.0.1');

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeArchiveStream();
});

for (const c of CASES) {
  const setting = MODULES[c.name].setting;

  test(`${c.name}: GET /v1/models 在网关开启时返回 Anthropic 清单`, async () => {
    await saveSettings({ [setting]: true });
    const res = await fetch(`http://127.0.0.1:${port}/gateway/${c.name}/v1/models`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /application\/json/);
    const body = await res.json();
    assert.equal(body.has_more, false);
    assert.deepEqual(body.data.map((m) => m.id), c.expected);
    assert.ok(c.expected.length > 0, '模型清单不能为空');
    for (const m of body.data) {
      assert.equal(m.type, 'model');
      assert.equal(m.display_name, m.id);
    }
    if (c.name === 'trae') {
      // Trae 服务端对模型名大小写敏感，清单必须是规范形态
      for (const m of body.data) assert.equal(traeGw.canonicalTraeModel(m.id), m.id);
    }
  });

  test(`${c.name}: 模型端点只收 GET；POST 仍走 messages 口径`, async () => {
    await saveSettings({ [setting]: true });
    const wrong = await fetch(`http://127.0.0.1:${port}/gateway/${c.name}/v1/models`, { method: 'POST', body: '{}' });
    assert.equal(wrong.status, 405, '模型端点只接受 GET');
    const msg = await fetch(`http://127.0.0.1:${port}/gateway/${c.name}/v1/messages`, { method: 'GET' });
    assert.equal(msg.status, 405, '消息端点仍只接受 POST');
  });

  test(`${c.name}: 网关关闭时 /v1/models 与 /v1/messages 同样 503`, async () => {
    await saveSettings({ [setting]: false });
    const res = await fetch(`http://127.0.0.1:${port}/gateway/${c.name}/v1/models`);
    assert.equal(res.status, 503);
    assert.match(await res.text(), /未开启/);
  });
}

// 未注册的网关路径仍应是 404（别让 /v1/models 路由把任意路径都吃掉）
test('未注册网关路径仍是 404', async () => {
  const res = await fetch(`http://127.0.0.1:${port}/gateway/unknown/v1/models`);
  assert.equal(res.status, 404);
});

// ── ② 网关模块级：LAN 白名单与回环放行 ───────────────────────────────

function fakeReq(method, remoteAddress = '127.0.0.1') {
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

for (const c of CASES) {
  const { mod, setting } = MODULES[c.name];

  test(`${c.name}: 非回环来源且未开局域网 → 403；开局域网但不在白名单 → 403`, async () => {
    await saveSettings({ [setting]: true, [`${c.name}GatewayLan`]: false });
    const res = captureRes();
    await mod.handleGateway(fakeReq('GET', '192.168.31.50'), res, { models: true });
    assert.equal(res.status, 403);
    assert.match(res.body, /局域网|白名单/);

    await saveSettings({ [setting]: true, [`${c.name}GatewayLan`]: true, [`${c.name}GatewayAllow`]: ['10.0.0.5'] });
    const res2 = captureRes();
    await mod.handleGateway(fakeReq('GET', '192.168.31.50'), res2, { models: true });
    assert.equal(res2.status, 403, '不在白名单的局域网来源必须被拒');
  });

  test(`${c.name}: 回环来源放行并返回清单`, async () => {
    await saveSettings({ [setting]: true, [`${c.name}GatewayLan`]: false });
    const res = captureRes();
    await mod.handleGateway(fakeReq('GET', '127.0.0.1'), res, { models: true });
    assert.equal(res.status, 200, res.body);
    assert.deepEqual(JSON.parse(res.body).data.map((m) => m.id), c.expected);
  });
}
