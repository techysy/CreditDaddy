/**
 * 视觉语言守卫（对齐 10Router tests/unit/ui-capsule-visual-language.test.js）：
 * 面板的「iOS 27 悬浮胶囊」样式是纯视觉改造，行为测试抓不到——圆角 14px 还是 22px 面板都能跑。
 * 这里用源码断言钉住容易被后续编辑悄悄改回去的部分：
 *   - 三档圆角 / 浮起投影 / 画布 tokens 在场（亮、暗、狂野派生都有覆盖）；
 *   - body 画布晕染 + 狂野派不叠晕染；
 *   - 回退开关 html.capsule-off 整组还原旧值 + localStorage 偏好 + 菜单开关；
 *   - 头部「每日定时」状态灯双源（scheduler 优先 + 本地镜像），保存后即时翻灯不等 30s 轮询。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');

test('胶囊 tokens：三档圆角 + 浮起投影 + 独立画布（亮/暗/狂野都有）', () => {
  assert.match(html, /--radius-panel:\s*22px/);
  assert.match(html, /--radius-card:\s*16px/);
  assert.match(html, /--radius-pill:\s*10px/);
  assert.match(html, /--shadow-card:/);
  assert.match(html, /--shadow-float:/);
  assert.match(html, /--color-canvas:\s*#f2f0ec/);
  const darkBlock = html.slice(html.indexOf('html[data-theme="dark"] {'), html.indexOf('html[data-theme="dark"] {') + 1400);
  const brutalBlock = html.slice(html.indexOf('html[data-theme="brutal"] {'), html.indexOf('html[data-theme="brutal"] {') + 1600);
  assert.match(darkBlock, /--color-canvas:\s*#0e0e11/);
  assert.match(brutalBlock, /--radius-panel:\s*8px/);
});

test('画布晕染：body 叠淡品牌色，狂野派/经典回退都不叠', () => {
  assert.match(html, /html\[data-theme="brutal"\] body \{ background-image: none; \}/);
  assert.match(html, /html\.capsule-off body \{ background-image: none; background-color: var\(--bg\); \}/);
});

test('经典回退：html.capsule-off 整组还原旧值，只动根元素 class', () => {
  assert.match(html, /html\.capsule-off \{/);
  assert.match(html, /html\.capsule-off \.panel \{ border-radius: 18px;/);
  assert.match(html, /html\.capsule-off \.btn \{ border-radius: 8px; padding: 6px 8px; \}/);
  // 偏好存 localStorage、与 10R 同口径（每浏览器显示偏好，不落服务端设置）
  assert.match(html, /localStorage\.setItem\(CAPSULE_UI_KEY, on \? '1' : '0'\)/);
  assert.match(html, /id="cfg-capsule-ui"/);
  assert.match(html, /initCapsuleUi\(\);/);
});

test('每日定时状态灯：scheduler 优先 + 本地镜像，保存后即时翻灯不等 30s 轮询', () => {
  // 渲染处双源
  assert.match(html, /const xSchDp = \(\(state\.status && state\.status\.scheduler && state\.status\.scheduler\.xiaohuanxiong\) \|\| \{\}\)\.dailyPlan \|\| null;/);
  assert.match(html, /const xLocDp = state\.xhxPlan \|\| null;/);
  // putXhxPlan / loadXhxPlan 都同步镜像进 state.status.scheduler
  assert.match(html, /state\.status\.scheduler\.xiaohuanxiong = \{ dailyPlan: r\.dailyPlan \|\| null \};/);
  assert.match(html, /state\.status\.scheduler\.xiaohuanxiong = \{ dailyPlan: d\.dailyPlan \|\| null \};/);
});

test('小浣熊横幅精简：定时状态不再在横幅里重复一行（归头部按钮状态灯）', () => {
  assert.ok(!/未排每日定时签到：点右上角「每日定时」选一个你电脑前的时间/.test(html), '横幅不应再有长段定时提示');
  assert.match(html, /「扫码登录」微信扫码直拿 IAM token（约 30 天有效）；「网页版」捕获浏览器会话备用。每日签到领积分，需手动过滑块。/);
});

test('小浣熊邀请链接：推荐活动弹窗带用户提供的 refer 链接（可复制、可仅查看打开）', () => {
  assert.match(html, /https:\/\/xiaohuanxiong\.com\/events\/refer\?code=e91c1334d7574d83bef9227110158ebb/);
  assert.match(html, /xhx-invite-copy/);
  assert.match(html, /xhx-invite-open/);
  assert.match(html, /openInvitePage\(XHX_INVITE_URL\)/);
});
