import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ICON_OK, ICON_WARN, renderAuthCallbackPage } from '../src/authCallbackPage.js';
import { setLocale } from '../src/i18n.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('renderAuthCallbackPage：统一 SVG 卡片与 HTML 转义 + 多语言切换', () => {
  setLocale('zh-CN');
  const okHtml = renderAuthCallbackPage({ pageTitle: 'LobsterAI' });
  assert.match(okHtml, /^<!doctype html>/);
  assert.match(okHtml, /<title>LobsterAI<\/title>/);
  assert.ok(okHtml.includes(ICON_OK));
  assert.match(okHtml, /授权成功/);
  assert.match(okHtml, /你可以关闭此页面并回到 CreditDaddy。/);

  const warnHtml = renderAuthCallbackPage({ pageTitle: '<bad>', heading: 'a&b', body: '"x"', ok: false });
  assert.ok(warnHtml.includes(ICON_WARN));
  assert.match(warnHtml, /<title>&lt;bad&gt;<\/title>/);
  assert.match(warnHtml, /a&amp;b/);
  assert.match(warnHtml, /&quot;x&quot;/);

  setLocale('en');
  try {
    const enHtml = renderAuthCallbackPage({ pageTitle: 'LobsterAI' });
    assert.match(enHtml, /Authorization successful/);
    assert.match(enHtml, /You can close this page and return to CreditDaddy\./);
  } finally {
    setLocale('zh-CN');
  }
});

test('所有登录成功回调模块与桌面完成页均已统一为 SVG 模板（无旧版纯文本 ✓ 残留）', () => {
  for (const rel of ['src/antigravityAuth.js', 'src/traeAuth.js', 'src/meooAuth.js', 'src/lobsteraiAuth.js']) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.match(src, /renderAuthCallbackPage/, `${rel} 应使用 renderAuthCallbackPage`);
    assert.doesNotMatch(src, /LobsterAI ✓|received the sign-in/, `${rel} 不应残留纯文本成功页`);
  }
  const main = fs.readFileSync(path.join(ROOT, 'desktop', 'main.js'), 'utf8');
  assert.match(main, /authCallbackPageLib.*renderAuthCallbackPage/, 'desktop/main.js 应优先复用 renderAuthCallbackPage');
  assert.doesNotMatch(main, /<div style="font-size:44px;color:#16a34a">✓<\/div>/, 'desktop/main.js 不应残留纯字符 ✓ 完成页');
});
