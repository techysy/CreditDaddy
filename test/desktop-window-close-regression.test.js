/**
 * 测试机关窗崩溃回归（2026-12-14，v1.8.7/a1484d4）：
 * 实机报错「Uncaught Exception: TypeError: Cannot read properties of null (reading 'hide')
 * at BrowserWindow.<anonymous> (main.js:2447)」——close 处理里读模块级 win.hide()，
 * 但 boot 尾部 createWindow() 无条件再建一窗时，second-instance 早窗与 boot 窗并存；
 * 关掉另一窗后其 closed 把模块级 win 置空，关早窗即崩，且屏上留出无法交互的黑窗。
 *
 * 修复（desktop/main.js）：
 *  P1 close / closed 全部使用本次 createWindow 捕获的窗口实例 w，不读模块级 win；
 *  P2 closed 只在 win === w 时才置空，旧窗 closed 晚到不误清新窗引用；
 *  P3 showWin 在 boot 完成前只记 pendingShow，不建早窗；boot 尾部凭 pendingShow 建一次窗，
 *     两处合起来保证 boot 前后只可能有一个主窗，从源头消灭双窗。
 *
 * 静态断言钉到「语句级」：先恢复旧形态（把 w. 换回 win.、closed 改无条件置空、
 * boot 尾部改无条件 createWindow、showWin 去 boot 门）必须能红。
 */
'use strict';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const main = fs.readFileSync(path.join(ROOT, 'desktop', 'main.js'), 'utf8');

const fnBody = (name) => {
  const start = main.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `模块级函数 ${name} 缺失（不能用局部函数：load is not defined 事故同款）`);
  return main.slice(start, main.indexOf('\n}', start) + 2);
};

test('P1 主窗 close 处理一律使用本次创建的窗口实例，不读模块级 win', () => {
  const create = fnBody('createWindow');
  assert.match(create, /const w = win;/, 'createWindow 必须把本次窗口捕获到局部 w');
  const close = create.slice(create.indexOf("w.on('close'"), create.indexOf("w.on('closed'"));
  assert.ok(close.length > 0, 'close 处理未挂到局部 w 上');
  assert.match(close, /if \(w\.isDestroyed\(\)\) return;/, 'close 里须先判本次窗口已销毁');
  assert.match(close, /w\.hide\(\)/, '隐藏的必须是本次窗口实例');
  assert.doesNotMatch(close, /\bwin\.(hide|show|restore|isDestroyed|isVisible|isMinimized)\(/,
    'close 处理里不得再读模块级 win（崩溃点 main.js:2447 同款）');
});

test('P2 closed 只在当前窗口仍是它自己时置空，旧窗 closed 不误清新窗', () => {
  const create = fnBody('createWindow');
  assert.match(create, /w\.on\('closed', \(\) => \{[\s\S]*?if \(win === w\) win = null;[\s\S]*?\}\);/,
    'closed 必须按窗口身份守卫后再置空（无条件 win=null 会清掉新窗引用）');
});

test('P3 boot 完成前不建早窗；boot 尾部按 pendingShow 只建一次，保证全程单窗', () => {
  assert.ok(/let bootDone = false;/.test(main) && /let pendingShow = false;/.test(main),
    'bootDone / pendingShow 必须是模块级状态（跨函数可见）');
  const show = fnBody('showWin');
  assert.match(show, /if \(!bootDone\) \{ pendingShow = true; return; \}/,
    'boot 完成前的显示请求只能记下，不许建早窗');
  assert.match(show, /if \(!win \|\| win\.isDestroyed\(\)\) \{ createWindow\(\); return; \}/,
    'boot 完成后仍按窗口存活情况重建');
  const boot = fnBody('boot');
  assert.match(boot, /const wantWindow = pendingShow \|\| !START_HIDDEN;/,
    'boot 尾部必须合并 pendingShow 与启动参数');
  assert.match(boot, /pendingShow = false;[\s\S]*?if \(wantWindow && !win\) createWindow\(\);/,
    'boot 尾部已有窗口时不得再建第二个');
  assert.match(boot, /bootDone = true;/, 'boot 必须显式置完成标记');
});
