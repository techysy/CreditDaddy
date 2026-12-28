/**
 * 2026-12 审查修复的回归测试：面板密码 / 导出口令下限、鉴权热路径（异步 scrypt + 已验证密钥缓存）、
 * 面板响应安全头（CSP / nosniff）、限流来源按 IPv6 /64 归并；末尾一组源码级锁盯住没法在这里直接跑的
 * desktop/main.js、fnOS shell 脚本、systemd 单元与 CI 工作流里的关键语句。
 *
 * 同一个 daemon 实例贯穿全部用例（node:test 顶层用例按声明顺序串行执行），用例之间有先后依赖：
 * 「已有短密码照样能登」必须排在「新设密码至少 8 位」之前。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

// 钉住 logger 归档目录到文件级临时 home（同 hardening.test.js 的缘由：Windows 上用例级 home
// 被 rm 时归档流句柄未关，delete-pending 目录 rmdir 必吃 ENOTEMPTY）
process.env.CREDITDADDY_HOME = await fs.mkdtemp(path.join(os.tmpdir(), 'creditdaddy-audit-logger-'));
await import('../src/logger.js');

const home = await fs.mkdtemp(path.join(os.tmpdir(), 'creditdaddy-audit-'));
// 前置：这台机器早就设过一个 6 位的旧密码（下限提高之前设的）
const legacySalt = crypto.randomBytes(8);
const legacyHash = crypto.scryptSync('short1', legacySalt, 32).toString('hex');
await fs.writeFile(path.join(home, 'settings.json'), JSON.stringify({
  panelKey: '',
  panelKeyHash: `scrypt:${legacySalt.toString('hex')}:${legacyHash}`,
}));
process.env.CREDITDADDY_HOME = home;

const daemon = await import('../src/daemon.js');
const { sealTransfer, openTransfer, MIN_PASSPHRASE_LEN, TRANSFER_FORMAT } = await import('../src/transfer.js');
const { backupToWebdav } = await import('../src/webdavBackup.js');

const { server, port } = await daemon.startDaemon(0, '127.0.0.1');
const base = `http://127.0.0.1:${port}`;
const get = (p, key) => fetch(base + p, key ? { headers: { 'x-qd-key': key } } : {});
const putSettings = (body, key) => fetch(base + '/api/settings', {
  method: 'PUT', headers: { 'content-type': 'application/json', 'x-qd-key': key }, body: JSON.stringify(body),
});
const post = (p, body, key) => fetch(base + p, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-qd-key': key }, body: JSON.stringify(body),
});

test.after(async () => {
  await new Promise((r) => server.close(r));
  await fs.rm(home, { recursive: true, force: true });
});

// ── 限流来源：IPv6 按 /64 归并 ──

test('throttleKeyOf：IPv4 原样；IPv4-mapped 还原；IPv6 取前四段归并到 /64', () => {
  assert.equal(daemon.throttleKeyOf('192.168.31.7'), '192.168.31.7');
  assert.equal(daemon.throttleKeyOf('::ffff:192.168.31.7'), '192.168.31.7', 'IPv4-mapped 不能被当成 IPv6 放过');
  assert.equal(daemon.throttleKeyOf('::1'), '0:0:0:0::/64', '::1 的前四段全零');
  // 同一 /64 内换地址 = 同一个限流桶（此前按单地址计数，发一个包换一个地址就绕过）
  assert.equal(daemon.throttleKeyOf('2408:8456:1a2b:3c00::1234'), '2408:8456:1a2b:3c00::/64');
  assert.equal(daemon.throttleKeyOf('2408:8456:1a2b:3c00:abcd:efff:12:34'), '2408:8456:1a2b:3c00::/64');
  assert.notEqual(daemon.throttleKeyOf('2408:8456:1a2b:3c01::1'), '2408:8456:1a2b:3c00::/64');
  // :: 展开与前导零
  assert.equal(daemon.throttleKeyOf('fe80:0:0:0:0:0:0:1%eth0'), 'fe80:0:0:0::/64', 'zone id 不影响取段');
  assert.equal(daemon.throttleKeyOf('2001:0db8:0000:0000:0000:0000:0000:0001'), '2001:db8:0:0::/64');
  assert.equal(daemon.throttleKeyOf(''), '');
});

// ── 面板与 API 响应的安全头 ──

test('面板响应带 CSP 与 nosniff；API / 静态资源带 nosniff；CSP 不设 frame-ancestors', async () => {
  const page = await get('/');
  assert.equal(page.status, 200);
  const csp = page.headers.get('content-security-policy') || '';
  assert.ok(csp, '面板响应必须带 Content-Security-Policy');
  for (const directive of [
    "default-src 'none'",
    "script-src 'self' 'unsafe-inline' https://*.alicdn.com",   // 内联脚本面板 + 阿里云验证码 SDK
    "style-src 'self' 'unsafe-inline' https://*.alicdn.com",
    "img-src 'self' data: blob: https://*.alicdn.com",
    "connect-src 'self' data: https://*.aliyuncs.com https://*.alicdn.com https://*.aliyun.com",
    "frame-src 'self' https://*.aliyun.com https://*.aliyuncs.com",
    "object-src 'none'",
    "base-uri 'none'",
  ]) assert.ok(csp.split('; ').includes(directive), `CSP 缺少指令：${directive}\n实际：${csp}`);
  assert.ok(!/frame-ancestors/.test(csp), '面板允许被嵌进 fnOS 窗口 / homelab 仪表盘，不能设 frame-ancestors');
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');

  const html = await page.text();
  // CSP 的 script-src 只放行了本机与 alicdn：面板若新增其它来源的 <script src>，必须同步 PANEL_CSP
  assert.equal((html.match(/<script\b/g) || []).length, 1, '面板应当只有一个内联 <script> 块');
  assert.ok(!/<script\b[^>]*\bsrc\s*=/i.test(html), '面板不得出现外链 <script src>（CSP 会拦，页面即白屏）');

  const api = await get('/api/status', 'short1');
  assert.equal(api.status, 200);
  assert.equal(api.headers.get('x-content-type-options'), 'nosniff');
  const icon = await get('/assets/providers/zcode.png', 'short1');
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get('x-content-type-options'), 'nosniff');
});

// ── 鉴权热路径 ──

test('下限提高前设的短密码照样能登；错的密钥 401 PANEL_KEY', async () => {
  const ok = await get('/api/status', 'short1');
  assert.equal(ok.status, 200, '已有短密码不强制重设');
  const bad = await get('/api/status', 'not-the-password');
  assert.equal(bad.status, 401);
  assert.equal((await bad.json()).code, 'PANEL_KEY');
});

test('验对的密钥进指纹缓存：后续比对不再推导 scrypt（HTTP 路径异步推导，不碰 scryptSync）', async () => {
  const real = crypto.scryptSync;
  let syncCalls = 0;
  crypto.scryptSync = () => { syncCalls++; throw new Error('scryptSync should not be reached'); };
  try {
    assert.equal(daemon.verifyPanelPassword('short1'), true, '上一条用例经 HTTP 验对后，密钥应已在缓存里');
    assert.equal(syncCalls, 0, '缓存命中不该再推导');
    const r = await get('/api/status', 'short1');
    assert.equal(r.status, 200, 'HTTP 鉴权走异步 scrypt / 缓存，不受 scryptSync 被替换影响');
    assert.equal(syncCalls, 0, 'HTTP 鉴权热路径不得出现同步推导');
    // 没验过的密钥走同步兜底（桌面壳密码管理开门用），推导会落到被替换的 scryptSync 上并按失败处理
    assert.equal(daemon.verifyPanelPassword('never-verified-key'), false);
    assert.equal(syncCalls, 1);
  } finally {
    crypto.scryptSync = real;
  }
});

test('新设 / 修改面板密码至少 8 位；改密后旧密钥立即失效（指纹缓存随之清空）', async () => {
  const tooShort = await putSettings({ panelKey: '1234567' }, 'short1');
  assert.equal(tooShort.status, 400);
  assert.match((await tooShort.json()).error, /至少 8 位/);

  const changed = await putSettings({ panelKey: 'long-enough-pass' }, 'short1');
  assert.equal(changed.status, 200);
  assert.equal((await changed.json()).panelKeyEnabled, true);

  const stale = await get('/api/status', 'short1');
  assert.equal(stale.status, 401, '改密后旧密码（且此前验对过）不得凭缓存继续放行');
  assert.equal(daemon.verifyPanelPassword('short1'), false);
  const fresh = await get('/api/status', 'long-enough-pass');
  assert.equal(fresh.status, 200);
});

test('并发改密竞态：await scrypt 期间改密后，旧密码不得被写回缓存或放行', async () => {
  // 用会话钥把密码切成未进缓存的 race-old-pass
  const setOld = await putSettings({ panelKey: 'race-old-pass' }, daemon.getSessionKey());
  assert.equal(setOld.status, 200);
  const sessAfterOld = daemon.getSessionKey();

  const realScrypt = crypto.scrypt;
  let markStarted;
  const scryptStarted = new Promise((r) => { markStarted = r; });
  let releaseScrypt;
  const scryptGate = new Promise((r) => { releaseScrypt = r; });
  let intercepted = false;
  crypto.scrypt = (password, salt, keylen, cb) => {
    if (!intercepted && String(password) === 'race-old-pass') {
      intercepted = true;
      return realScrypt(password, salt, keylen, (err, key) => {
        markStarted();
        scryptGate.then(() => cb(err, key));
      });
    }
    return realScrypt(password, salt, keylen, cb);
  };
  try {
    const inflightPromise = get('/api/status', 'race-old-pass');
    await scryptStarted;
    // 在旧密码的 scrypt 推导尚未收尾时改密（会话钥直通，不触发 scrypt）
    const setNew = await putSettings({ panelKey: 'race-new-pass' }, sessAfterOld);
    assert.equal(setNew.status, 200);
    releaseScrypt();
    const inflightRes = await inflightPromise;
    assert.equal(inflightRes.status, 401, '改密前发起的旧密码请求在改密后返回时应被拒');
  } finally {
    crypto.scrypt = realScrypt;
  }

  assert.equal((await get('/api/status', 'race-old-pass')).status, 401, '旧密码不得被在途结果写回缓存');
  assert.equal(daemon.verifyPanelPassword('race-old-pass'), false);
  // 恢复后续用例期望的密码
  assert.equal((await putSettings({ panelKey: 'long-enough-pass' }, daemon.getSessionKey())).status, 200);
  assert.equal((await get('/api/status', 'long-enough-pass')).status, 200);
});

// ── 导出 / 备份口令下限 ──

test('sealTransfer：不足 8 位拒绝；旧版短口令文件照样能打开（兼容不回退）', () => {
  assert.equal(MIN_PASSPHRASE_LEN, 8);
  assert.throws(() => sealTransfer({ accounts: [] }, '1234567'), (e) => e.code === 'PASSPHRASE_TOO_SHORT');
  const blob = sealTransfer({ accounts: [{ id: 'a1' }] }, '12345678');
  assert.deepEqual(openTransfer(blob, '12345678'), { accounts: [{ id: 'a1' }] });

  // 按格式契约手工封装一个 4 位口令的旧文件（sealTransfer 已不再允许生成它）
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync('abcd', salt, 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(Buffer.from(JSON.stringify({ accounts: [{ id: 'old' }] }))), cipher.final()]);
  const b64 = (b) => Buffer.from(b).toString('base64');
  const legacy = {
    format: TRANSFER_FORMAT,
    kdf: { alg: 'scrypt', N: 16384, r: 8, p: 1, keyLen: 32, salt: b64(salt) },
    cipher: 'aes-256-gcm',
    iv: b64(iv),
    tag: b64(cipher.getAuthTag()),
    payload: b64(ct),
  };
  assert.deepEqual(openTransfer(legacy, 'abcd'), { accounts: [{ id: 'old' }] }, '旧文件用旧口令必须还能打开');
  assert.throws(() => openTransfer(legacy, 'wrong-pass'), (e) => e.code === 'WRONG_PASSWORD');
});

test('POST /api/export：不足 8 位 → 400 PASSWORD_REQUIRED；满 8 位正常出加密信封', async () => {
  const refused = await post('/api/export', { password: '1234567' }, 'long-enough-pass');
  assert.equal(refused.status, 400);
  assert.equal((await refused.json()).code, 'PASSWORD_REQUIRED');

  const ok = await post('/api/export', { password: '12345678' }, 'long-enough-pass');
  assert.equal(ok.status, 200);
  const blob = await ok.json();
  assert.equal(blob.format, TRANSFER_FORMAT);
  assert.equal(blob.kdf.N, 16384, 'KDF 参数是与 10router 互通的固定契约，不随口令下限改变');
  assert.deepEqual(openTransfer(blob, '12345678').accounts, []);
});

test('backupToWebdav：不足 8 位 → PASSWORD_REQUIRED（先于配置检查）', async () => {
  await assert.rejects(backupToWebdav({ password: '1234567' }), (e) => e.code === 'PASSWORD_REQUIRED');
});

// ── 源码级锁：desktop/main.js（要 electron）、shell / systemd / CI 这些没法在 node:test 里直接跑，
//    就锁住关键语句的存在与先后顺序，防止回退 ──────────────────────────────────────────────
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readText = async (rel) => (await fs.readFile(path.join(ROOT, rel), 'utf8')).replace(/\r\n/g, '\n');

test('桌面兜底更新通道 fail-closed：取不到校验和就不下载、不落盘（desktop/main.js 源码锁序）', async () => {
  const MISSING = '取不到安装包 {name} 的 SHA256 校验和，已放弃安装；请从 Releases 手动下载';
  const src = await readText('desktop/main.js');
  const start = src.indexOf('async function downloadSetupInstaller(');
  assert.ok(start >= 0, 'downloadSetupInstaller 不见了？');
  const body = src.slice(start, src.indexOf('\n}\n', start));
  const gate = body.indexOf('if (!/^[0-9a-f]{64}$/.test(expectedSha)) {');
  const giveUp = body.indexOf(`throw new Error(Tt('${MISSING}'`);
  const download = body.indexOf('const res = await net.fetch(rel.asset.url,');
  const verify = body.indexOf("if (crypto.createHash('sha256').update(buf).digest('hex') !== expectedSha) {");
  const write = body.indexOf('fs.writeFileSync(');
  assert.ok(gate >= 0 && giveUp > gate, '缺「校验和必须是 64 位十六进制，否则放弃」的闸门');
  assert.equal(/\breturn\b/.test(body.slice(gate, giveUp)), false, '闸门必须 throw，不能 return 放行');
  assert.ok(download > giveUp, '必须先过校验和闸门再下载安装包');
  assert.ok(verify > download && write > verify, '必须先比对校验和再写盘');
  assert.equal(body.includes('expectedSha &&'), false, '校验和比对不许被 `expectedSha &&` 短路成可选项');
  // 四本词典都要有这句用户可见文案（check-i18n 也会查，这里单独点名兜底通道）
  for (const loc of ['en', 'ja', 'ko', 'zh-TW']) {
    const dict = JSON.parse(await fs.readFile(path.join(ROOT, 'src', 'i18n', `${loc}.json`), 'utf8'));
    assert.equal(typeof dict[MISSING], 'string', `${loc} 词典缺「${MISSING}」`);
  }
});

test('fnOS 生命周期脚本：401 视为存活、restart 先停再起、应用设置改密码会清掉面板内密码（源码锁）', async () => {
  const main = await readText('fnos-packaging/cmd/main');
  const active = main.split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n');
  assert.match(active, /case "\$\{code\}" in\s+200\|401\)/, '健康检查必须把 401（已起但设了面板密码）算作存活');
  assert.match(active, /restart\) stop; start ;;/, 'restart 必须先 stop 再 start（等端口释放）');
  assert.match(active, /clear-app-panel-key\) clear_app_panel_key ;;/);
  assert.match(active, /daemon\.json/, 'stop 必须有 daemon.json 的 pid 兜底');
  assert.ok((active.match(/&& is_daemon_pid "\$\{pid\}"/g) || []).length >= 2, 'daemon_pid 的 PID_FILE 与 daemon.json 两个分支都必须校验命令行，防 PID 复用误杀');
  const clearFn = active.slice(active.indexOf('clear_app_panel_key()'), active.indexOf('\nstart()'));
  assert.match(clearFn, /"\$\{settings\}" "\$\{tmp\}" \|\| \{ rm -f "\$\{tmp\}"; return 1; \}/, 'clear_app_panel_key 不得吞掉 node 失败');
  assert.match(clearFn, /JSON\.parse\(raw\)[\s\S]*process\.exit\(1\)/, 'settings.json 解析失败必须返回非 0');
  assert.match(clearFn, /if ! mv -f "\$\{tmp\}" "\$\{settings\}"; then[\s\S]*return 1/, 'mv 失败必须返回非 0');
  assert.doesNotMatch(active, /pkill[^\n]*creditdaddy\.js/, 'pkill -f 按命令行匹配会误伤且匹配不上，必须按 pid 停');
  for (const cb of ['install_callback', 'upgrade_callback', 'config_callback']) {
    const text = await readText(`fnos-packaging/cmd/${cb}`);
    assert.match(text, /-lt 8/, `${cb}: 面板密码至少 8 位`);
    assert.match(text, /main" clear-app-panel-key \|\|/, `${cb}: 写入 panel_key 后必须清掉面板内密码，否则新密码不生效`);
  }
  const withMin = (node, out = []) => {
    if (node && typeof node === 'object') {
      if (typeof node.min === 'number') out.push(node);
      for (const v of Object.values(node)) withMin(v, out);
    }
    return out;
  };
  for (const w of ['install', 'upgrade', 'config']) {
    const mins = withMin(JSON.parse(await readText(`fnos-packaging/wizard/${w}`)));
    assert.ok(mins.length >= 1, `wizard/${w}: 找不到口令 min 校验`);
    for (const m of mins) assert.equal(m.min, 8, `wizard/${w}: 口令最短 8 位`);
  }
});

test('systemd 单元带进程沙箱；刻意不含会弄坏 daemon 的三项', async () => {
  const unit = await readText('packaging/linux-server/creditdaddy.service');
  const lines = unit.split('\n').map((l) => l.trim());
  for (const d of ['NoNewPrivileges=yes', 'PrivateTmp=yes', 'PrivateDevices=yes', 'ProtectSystem=full', 'ProtectKernelTunables=yes',
    'ProtectKernelModules=yes', 'ProtectControlGroups=yes', 'RestrictNamespaces=yes',
    'RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK', 'SystemCallArchitectures=native', 'UMask=0077']) {
    assert.ok(lines.includes(d), `单元缺 ${d}`);
  }
  // ProtectHome 挡住读同一用户下各家客户端的凭据；strict 让自定义数据目录起不来；MDWE 让 V8 起不来
  // （单元注释里会提到这三项的名字，所以只看非注释行）
  const active = unit.split('\n').filter((l) => !l.trimStart().startsWith('#'));
  assert.doesNotMatch(active.join('\n'), /^(ProtectHome|MemoryDenyWriteExecute)=|^ProtectSystem=strict$/m);
});

test('GitHub Actions 全部钉到 40 位 commit SHA（tag 可被移位，SHA 不会）', async () => {
  const dir = path.join(ROOT, '.github', 'workflows');
  let uses = 0;
  for (const f of (await fs.readdir(dir)).filter((n) => n.endsWith('.yml')).sort()) {
    const yml = await readText(`.github/workflows/${f}`);
    for (const m of yml.matchAll(/^\s*(?:- )?uses:\s*(\S+)/gm)) {
      uses += 1;
      assert.match(m[1], /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}$/, `${f}: ${m[1]} 没钉到 commit SHA`);
    }
  }
  assert.ok(uses > 0, '一个 uses 都没扫到，扫描正则失效了');
});
