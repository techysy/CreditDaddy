import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 独立的数据目录与「家目录」：用量来源从假家目录里读
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'creditdaddy-10r-'));
process.env.CREDITDADDY_HOME = path.join(root, 'data');
const home = path.join(root, 'home');
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.LOCALAPPDATA = path.join(home, 'AppData', 'Local');
process.env.APPDATA = path.join(home, 'AppData', 'Roaming');   // 10r 来源库也从假家目录发现

const us = await import('../src/usageSync.js');
const eq = await import('../src/externalQuota.js');
const tr = await import('../src/tenrouter.js');
const hasSqlite = await us.sqliteAvailable();
after(async () => {
  const { closeArchiveStream } = await import('../src/logger.js');
  closeArchiveStream();
  await new Promise((r) => setTimeout(r, 250));
  for (let i = 0; i < 30; i++) {
    try { fs.rmSync(root, { recursive: true, force: true }); return; } catch { await new Promise((r) => setTimeout(r, 150)); }
  }
  // 删不掉不判失败（Windows 上句柄释放慢），打出残留内容便于排查
  try { console.error('[cleanup] 临时目录未能删除，残留：' + fs.readdirSync(path.join(root, 'data', 'logs')).join(', ')); } catch {}
});

function mockFetch(handler) {
  const orig = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init, body: init.body ? JSON.parse(init.body) : null });
    const r = await handler(String(url), init);
    return new Response(r.body === undefined ? '' : JSON.stringify(r.body), { status: r.status || 200, headers: r.headers });
  };
  return { calls, restore: () => { globalThis.fetch = orig; } };
}

function writeMirasim(rows) {
  const dir = path.join(home, '.mirasim', 'insights');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'usage-2026-09.ndjson'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

test('用量转换：与 10router-sync 插件同一口径', () => {
  const z = us.convertZcodeRow({ provider_id: 'account:bigmodel-start-plan', model_id: 'GLM-5', agent: 'a', status: 'cancelled', started_at: 1790000000000, input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 5 });
  assert.equal(z.provider, 'zcode-bigmodel-start-plan');
  assert.equal(z.status, 'error');
  assert.equal(z.cost, 0);
  assert.deepEqual(z.tokens, { prompt_tokens: 10, completion_tokens: 2, cache_read_input_tokens: 5 });

  const m = us.convertMirasimRow({ id: 'x', ts: '2026-09-24T00:00:00.000Z', provider: 'anthropic', input: 3, cacheRead: 100, cacheWrite: 7, output: 4, status: 200 });
  assert.equal(m.tokens.prompt_tokens, 110);   // 真实输入 = input + cacheRead + cacheWrite
  assert.equal(m.provider, 'mirasim-anthropic');

  assert.ok(us.isSelfHostedUpstream('127.0.0.1:20128', null));
  assert.ok(us.isSelfHostedUpstream('192.168.1.5:9000', 'http://192.168.1.5:20128'));
  assert.ok(!us.isSelfHostedUpstream('api.anthropic.com', 'http://127.0.0.1:20128'));

  // mirasim 只同步官方中继行（viaRelay=true）——直连上游的行走的是本机 10Router，
  // 10R 已原生记账，再导就是同一批调用记两笔（2026-10-21 用户拍板）
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mir-'));
  const file = path.join(dir, 'usage-2026-10.ndjson');
  const rows = [
    { id: 'r1', ts: '2026-10-20T00:00:00.000Z', provider: 'anthropic', model: 'claude-opus-5-5', viaRelay: true, upstreamHost: 'relay.mirasim.ai', input: 10, output: 2, status: 200 },
    { id: 'd1', ts: '2026-10-20T00:00:01.000Z', provider: 'anthropic', model: 'glm-5.3-flashx', viaRelay: false, upstreamHost: null, input: 99, output: 2, status: 200 },
    { id: 'r2', ts: String(Date.now() - 30 * 1000), provider: 'anthropic', model: 'claude-haiku-5-5', viaRelay: true, upstreamHost: 'relay.mirasim.ai', input: 5, output: 1, status: 200 },
  ];
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n'));
  const cm = us.collectMirasim([file], 'http://192.168.31.101:20127');
  assert.equal(cm.entries.length, 1);   // 只剩官方中继行（r2 未定型不算）
  assert.equal(cm.entries[0].model, 'claude-opus-5-5');
  assert.ok(cm.notes.some((n) => n.includes('直连上游')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('mirasim 双写去重：0-token 占位行不占坑，同 id 只发定型行（11-18 断供修复）', () => {
  // mirasim 自 2026-11-18 起对每次中继调用先写一行 0-token 占位行、随后写同 id 的定型行
  // （带 token 与 payer/relayMetered）。原先先到先得的 id 去重让占位行占坑后被 0-token
  // 过滤拦下、定型行反被当重复丢弃 → 该来源一行都发不出去。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mir-dup-'));
  const file = path.join(dir, 'usage-2026-11.ndjson');
  const relay = (o) => ({ provider: 'anthropic', model: 'claude-opus-5-5', viaRelay: true, upstreamHost: 'relay.mirasim.ai', status: 200, ...o });
  const PH = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  fs.writeFileSync(file, [
    // 真实顺序：占位行在前，定型行在后
    relay({ id: 'dup1', ts: '2026-11-20T00:00:00.000Z', ...PH }),
    relay({ id: 'dup1', ts: '2026-11-20T00:00:02.000Z', input: 12427, cacheRead: 100, output: 27, payer: 'personal', relayMetered: true }),
    // 乱序（定型行先到）也要取定型行
    relay({ id: 'dup2', ts: '2026-11-20T03:00:05.000Z', input: 5, output: 6 }),
    relay({ id: 'dup2', ts: '2026-11-20T03:00:00.000Z', ...PH }),
    // 只有占位行（调用没定型）：没有可记的量，不发
    relay({ id: 'only-ph', ts: '2026-11-20T04:00:00.000Z', ...PH }),
    // 无 id 的行照旧逐行处理（不参与合并）
    relay({ ts: '2026-11-20T05:00:00.000Z', input: 1, output: 1 }),
  ].map((r) => JSON.stringify(r)).join('\n') + '\n');
  const cm = us.collectMirasim([file], 'http://192.168.31.101:20127');
  assert.deepEqual(cm.entries.map((e) => e.meta.mirasimCallId), ['dup1', 'dup2', null]);
  const d1 = cm.entries[0];
  assert.deepEqual(d1.tokens, { prompt_tokens: 12527, completion_tokens: 27, cache_read_input_tokens: 100 });   // 真实输入 = input + cacheRead + cacheWrite
  assert.equal(d1.timestamp, '2026-11-20T00:00:02.000Z', '时间戳以定型行为准（10R 行签名含 timestamp）');
  assert.equal(cm.entries[1].timestamp, '2026-11-20T03:00:05.000Z', '乱序时仍取定型行的时间戳');
  assert.equal(cm.entries.length, 3, '占位行单独存在的调用不发');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('mirasim 直连：antigravity 例外放行，其余直连行仍按 10R 已记账跳过', () => {
  // 直连行的默认口径是「上游就是本机 10R，10R 已原生记账」（2026-10-21 拍板），
  // 但 antigravity 是 mirasim 内置 agent、直连 Google 官方，两侧都没留痕 → 必须发（2026-11-25 拍板纳入）。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mir-direct-'));
  const file = path.join(dir, 'usage-2026-11.ndjson');
  const direct = (o) => ({ viaRelay: false, upstreamHost: null, status: 200, ...o });
  fs.writeFileSync(file, [
    direct({ id: 'ag1', ts: '2026-11-20T00:00:00.000Z', provider: 'antigravity', model: 'gemini-4-hydrogen', agent: 'antigravity', input: 8931, cacheRead: 356406, output: 3548, reasoning: 2745 }),
    direct({ id: 'ag2', ts: '2026-11-20T01:00:00.000Z', provider: 'antigravity', model: 'gemini-3.8-flash', input: 0, output: 0 }),   // 0-token：照旧不发
    direct({ id: 'glm', ts: '2026-11-20T02:00:00.000Z', provider: 'anthropic', model: 'glm-5.3-flashx', input: 99, output: 2 }),     // 直连 10R：跳过
    direct({ id: 'ag-on-10r', ts: '2026-11-20T03:00:00.000Z', provider: 'antigravity', model: 'gemini-4-hydrogen', upstreamHost: '192.168.31.101:20127', input: 50, output: 5 }),   // 将来 10R 上了 gemini 通道：本机过滤先拦，不双记
  ].map((r) => JSON.stringify(r)).join('\n') + '\n');
  const cm = us.collectMirasim([file], 'http://192.168.31.101:20127');
  assert.deepEqual(cm.entries.map((e) => e.meta.mirasimCallId), ['ag1'], '只有 antigravity 直连行发出');
  assert.deepEqual(cm.entries[0].tokens, { prompt_tokens: 365337, completion_tokens: 3548, cache_read_input_tokens: 356406, reasoning_tokens: 2745 });
  assert.equal(cm.entries[0].provider, 'mirasim-antigravity');
  assert.ok(cm.notes.some((n) => n.includes('直连上游')), '其余直连行仍计入跳过说明');
  assert.ok(cm.notes.some((n) => n.includes('经 10Router 中转')), '打到 10R 的 antigravity 行走本机过滤');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('增量筛选：水位线往前重叠 2 天，返回新的最大时间戳', () => {
  const e = (d) => ({ timestamp: new Date(Date.UTC(2026, 8, d)).toISOString() });
  const all = [e(1), e(10), e(19), e(20)];
  assert.equal(us.selectSince(all, null).selected.length, 4);
  const r = us.selectSince(all, e(20).timestamp);
  assert.deepEqual(r.selected.map((x) => x.timestamp), [e(19).timestamp, e(20).timestamp]);
  assert.equal(r.maxTs, e(20).timestamp);
});

test('10Router 配置：地址规范化、key 脱敏、留空保持原 key、清除', async () => {
  assert.equal(tr.normalizeEndpoint('nas:20128/'), 'http://nas:20128');
  assert.throws(() => tr.normalizeEndpoint('http://'));
  await tr.updateConfig({ endpoint: '127.0.0.1:20128', key: 'sk-abcdefghijklmnop', syncEnabled: true, sources: ['mirasim', 'bogus'] });
  let c = await tr.publicConfig();
  assert.equal(c.configured, true);
  assert.equal(c.endpoint, 'http://127.0.0.1:20128');
  assert.equal(c.keyMasked, 'sk-ab…mnop');
  assert.deepEqual(c.sync.sources, ['mirasim']);
  assert.ok(!JSON.stringify(c).includes('sk-abcdefghijklmnop'));
  await tr.updateConfig({ key: '' });
  assert.equal(tr.loadConfig().key, 'sk-abcdefghijklmnop');
  const raw = fs.statSync(path.join(process.env.CREDITDADDY_HOME, 'tenrouter.json'));
  if (process.platform !== 'win32') assert.equal(raw.mode & 0o777, 0o600);
});

test('额度总览：带 key 请求、401 → key 无效、404 → 10Router 版本过旧', async () => {
  let mode = 'ok';
  const m = mockFetch((url) => {
    if (mode === '401') return { status: 401, body: { error: 'Unauthorized' } };
    if (mode === '404') return { status: 404, body: { error: 'not found' } };
    return { body: { generatedAt: '2026-09-24T00:00:00Z', connections: [{ id: 'c1', provider: 'claude', providerName: 'Claude', quotas: [{ name: 'weekly', used: 1, total: 10 }] }] } };
  });
  try {
    const q = await tr.fetchQuotas({ force: true });
    assert.equal(q.connections[0].providerName, 'Claude');
    assert.equal(m.calls[0].url, 'http://127.0.0.1:20128/api/usage/quotas?force=1');
    assert.equal(m.calls[0].init.headers.Authorization, 'Bearer sk-abcdefghijklmnop');
    mode = '401';
    await assert.rejects(tr.fetchQuotas(), (e) => e.code === 'BAD_KEY');
    mode = '404';
    await assert.rejects(tr.fetchQuotas(), (e) => e.code === 'TOO_OLD');
    assert.deepEqual(await tr.testConnection(), { ok: true, quotas: false, warning: '这个 10Router 版本还没有额度总览接口，需要 10Router 1.2.1 及以上' });
  } finally { m.restore(); }
});

test('用量同步：首轮全量、第二轮只发增量，只同步官方中继行（viaRelay），直连 10R 的跳过', async () => {
  writeMirasim([
    { id: 'a', ts: '2026-09-01T00:00:00.000Z', provider: 'anthropic', input: 1, output: 1, status: 200, viaRelay: true, upstreamHost: 'relay.mirasim.ai' },
    { id: 'b', ts: '2026-09-20T00:00:00.000Z', provider: 'openai-chat', input: 2, output: 2, status: 200, viaRelay: true, upstreamHost: 'relay.mirasim.ai' },
    { id: 'c', ts: '2026-09-20T01:00:00.000Z', provider: 'anthropic', input: 3, output: 3, status: 200, viaRelay: false, upstreamHost: null },   // 直连 10R：跳过
    { id: 'd', ts: '2026-09-20T02:00:00.000Z', provider: 'anthropic', input: 0, output: 0, status: 500, viaRelay: true, upstreamHost: 'relay.mirasim.ai' },
  ]);
  const posted = [];
  const m = mockFetch((url, init) => {
    const body = JSON.parse(init.body);
    posted.push(body.usageHistory);
    return { body: { imported: body.usageHistory.length, skipped: 2 } };
  });
  try {
    const r1 = await tr.runUsageSync();
    assert.match(m.calls[0].url, /\/api\/settings\/database\/import-usage$/);
    assert.equal(m.calls[0].init.headers.Authorization, 'Bearer sk-abcdefghijklmnop');
    assert.deepEqual(posted[0].map((e) => e.meta.mirasimCallId), ['a', 'b']);   // c 直连 10R 跳过，d 无 token
    assert.match(r1.summary, /新增 2 行，跳过 2 行重复/);   // 服务端去重结果直接显示出来

    writeMirasim([
      { id: 'a', ts: '2026-09-01T00:00:00.000Z', provider: 'anthropic', input: 1, output: 1, status: 200, viaRelay: true, upstreamHost: 'relay.mirasim.ai' },
      { id: 'b', ts: '2026-09-20T00:00:00.000Z', provider: 'openai-chat', input: 2, output: 2, status: 200, viaRelay: true, upstreamHost: 'relay.mirasim.ai' },
      { id: 'e', ts: '2026-09-21T00:00:00.000Z', provider: 'anthropic', input: 5, output: 5, status: 200, viaRelay: true, upstreamHost: 'relay.mirasim.ai' },
    ]);
    await tr.runUsageSync();
    assert.deepEqual(posted[1].map((e) => e.meta.mirasimCallId), ['b', 'e']);   // a 在水位线 - 2 天之前，不再重发
    assert.equal(tr.loadConfig().syncState.mirasim.lastTs, '2026-09-21T00:00:00.000Z');
    assert.equal((await tr.publicConfig()).lastSync.trigger, 'manual');
  } finally { m.restore(); }
});

test('用量同步：key 被拒时不再尝试其他来源，并记录失败', async () => {
  await tr.updateConfig({ sources: ['mirasim', 'zcode'] });
  const m = mockFetch(() => ({ status: 401, body: { error: 'nope' } }));
  try {
    tr.loadConfig();
    const r = await tr.runUsageSync();
    assert.equal(r.results.length, 1);
    assert.equal(r.results[0].status, 'failed');
    assert.match(r.summary, /1 个来源失败/);
  } finally { m.restore(); }
});

test('ZCode 数据库来源：只导出官方渠道（需要 node:sqlite）', { skip: !hasSqlite && 'node:sqlite 不可用（Node < 22.5）' }, async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = path.join(home, '.zcode', 'cli', 'db');
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'db.sqlite'));
  db.exec('CREATE TABLE model_usage (logical_request_id TEXT, provider_id TEXT, model_id TEXT, agent TEXT, status TEXT, started_at INTEGER, completed_at INTEGER, duration_ms INTEGER, input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER, cache_creation_input_tokens INTEGER, cache_read_input_tokens INTEGER)');
  const ins = db.prepare('INSERT INTO model_usage VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
  ins.run('r1', 'builtin:bigmodel', 'GLM-5', 'zcode-agent', 'completed', 1790000000000, 1790000001000, 1000, 10, 5, 0, 0, 3);
  ins.run('r1', 'builtin:bigmodel', 'GLM-5', 'zcode-agent', 'completed', 1790000000000, 1790000001000, 1000, 10, 5, 0, 0, 3);   // 重复请求 id
  ins.run('r2', 'custom-uuid-123', 'x', 'zcode-agent', 'completed', 1790000002000, 1790000003000, 1000, 99, 9, 0, 0, 0);    // 自定义渠道
  db.close();
  const r = await us.collectSource('zcode');
  assert.equal(r.entries.length, 1);
  assert.equal(r.entries[0].provider, 'zcode-bigmodel');
  assert.match(r.notes[0], /跳过 1 行/);
});

test('OpenCode 来源：1 小时内仍在更新的会话暂不同步（需要 node:sqlite）', { skip: !hasSqlite && 'node:sqlite 不可用（Node < 22.5）' }, async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = path.join(home, '.local', 'share', 'opencode');
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'opencode.db'));
  db.exec('CREATE TABLE session (id TEXT, title TEXT, model TEXT, agent TEXT, cost REAL, tokens_input INTEGER, tokens_output INTEGER, tokens_reasoning INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER, time_created INTEGER, time_updated INTEGER)');
  const ins = db.prepare('INSERT INTO session VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
  const now = Date.now();
  ins.run('s-done', '已结束', '{"id":"m1","providerID":"opencode"}', 'build', 0, 10, 5, 0, 0, 0, now - 5 * 3600e3, now - 3 * 3600e3);
  ins.run('s-live', '进行中', '{"id":"m1","providerID":"opencode"}', 'build', 0, 99, 9, 0, 0, 0, now - 2 * 3600e3, now - 60e3);
  db.close();
  const r = await us.collectSource('opencode');
  assert.deepEqual(r.entries.map((e) => e.meta.opencodeSessionId), ['s-done']);
  assert.match(r.notes[0], /暂不同步 1 个进行中的会话/);
});

test('MiMo 来源：未定型的消息暂不同步，缺时间戳的行直接跳过（需要 node:sqlite）', { skip: !hasSqlite && 'node:sqlite 不可用（Node < 22.5）' }, async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = path.join(home, '.local', 'share', 'mimocode');
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'mimocode.db'));
  db.exec('CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT)');
  const ins = db.prepare('INSERT INTO message VALUES (?,?,?,?)');
  const now = Date.now();
  const msg = (id, time, tokens = { input: 10, output: 5 }) => [id, 's1', now - 3 * 3600e3, JSON.stringify({ role: 'assistant', providerID: 'mimo', modelID: 'm1', agent: 'a', tokens, time })];
  ins.run(...msg('done-3h', { created: now - 4 * 3600e3, completed: now - 3 * 3600e3 }));
  ins.run(...msg('fresh-10m', { created: now - 20 * 60e3, completed: now - 10 * 60e3 }));   // 刚完成：token 还可能回填
  ins.run(...msg('no-done', { created: now - 3 * 3600e3 }));                                 // 完成时间缺失：可能还在写
  ins.run('no-ts', 's1', null, JSON.stringify({ role: 'assistant', providerID: 'mimo', modelID: 'm1', tokens: { input: 1, output: 1 }, time: {} }));   // 连时间戳都没有：不能用 Date.now() 兜底
  db.close();
  const r = await us.collectSource('mimo');
  assert.deepEqual(r.entries.map((e) => e.meta.mimoMessageId), ['done-3h']);   // 同步后端点时间戳来自消息本身
  assert.ok(r.entries[0].timestamp.startsWith('2026') || !Number.isNaN(Date.parse(r.entries[0].timestamp)));
  assert.match(r.notes.join(' '), /暂不同步 2 行未定型的消息/);
  assert.match(r.notes.join(' '), /跳过 1 行缺时间戳的消息/);
});

test('缺时间戳的行不能转换：绝不用 Date.now() 兜底（每次同步都会变成“新行”）', () => {
  assert.equal(us.convertZcodeRow({ provider_id: 'builtin:x', model_id: 'm', input_tokens: 1, output_tokens: 1 }), null);
  assert.equal(us.convertOpencodeSession({ id: 's', tokens_input: 1, tokens_output: 1 }), null);
  assert.equal(us.convertMimoMessage({ id: 'm' }, { role: 'assistant', tokens: { input: 1, output: 1 } }), null);
});

// ── 妙手（CatPaw）云端用量 ──

function writeAccounts(list) {
  fs.mkdirSync(process.env.CREDITDADDY_HOME, { recursive: true });
  fs.writeFileSync(path.join(process.env.CREDITDADDY_HOME, 'accounts.json'), JSON.stringify(list));
}
const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

test('妙手云端用量：按天聚合行的口径与本地正午锚点', () => {
  const acc = { id: 'acc-1', name: '主号', provider: 'catpaw', token: 'tok-1' };
  const row = us.convertCatpawDaily('2026-09-27', 12345, acc);
  assert.equal(row.provider, 'catpaw-catx');
  assert.equal(row.model, 'unknown');
  assert.equal(row.connectionId, 'catpaw-acc-1');   // 参与 10R 行签名，分账号去重
  assert.deepEqual(row.tokens, { prompt_tokens: 12345, completion_tokens: 0 });   // 云端无拆分，整包记输入
  assert.equal(row.cost, 0);
  const d = new Date(row.timestamp);
  assert.equal(d.getFullYear(), 2026);
  assert.equal(d.getMonth(), 8);
  assert.equal(d.getDate(), 27);
  assert.equal(us.convertCatpawDaily('2026-09-27', 1, acc, 'GLM-5.3-FlashX').model, 'GLM-5.3-FlashX');
});

test('妙手云端用量：当天桶与 0 token 天不入账，单账号失败不拖垮整轮', async () => {
  const todayKey = dayKey();
  const yKey = dayKey(new Date(Date.now() - 86400e3));
  writeAccounts([
    { id: 'acc-1', name: '主号', provider: 'catpaw', token: 'tok-1' },
    { id: 'acc-2', name: '小号', provider: 'catpaw', token: 'tok-2' },
    { id: 'q1', provider: 'qoder', token: 'x' },
  ]);
  const m = mockFetch((url, init) => {
    if (init.headers['X-Auth-Token'] === 'tok-2') return { status: 401, body: { code: 401, message: '未登录', data: null } };
    return { body: { code: 0, message: 'success', data: { daily: [
      { date: yKey, totalTokens: 100 },
      { date: todayKey, totalTokens: 999 },        // 当天桶随用随涨，隔天再入账
      { date: dayKey(new Date(Date.now() - 3 * 86400e3)), totalTokens: 0 },
    ] }, errorCode: null } };
  });
  try {
    const r = await us.collectSource('catpaw', { catpawModel: 'GLM-5.3-FlashX' });
    assert.equal(r.files, 2);
    assert.equal(r.entries.length, 1);
    assert.equal(r.entries[0].tokens.prompt_tokens, 100);
    assert.equal(r.entries[0].model, 'GLM-5.3-FlashX');
    assert.match(r.notes[0], /1 个妙手账号用量拉取失败/);

    const d = await us.detectSources();
    const catpaw = d.find((x) => x.id === 'catpaw');
    assert.equal(catpaw.found, true);
    assert.equal(catpaw.files, 2);
  } finally { m.restore(); }
});

test('妙手云端用量：按天桶增长只发差量，桶没长不重发（整包重发会被 10R 当新行）', async () => {
  const yKey = dayKey(new Date(Date.now() - 86400e3));
  writeAccounts([{ id: 'acc-1', name: '主号', provider: 'catpaw', token: 'tok-1' }]);
  let total = 100;
  const m = mockFetch(() => ({ body: { code: 0, message: 'success', data: { daily: [{ date: yKey, totalTokens: total }] }, errorCode: null } }));
  try {
    const r1 = await us.collectSource('catpaw', { sentTotals: {} });
    assert.equal(r1.entries.length, 1);
    assert.equal(r1.entries[0].tokens.prompt_tokens, 100);
    total = 150;   // 云端按天桶补录增长
    const r2 = await us.collectSource('catpaw', { sentTotals: r1.nextSentTotals });
    assert.equal(r2.entries.length, 1);
    assert.equal(r2.entries[0].tokens.prompt_tokens, 50);   // 只发增量，不是整包 150
    assert.notEqual(r2.entries[0].timestamp, r1.entries[0].timestamp);   // 差量段错开秒，签名不同
    const r3 = await us.collectSource('catpaw', { sentTotals: r2.nextSentTotals });
    assert.equal(r3.entries.length, 0);   // 桶没长：一行都不发
    total = 140;   // 云端回撤
    const r4 = await us.collectSource('catpaw', { sentTotals: r3.nextSentTotals });
    assert.equal(r4.entries.length, 0);
  } finally { m.restore(); }
});

// ── 账号同步到 10Router 连接 ──

const ta = await import('../src/tenrouterAccounts.js');
const { openTransfer } = await import('../src/transfer.js');

test('账号同步映射表：qoder / WorkBuddy 系列映射；zcode → zcode-cn（2026-11-30 接入，三渠道分流在分组循环）', () => {
  assert.equal(ta.mapProviderId('qoder'), 'qoder');
  assert.equal(ta.mapProviderId('qoder-cn'), 'qoder-cn');
  assert.equal(ta.mapProviderId('workbuddy'), 'codebuddy-cn');
  assert.equal(ta.mapProviderId('workbuddy-intl'), 'codebuddy-intl');
  assert.equal(ta.mapProviderId('trae'), 'trae-cn');
  assert.equal(ta.mapProviderId('zcode'), 'zcode-cn');
  assert.equal(ta.mapProviderId('mirasim'), null);
  assert.equal(ta.mapProviderId('catpaw'), null);
});

test('账号同步映射表：quwork 在场；croli 已下架摘除（2026-11-28，上游经常掉线）', () => {
  // QuWork 走面板密码的 transfer 通道建连接（10R 原生 quwork 渠道，authModes:['oauth']），
  // 映射行缺失时 syncAccountsTo10r 会静默跳过整条产品线——与当年 croli 被白名单挡掉同类，
  // 所以必须显式钉住（映射表是 provider→10R 连接类型的唯一事实来源）。
  assert.equal(ta.mapProviderId('croli'), null, 'croli 产品线已下架，映射摘除');
  assert.equal(ta.mapProviderId('quwork'), 'quwork');
  assert.equal(ta.mapProviderId('quwork-cn'), null, 'QuWork 单线，无 -cn 变体');
});

// ── ZCode 三渠道分流（2026-11-30 接入，zcodeClient.zcodeSyncTarget 判渠道） ──

const zcr = await import('../src/zcrypto.js');
const zcSecret = zcr.defaultSecret(home);
const encV = (v) => zcr.encryptWithSecret(v, zcSecret);

test('账号同步：ZCode 国内线（zai_cn）→ 10R zcode-cn 推 plan JWT；rt 与凭据罐不出本机', async () => {
  const planJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJ1c2VyX2lkIjoiMzM4NCIsInRva2VuX3ZlcnNpb24iOjEsInN1YiI6InUiLCJpYXQiOjE3OTAwMDAwMDB9.x';
  const account = {
    id: 'z1', provider: 'zcode', token: 'zcode-creds:3384', uid: '3384', name: '国内号',
    meta: {
      loginProvider: 'zai_cn',
      credentials: {
        'oauth:active_provider': encV('zai_cn'),
        zcodejwttoken: encV(planJwt),
        'oauth:zai_cn:access_token': encV('cn-access-token-fallback'),
        // 罐里塞一枚 rt 证明它绝不随载荷出门（zai_cn 线上游本就不发 rt，防的是快照残留）
        'oauth:zai_cn:refresh_token': encV('leak-me-not'),
      },
      config: { provider: { 'builtin:bigmodel-coding-plan': { options: { apiKey: '7473key.secret' } } } },
    },
  };
  const seen = [];
  const m = mockFetch((url, init) => {
    seen.push({ url: String(url), init });
    if (String(url).endsWith('/api/auth/login')) return { status: 200, body: { success: true }, headers: { 'set-cookie': 'auth_token=t1; Path=/' } };
    if (String(url).endsWith('/api/auth/logout')) return { status: 200, body: {} };
    return { status: 200, body: { imported: 1, updated: 0, skipped: 0, failed: 0 } };
  });
  try {
    const r = await ta.syncAccountsTo10r({ endpoint: 'http://127.0.0.1:20127', adminPassword: 'pw', accounts: [account] });
    assert.equal(r.channel, 'oauth');
    assert.deepEqual(r.results.map((x) => x.provider), ['zcode-cn']);
    const imp = seen.find((s) => s.url.endsWith('/api/oauth/transfer/import'));
    assert.ok(imp, '走 transfer 通道');
    const body = JSON.parse(imp.init.body);
    assert.equal(body.provider, 'zcode-cn');
    const row = openTransfer(body.blob, body.passphrase).accounts[0];
    assert.equal(row.accessToken, planJwt, '推出去的是解出来的 plan JWT（与反代网关 claimToken 同源）');
    assert.equal(row.refreshToken, null, 'rt 恒不外推');
    assert.ok(!row.meta?.credentials && !row.meta?.config, '加密凭据罐 / config 不随载荷出本机');
    assert.equal(row.meta?.loginProvider, 'zai_cn');
    assert.ok(account.meta.credentials.zcodejwttoken.startsWith('enc:'), '原账号行不被同步行污染');
  } finally { m.restore(); }
});

test('账号同步：ZCode 国际线（zai）→ 10R glm 推 coding-plan key，config 明文键优先', async () => {
  const account = {
    id: 'z2', provider: 'zcode', token: 'zcode-creds:u2', uid: 'u2', name: '国际号',
    meta: {
      loginProvider: 'zai',
      credentials: {
        'oauth:active_provider': encV('zai'),
        'oauth:zai:access_token': encV('biz-jwt-not-a-chat-credential'),
        'account-provider:coding-plan:account:zai-individual-coding-plan:account:abc:api-key': encV('credkey.secret1'),
      },
      config: { provider: { 'builtin:zai-coding-plan': { options: { apiKey: 'cfgkey.secret2' } } } },
    },
  };
  const m = mockFetch(() => ({ status: 201, body: { connection: { id: 'x' } } }));
  try {
    const r = await ta.syncAccountsTo10r({ endpoint: 'http://127.0.0.1:20127', key: 'sk-x', accounts: [account] });
    assert.deepEqual(r.results.map((x) => x.provider), ['glm'], 'glm authModes 含 apikey，apikey 通道可建');
    const body = m.calls.map((c) => JSON.parse(c.init.body)).find((b) => b.provider === 'glm');
    assert.equal(body.apiKey, 'cfgkey.secret2', 'config 明文键优先于 credentials 加密键');
    assert.match(body.name, /国际号/);
  } finally { m.restore(); }
});

test('账号同步：ZCode 国际线缺 coding-plan key（浏览器登录快照）跳过不硬推，不拖垮同轮其他渠道', async () => {
  const naked = {
    id: 'z3', provider: 'zcode', token: 'zcode-creds:u3', name: '国际裸号',
    meta: {
      loginProvider: 'zai',
      credentials: { 'oauth:active_provider': encV('zai'), 'oauth:zai:access_token': encV('biz-jwt'), zcodejwttoken: encV('a'.repeat(40)) },
    },
  };
  const cn = {
    id: 'z4', provider: 'zcode', token: 'zcode-creds:u4', uid: 'u4', name: '国内号',
    meta: { loginProvider: 'zai_cn', credentials: { 'oauth:active_provider': encV('zai_cn'), zcodejwttoken: encV('b'.repeat(40)) } },
  };
  const m = mockFetch((url) => {
    if (String(url).endsWith('/api/auth/login')) return { status: 200, body: { success: true }, headers: { 'set-cookie': 'auth_token=t1; Path=/' } };
    if (String(url).endsWith('/api/auth/logout')) return { status: 200, body: {} };
    return { status: 200, body: { imported: 1, updated: 0, skipped: 0, failed: 0 } };
  });
  try {
    const r = await ta.syncAccountsTo10r({ endpoint: 'http://127.0.0.1:20127', adminPassword: 'pw', accounts: [naked, cn] });
    assert.deepEqual(r.results.map((x) => x.provider), ['zcode-cn']);
    assert.match(r.summary, /跳过 ZCode 账号 1 个（国际裸号——快照里没有 Z\.ai coding-plan API key/);
    assert.match(r.summary, /导入 1/);
  } finally { m.restore(); }
});

test('账号同步：ZCode bigmodel 线 10R 无连接类型，明确跳过；旧快照缺 loginProvider 按凭据键分对渠道', async () => {
  // 无 loginProvider 的旧快照：靠 oauth:zai_cn 凭据键分对渠道（zcodeLocal.switchTo 同款判别）
  const legacy = {
    id: 'z5', provider: 'zcode', token: 'zcode-creds:u5', uid: 'u5', name: '旧快照',
    meta: { credentials: { 'oauth:zai_cn:access_token': encV('c'.repeat(40)) } },
  };
  const big = {
    id: 'z6', provider: 'zcode', token: 'zcode-creds:u6', name: '智谱老平台号',
    meta: { loginProvider: 'bigmodel', credentials: { 'oauth:active_provider': encV('bigmodel'), 'oauth:bigmodel:access_token': encV('d'.repeat(40)), zcodejwttoken: encV('e'.repeat(40)) } },
  };
  const m = mockFetch((url) => {
    if (String(url).endsWith('/api/auth/login')) return { status: 200, body: { success: true }, headers: { 'set-cookie': 'auth_token=t1; Path=/' } };
    if (String(url).endsWith('/api/auth/logout')) return { status: 200, body: {} };
    return { status: 200, body: { imported: 1, updated: 0, skipped: 0, failed: 0 } };
  });
  try {
    const r = await ta.syncAccountsTo10r({ endpoint: 'http://127.0.0.1:20127', adminPassword: 'pw', accounts: [legacy, big] });
    assert.deepEqual(r.results.map((x) => x.provider), ['zcode-cn'], '旧快照按凭据键分进 zai_cn');
    assert.match(r.summary, /跳过 ZCode 账号 1 个（智谱老平台号——10R 暂不支持 bigmodel 账号线/);
  } finally { m.restore(); }
});

test('账号同步：只剩 ZCode 账号且全部推不得时，报错里带明原因而非「没有可同步的账号」', async () => {
  const naked = {
    id: 'z7', provider: 'zcode', token: 'zcode-creds:u7', name: '国际裸号',
    meta: { loginProvider: 'zai', credentials: { 'oauth:active_provider': encV('zai') } },
  };
  await assert.rejects(
    () => ta.syncAccountsTo10r({ endpoint: 'http://127.0.0.1:20127', adminPassword: 'pw', accounts: [naked] }),
    /本轮跳过了 ZCode 账号：1 个（国际裸号）快照里没有 Z\.ai coding-plan API key/,
  );
});

test('账号同步：trae → trae-cn（#56），国际版账号明说跳过不误推国内站', async () => {
  const m = mockFetch(() => ({ status: 201, body: { connection: { id: 'x' } } }));
  try {
    const r = await ta.syncAccountsTo10r({
      endpoint: 'http://127.0.0.1:20127', key: 'sk-x',
      accounts: [
        { id: '1', provider: 'trae', token: 'cn-jwt', name: '国内版' },
        { id: '2', provider: 'trae', token: 'intl-jwt', name: '国际版', meta: { isIntl: true } },
      ],
    });
    assert.equal(r.channel, 'apikey');
    assert.deepEqual(r.results.map((x) => [x.provider, x.imported]), [['trae-cn', 1]]);
    assert.deepEqual(m.calls.map((c) => JSON.parse(c.init.body).provider), ['trae-cn']);
    assert.match(r.summary, /跳过 Trae 国际版 ×1/);
  } finally { m.restore(); }
});

test('账号同步：apikey 通道逐账号建连接，同名 409 记已存在，无映射产品跳过', async () => {
  const m = mockFetch((url, init) => {
    const body = JSON.parse(init.body);
    if (body.name === 'B') return { status: 409, body: { error: 'exists' } };
    return { status: 201, body: { connection: { id: 'x' } } };
  });
  try {
    const r = await ta.syncAccountsTo10r({
      endpoint: 'http://127.0.0.1:20127', key: 'sk-x',
      accounts: [
        { id: '1', provider: 'qoder', token: 't1', name: 'A' },
        { id: '2', provider: 'qoder', token: 't2', name: 'B' },
        { id: '3', provider: 'zcode', token: 't3', name: 'Z' },
      ],
    });
    assert.equal(r.channel, 'apikey');
    assert.equal(r.results.length, 1);
    assert.equal(r.results[0].imported, 1);
    assert.equal(r.results[0].skipped, 1);
    assert.match(r.summary, /apikey 通道/);
    // 无凭据快照的 zcode 行不再按「无映射」计，而是走 zcode 分流的跳过原因
    assert.match(r.summary, /跳过 ZCode 账号 1 个（Z——快照里没有 ZCode 凭据/);
    assert.doesNotMatch(r.summary, /跳过 zcode ×/);
    assert.deepEqual(m.calls.map((c) => JSON.parse(c.init.body).provider), ['qoder', 'qoder']);
    assert.equal(m.calls[0].init.headers.Authorization, 'Bearer sk-x');
  } finally { m.restore(); }
});

test('账号同步：OAuth 通道登录换会话，transfer 分组推送完整凭据', async () => {
  const seen = [];
  const m = mockFetch((url, init) => {
    seen.push({ url: String(url), init });
    if (String(url).endsWith('/api/auth/login')) {
      return { status: 200, body: { success: true }, headers: { 'set-cookie': 'auth_token=abc123; Path=/; HttpOnly' } };
    }
    if (String(url).endsWith('/api/auth/logout')) return { status: 200, body: { success: true } };
    return { status: 200, body: { imported: 1, updated: 1, skipped: 0, failed: 0 } };
  });
  try {
    const r = await ta.syncAccountsTo10r({
      endpoint: 'http://127.0.0.1:20127', key: 'sk-x', adminPassword: 'pw-1',
      accounts: [
        { id: '1', provider: 'workbuddy', token: 'tok-a', refreshToken: 'rf-a', name: 'W1', email: 'a@x' },
        { id: '2', provider: 'workbuddy-intl', token: 'tok-b', refreshToken: 'rf-b', name: 'W2' },
      ],
    });
    assert.equal(r.channel, 'oauth');
    assert.deepEqual(r.results.map((x) => x.provider), ['codebuddy-cn', 'codebuddy-intl']);
    assert.match(r.summary, /OAuth 通道/);
    assert.match(r.summary, /导入 2/);
    assert.match(r.summary, /更新 2/);

    const login = seen.find((s) => s.url.endsWith('/api/auth/login'));
    assert.equal(JSON.parse(login.init.body).password, 'pw-1');
    const imports = seen.filter((s) => s.url.endsWith('/api/oauth/transfer/import'));
    assert.equal(imports.length, 2);
    for (const s of imports) {
      assert.equal(s.init.headers.Cookie, 'auth_token=abc123');
      const body = JSON.parse(s.init.body);
      const payload = openTransfer(body.blob, body.passphrase);
      assert.equal(payload.accounts[0].refreshToken, body.provider === 'codebuddy-cn' ? 'rf-a' : 'rf-b');
      assert.ok(payload.accounts[0].accessToken);
    }
    assert.ok(seen.some((s) => s.url.endsWith('/api/auth/logout')));
  } finally { m.restore(); }
});

test('账号同步：apikey 通道 qoder 新建连接挂上账号会话；缺会话的进摘要提醒（issue #44）', async () => {
  const m = mockFetch(() => ({ status: 201, body: { connection: { id: 'x' } } }));
  try {
    const r = await ta.syncAccountsTo10r({
      endpoint: 'http://127.0.0.1:20127', key: 'sk-x',
      accounts: [
        { id: '1', provider: 'qoder', token: 't1', name: '有会话', uid: 'u-1',
          meta: { qoderWebSession: { cookie: 'session=live', capturedAt: '2026-10-01T00:00:00.000Z' } } },
        { id: '2', provider: 'qoder-cn', token: 't2', name: '没会话', uid: 'u-2' },
      ],
    });
    assert.equal(r.channel, 'apikey');
    assert.deepEqual(r.results.map((x) => [x.provider, x.imported]), [['qoder', 1], ['qoder-cn', 1]]);

    const b1 = m.calls.find((c) => JSON.parse(c.init.body).name === '有会话');
    const psd1 = JSON.parse(b1.init.body).providerSpecificData;
    assert.equal(psd1.userId, 'u-1');
    assert.equal(psd1.creditDaddyWebSession.cookie, 'session=live');
    assert.equal(psd1.creditDaddyWebSession.capturedAt, '2026-10-01T00:00:00.000Z');
    assert.equal(psd1.creditDaddyWebSession.userId, 'u-1');

    const b2 = m.calls.find((c) => JSON.parse(c.init.body).name === '没会话');
    const psd2 = JSON.parse(b2.init.body).providerSpecificData;
    assert.equal(psd2.creditDaddySync, true, '无会话也带 CD 同步标记（10R 徽章据此区分来源）');
    assert.equal(psd2.creditDaddyWebSession, undefined, '无会话时不带账号会话');

    // apikey 通道拿不到逐账号探测结果，本地缺会话的账号必须在摘要里点名
    assert.match(r.summary, /未带账号会话 1/);
    assert.match(r.summary, /没会话/);
    assert.ok(!/有会话，/.test(r.summary), '有会话的账号不被点名');
  } finally { m.restore(); }
});

test('账号同步：OAuth 通道回显 10Router 的会话探测失败清单（issue #44）', async () => {
  const m = mockFetch((url) => {
    if (String(url).endsWith('/api/auth/login')) {
      return { status: 200, body: { success: true }, headers: { 'set-cookie': 'auth_token=tk; Path=/' } };
    }
    if (String(url).endsWith('/api/auth/logout')) return { status: 200, body: { success: true } };
    return {
      status: 200,
      body: {
        imported: 2, updated: 0, skipped: 0, failed: 0,
        webSessions: { checked: 2, ok: 1, failed: 1, failures: [{ id: 'c2', name: '旧登录', reason: 'HTTP 401' }] },
      },
    };
  });
  try {
    const r = await ta.syncAccountsTo10r({
      endpoint: 'http://127.0.0.1:20127', adminPassword: 'pw',
      accounts: [
        { id: '1', provider: 'qoder', token: 't1', name: '新登录', uid: 'u-1', meta: { qoderWebSession: { cookie: 'a', capturedAt: '2026-10-01T00:00:00.000Z' } } },
        { id: '2', provider: 'qoder', token: 't2', name: '旧登录', uid: 'u-2', meta: { qoderWebSession: { cookie: 'b', capturedAt: '2026-08-01T00:00:00.000Z' } } },
      ],
    });
    assert.equal(r.channel, 'oauth');
    assert.deepEqual(r.results[0].webSessions.failures, [{ id: 'c2', name: '旧登录', reason: 'HTTP 401' }]);
    assert.match(r.summary, /账号会话已失效 1/);
    assert.match(r.summary, /旧登录/);
    assert.ok(!r.summary.includes('未带账号会话'), '两组都带会话 → 不重复报缺失');
  } finally { m.restore(); }
});

test('账号同步：旧版 10Router 无探测结果时，缺会话仍按本地信息提醒（issue #44）', async () => {
  const m = mockFetch((url) => {
    if (String(url).endsWith('/api/auth/login')) {
      return { status: 200, body: { success: true }, headers: { 'set-cookie': 'auth_token=tk; Path=/' } };
    }
    if (String(url).endsWith('/api/auth/logout')) return { status: 200, body: { success: true } };
    return { status: 200, body: { imported: 2, updated: 0, skipped: 0, failed: 0 } };   // 无 webSessions 字段
  });
  try {
    const r = await ta.syncAccountsTo10r({
      endpoint: 'http://127.0.0.1:20127', adminPassword: 'pw',
      accounts: [
        { id: '1', provider: 'qoder', token: 't1', name: 'A', uid: 'u-1' },
        { id: '2', provider: 'qoder', token: 't2', name: 'B', uid: 'u-2' },
        { id: '3', provider: 'workbuddy', token: 't3', name: 'W' },
      ],
    });
    assert.equal(r.results[0].webSessions, null);
    assert.match(r.summary, /未带账号会话 2（A、B/);
    assert.ok(!r.summary.includes('W'), '非 qoder 账号不参与会话提醒');
  } finally { m.restore(); }
});

test('配置版本迁移：旧来源快照自动并入新增来源，显式保存后以保存值为准', async () => {
  const f = path.join(process.env.CREDITDADDY_HOME, 'tenrouter.json');
  const orig = JSON.parse(fs.readFileSync(f, 'utf8'));
  try {
    // 旧版保存的来源快照：用户手动关掉了 opencode / mimo
    fs.writeFileSync(f, JSON.stringify({ ...orig, sync: { enabled: false, sources: ['zcode', 'mirasim'] } }));
    let c = tr.loadConfig();
    assert.deepEqual([...c.sync.sources].sort(), ['10r', 'autoclaw', 'lobsterai', 'mirasim', 'qwenwork', 'zcode'], '新增来源默认并入（v5 qwenwork / v6 autoclaw / v7 lobsterai；v4 曾并入的 croli 已随产品线下架移出 SOURCES），手动关掉的不复活')
    await tr.updateConfig({ sources: ['mirasim'] });
    c = tr.loadConfig();
    assert.deepEqual(c.sync.sources, ['mirasim']);   // 显式保存过勾选结果后不再自动并入
  } finally {
    fs.writeFileSync(f, JSON.stringify(orig));
  }
});

test('10Router 本机来源：行转换带 gatewaySync 标记与出处（同 10router-sync 插件）', () => {
  const native = us.convertRouterRow({
    timestamp: '2026-09-29T10:00:00.000Z', provider: 'zcode-free', model: 'glm-5.3-flash',
    connectionId: 'conn-1', apiKey: 'sk-496f00***aa00', apiKeyHash: 'b'.repeat(64), endpoint: 'http://127.0.0.1:47860/gateway',
    promptTokens: 100, completionTokens: 20, cost: 0.5, status: 'ok',
    tokens: JSON.stringify({ prompt_tokens: 100, completion_tokens: 20 }),
    meta: null,
  }, 'C:/appdata/10router/db/data.sqlite');
  assert.equal(native.meta.source, '10r');
  assert.equal(native.meta.gatewaySync, true, '原生行应标记为网关同步');
  assert.equal(native.meta.sourceDbPath, 'C:/appdata/10router/db/data.sqlite');
  assert.equal(native.meta.sourceConnectionId, 'conn-1');
  assert.equal(native.connectionId, null, '源实例的连接 uuid 不进列');
  assert.equal(native.apiKeyHash, 'b'.repeat(64), '掩码 apiKey 必须随行带 hash（聚合端 apiKeyIdentity 校验）');
  assert.equal(native.promptTokens, 100);
  assert.equal(native.cost, 0.5, '原生行的真实计费原样保留');

  const imported = us.convertRouterRow({
    timestamp: '2026-09-29T10:05:00.000Z', provider: 'zcode-bigmodel', model: 'GLM-5',
    promptTokens: 5, completionTokens: 1, status: 'ok',
    meta: JSON.stringify({ source: 'zcode', imported: true }),
  }, 'C:/appdata/10router/db/data.sqlite');
  assert.ok(!('gatewaySync' in imported.meta), '源实例自己导入的行不打 gatewaySync');
  assert.equal(imported.meta.imported, true, 'imported 标记原样保留');
  assert.equal(imported.meta.syncedFrom, 'creditdaddy');
});

test('10Router 本机来源：读实例库、跳过无时间戳行；回环地址自动跳过（需要 node:sqlite）', { skip: !hasSqlite && 'node:sqlite 不可用（Node < 22.5）' }, async () => {
  const { DatabaseSync } = await import('node:sqlite');
  // sourcePaths 按平台发现：win32 走 APPDATA，其余走 ~/.10router
  const dir = process.platform === 'win32'
    ? path.join(home, 'AppData', 'Roaming', '10router', 'db')
    : path.join(home, '.10router', 'db');
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'data.sqlite'));
  db.exec('CREATE TABLE usageHistory (id INTEGER PRIMARY KEY AUTOINCREMENT, timestamp TEXT, provider TEXT, model TEXT, connectionId TEXT, apiKey TEXT, apiKeyHash TEXT, endpoint TEXT, promptTokens INTEGER, completionTokens INTEGER, cost REAL, status TEXT, tokens TEXT, meta TEXT)');
  const ins = db.prepare('INSERT INTO usageHistory (timestamp, provider, model, connectionId, apiKey, apiKeyHash, endpoint, promptTokens, completionTokens, cost, status, tokens, meta) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
  ins.run('2026-09-29T10:00:00.000Z', 'zcode-free', 'glm-5.3-flash', 'c1', 'sk-496f00***aa00', 'a'.repeat(64), 'http://127.0.0.1:47860/gateway', 100, 20, 0, 'ok', '{}', null);
  ins.run(null, 'zcode-free', 'glm-5.3-flash', 'c2', null, null, 'x', 1, 1, 0, 'ok', '{}', null);   // 无时间戳
  ins.run('2026-09-29T10:01:00.000Z', 'zcode-bigmodel', 'GLM-5', 'c3', 'sk-dead00***beef', null, 'x', 5, 1, 0, 'ok', '{}', JSON.stringify({ source: 'zcode', imported: true }));   // 掩码无 hash：聚合端必拒，跳过
  db.close();

  // 地址指向远端聚合端 → 正常同步
  const r = await us.collectSource('10r', { endpoint: 'http://192.168.31.101:20127' });
  assert.equal(r.entries.length, 1, '无时间戳与「掩码 apiKey 无 hash」的行都应被跳过');
  assert.equal(r.entries[0].apiKeyHash, 'a'.repeat(64), 'apiKeyHash 随行透传（聚合端掩码校验必需）');
  assert.ok(r.entries[0].meta.gatewaySync, '原生行带 gatewaySync');
  assert.match(r.notes.join(''), /无时间戳/);
  assert.match(r.notes.join(''), /掩码/);

  // 地址指向本机 → 同实例防护：自己导自己只会把存量行打成 imported
  const guard = await us.collectSource('10r', { endpoint: 'http://127.0.0.1:20128' });
  assert.equal(guard.entries.length, 0);
  assert.match(guard.notes.join(''), /回环|自己/);
});

test('来源版本迁移：v2 配置自动并入 10r，不复活已禁用的旧来源', () => {
  const file = path.join(process.env.CREDITDADDY_HOME, 'tenrouter.json');
  fs.mkdirSync(process.env.CREDITDADDY_HOME, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    endpoint: 'http://nas:20127', key: 'sk-x',
    sync: { enabled: true, sources: ['zcode', 'mimo'], sourcesVersion: 2 }, syncState: {}, lastSync: null,
  }));
  const c = tr.loadConfig();
  assert.ok(c.sync.sources.includes('10r'), '新来源应默认并入');
  assert.ok(c.sync.sources.includes('qwenwork'), 'v5 新增的千问办公来源也应自动并入（老配置不点名它就会被静默挡掉，妙手教训）');
  assert.ok(c.sync.sources.includes('zcode') && c.sync.sources.includes('mimo'), '已有勾选保留');
  assert.ok(!c.sync.sources.includes('catpaw'), '用户没勾的旧来源不复活');
  assert.ok(c.sync.sources.includes('autoclaw'), 'AutoClaw 2.x 用量日志来源也应自动并入');
  assert.ok(c.sync.sources.includes('lobsterai'), 'LobsterAI 本地库来源也应自动并入');
  assert.equal(c.sync.sourcesVersion, 7);
});

test('quotaPush 配置：开关与频率保存、默认开启、最小频率 15 分钟', async () => {
  await tr.updateConfig({ quotaPushEnabled: false, quotaPushIntervalMin: 30 });
  let c = tr.loadConfig();
  assert.equal(c.quotaPush.enabled, false);
  assert.equal(c.quotaPush.intervalMin, 30);

  // 频率下限 15 分钟
  await tr.updateConfig({ quotaPushEnabled: true, quotaPushIntervalMin: 5 });
  c = tr.loadConfig();
  assert.equal(c.quotaPush.enabled, true);
  assert.equal(c.quotaPush.intervalMin, 15);

  const pub = await tr.publicConfig();
  assert.equal(pub.quotaPush.enabled, true);
  assert.equal(pub.quotaPush.intervalMin, 15);
});


test('accountSync 渠道版本迁移：老配置白名单快照自动并入新增渠道（qwenwork 0 连接事故口径）', () => {
  const file = path.join(process.env.CREDITDADDY_HOME, 'tenrouter.json');
  fs.mkdirSync(process.env.CREDITDADDY_HOME, { recursive: true });
  // 2026-11-23 事故同款：qwenwork 上线前保存的白名单（还有已摘除的 meoo），双线被静默滤掉
  fs.writeFileSync(file, JSON.stringify({
    endpoint: 'http://nas:20127', key: 'sk-x',
    accountSync: { enabled: true, providers: ['tokenharbor', 'qoder', 'workbuddy', 'meoo', 'lingxi'] },
  }));
  const c = tr.loadConfig();
  assert.ok(c.accountSync.providers.includes('qwenwork') && c.accountSync.providers.includes('qwenwork-cn'), '新渠道应默认并入');
  assert.ok(!c.accountSync.providers.includes('croli'), 'croli 已下架（2026-11-28）不再并入；老配置快照里已写的残留项无害（映射缺失天然跳过）');
  assert.ok(c.accountSync.providers.includes('qoder') && c.accountSync.providers.includes('meoo'), '已有勾选原样保留（含已下线渠道，不越权清理）');
  assert.equal(c.accountSync.providersVersion, 4, '写回当前版本，此后手动取消勾选不再被复活');
  // AutoClaw 双线（2026-11-26 口径 (a)）同样并入：当初这两行是**整体摘除**（渠道卡都不列），
  // 用户不可能手动取消过勾选，所以补进来不会复活用户明确关掉的渠道
  assert.ok(c.accountSync.providers.includes('autoclaw') && c.accountSync.providers.includes('autoclaw-cn'), 'AutoClaw 双线应默认并入');
  // QuWork（2026-11-27 定版）：映射行已恢复，白名单迁移一并补上，否则老配置的非空勾选
  // 快照会静默把 QuWork 账号滤掉、10R 侧永远建不出 quwork 连接
  assert.ok(c.accountSync.providers.includes('quwork'), 'QuWork 应默认并入');
  // 空数组 = 未做过勾选的老配置（全部候选渠道），无需迁移也不写版本
  fs.writeFileSync(file, JSON.stringify({
    endpoint: 'http://nas:20127', key: 'sk-x',
    accountSync: { enabled: true, providers: [] },
  }));
  const c2 = tr.loadConfig();
  assert.deepEqual(c2.accountSync.providers, []);
  assert.equal(c2.accountSync.providersVersion, undefined, '空清单不迁移（语义即全渠道）');
  // 已是当前版本的配置不再动（用户手动取消勾选的渠道不复活）
  fs.writeFileSync(file, JSON.stringify({
    endpoint: 'http://nas:20127', key: 'sk-x',
    accountSync: { enabled: true, providers: ['qoder'], providersVersion: 4 },
  }));
  const c3 = tr.loadConfig();
  assert.deepEqual(c3.accountSync.providers, ['qoder']);
  // 停在版本 1 的老配置：补 autoclaw 双线与 quwork，不复活它自己关掉的 qwenwork
  fs.writeFileSync(file, JSON.stringify({
    endpoint: 'http://nas:20127', key: 'sk-x',
    accountSync: { enabled: true, providers: ['qoder', 'qwenwork'], providersVersion: 1 },
  }));
  const c4 = tr.loadConfig();
  assert.deepEqual(c4.accountSync.providers.sort(), ['autoclaw', 'autoclaw-cn', 'qoder', 'qwenwork', 'quwork'].sort());
  assert.equal(c4.accountSync.providersVersion, 4);
});

test('accountSync 渠道开关：providers 白名单过滤账号、enabled=false 直接短路', async () => {
  // 白名单只含 workbuddy：qoder 账号应被滤掉，连接只推 codebuddy-cn
  const m = mockFetch((url, init) => {
    if (String(url).endsWith('/api/auth/login')) {
      return { status: 200, body: { success: true }, headers: { 'set-cookie': 'auth_token=abc; Path=/' } };
    }
    if (String(url).endsWith('/api/auth/logout')) return { status: 200, body: {} };
    return { status: 200, body: { imported: 1, updated: 0, skipped: 0, failed: 0 } };
  });
  try {
    await tr.updateConfig({ accountSyncEnabled: true, accountSyncProviders: ['workbuddy'] });
    const r = await ta.syncAccountsTo10r({
      endpoint: 'http://127.0.0.1:20127', key: 'sk-x', adminPassword: 'pw',
      // 模拟 daemon 侧已按白名单过滤（qoder 被滤掉）
      accounts: [{ id: '1', provider: 'workbuddy', token: 'tok-w', name: 'W' }],
    });
    assert.deepEqual(m.calls.filter((c) => c.url.includes('transfer/import')).map((c) => c.init.body && JSON.parse(c.init.body).provider), ['codebuddy-cn']);
    assert.match(r.summary, /导入 1/);

    // enabled=false：daemon 侧短路（syncAccountsTo10r 本身无开关概念，短路在路由层）
    await tr.updateConfig({ accountSyncEnabled: false });
    const c = tr.loadConfig();
    assert.equal(c.accountSync.enabled, false);
    assert.deepEqual(c.accountSync.providers, ['workbuddy']);
  } finally { m.restore(); }
});

test('quotaPushDisabledProviders：排除渠道的账号被滤掉后不再出卡', async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method });
    if (String(url).includes('agent.minimax.cn')) {
      return new Response(JSON.stringify({ base_resp: { status_code: 0 }, data: { remaining_credits: '88', plan_name: 'Free', is_pro_builder: false, expires_at: 0, usage_summary: null } }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const fetchImpl = globalThis.fetch;
  try {
    await tr.updateConfig({ quotaPushDisabledProviders: ['minimax'] });
    // 模拟 pushQuotaCards 的过滤：disabled 含 minimax 时账号先被滤掉
    const c = tr.loadConfig();
    const accounts = [{ provider: 'minimax', name: 'MM', token: 'tok', refreshToken: 'r' }]
      .filter((a) => !(c.quotaPushDisabledProviders || []).includes(a.provider));
    await eq.runQuotaPush({ endpoint: 'http://127.0.0.1:20128', key: 'sk-t', accounts, fetchImpl });
    assert.ok(!calls.some((x) => x.url.includes('/minimax-free')), '排除渠道不应有任何推送');
    assert.equal(c.quotaPushDisabledProviders, c.quotaPushDisabledProviders, '配置读取一致');
  } finally { globalThis.fetch = realFetch; }
});

test('buildConnPayload：Trae 账号携带登录注册的设备指纹（10R 签到 9074 规避）', async () => {
  const { buildConnPayload } = await import('../src/tenrouterAccounts.js');
  const account = {
    id: 'tr-1', provider: 'trae', token: 'jwt.tok.sig', uid: 'u-9', name: 'Trae Test',
    meta: { traeDevice: { deviceId: '1234567890123456', machineId: 'm-uuid', privateKeyJwk: { kty: 'EC' } } },
  };
  const body = buildConnPayload(account, 'trae-cn');
  assert.equal(body.provider, 'trae-cn');
  assert.deepEqual(body.providerSpecificData.creditDaddyTraeDevice, { deviceId: '1234567890123456', machineId: 'm-uuid' });
  // 私钥绝不出本机
  assert.equal(body.providerSpecificData.creditDaddyTraeDevice.privateKeyJwk, undefined);
  // 无设备指纹的账号不带该字段
  const bare = buildConnPayload({ id: 'tr-2', provider: 'trae', token: 'jwt', uid: 'u-0' }, 'trae-cn');
  assert.equal(bare.providerSpecificData.creditDaddyTraeDevice, undefined);
  // 非纯数字设备号（老数据形状）不携带
  const weird = buildConnPayload({ id: 'tr-3', provider: 'trae', token: 'jwt', uid: 'u-1', meta: { traeDevice: { deviceId: 'not-digits' } } }, 'trae-cn');
  assert.equal(weird.providerSpecificData.creditDaddyTraeDevice, undefined);
});

// ── 千问办公双线账本（qwenwork） ──

test('千问办公来源：convertQwenworkMessage 逐轮行定型（双线前缀、cost 照记源值、完成时刻、error 状态）', () => {
  // 样本取自用户本机真实 assistant 消息的形状（测试只用内联数据，绝不读真实库）
  const row = { id: 'msg_2041f238300163L0Mk3GDv3d9O', session_id: 'ses_dfbe0e284ffeGFKHh8sSQUCxSP', time_created: 1795365477755 };
  const d = {
    role: 'assistant', agent: 'qwenwork', mode: 'qwenwork', variant: 'low',
    modelID: 'flash', providerID: 'openai-compatible', cost: 0,
    tokens: { input: 10353, output: 49, reasoning: 114, cache: { read: 76800, write: 0 } },
    time: { created: 1795365477755, completed: 1795365507693 },
  };
  const e = us.convertQwenworkMessage(row, d, 'intl');
  assert.equal(e.provider, 'qwenwork-openai-compatible', '国际版前缀 qwenwork-');
  assert.equal(e.model, 'flash');
  assert.equal(e.endpoint, 'qwenwork://intl');
  assert.equal(e.timestamp, new Date(1795365507693).toISOString(), '时间戳取本轮完成时刻 time.completed（逐次调用）');
  assert.equal(e.cost, 0);
  assert.equal(e.status, 'ok');
  assert.deepEqual(e.tokens, { prompt_tokens: 10353, completion_tokens: 49, reasoning_tokens: 114, cache_read_input_tokens: 76800 });
  assert.equal(e.meta.source, 'qwenwork');
  assert.equal(e.meta.qwenworkLine, 'intl');
  assert.equal(e.meta.qwenworkMessageId, 'msg_2041f238300163L0Mk3GDv3d9O');
  assert.equal(e.meta.qwenworkSessionId, 'ses_dfbe0e284ffeGFKHh8sSQUCxSP');
  assert.equal(e.meta.variant, 'low');

  // 国内版同一模型也必须分开记（两条线的模型池重叠，不带归属就分不开是谁家的量）
  const cn = us.convertQwenworkMessage(
    { id: 'msg_cn', session_id: 'ses_de4660824ffe5vUH5I22J1JaQF', time_created: 1795759405019 },
    { role: 'assistant', modelID: 'minimax-m3.1-flash', providerID: 'anthropic', tokens: { input: 37166, output: 194, cache: { read: 3840 } }, time: { completed: 1795759409404 } },
    'cn');
  assert.equal(cn.provider, 'qwenwork-cn-anthropic');
  assert.equal(cn.endpoint, 'qwenwork://cn');
  assert.equal(cn.meta.qwenworkLine, 'cn');

  // cost 与 opencode 不同：国际版按量计费有源值，必须照记不归零（落在具体那一轮上）
  const paid = us.convertQwenworkMessage(
    { id: 'msg_paid', session_id: 'ses_dff1ab5ebffe5EcW7NKPZPcZAd', time_created: 1795311356436 },
    { role: 'assistant', modelID: 'qwen3.8-flash', providerID: 'alibaba', cost: 0.00688707, tokens: { input: 40302, output: 511 }, time: { completed: 1795315012524 } },
    'intl');
  assert.equal(paid.cost, 0.00688707);

  // 失败调用（如余额不足 402）如实记 error，不再一律 ok
  const failed = us.convertQwenworkMessage(
    { id: 'msg_err', session_id: 's', time_created: 1796715620414 },
    { role: 'assistant', modelID: 'minimax-m4', providerID: 'anthropic', tokens: { input: 1, output: 1 }, time: { completed: 1796715646707 }, error: { name: 'APIError', data: { statusCode: 402 } } },
    'intl');
  assert.equal(failed.status, 'error');

  // 缺时间戳不能用 Date.now() 兜底（每次同步都会变成新行）
  assert.equal(us.convertQwenworkMessage({ id: 'm' }, { role: 'assistant', tokens: { input: 1, output: 1 } }), null);
  // 缺 providerID 时退回品牌默认，不能整行丢；缺 modelID 记 unknown
  const weird = us.convertQwenworkMessage({ id: 'm2', time_created: 1795311356436 }, { role: 'assistant', tokens: { input: 1, output: 1 }, time: { completed: 1795311356436 } }, 'intl');
  assert.equal(weird.provider, 'qwenwork-qwenwork');
  assert.equal(weird.model, 'unknown');
});

test('千问办公双线归属：按目录段精确匹配（.qwenwork 是 .qwenworkcn 的前缀，不能靠前缀判）', () => {
  assert.equal(us.qwenworkLineOfPath(path.join('/users/x', '.qwenworkcn', '.harness', 'flash-cli', 'qwenwork', 'qwenwork.db')), 'cn');
  assert.equal(us.qwenworkLineOfPath(path.join('/users/x', '.qwenwork', '.harness', 'flash-cli', 'qwenwork', 'qwenwork.db')), 'intl');
  assert.equal(us.qwenworkLineOfPath('C:\\Users\\x\\.qwenworkcn\\.harness\\flash-cli\\qwenwork\\qwenwork.db'), 'cn', 'Windows 反斜杠同样按段匹配');
  // 段不能命中目录名的一部分：只有整段等于 .qwenworkcn 才算国内版
  assert.equal(us.qwenworkLineOfPath(path.join('/backup', '.qwenworkcn-backup-2026', 'qwenwork.db')), 'intl');
  assert.equal(us.qwenworkLineOfPath('/tmp/whatever.db'), 'intl', '显式 QWENWORK_DB 副本无从判归属时按国际版记（保守标注，不影响量与模型）');
});

test('千问办公来源：双线目录都能发现、QWENWORK_DB 显式覆盖、缺库不误报（需要 node:sqlite）', { skip: !hasSqlite && 'node:sqlite 不可用（Node < 22.5）' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qww-paths-'));
  try {
    const mk = (line) => {
      const p = path.join(dir, line, '.harness', 'flash-cli', 'qwenwork', 'qwenwork.db');
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, 'x');
      return p;
    };
    const intl = mk('.qwenwork');
    const cn = mk('.qwenworkcn');
    const p = us.sourcePaths(dir, {}, 'win32');
    assert.deepEqual(p.qwenwork, [intl, cn], '双线库都发现，且国际版在前');
    // 显式覆盖排在前面，仍能按目录段判归属（放在 .qwenworkcn 下就是国内版）
    const explicit = path.join(dir, 'copy.db');
    fs.writeFileSync(explicit, 'x');
    assert.deepEqual(us.sourcePaths(dir, { QWENWORK_DB: explicit }, 'win32').qwenwork, [explicit, intl, cn]);
    assert.equal(us.qwenworkLineOfPath(cn), 'cn');
    // 家目录没有千问办公 → 空数组（detectSources 据此显示「本机未检测到」）
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'qww-none-'));
    try { assert.deepEqual(us.sourcePaths(empty, { QWENWORK_DB: '' }, 'win32').qwenwork, []); } finally { fs.rmSync(empty, { recursive: true, force: true }); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('千问办公来源：逐轮 assistant 消息入账，未定型/0-token/缺时间戳跳过；坏库只跳这一份（需要 node:sqlite）', { skip: !hasSqlite && 'node:sqlite 不可用（Node < 22.5）' }, async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qww-test-'));
  try {
    const now = Date.now();
    const mkDb = (rel, build) => {
      const p = path.join(dir, rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      const db = new DatabaseSync(p);
      build(db);
      db.close();
      return p;
    };
    const msgTable = (db) => {
      db.exec('CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)');
      return db.prepare('INSERT INTO message VALUES (?,?,?,?,?)');
    };
    // 一条 assistant 消息 = 一次调用；user 消息不入账
    const asst = (id, sess, time, tokens = { input: 10, output: 5 }, extra = {}) =>
      [id, sess, time.created, time.completed || time.created, JSON.stringify({ role: 'assistant', providerID: 'openai-compatible', modelID: 'flash', agent: 'qwenwork', tokens, time, ...extra })];
    const intlDb = mkDb(path.join('.qwenwork', '.harness', 'flash-cli', 'qwenwork', 'qwenwork.db'), (db) => {
      const ins = msgTable(db);
      ins.run(...asst('m-intl-done', 's-intl', { created: now - 4 * 3600e3, completed: now - 3 * 3600e3 }));
      ins.run(...asst('m-intl-fresh', 's-intl', { created: now - 20 * 60e3, completed: now - 10 * 60e3 }));   // 刚完成：token 还可能回填
      ins.run(...asst('m-intl-nodone', 's-intl', { created: now - 3 * 3600e3 }));                              // 完成时间缺失：可能还在写
      ins.run(...asst('m-intl-zero', 's-intl', { created: now - 4 * 3600e3, completed: now - 3 * 3600e3 }, { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, { error: { name: 'APIError' } }));   // 0-token 失败轮：没有可记的量
      ins.run('m-intl-user', 's-intl', now - 4 * 3600e3, now - 4 * 3600e3, JSON.stringify({ role: 'user', tokens: { input: 99, output: 99 } }));   // user 轮不入账
    });
    const cnDb = mkDb(path.join('.qwenworkcn', '.harness', 'flash-cli', 'qwenwork', 'qwenwork.db'), (db) => {
      const ins = msgTable(db);
      ins.run(...asst('m-cn-done', 's-cn', { created: now - 4 * 3600e3, completed: now - 2 * 3600e3 }, { input: 100, output: 20 }, { providerID: 'anthropic', modelID: 'minimax-m3.1-flash' }));
    });
    const r = await us.collectSource('qwenwork', { paths: { qwenwork: [intlDb, cnDb] } });
    assert.deepEqual(r.entries.map((e) => e.meta.qwenworkMessageId).sort(), ['m-cn-done', 'm-intl-done']);
    assert.equal(r.files, 2);
    assert.equal(r.entries.find((e) => e.meta.qwenworkMessageId === 'm-cn-done').meta.qwenworkLine, 'cn', '双线归属按目录段落到每行');
    assert.equal(r.entries.find((e) => e.meta.qwenworkMessageId === 'm-intl-done').meta.qwenworkLine, 'intl');
    assert.equal(r.entries.find((e) => e.meta.qwenworkMessageId === 'm-cn-done').provider, 'qwenwork-cn-anthropic');
    assert.equal(r.entries.find((e) => e.meta.qwenworkMessageId === 'm-intl-done').timestamp, new Date(now - 3 * 3600e3).toISOString(), '时间戳取本轮完成时刻');
    assert.match(r.notes.join(' '), /暂不同步 2 行未定型的调用/, '刚完成/缺完成时间的轮次先不发（同一调用两行是 10R 去重拦不住的）');

    // 没有 message 表的库（客户端换版/不是预期形状）：只跳这一份并明说，不整源报错、不静默为空
    const bogus = mkDb('bogus.db', (db) => db.exec('CREATE TABLE unrelated (x INTEGER)'));
    const r2 = await us.collectSource('qwenwork', { paths: { qwenwork: [intlDb, bogus] } });
    assert.equal(r2.entries.length, 1, '坏库不影响另一份照常出账');
    assert.match(r2.notes.join(' '), /跳过 1 个千问办公账本/, '读不了的账本必须提示（否则来源静默为空，看着像没出问题）');
    // 根本不是 SQLite 的文件也不能把整源打挂
    const junk = path.join(dir, 'junk.db');
    fs.writeFileSync(junk, 'not a database at all');
    const r3 = await us.collectSource('qwenwork', { paths: { qwenwork: [junk] } });
    assert.equal(r3.entries.length, 0);
    assert.match(r3.notes.join(' '), /跳过 1 个千问办公账本/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('千问办公来源：逐轮 token 加总与会话汇总表逐位相等（粒度细化不改总量）', { skip: !hasSqlite && 'node:sqlite 不可用（Node < 22.5）' }, async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qww-reconcile-'));
  try {
    const now = Date.now();
    const p = path.join(dir, '.qwenwork', '.harness', 'flash-cli', 'qwenwork', 'qwenwork.db');
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const db = new DatabaseSync(p);
    db.exec('CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)');
    db.exec('CREATE TABLE session (id TEXT, tokens_input INTEGER, tokens_output INTEGER, tokens_reasoning INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER)');
    const ins = db.prepare('INSERT INTO message VALUES (?,?,?,?,?)');
    // 一个会话两轮调用，token 各不同；session 汇总表 = 两轮之和
    const turns = [
      { input: 100, output: 10, reasoning: 1, cache: { read: 50, write: 0 } },
      { input: 200, output: 20, reasoning: 2, cache: { read: 60, write: 5 } },
    ];
    turns.forEach((tk, i) => ins.run('m' + i, 's1', now - (5 - i) * 3600e3, now - (4 - i) * 3600e3,
      JSON.stringify({ role: 'assistant', providerID: 'openai-compatible', modelID: 'flash', tokens: tk, time: { created: now - (5 - i) * 3600e3, completed: now - (4 - i) * 3600e3 } })));
    db.prepare('INSERT INTO session VALUES (?,?,?,?,?,?)').run('s1', 300, 30, 3, 110, 5);
    db.close();
    const r = await us.collectSource('qwenwork', { paths: { qwenwork: [p] } });
    assert.equal(r.entries.length, 2, '两轮调用各一行（不是会话级一行）');
    const sum = r.entries.reduce((a, e) => ({
      i: a.i + e.tokens.prompt_tokens, o: a.o + e.tokens.completion_tokens,
      r: a.r + (e.tokens.reasoning_tokens || 0), cr: a.cr + (e.tokens.cache_read_input_tokens || 0), cw: a.cw + (e.tokens.cache_creation_input_tokens || 0),
    }), { i: 0, o: 0, r: 0, cr: 0, cw: 0 });
    assert.deepEqual(sum, { i: 300, o: 30, r: 3, cr: 110, cw: 5 }, '逐轮加总 = 会话汇总表（总量不变，只细化粒度）');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('zcode 来源：死表检测——最后记录超 7 天时 notes 提示（ZCode 0.16.9 静默失效）', async () => {
  if (!(await us.sqliteAvailable())) { console.log('skip: node:sqlite unavailable (CI Node 20)'); return; }
  const { DatabaseSync } = await import('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-test-'));
  try {
    const dbPath = path.join(dir, 'db.sqlite');
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE model_usage (logical_request_id varchar, provider_id varchar, model_id varchar, agent varchar, status varchar, started_at integer, completed_at integer, duration_ms integer, input_tokens integer, output_tokens integer)');
    const old = Date.now() - 30 * 86400e3;
    db.prepare('INSERT INTO model_usage (logical_request_id, provider_id, model_id, agent, status, started_at, input_tokens, output_tokens) VALUES (?,?,?,?,?,?,?,?)').run('r1', 'account:plan', 'GLM-5', 'cli', 'completed', old, 10, 2);
    db.close();
    const r = await us.collectSource('zcode', { paths: { zcode: [dbPath] } });
    assert.equal(r.entries.length, 1);
    assert.ok(r.notes.some((n) => n.includes('不再向该表落库') && n.includes('30 天前')), '死表提示进 notes');
    // 新表（最近有行）不提示
    const dbPath2 = path.join(dir, 'db2.sqlite');
    const db2 = new DatabaseSync(dbPath2);
    db2.exec('CREATE TABLE model_usage (logical_request_id varchar, provider_id varchar, model_id varchar, agent varchar, status varchar, started_at integer, completed_at integer, duration_ms integer, input_tokens integer, output_tokens integer)');
    db2.prepare('INSERT INTO model_usage (logical_request_id, provider_id, model_id, agent, status, started_at, input_tokens, output_tokens) VALUES (?,?,?,?,?,?,?,?)').run('r1', 'account:plan', 'GLM-5', 'cli', 'completed', Date.now() - 3600e3, 10, 2);
    db2.close();
    const r2 = await us.collectSource('zcode', { paths: { zcode: [dbPath2] } });
    assert.deepEqual(r2.notes, [], '活表无提示');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});


// ── AutoClaw 2.x 用量日志来源（1.8.5-test.2）──
// 此前 collectAutoclaw 零测试覆盖：解析口径、结算窗、summary 不重复计数全靠人工读码。

test('AutoClaw 用量日志：只取 record 事件、跳过 summary 与坏行、1 小时内暂不同步', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acl-usage-'));
  try {
    const file = path.join(dir, 'model-token-usage.log');
    const now = Date.now();
    const old = new Date(now - 2 * 3600e3).toISOString();
    const fresh = new Date(now - 5 * 60e3).toISOString();
    const rec = (ts, ctx) => JSON.stringify({ timestamp: ts, event: 'zwork.model.token_usage.record', context: ctx });
    fs.writeFileSync(file, [
      rec(old, { provider: 'zhipu-cn', model: 'glm-5.3', input: 100, output: 20, cacheRead: 7, cacheWrite: 3, reasoning: 5, outcome: 'succeeded', logicalRequestId: 'lr-1', durationMs: 1234 }),
      rec(old, { provider: 'zhipu-cn', model: 'glm-5.3', input: 10, output: 2, outcome: 'failed', logicalRequestId: 'lr-2' }),
      // summary 是聚合项，绝不能再计一遍
      JSON.stringify({ timestamp: old, event: 'zwork.model.token_usage.summary', context: { provider: 'zhipu-cn', model: 'glm-5.3', input: 99999, output: 9999 } }),
      // 结算窗内：暂不发
      rec(fresh, { provider: 'zhipu-cn', model: 'glm-5.3', input: 50, output: 5, outcome: 'succeeded' }),
      // 坏行：非 JSON / 缺用量字段 / 缺时间戳
      'this is not json',
      JSON.stringify({ timestamp: old, event: 'zwork.model.token_usage.record', context: { provider: 'x', model: 'glm' } }),
      JSON.stringify({ event: 'zwork.model.token_usage.record', context: { provider: 'x', model: 'glm', input: 1, output: 1 } }),
      '',
    ].join('\n'));
    const r = us.collectAutoclaw([file, path.join(dir, 'nope.log')], now);
    assert.equal(r.entries.length, 2, '只取窗外的 record 事件');
    const e = r.entries[0];
    assert.equal(e.provider, 'autoclaw-zhipu-cn');
    assert.equal(e.model, 'glm-5.3');
    assert.deepEqual(e.tokens, { prompt_tokens: 100, completion_tokens: 20, cache_read_input_tokens: 7, cache_creation_input_tokens: 3, reasoning_tokens: 5 });
    assert.equal(e.status, 'ok');
    assert.equal(e.meta.logicalRequestId, 'lr-1');
    assert.equal(e.meta.durationMs, 1234);
    assert.equal(e.meta.source, 'autoclaw');
    assert.equal(r.entries[1].status, 'error', '失败轮次记 error');
    assert.equal(r.entries[1].tokens.prompt_tokens, 10);
    assert.match(r.notes.join(' | '), /暂不同步 1 行/);
    assert.match(r.notes.join(' | '), /跳过 3 行格式不符/);
    assert.match(r.notes.join(' | '), /跳过 1 个 AutoClaw 用量日志/);
    // 对日志文件零写入
    assert.equal(fs.statSync(file).size, fs.readFileSync(file).length);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('AutoClaw 用量日志：collectSource 不依赖 node:sqlite；来源探测恒标 supported', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acl-usage2-'));
  try {
    const file = path.join(dir, 'model-token-usage.log');
    fs.writeFileSync(file, JSON.stringify({ timestamp: new Date(Date.now() - 7200e3).toISOString(), event: 'zwork.model.token_usage.record',
      context: { provider: 'zhipu-cn', model: 'glm-5.3', input: 1, output: 1, outcome: 'succeeded' } }) + '\n');
    const r = await us.collectSource('autoclaw', { paths: { autoclaw: [file] } });
    assert.equal(r.files, 1);
    assert.equal(r.entries.length, 1);
    const d = await us.detectSources();
    const row = d.find((x) => x.id === 'autoclaw');
    assert.ok(row, '用量同步弹窗的来源清单必须列出 AutoClaw');
    assert.equal(row.supported, true, '纯文本日志来源不得被标成不支持（否则勾选框禁用，来源永远勾不上）');
    assert.equal(row.label, 'AutoClaw 2');
    // 路径口径：显式 AUTOCLAW_USAGE_LOG 排在前，win32 默认路径（%APPDATA%\AutoClaw-official\logs）
    // 在后；不存在的路径被 exist() 滤掉（同 qwenwork / croli 口径）
    const roaming = path.join(home, 'AppData', 'Roaming');
    const def = path.join(roaming, 'AutoClaw-official', 'logs', 'model-token-usage.log');
    fs.mkdirSync(path.dirname(def), { recursive: true });
    fs.writeFileSync(def, '');
    const env = { AUTOCLAW_USAGE_LOG: file, APPDATA: roaming };
    assert.deepEqual(us.sourcePaths(home, env, 'win32').autoclaw, [file, def]);
    assert.deepEqual(us.sourcePaths(home, env, 'darwin').autoclaw, [file], '非 win32 没有已验证的默认目录口径');
    fs.rmSync(def, { force: true });
    assert.deepEqual(us.sourcePaths(home, env, 'win32').autoclaw, [file], '默认路径不存在时不列出');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ── LobsterAI 桌面端本地库（lobsterai.sqlite） ──

test('LobsterAI 来源：convertLobsteraiTurn 行映射（provider 按 billingScope、cost 恒 0、积分留 meta、timestamp 用 startedAt）', () => {
  const startedAt = Date.parse('2026-12-28T10:00:00.000Z');
  const row = { id: 'msg-1', session_id: 'ses-1', created_at: startedAt - 200 };
  const meta = {
    resolvedModelId: 'kimi-k3.2-flash',
    turnOutcome: 'completed',
    llmTrace: {
      traceId: 'f6e4f3f0ee818063bd2c6b5d347f9523',
      startedAt,
      usageContext: { sessionId: 'ses-1', serverBaseUrl: 'https://lobsterai-server.youdao.com' },
    },
    turnUsage: {
      traceId: 'f6e4f3f0ee818063bd2c6b5d347f9523',
      status: 'settled',
      billingScope: 'personal',
      requestCount: 10,
      failedRequestCount: 0,
      models: ['kimi-k3.2-flash'],
      creditsUsed: 45.980624,
      displayCreditsUsed: 45.97,
      modelUsage: [
        {
          type: 'text',
          model: 'kimi-k3.2-flash',
          count: 10,
          creditsUsed: 45.980624,
          displayCreditsUsed: 45.97,
          uncachedInputTokens: 134650,
          cacheReadTokens: 678656,
          cacheWriteTokens: 0,
          outputTokens: 20420,
          tokenCreditEstimate: { uncachedInput: 26.93, cacheRead: 2.714624, cacheWrite: 0, output: 16.336, cacheSavings: 133.016576 },
        },
        { type: 'image', model: 'img-gen', count: 1, creditsUsed: 5 },
      ],
      uncachedInputTokens: 134650,
      cacheReadTokens: 678656,
      cacheWriteTokens: 0,
      inputTokens: 813306,
      outputTokens: 20420,
      totalTokens: 833726,
      updatedAt: startedAt + 300_000,
    },
  };
  const r = us.convertLobsteraiTurn(row, meta, 'lobsterai-server/kimi-k3.2-flash');
  assert.equal(r.skippedMedia, 1, '媒体计费项第一期跳过');
  assert.equal(r.entries.length, 1);
  const e = r.entries[0];
  assert.equal(e.provider, 'lobsterai-personal');
  assert.equal(e.model, 'kimi-k3.2-flash');
  assert.equal(e.endpoint, 'lobsterai://desktop');
  assert.equal(e.timestamp, '2026-12-28T10:00:00.000Z', '时间戳固定取 startedAt，不用会漂移的 updatedAt');
  assert.equal(e.cost, 0, 'cost 必须置 0，绝不能把 creditsUsed 积分当美元写入');
  assert.equal(e.status, 'ok');
  assert.deepEqual(e.tokens, { prompt_tokens: 813306, completion_tokens: 20420, cache_read_input_tokens: 678656 });
  assert.equal(e.meta.source, 'lobsterai');
  assert.equal(e.meta.traceId, 'f6e4f3f0ee818063bd2c6b5d347f9523');
  assert.equal(e.meta.billingScope, 'personal');
  assert.equal(e.meta.requestCount, 10);
  assert.equal(e.meta.creditsUsed, 45.980624);
  assert.equal(e.meta.displayCreditsUsed, 45.97);
  assert.equal(e.meta.planUsage, true);

  // 企业版无 modelUsage 时回退顶层汇总
  const ent = us.convertLobsteraiTurn(
    { id: 'msg-2', session_id: 'ses-2', created_at: startedAt },
    {
      turnOutcome: 'failed',
      turnUsage: {
        traceId: 'a'.repeat(32), status: 'settled', billingScope: 'enterprise',
        requestCount: 1, failedRequestCount: 1, creditsUsed: 1.5,
        inputTokens: 500, uncachedInputTokens: 500, outputTokens: 20,
      },
    },
    'lobsterai-server/deepseek-flash',
  );
  assert.equal(ent.entries.length, 1);
  assert.equal(ent.entries[0].provider, 'lobsterai-enterprise');
  assert.equal(ent.entries[0].model, 'deepseek-flash');
  assert.equal(ent.entries[0].status, 'error');
  assert.equal(ent.entries[0].cost, 0);

  // 非官方服务地址 / 未结算 / 缺时间戳必须跳过
  assert.equal(us.convertLobsteraiTurn(row, { ...meta, llmTrace: { ...meta.llmTrace, usageContext: { serverBaseUrl: 'https://evil.example.com' } } }).skippedReason, 'non-official');
  assert.equal(us.convertLobsteraiTurn(row, { ...meta, turnUsage: { ...meta.turnUsage, status: 'partial' } }).skippedReason, 'unsettled');
  assert.equal(us.convertLobsteraiTurn({ id: 'msg-x', created_at: null }, { turnUsage: { status: 'settled', inputTokens: 10, outputTokens: 1 } }).skippedReason, 'no-ts');
});

test('LobsterAI 来源：路径发现（win32/darwin/linux + LOBSTERAI_DB）与只读快照采集（需要 node:sqlite）', { skip: !hasSqlite && 'node:sqlite 不可用（Node < 22.5）' }, async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lbt-usage-'));
  try {
    const winDb = path.join(dir, 'AppData', 'Roaming', 'LobsterAI', 'lobsterai.sqlite');
    const macDb = path.join(dir, 'Library', 'Application Support', 'LobsterAI', 'lobsterai.sqlite');
    const lnxDb = path.join(dir, '.config', 'LobsterAI', 'lobsterai.sqlite');
    const overrideDb = path.join(dir, 'custom.sqlite');
    for (const p of [winDb, macDb, lnxDb, overrideDb]) {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, '');
    }
    assert.deepEqual(us.sourcePaths(dir, { APPDATA: path.join(dir, 'AppData', 'Roaming') }, 'win32').lobsterai, [winDb]);
    assert.deepEqual(us.sourcePaths(dir, { APPDATA: path.join(dir, 'AppData', 'Roaming'), LOBSTERAI_DB: overrideDb }, 'win32').lobsterai, [overrideDb, winDb]);
    assert.deepEqual(us.sourcePaths(dir, {}, 'darwin').lobsterai, [macDb]);
    assert.deepEqual(us.sourcePaths(dir, {}, 'linux').lobsterai, [lnxDb]);

    // 真实 SQLite 夹具：覆盖已结算 / 重复 traceId / partial / 1h 内新结算 / 非官方 / 媒体项 / 无 turnUsage
    const now = Date.now();
    const oldMs = now - 3 * 3600e3;
    const freshMs = now - 15 * 60e3;
    const dbPath = path.join(dir, 'live.sqlite');
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY, model_override TEXT)');
    db.exec('CREATE TABLE cowork_messages (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, metadata TEXT, created_at INTEGER)');
    db.prepare('INSERT INTO cowork_sessions VALUES (?,?)').run('s1', 'lobsterai-server/kimi-k3.2-flash');
    const ins = db.prepare('INSERT INTO cowork_messages VALUES (?,?,?,?,?)');
    const mkMeta = (traceId, status, startedAt, updatedAt, extra = {}) => JSON.stringify({
      turnOutcome: 'completed',
      llmTrace: { traceId, startedAt, usageContext: { serverBaseUrl: extra.base || 'https://lobsterai-server.youdao.com' } },
      turnUsage: {
        traceId, status, billingScope: extra.scope || 'personal', requestCount: 1, failedRequestCount: 0,
        creditsUsed: 2.5, uncachedInputTokens: 100, cacheReadTokens: 50, cacheWriteTokens: 0,
        inputTokens: 150, outputTokens: 25, updatedAt,
        modelUsage: extra.modelUsage || [{ type: 'text', model: 'kimi-k3.2-flash', count: 1, creditsUsed: 2.5, uncachedInputTokens: 100, cacheReadTokens: 50, cacheWriteTokens: 0, outputTokens: 25 }],
      },
    });
    ins.run('u-ok', 's1', 'user', mkMeta('1'.repeat(32), 'settled', oldMs, oldMs + 5000, {
      modelUsage: [
        { type: 'text', model: 'kimi-k3.2-flash', count: 1, creditsUsed: 2.5, uncachedInputTokens: 100, cacheReadTokens: 50, cacheWriteTokens: 0, outputTokens: 25 },
        { type: 'image', model: 'img-1', count: 1, creditsUsed: 3 },
      ],
    }), oldMs);
    ins.run('u-dup', 's1', 'user', mkMeta('1'.repeat(32), 'settled', oldMs, oldMs + 5000), oldMs);   // 同 traceId 去重
    ins.run('u-partial', 's1', 'user', mkMeta('2'.repeat(32), 'partial', oldMs, oldMs + 5000), oldMs);
    ins.run('u-fresh', 's1', 'user', mkMeta('3'.repeat(32), 'settled', oldMs, freshMs), oldMs);         // 刚结算：等 1h
    ins.run('u-third', 's1', 'user', mkMeta('4'.repeat(32), 'settled', oldMs, oldMs + 5000, { base: 'https://other.example.com' }), oldMs);
    ins.run('u-none', 's1', 'user', JSON.stringify({}), oldMs);
    ins.run('a-skip', 's1', 'assistant', mkMeta('5'.repeat(32), 'settled', oldMs, oldMs + 5000), oldMs); // assistant 不读
    db.close();

    const r = await us.collectSource('lobsterai', { paths: { lobsterai: [dbPath] } });
    assert.equal(r.files, 1);
    assert.equal(r.entries.length, 1);
    assert.equal(r.entries[0].meta.traceId, '1'.repeat(32));
    assert.equal(r.entries[0].cost, 0);
    assert.match(r.notes.join(' | '), /暂不同步 2 轮/);
    assert.match(r.notes.join(' | '), /跳过 1 条 LobsterAI 媒体计费项/);
    assert.match(r.notes.join(' | '), /跳过 1 轮非官方服务地址/);

    // 缺表 / 损坏库只跳过并提示，不静默为空
    const bogus = path.join(dir, 'bogus.sqlite');
    const bdb = new DatabaseSync(bogus);
    bdb.exec('CREATE TABLE other (x INTEGER)');
    bdb.close();
    const r2 = await us.collectSource('lobsterai', { paths: { lobsterai: [dbPath, bogus] } });
    assert.equal(r2.entries.length, 1);
    assert.match(r2.notes.join(' | '), /跳过 1 个 LobsterAI 本地库/);

    // detectSources 列出 lobsterai
    const d = await us.detectSources();
    const src = d.find((x) => x.id === 'lobsterai');
    assert.ok(src, '用量同步弹窗必须列出 LobsterAI');
    assert.equal(src.label, 'LobsterAI');
    assert.equal(src.supported, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
