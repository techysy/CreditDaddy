/**
 * WebDAV 备份 / 恢复（参考 FlClash 实现）回归。
 *
 * 承诺清单：
 *  A) 传输层 DavTransport：OPTIONS / MKCOL / PUT / GET、Basic 认证、
 *     Digest 认证（401 challenge 自适应）、重定向跟随（PUT 保持 PUT）、跨源重定向不转发凭据
 *  B) 备份构建：格式标记 / 口令必填 / 空账号拒绝 / lastBackupAt 落盘
 *  C) 恢复应用：信封解密 → 账号合并（去重续期）→ 可迁移设置恢复 → 本机属性不被覆盖
 *  D) 端到端：备份上传 →（换口令/损坏文件/未配置等错误路径）→ 成功恢复
 *  E) daemon 路由：GET/PUT /api/webdav 校验（非法 URL 400、口令不回显）
 *  F) 面板：设置弹窗「备份与恢复」页签在场（新页签漏挂 = 静态钉住）
 */
'use strict';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fsSync.readFileSync(path.join(ROOT, ...p), 'utf8');

process.env.CREDITDADDY_HOME = await fs.mkdtemp(path.join(os.tmpdir(), 'creditdaddy-webdav-'));

const { DavTransport, DavError, isBlockedDavHost, _setAllowLocalForTests } = await import('../src/webdav.js');
// 本文件的 WebDAV 测试服务器都跑在 127.0.0.1 上：打开测试钩子放行回环（SSRF 闸的用例自己关掉再测）
_setAllowLocalForTests(true);
const wd = await import('../src/webdavBackup.js');
const { sealTransfer, buildExportPayload, parseImport } = await import('../src/transfer.js');
const { withAccounts, withState, saveSettings, normalizeAccountInput } = await import('../src/store.js');

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 最小可用 WebDAV 服务器：MKCOL / PUT / GET / OPTIONS，Basic 或 Digest 认证，可选重定向 */
function davServer({ user = 'u', password = 'p', auth = 'basic', redirect = null } = {}) {
  const store = new Map();
  const origins = new Set();
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      origins.add(req.headers.origin || '');

      // 重定向模拟：先 302，落点才真正处理
      if (redirect && req.url === redirect.from) {
        res.writeHead(redirect.statusCode || 302, { location: redirect.to });
        return res.end();
      }

      // 认证
      const head = String(req.headers.authorization || '');
      if (auth === 'basic') {
        const expect = 'Basic ' + Buffer.from(`${user}:${password}`, 'utf8').toString('base64');
        if (head !== expect) {
          res.writeHead(401, { 'www-authenticate': `Basic realm="t"` });
          return res.end();
        }
      } else if (auth === 'digest') {
        if (!/^Digest /.test(head)) {
          res.writeHead(401, { 'www-authenticate': `Digest realm="t", nonce="abc123", qop="auth"` });
          return res.end();
        }
        // 校验 Digest response 值（只支持单次 nc=00000001）
        const vals = {};
        for (const m of head.slice(7).matchAll(/(\w+)="([^"]*)"/g)) vals[m[1]] = m[2];
        const ha1 = md5(`${user}:t:${password}`);
        const ha2 = md5(`${req.method}:${req.url}`);
        const cnonce = vals.cnonce || '';
        const expect = md5(`${ha1}:abc123:00000001:${cnonce}:auth:${ha2}`);
        if (vals.response !== expect) {
          res.writeHead(401);
          return res.end();
        }
      }
      // 无认证模式（auth=null）：不校验

      if (req.method === 'OPTIONS' || req.method === 'MKCOL') {
        res.writeHead(req.method === 'MKCOL' && store.has(req.url) ? 405 : 200, { dav: '1' });
        return res.end();
      }
      if (req.method === 'PUT') {
        store.set(req.url, { body, authz: head });
        res.writeHead(201);
        return res.end();
      }
      if (req.method === 'GET') {
        const it = store.get(req.url);
        if (!it) { res.writeHead(404); return res.end('not found'); }
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        return res.end(it.body);
      }
      res.writeHead(405);
      res.end();
    });
  });
  const listen = new Promise((r) => srv.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${srv.address().port}/`)));
  return { srv, store, origins, url: listen };
}

async function addTestAccount(token) {
  return withAccounts((accounts) => {
    const a = normalizeAccountInput({ name: '测试', provider: 'zcode', token });
    accounts.push(a);
    return a;
  });
}

test('A1 OPTIONS 探活：Basic 认证服务器可达', async () => {
  const s = davServer();
  const url = await s.url;
  try {
    const t = new DavTransport({ url, user: 'u', password: 'p' });
    const res = await t.options('/');
    assert.equal(res.statusCode, 200);
  } finally { s.srv.close(); }
});

test('A2 Basic 凭据错误 → 401 抛 DavError', async () => {
  const s = davServer();
  const url = await s.url;
  try {
    const t = new DavTransport({ url, user: 'u', password: 'wrong' });
    await assert.rejects(t.options('/'), (e) => {
      assert.ok(e instanceof DavError);
      assert.equal(e.statusCode, 401);
      return true;
    });
  } finally { s.srv.close(); }
});

test('A3 Digest 认证：401 challenge 后自动换 Digest 并算对 response', async () => {
  const s = davServer({ auth: 'digest' });
  const url = await s.url;
  try {
    const t = new DavTransport({ url, user: 'u', password: 'p' });
    const res = await t.options('/');
    assert.equal(res.statusCode, 200, 'Digest response 值算错会被服务器 401 拒掉');
  } finally { s.srv.close(); }
});

test('A4 PUT 保持方法跟随同源重定向，凭据随行', async () => {
  const s = davServer({ redirect: { from: '/creditdaddy', to: '/creditdaddy/' } });
  const url = await s.url;
  try {
    const t = new DavTransport({ url, user: 'u', password: 'p' });
    await t.mkcol('creditdaddy');
    await t.put('creditdaddy/x.json', Buffer.from('hello'));
    const it = s.store.get('/creditdaddy/x.json');
    assert.ok(it, '重定向后 PUT 应落到目标路径');
    assert.ok(/^Basic /.test(it.authz), '同源重定向凭据应随行');
    assert.equal(it.body.toString(), 'hello');
  } finally { s.srv.close(); }
});

test('A5 跨源重定向：方法保持但凭据绝不转发', async () => {
  const target = davServer({ auth: null });   // 目标不设认证：若凭据被转发过来也能直接观察到
  const targetUrl = await target.url;
  const source = davServer({ redirect: { from: '/x.json', to: `${targetUrl}y.json` } });
  const sourceUrl = await source.url;
  try {
    const t = new DavTransport({ url: sourceUrl, user: 'u', password: 'p' });
    await t.put('x.json', Buffer.from('leak-me'));
    const it = target.store.get('/y.json');
    assert.ok(it, '跨源重定向后 PUT 应落到目标服务器');
    assert.equal(it.authz, '', '凭据绝不发给另一台服务器');
    assert.equal(it.body.toString(), 'leak-me');
    const leaked = [...target.origins].length === 0 || [...target.store.values()].every((v) => !v.authz);
    assert.ok(leaked, '目标服务器上不应出现任何 Authorization 头');
  } finally { source.srv.close(); target.srv.close(); }
});

test('A6 GET 下载与 404', async () => {
  const s = davServer();
  const url = await s.url;
  try {
    const t = new DavTransport({ url, user: 'u', password: 'p' });
    await t.put('f.json', Buffer.from('{"a":1}'));
    const buf = await t.get('f.json');
    assert.equal(buf.toString(), '{"a":1}');
    await assert.rejects(t.get('missing.json'), (e) => e.statusCode === 404);
  } finally { s.srv.close(); }
});

test('A7 SSRF 闸：回环 / 链路本地 / 未指定地址被拒（含重定向落点），私网网段放行', async () => {
  const blocked = [
    'http://127.0.0.1:1/', 'http://127.5.5.5/', 'http://localhost:1/', 'http://LOCALHOST./',
    'http://[::1]/', 'http://[0:0:0:0:0:0:0:1]/', 'http://169.254.169.254/', 'http://0.0.0.0/', 'http://[::]/',
    'http://[::ffff:127.0.0.1]/', 'http://[::ffff:169.254.169.254]/', 'http://[::127.0.0.1]/',
    'http://2130706433/', 'http://0177.0.0.1/', 'http://0x7f.1/', 'http://[fe80::1]/', 'http://[febf::1]/',
  ];
  for (const url of blocked) {
    assert.equal(isBlockedDavHost(new URL(url).hostname), true, `${url} 应判为回环 / 链路本地`);
    _setAllowLocalForTests(false);
    try {
      assert.throws(() => new DavTransport({ url }), /回环或链路本地/, `${url} 传输层应拒`);
      await assert.rejects(wd.saveWebdavConfig({ url }), (e) => e.code === 'BAD_URL', `${url} 保存应回 BAD_URL`);
    } finally { _setAllowLocalForTests(true); }
  }
  for (const url of ['http://192.168.31.10/', 'http://10.0.0.5/', 'http://172.16.0.9/', 'http://[fd00::1]/', 'https://dav.example.com/']) {
    assert.equal(isBlockedDavHost(new URL(url).hostname), false, `${url} 私网 / 公网应放行`);
  }
  // 重定向落点：远端服务器把请求指回本机时必须拒，目标服务器一个字节都收不到。
  // 只放行源服务器这一个 origin：落点是另一个回环端口，闸照常生效。
  const target = davServer({ auth: null });
  const targetUrl = await target.url;
  const source = davServer({ auth: null, redirect: { from: '/x.json', to: `${targetUrl}y.json` } });
  const sourceUrl = await source.url;
  _setAllowLocalForTests([sourceUrl]);
  try {
    const t = new DavTransport({ url: sourceUrl });
    await assert.rejects(t.put('x.json', Buffer.from('ssrf')), (e) => e instanceof DavError && /回环或链路本地/.test(e.message));
    assert.equal(target.store.get('/y.json'), undefined, '重定向到回环的请求不该发出去');
  } finally {
    _setAllowLocalForTests(true);
    source.srv.close(); target.srv.close();
  }
});

test('B3 配置保存：URL 内嵌口令折进独立字段，GET 视图不再回显', async () => {
  const view = await wd.saveWebdavConfig({ url: 'https://u:SECRET-PASS@d.example.com/dav', password: undefined });
  assert.equal(view.url, 'https://d.example.com/dav', 'URL 内不能有 user:pass');
  assert.equal(view.user, 'u');
  assert.equal(view.hasPassword, true);
  assert.ok(!JSON.stringify(view).includes('SECRET-PASS'));
  const raw = await wd.loadWebdavConfig();
  assert.equal(raw.password, 'SECRET-PASS', '折进独立口令字段保存');
});

test('B4 非法/过期备份：版本不符与设置格式错，账号一个都不写', async () => {
  const before = await fs.readFile(path.join(process.env.CREDITDADDY_HOME, 'accounts.json'), 'utf8').catch(() => '[]');
  await assert.rejects(wd.applyBackup({ format: wd.BACKUP_FORMAT, version: 999, accounts: [] }), (e) => e.code === 'BAD_VERSION');
  await assert.rejects(wd.applyBackup({ format: wd.BACKUP_FORMAT, version: wd.BACKUP_VERSION, accounts: [], settings: { autoclawInviteDefault: 'BAD CODE WITH SPACES' } }), (e) => e.code === 'BAD_SETTINGS');
  const after = await fs.readFile(path.join(process.env.CREDITDADDY_HOME, 'accounts.json'), 'utf8').catch(() => '[]');
  assert.equal(after, before, '校验失败前不写账号');
});

test('B0 备份净化：Trae 私钥 / AutoClaw 与千问办公的轮换 RT 不随信封出本机，设备号保留', async () => {
  await withAccounts((accounts) => {
    accounts.push(normalizeAccountInput({ provider: 'trae', token: 'trae-token-secret', uid: 'uid-1', meta: { traeDevice: { deviceId: '12345678', privateKeyJwk: { kty: 'EC', d: 'SECRET-PRIVATE-KEY' } } } }));
    accounts.push(normalizeAccountInput({ provider: 'autoclaw', token: 'ac-token-secret', refreshToken: 'ROTATING-RT-MUST-NOT-LEAVE' }));
    accounts.push(normalizeAccountInput({ provider: 'qwenwork', token: 'qw-token-secret', refreshToken: 'ory_rt_QWENWORK-MUST-NOT-LEAVE' }));
    accounts.push(normalizeAccountInput({ provider: 'qwenwork-cn', token: 'qwc-token-secret', refreshToken: 'ory_rt_QWENWORK-CN-MUST-NOT-LEAVE' }));
  });
  const payload = await wd.buildBackupPayload();
  const json = JSON.stringify(payload);
  assert.ok(!json.includes('SECRET-PRIVATE-KEY'), 'Trae 本机私钥不能进备份');
  assert.ok(!json.includes('ROTATING-RT-MUST-NOT-LEAVE'), 'AutoClaw 轮换 RT 不能进备份');
  assert.ok(!json.includes('QWENWORK-MUST-NOT-LEAVE') && !json.includes('QWENWORK-CN-MUST-NOT-LEAVE'), '千问办公单次轮换 RT 不能进备份');
  for (const p of ['qwenwork', 'qwenwork-cn']) {
    const row = payload.accounts.find((a) => a.provider === p);
    assert.equal(row.refreshToken, null, `${p} 行的 refreshToken 置空`);
    assert.ok(row.accessToken, `${p} 的 access 仍要保留`);
  }
  const trae = payload.accounts.find((a) => a.provider === 'trae');
  assert.equal(trae.meta.traeDevice.deviceId, '12345678', '设备号仍要带到新机签到');
  assert.ok(trae.id, '备份行保留旧账号 ID，供签到状态重绑');
});

test('B1 备份构建：未配置地址 → NOT_CONFIGURED；口令短 → PASSWORD_REQUIRED；空账号 → EMPTY', async () => {
  await saveSettings({ webdav: undefined });
  await assert.rejects(wd.backupToWebdav({ password: 'abcd-1234' }), (e) => e.code === 'NOT_CONFIGURED');
  await saveSettings({ webdav: { url: 'http://127.0.0.1:1/', user: '', password: '', fileName: '' } });
  await assert.rejects(wd.backupToWebdav({ password: 'abc' }), (e) => e.code === 'PASSWORD_REQUIRED');
  await fs.writeFile(path.join(process.env.CREDITDADDY_HOME, 'accounts.json'), '[]');
  await assert.rejects(wd.backupToWebdav({ password: 'abcd-1234' }), (e) => e.code === 'EMPTY', '空账号库拒绝备份');
});

test('B2 配置保存：非法 URL 400；fileName 清洗；口令 undefined = 保留', async () => {
  await assert.rejects(
    wd.saveWebdavConfig({ url: 'not-a-url' }),
    (e) => e.code === 'BAD_URL',
  );
  await assert.rejects(
    wd.saveWebdavConfig({ url: 'ftp://x/' }),
    (e) => e.code === 'BAD_URL',
  );
  // 内嵌凭据的百分号编码不合法：decodeURIComponent 会抛 URIError，必须按 BAD_URL 报，不能冒泡成 500
  await assert.rejects(
    wd.saveWebdavConfig({ url: 'https://%zz@d.example.com/dav' }),
    (e) => e.code === 'BAD_URL',
  );
  await assert.rejects(
    wd.saveWebdavConfig({ url: 'https://u:%zz@d.example.com/dav' }),
    (e) => e.code === 'BAD_URL',
  );
  const view = await wd.saveWebdavConfig({ url: 'http://127.0.0.1:1/', user: 'u', password: 'secret', fileName: '../evil' });
  assert.equal(view.fileName, 'evil', '路径分隔符剥掉');
  assert.equal(view.hasPassword, true);
  assert.equal(view.password, undefined, '口令不回显');
  const again = await wd.saveWebdavConfig({ user: 'u2' });
  assert.equal(again.user, 'u2');
  const cur = await wd.loadWebdavConfig();
  assert.equal(cur.password, 'secret', '口令 undefined = 不修改');
});

test('C1/D1 端到端：备份上传（加密信封）→ 正确口令恢复合并 → 错误口令拒绝', async () => {
  const s = davServer();
  const url = await s.url;
  try {
    await fs.writeFile(path.join(process.env.CREDITDADDY_HOME, 'accounts.json'), '[]');
    const source = await addTestAccount('zcode-token-e2e-1');
    await withState((st) => { st.qoderDailyDone = { [source.id]: '2026-12-07' }; st.zcodeGatewayExhausted = { [source.id]: { at: Date.now(), reason: 'test' } }; });
    await saveSettings({ webdav: { url, user: 'u', password: 'p', fileName: 'backup.json', lastBackupAt: null } });
    await saveSettings({ autoCheckin: true, locale: 'en' });

    const r = await wd.backupToWebdav({ password: 'abcd-1234' });
    assert.equal(r.accounts, 1);
    assert.ok(r.lastBackupAt, 'lastBackupAt 落盘');
    const cfg = await wd.loadWebdavConfig();
    assert.equal(cfg.lastBackupAt, r.lastBackupAt);

    // 远端必须是加密信封：裸文本搜不到 token
    const raw = s.store.get('/creditdaddy/backup.json').body.toString();
    assert.ok(!raw.includes('zcode-token-e2e-1'), '备份内容必须加密（远端搜不到 token）');
    const blob = JSON.parse(raw);
    assert.equal(blob.format, '10router-oauth-secure-v1');

    // 换个空账号库（模拟另一台机器）：恢复后账号合并进来、设置恢复、panelKey 不被覆盖
    await fs.rm(path.join(process.env.CREDITDADDY_HOME, 'accounts.json'), { force: true });
    await saveSettings({ autoCheckin: false, locale: 'zh-CN' });
    const rr = await wd.restoreFromWebdav({ password: 'abcd-1234' });
    assert.equal(rr.added, 1);
    assert.equal(rr.settingsRestored >= 2, true, 'autoCheckin / locale 应恢复');
    const s2 = JSON.parse(await fs.readFile(path.join(process.env.CREDITDADDY_HOME, 'settings.json'), 'utf8'));
    assert.equal(s2.autoCheckin, true);
    assert.equal(s2.locale, 'en');
    assert.ok(!('panelKey' in s2), 'panelKey 是本机属性，备份不携带（白名单外字段不会凭空出现）');
    assert.equal(s2.webdav.url, url, 'webdav 配置本身不被备份覆盖');
    const accounts = JSON.parse(await fs.readFile(path.join(process.env.CREDITDADDY_HOME, 'accounts.json'), 'utf8'));
    assert.equal(accounts.length, 1);
    assert.equal(accounts[0].token, 'zcode-token-e2e-1');
    const restored = JSON.parse(await fs.readFile(path.join(process.env.CREDITDADDY_HOME, 'state.json'), 'utf8'));
    assert.equal(restored.qoderDailyDone[accounts[0].id], '2026-12-07', '签到标记重绑到新账号 ID');
    assert.ok(restored.zcodeGatewayExhausted[accounts[0].id], '网关耗尽标记重绑到新账号 ID');
    assert.equal(restored.qoderDailyDone[source.id], undefined, '旧账号 ID 不再残留');

    // 错误口令
    await fs.rm(path.join(process.env.CREDITDADDY_HOME, 'accounts.json'), { force: true });
    await assert.rejects(wd.restoreFromWebdav({ password: 'wrong' }), (e) => e.code === 'WRONG_PASSWORD');
    // 没有口令
    await assert.rejects(wd.restoreFromWebdav({}), (e) => e.code === 'NEED_PASSWORD');
    // 恢复后账号回来了（用对口令重试）
    const again = await wd.restoreFromWebdav({ password: 'abcd-1234' });
    assert.equal(again.added, 1);
    // 重复恢复：同 token 不重复建行（走续期或跳过，绝不会出现第二行）
    const dup = await wd.restoreFromWebdav({ password: 'abcd-1234' });
    assert.equal(dup.added, 0, '重复恢复不重复建行');
    assert.equal(dup.updated + dup.skipped, 1, '同 token 记为续期或跳过');
  } finally { s.srv.close(); }
});

test('C2 非备份格式 / 损坏文件 / 404 拒绝', async () => {
  const s = davServer();
  const url = await s.url;
  try {
    await saveSettings({ webdav: { url, user: 'u', password: 'p', fileName: 'bad.json', lastBackupAt: null } });
    // 远端是别的工具的信封载荷（本工具认识的信封里装着无关 format）：拒
    const alien = sealTransfer({ format: 'someone-else-backup', accounts: [] }, 'abcd-1234');
    s.store.set('/creditdaddy/bad.json', { body: Buffer.from(JSON.stringify(alien)), authz: '' });
    await assert.rejects(wd.restoreFromWebdav({ password: 'abcd-1234' }), (e) => e.code === 'BAD_FORMAT');
    // 远端不是 JSON
    s.store.set('/creditdaddy/bad.json', { body: Buffer.from('garbage'), authz: '' });
    await assert.rejects(wd.restoreFromWebdav({ password: 'abcd-1234' }), (e) => e.code === 'BAD_FILE');
    // 404
    await saveSettings({ webdav: { url, user: 'u', password: 'p', fileName: 'missing.json', lastBackupAt: null } });
    await assert.rejects(wd.restoreFromWebdav({ password: 'abcd-1234' }), (e) => e.code === 'NOT_FOUND');
    // 测试连接（配好了才走得到网络层）
    await saveSettings({ webdav: { url, user: 'u', password: 'p', fileName: 'backup.json', lastBackupAt: null } });
    assert.equal(await wd.testWebdav(), true);
  } finally { s.srv.close(); }
});

test('C3 互通：WebDAV 恢复可吃迁移导出文件（仅账号）；备份文件走导入链路来源标记正确', async () => {
  const s = davServer();
  const url = await s.url;
  try {
    await fs.rm(path.join(process.env.CREDITDADDY_HOME, 'accounts.json'), { force: true });
    await saveSettings({ webdav: undefined });
    // 导出格式（creditdaddy-accounts）信封放到远端：WebDAV 恢复应恢复账号、跳过设置/状态
    const alien = sealTransfer(buildExportPayload([normalizeAccountInput({ provider: 'zcode', token: 'zcode-token-c3-1' })]), 'abcd-1234');
    s.store.set('/creditdaddy/mix.json', { body: Buffer.from(JSON.stringify(alien)), authz: '' });
    await saveSettings({ webdav: { url, user: 'u', password: 'p', fileName: 'mix.json', lastBackupAt: null } });
    const r = await wd.restoreFromWebdav({ password: 'abcd-1234' });
    assert.equal(r.added, 1);
    assert.equal(r.settingsRestored, 0, '导出文件不带设置');
    assert.equal(r.stateRestored, false, '导出文件不带状态');

    // 反向：备份文件（creditdaddy-backup 信封）走导入链路（/api/import 同款 parseImport）
    const bak = sealTransfer(await wd.buildBackupPayload(), 'abcd-1234');
    const parsed = parseImport(bak, { password: 'abcd-1234' });
    assert.equal(parsed.source, 'creditdaddy', '备份文件来源标 creditdaddy 而非 10router');
    assert.equal(parsed.accounts.length, 1);
    assert.equal(parsed.accounts[0].token, 'zcode-token-c3-1');
  } finally { s.srv.close(); }
});

test('C4 恢复：备份里有被跳过的行（已下架 provider）时，状态标记不串号', async () => {
  // parseImport 会丢掉 provider 不在 PROVIDERS 里的行（如已下架的 croli）。旧 ID → 新 ID
  // 的映射若按下标配对，后面账号的旧 ID 会绑到前一个账号的新 ID 上，签到标记张冠李戴。
  await fs.rm(path.join(process.env.CREDITDADDY_HOME, 'accounts.json'), { force: true });
  await fs.rm(path.join(process.env.CREDITDADDY_HOME, 'state.json'), { force: true });
  const payload = {
    format: wd.BACKUP_FORMAT,
    version: wd.BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    accounts: [
      { id: 'old-croli', provider: 'croli', token: 'croli-token', accessToken: 'croli-token' },
      { id: 'old-a', provider: 'zcode', token: 'zcode-token-c4-a', accessToken: 'zcode-token-c4-a', uid: 'uid-c4-a' },
      { id: 'old-b', provider: 'qoder', token: 'qoder-token-c4-b', accessToken: 'qoder-token-c4-b', uid: 'uid-c4-b' },
    ],
    settings: {},
    state: { qoderDailyDone: { 'old-a': '2026-12-09', 'old-b': '2026-12-08' } },
  };
  assert.equal(parseImport(payload.accounts, {}).skipped, 1, 'croli 行在 parseImport 阶段就被丢掉（返回的数组比备份行短）');
  const r = await wd.applyBackup(payload);
  assert.equal(r.added, 2);
  const accounts = JSON.parse(await fs.readFile(path.join(process.env.CREDITDADDY_HOME, 'accounts.json'), 'utf8'));
  const a = accounts.find((x) => x.token === 'zcode-token-c4-a');
  const b = accounts.find((x) => x.token === 'qoder-token-c4-b');
  assert.ok(a && b, '两个可导入账号都在');
  const st = JSON.parse(await fs.readFile(path.join(process.env.CREDITDADDY_HOME, 'state.json'), 'utf8'));
  assert.equal(st.qoderDailyDone[a.id], '2026-12-09', 'A 的签到标记必须绑到 A 的新 ID');
  assert.equal(st.qoderDailyDone[b.id], '2026-12-08', 'B 的签到标记必须绑到 B 的新 ID');
  assert.equal(st.qoderDailyDone['old-a'], undefined, '旧 ID 不残留');
  assert.equal(st.qoderDailyDone['old-b'], undefined, '旧 ID 不残留');
});

test('A8 大备份墙钟：PUT / GET 用放宽预算，元数据操作维持原档', async () => {
  // 加密信封动辄几十 MB，慢链路收发轻松超过 60s——硬 60s 会在半途误杀一次正常的
  // 备份/恢复。put / get 走放宽档，OPTIONS / MKCOL 维持 60s。
  const src = read('src', 'webdav.js');
  const m = /const LARGE_IO_TIMEOUT_MS = ([\d_]+);/.exec(src);
  assert.ok(m, 'webdav.js 应有放宽档常量');
  assert.ok(Number(String(m[1]).replace(/_/g, '')) > 60_000, `LARGE_IO_TIMEOUT_MS(${m[1]}) 必须比元数据档 60000 更宽松`);
  assert.match(src, /async put\(path, body\)[\s\S]*timeoutMs: LARGE_IO_TIMEOUT_MS/, 'PUT 必须用放宽档');
  assert.match(src, /async get\(path\)[\s\S]*timeoutMs: LARGE_IO_TIMEOUT_MS/, 'GET 必须用放宽档');
  assert.match(src, /async options\(path\)[^}]*send\('OPTIONS'[^)]*\)/s, 'OPTIONS 维持元数据档');
  assert.match(src, /async mkcol\(path\)[^}]*send\('MKCOL'[^)]*\)/s, 'MKCOL 维持元数据档');
});

test('E daemon 路由：GET 脱敏回显 / PUT 校验 / 口令不回显', async () => {
  const { startDaemon } = await import('../src/daemon.js');
  const { server, port } = await startDaemon(0, '127.0.0.1');
  try {
    const base = `http://127.0.0.1:${port}`;
    const res = await fetch(`${base}/api/webdav`);
    assert.equal(res.status, 200);
    const view = await res.json();
    assert.equal('hasPassword' in view, true);
    assert.equal('password' in view, false, '口令绝不回显');

    const bad = await fetch(`${base}/api/webdav`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'not-a-url' }),
    });
    assert.equal(bad.status, 400);
    const badBody = await bad.json();
    assert.equal(badBody.code, 'BAD_URL');

    const malformed = await fetch(`${base}/api/webdav`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://%zz@d.example.com/dav' }),
    });
    assert.equal(malformed.status, 400, '畸形 URL 内嵌口令应 400，不是 500');
    assert.equal((await malformed.json()).code, 'BAD_URL');

    const ok = await fetch(`${base}/api/webdav`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'http://127.0.0.1:1/', user: 'u', password: 'pw1234' }),
    });
    assert.equal(ok.status, 200);
    const okBody = await ok.json();
    assert.equal(okBody.hasPassword, true);
    assert.equal(okBody.password, undefined);

    // 备份走真实流程：地址不可达 → 502（DAV/UNREACHABLE），不是 500 崩
    const fail = await fetch(`${base}/api/webdav/backup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'abcd-1234' }),
    });
    assert.ok(fail.status === 502 || fail.status === 400, `不可达应 502/400，实得 ${fail.status}`);
  } finally { server.close(); }
});

test('F 面板：设置弹窗「备份与恢复」页签在场（漏挂 = 静态钉住）', () => {
  const html = read('src/panel.html');
  assert.ok(html.includes('data-set-tab="backup"'), '设置弹窗必须有备份页签');
  assert.ok(html.includes('data-set-pane="backup"'), '必须有对应 pane');
  for (const id of ['wd-url', 'wd-user', 'wd-password', 'wd-file', 'wd-save', 'wd-test', 'wd-backup-now', 'wd-restore-now']) {
    assert.ok(html.includes(`id="${id}"`), `面板缺 WebDAV 组件 #${id}`);
  }
  assert.ok(html.includes("api('/api/webdav/backup'"), '备份按钮必须接 /api/webdav/backup');
  assert.ok(html.includes("api('/api/webdav/restore'"), '恢复按钮必须接 /api/webdav/restore');
});

test('F2 面板：备份页签本地文件入口 + 口令本机记忆（PR #80 增量）', () => {
  const html = read('src/panel.html');
  for (const id of ['wd-file-export', 'wd-file-import', 'ex-remember', 'pass-remember', 'wd-backup-remember', 'wd-restore-remember']) {
    assert.ok(html.includes(`id="${id}"`), `面板缺组件 #${id}`);
  }
  assert.ok(html.includes('ioSavedPass(IO_WD_PASS_STORE)'), 'WebDAV 口令应从本机记忆回填');
  assert.ok(html.includes('ioSavePass(IO_WD_PASS_STORE, password)'), '勾选记住时口令应写本机');
  assert.ok(html.includes('id="wd-file-export"') && html.includes('id="wd-file-import"'), '本段必须覆盖两个按钮');
  assert.ok(html.includes("$('wd-file-import').addEventListener('click', () => pickImport())"), '导入入口应复用 pickImport');
  assert.ok(html.includes('openExportModal()'), '导出入口应复用统一弹窗');
});

test('G i18n：新词条四份词典 key 集一致（node --test 环境不跑 check-i18n 也钉住本组）', async () => {
  const dicts = {};
  for (const l of ['en', 'ja', 'ko', 'zh-TW']) {
    dicts[l] = JSON.parse(read('src/i18n', `${l}.json`));
  }
  const webdavKeys = Object.keys(dicts.en).filter((k) => k.includes('WebDAV') || k.includes('备份') || k.includes('恢复'));
  assert.ok(webdavKeys.length >= 20, `WebDAV 相关词条应已入词典，实得 ${webdavKeys.length}`);
  for (const k of webdavKeys) {
    for (const l of ['ja', 'ko', 'zh-TW']) {
      assert.ok(k in dicts[l], `词条 ${JSON.stringify(k)} 缺 ${l} 词典`);
    }
  }
});

test('H 自动备份配置校验：未配地址/短口令拒开、开启不回显口令、关闭自动清除口令', async () => {
  const { saveWebdavConfig, loadWebdavConfig } = await import('../src/webdavBackup.js');
  await saveWebdavConfig({ url: '', user: '', password: '', fileName: 'auto.json', autoBackup: 'off' });
  await assert.rejects(() => saveWebdavConfig({ autoBackup: 'daily', autoBackupPassword: 'password123' }), (e) => e.code === 'NOT_CONFIGURED');
  await saveWebdavConfig({ url: 'https://dav.example.com/dav/' });
  await assert.rejects(() => saveWebdavConfig({ autoBackup: 'daily', autoBackupPassword: '123' }), (e) => e.code === 'PASSWORD_REQUIRED');
  const on = await saveWebdavConfig({ autoBackup: 'daily', autoBackupPassword: 'password123' });
  assert.equal(on.autoBackup, 'daily');
  assert.equal(on.hasAutoPassword, true);
  assert.equal('autoBackupPassword' in on, false, '脱敏视图绝不能回显自动备份口令');
  assert.ok(on.autoBackupNextAt, '开启后应算出下次自动备份时间');
  const off = await saveWebdavConfig({ autoBackup: 'off' });
  assert.equal(off.autoBackup, 'off');
  assert.equal(off.hasAutoPassword, false);
  assert.equal(off.autoBackupNextAt, null);
  const raw = await loadWebdavConfig();
  assert.equal(raw.autoBackupPassword, '', '关闭自动备份应清除落盘口令');
});

test('I 历史归档日志清理：只清早于今天的归档，保留今天日志与无关文件', async () => {
  const fsSync = (await import('node:fs')).default;
  const { getArchiveDir, cleanupArchiveNow } = await import('../src/logger.js');
  const dir = getArchiveDir();
  assert.ok(dir, '测试环境应有归档目录');
  const oldLog = path.join(dir, 'daemon-2020-01-01.log.gz');
  const keepFile = path.join(dir, 'other-note.txt');
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const todayName = `daemon-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.log`;
  const todayLog = path.join(dir, todayName);
  fsSync.writeFileSync(oldLog, 'old');
  fsSync.writeFileSync(keepFile, 'keep');
  fsSync.writeFileSync(todayLog, 'today');
  try {
    const r = cleanupArchiveNow({ keepToday: true });
    assert.ok(r.deleted >= 1, '应清理掉旧归档');
    assert.equal(fsSync.existsSync(oldLog), false);
    assert.equal(fsSync.existsSync(keepFile), true, '非本程序归档文件不得误删');
    assert.equal(fsSync.existsSync(todayLog), true, '当天日志必须保留');
  } finally {
    for (const f of [oldLog, keepFile, todayLog]) { try { fsSync.unlinkSync(f); } catch {} }
  }
});

test('J 并发安全：上传期间关闭自动备份或改配置，不会被旧快照覆盖（已删口令不复活）', async () => {
  // 1) 构造一个在 PUT 时挂起、由外部放行的慢 WebDAV 服务
  let releasePut = null;
  let putEntered = null;
  const putEnteredPromise = new Promise((r) => { putEntered = r; });
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.method === 'MKCOL') {
        res.writeHead(201);
        res.end();
        return;
      }
      if (req.method === 'PUT') {
        const done = () => {
          res.writeHead(201);
          res.end();
        };
        if (releasePut) {
          putEntered();
          releasePut.promise.then(done, done);
        } else {
          done();
        }
        return;
      }
      res.writeHead(200);
      res.end();
    });
  });
  const url = await new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${srv.address().port}/`));
  });
  try {
    await fs.writeFile(path.join(process.env.CREDITDADDY_HOME, 'accounts.json'), '[]');
    await addTestAccount('zcode-token-concurrent-1');

    // 场景 1：上传期间用户关闭自动备份（清空口令）并修改 user/password
    await saveSettings({
      webdav: {
        url,
        user: 'old-user',
        password: 'old-password',
        fileName: 'concurrent.json',
        lastBackupAt: null,
        autoBackup: 'daily',
        autoBackupPassword: 'auto-secret-password',
        autoBackupNextAt: '2027-01-01T00:00:00.000Z',
        autoBackupLastError: null,
      },
    });
    let resolvePut;
    releasePut = { promise: new Promise((r) => { resolvePut = r; }) };
    const upload1 = wd.backupToWebdav({ password: 'auto-secret-password' });
    await putEnteredPromise;
    await wd.saveWebdavConfig({ autoBackup: 'off', user: 'new-user', password: 'new-password' });
    resolvePut();
    const r1 = await upload1;

    const after1 = await wd.loadWebdavConfig();
    assert.equal(after1.autoBackup, 'off', '上传完成不得把自动备份重新打开');
    assert.equal(after1.autoBackupPassword, '', '已删除的自动备份口令绝不能复活');
    assert.equal(after1.autoBackupNextAt, null, '关闭后的调度时间不得被旧快照恢复');
    assert.equal(after1.user, 'new-user', '上传期间修改的用户名必须保留');
    assert.equal(after1.password, 'new-password', '上传期间修改的密码必须保留');
    assert.equal(after1.lastBackupAt, r1.lastBackupAt, '同目标地址/文件名的 lastBackupAt 应正常更新');

    // 场景 2：上传期间用户切换了 WebDAV 目标 URL，旧上传完成后不得污染新目标的 lastBackupAt
    const putEntered2 = new Promise((r) => { putEntered = r; });
    let resolvePut2;
    releasePut = { promise: new Promise((r) => { resolvePut2 = r; }) };
    const upload2 = wd.backupToWebdav({ password: 'auto-secret-password' });
    await putEntered2;
    await wd.saveWebdavConfig({ url: 'https://other-dav.example.com/dav/', fileName: 'other.json' });
    await saveSettings({
      webdav: {
        ...(await wd.loadWebdavConfig()),
        lastBackupAt: null,
      },
    });
    resolvePut2();
    await upload2;

    const after2 = await wd.loadWebdavConfig();
    assert.equal(after2.url, 'https://other-dav.example.com/dav/', '新 URL 必须保留');
    assert.equal(after2.fileName, 'other.json', '新文件名必须保留');
    assert.equal(after2.lastBackupAt, null, '旧目标上传完成不得误写新目标的 lastBackupAt');
  } finally {
    srv.close();
  }
});
