import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseLoomyCallback, peekLoomyWechatCode, receiveLoomyWechatCode } from './loomyWechat.js';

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
  assert.match(main, /renderAuthCallbackPage\(\{ pageTitle: 'Loomy 微信扫码'/);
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
