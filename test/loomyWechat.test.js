import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseLoomyCallback, peekLoomyWechatCode, receiveLoomyWechatCode } from '../src/loomyWechat.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const STATE = '333e1939cc65de2bb9cbcba7e42cbfb86c0e3a09916917f5';
const CODE = '051AbC0123456789';
const base = 'https://loomy.xunfei.cn/oauth/wechat/callback';

test('parses the official WeChat callback URL', () => {
  assert.deepEqual(parseLoomyCallback(`${base}?code=${CODE}&state=${STATE}`), { code: CODE, state: STATE });
});

test('rejects other hosts, paths and protocols', () => {
  assert.throws(() => parseLoomyCallback(`https://evil.example/oauth/wechat/callback?code=${CODE}&state=${STATE}`));
  assert.throws(() => parseLoomyCallback(`https://loomy.xunfei.cn/other?code=${CODE}&state=${STATE}`));
  assert.throws(() => parseLoomyCallback(`http://loomy.xunfei.cn/oauth/wechat/callback?code=${CODE}&state=${STATE}`));
});

test('rejects missing, malformed or duplicated code/state', () => {
  assert.throws(() => parseLoomyCallback(base));
  assert.throws(() => parseLoomyCallback(`${base}?code=${CODE}`));
  assert.throws(() => parseLoomyCallback(`${base}?code=${CODE}&state=short`));
  assert.throws(() => parseLoomyCallback(`${base}?code=${CODE}&state=${STATE}&state=${STATE}`));
  assert.throws(() => parseLoomyCallback('not a url'));
});

test('session state gates the fallback code handoff', () => {
  const state = 'a'.repeat(48);
  assert.throws(() => receiveLoomyWechatCode(CODE, state), /会话不存在/);
  assert.throws(() => peekLoomyWechatCode(state), /会话不存在/);
});

test('desktop shell keeps opener for the WeChat QR URL', () => {
  // desktop/server/ 与打包后的 resources/creditdaddy/ 都是暂存副本（只有 src/），
  // 从那里跑测试时要向上找到含 desktop/main.js 的仓库根，否则 ENOENT 假红。
  let shell = ROOT;
  while (!fs.existsSync(path.join(shell, 'desktop', 'main.js')) && path.dirname(shell) !== shell) shell = path.dirname(shell);
  const main = fs.readFileSync(path.join(shell, 'desktop', 'main.js'), 'utf8');
  assert.match(main, /ipcMain\.handle\('loomy-wechat-qr-open'/);
  assert.match(main, /deliverLoomyWechat\(navUrl\)/);
  assert.ok(/weixin\.qq\.com/.test(main) && main.includes('qrconnect'), '白名单必须指向微信扫码授权页');
  const preload = fs.readFileSync(path.join(shell, 'desktop', 'preload.js'), 'utf8');
  assert.match(preload, /openLoomyWechatQr/);
  assert.match(preload, /onLoomyWechatBinding/);
  const panel = fs.readFileSync(path.join(shell, 'src', 'panel.html'), 'utf8');
  assert.match(panel, /api\/loomy\/wechat\/status/);
  assert.match(panel, /btn-loomy-wechat-status/);
  assert.match(panel, /fillLoomyWechatCode/);
});

test('auto sign-in after scan; completion page uses the shared SVG badge', () => {
  let shell = ROOT;
  while (!fs.existsSync(path.join(shell, 'desktop', 'main.js')) && path.dirname(shell) !== shell) shell = path.dirname(shell);
  const panel = fs.readFileSync(path.join(shell, 'src', 'panel.html'), 'utf8');
  // 取到授权码就自动换票入库，用户只负责扫码
  assert.match(panel, /fillLoomyWechatCode[\s\S]{0,900}doLoomyWechatLogin\(\)/);
  assert.match(panel, /async function doLoomyWechatLogin\(\)/);
  const main = fs.readFileSync(path.join(shell, 'desktop', 'main.js'), 'utf8');
  // 完成页走 authCallbackPageLib 统一模板（72×72 内联 SVG），不再自绘字符 ✓
  assert.match(main, /renderAuthCallbackPage\(\{ pageTitle: Tt\('Loomy 微信扫码'/);
  const daemon = fs.readFileSync(path.join(shell, 'src', 'daemon.js'), 'utf8');
  assert.match(daemon, /renderAuthCallbackPage\(\{/);
});

test('exchange errors keep the official error code instead of a blanket expired message', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'loomyWechat.js'), 'utf8');
  assert.match(src, /code === 'WECHAT_LOGIN_EXPIRED'/);
  assert.match(src, /本次扫码会话已过期/);
  assert.match(src, /code === '270101'/);
  assert.match(src, /账号操作未完成/);
  // 失败不销毁握手 cookie，重试时还要能带上（否则官网回 WECHAT_LOGIN_EXPIRED 盖掉真因）
  assert.match(src, /const startCookie = peekCookie\(state\)/);
  assert.doesNotMatch(src, /const startCookie = takeCookie\(state\)/);
});

test('tray recycle is skipped while a login / QR child window is open', () => {
  // 把 desktop/main.js 的 scheduleHideRecycle 抽出来用桩跑（Electron 主进程进不了 node:test）：
  // 面板收进托盘满 10 分钟时，有登录 / 扫码子窗开着就不得 destroy 面板——渲染进程一没，
  // 扫码回调截获的 code 推不回面板，在途的握手作废。
  let shell = ROOT;
  while (!fs.existsSync(path.join(shell, 'desktop', 'main.js')) && path.dirname(shell) !== shell) shell = path.dirname(shell);
  const main = fs.readFileSync(path.join(shell, 'desktop', 'main.js'), 'utf8');
  assert.match(main, /if \(!browse\) \{\s*openLoginWindows\+\+;/, 'openIncognitoWindow must track the login child window count');
  const m = /function scheduleHideRecycle\(\) \{[\s\S]*?\n\}/.exec(main);
  assert.ok(m, 'scheduleHideRecycle not found in desktop/main.js');
  const fire = (openLoginWindows) => {
    let destroyed = false;
    const win = { isDestroyed: () => false, isVisible: () => false, destroy: () => { destroyed = true; } };
    const timer = {};
    const src = `let hideRecycleTimer = null; let openLoginWindows = ${openLoginWindows}; let win = __win; let mainHiddenToTray = true; let trayRendererRecycle = true; let trayRecycleDelayMs = 600000; let quitting = false;
function cancelHideRecycle() { if (hideRecycleTimer) { clearTimeout(hideRecycleTimer); hideRecycleTimer = null; } }
${m[0]}
scheduleHideRecycle();
return hideRecycleTimer;`;
    const armed = new Function('__win', 'setTimeout', 'clearTimeout', src)(win, (fn) => { timer.fn = fn; return timer; }, () => {});
    assert.ok(armed === timer && typeof timer.fn === 'function', 'the recycle timer should be armed');
    timer.fn();
    return destroyed;
  };
  assert.equal(fire(0), true, 'recycles as usual when no child window is open');
  assert.equal(fire(2), false, 'skips this round while a login / QR child window is open');
});

test('check-scan-status sees the code the built-in window syncs to the daemon', async () => {
  // 桌面壳主进程截获回调后除了推面板，还把 code/state 打到 daemon 的回环兜底路由；
  // 「查看扫码状态」读的就是 daemon 进程内的 receivedCodes——不写的话内置窗这条路永远查不到。
  let shell = ROOT;
  while (!fs.existsSync(path.join(shell, 'desktop', 'main.js')) && path.dirname(shell) !== shell) shell = path.dirname(shell);
  const main = fs.readFileSync(path.join(shell, 'desktop', 'main.js'), 'utf8');
  assert.match(main, /fetch\(panelUrl\(\) \+ 'oauth\/wechat\/callback\?code='/, 'the main process must sync the captured code to the daemon');

  const os = await import('node:os');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'creditdaddy-loomy-status-'));
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ panelKey: '', panelKeyHash: '' }));
  fs.writeFileSync(path.join(home, 'accounts.json'), '[]');
  const savedHome = process.env.CREDITDADDY_HOME;
  process.env.CREDITDADDY_HOME = home;
  const real = globalThis.fetch;
  const state = 'c'.repeat(48);
  const code = '051Sync0123456789';
  // 桩只认扫码 start 端点，其余一律断网：测试绝不真打上游
  globalThis.fetch = async (url) => {
    if (String(url).includes('/api/workspace/auth/wechat/login/start')) {
      return new Response(JSON.stringify({ success: true, data: { state, authorizationUrl: 'https://open.weixin.qq.com/connect/qrconnect?appid=wx', expiresIn: 600 } }), {
        status: 200, headers: { 'content-type': 'application/json', 'set-cookie': 'loomy_wechat_login=jar-1; Path=/; HttpOnly' },
      });
    }
    throw new TypeError('fetch failed');
  };
  try {
    const daemon = await import('../src/daemon.js');
    // 启动阶段仍挂着桩：daemon 自己的请求（公告等）非 start 端点一律断网
    const { server, port } = await daemon.startDaemon(0, '127.0.0.1');
    try {
      const base = `http://127.0.0.1:${port}`;
      const qr = await real(`${base}/api/loomy/wechat/qr`, { method: 'POST' });
      assert.equal(qr.status, 200);
      assert.equal((await qr.json()).state, state, 'the scan session is registered');

      // 还没扫码：状态接口回 success 但没有 code
      const before = await (await real(`${base}/api/loomy/wechat/status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ state }) })).json();
      assert.equal(before.success, true);
      assert.equal(before.code, undefined);

      // 主进程同步（与桌面壳 fetch 同一个回环兜底路由）
      const cb = await real(`${base}/oauth/wechat/callback?code=${code}&state=${state}`);
      assert.equal(cb.status, 200);
      assert.match(await cb.text(), /微信授权已完成/);

      const after = await (await real(`${base}/api/loomy/wechat/status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ state }) })).json();
      assert.equal(after.success, true);
      assert.equal(after.code, code, 'check-scan-status must return the code synced from the built-in window path');
      assert.equal(after.state, state);

      // 没登记过的 state：兜底页照常 200（不泄露），状态接口 400
      const stranger = 'd'.repeat(48);
      assert.equal((await real(`${base}/oauth/wechat/callback?code=${code}&state=${stranger}`)).status, 200);
      const bad = await real(`${base}/api/loomy/wechat/status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ state: stranger }) });
      assert.equal(bad.status, 400);
    } finally { server.close(); }
  } finally {
    globalThis.fetch = real;
    if (savedHome === undefined) delete process.env.CREDITDADDY_HOME; else process.env.CREDITDADDY_HOME = savedHome;
    fs.rmSync(home, { recursive: true, force: true });
  }
});
