/**
 * 常驻轻量化回归（issue #77）：
 *  - P1 壳：app ready 前合并音视频服务（保留 GPU 硬件加速以支持透明更新窗），网络服务保持独立；
 *  - P2 壳：面板隐藏到托盘 10 分钟后回收渲染进程，关闭时撤销，showWin 无条件重建；
 *  - P3 daemon：GET/PUT /api/settings 带 trayRendererRecycle，缺省 true、单独保存回 200；
 *  - P4 面板：开关仅桌面壳显示、change 即 PUT、四语文案齐备。
 *
 * 桌面壳 main.js 不进 npm test 的动态路径，静态断言必须钉到「函数可解析、调用点在场」级别，
 * 光 grep 标识符出现过不算（1.8.5-test.2 load is not defined 事故同款纪律）。
 */
'use strict';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

test('P1 桌面壳：保留 GPU 合成（保障透明更新窗无白框）+ 合并音视频服务，网络服务不合并（daemon 隔离）', () => {
  const main = read('desktop', 'main.js');
  const readyIdx = main.indexOf('app.whenReady().then(boot)');
  assert.ok(readyIdx > 0, 'app.whenReady 引导没了？');
  const early = main.slice(0, readyIdx);
  assert.doesNotMatch(early, /app\.disableHardwareAcceleration\(\)/,
    'Windows 禁 GPU 会让 transparent:true 更新窗透明边距退化为纯白矩形框，绝不能全局禁用硬件加速');
  assert.match(early, /appendSwitch\('disable-features',\s*'AudioServiceOutOfProcess,VideoCaptureService'\)/,
    '必须在 ready 前把音视频服务合并到主进程');
  assert.doesNotMatch(early, /NetworkServiceInProcess/, '网络服务必须保持独立进程——daemon 崩溃隔离不能丢');
});

test('P2 桌面壳：隐藏 10 分钟回收渲染进程；撤销可解析；重建与托盘点击不受影响', () => {
  const main = read('desktop', 'main.js');
  for (const fn of ['function cancelHideRecycle()', 'function scheduleHideRecycle()', 'async function readTrayRecycleSetting()']) {
    assert.ok(main.includes(fn), `模块级函数缺失：${fn}（跨函数不可见事故同款）`);
  }
  const schedIdx = main.indexOf('function scheduleHideRecycle()');
  const sched = main.slice(schedIdx, main.indexOf('\n}', schedIdx) + 2);
  assert.match(sched, /10 \* 60 \* 1000/, '回收延迟必须是 10 分钟');
  assert.match(sched, /cancelHideRecycle\(\)/, '重新计时前必须撤销旧定时器');
  assert.match(sched, /mainHiddenToTray/, '只有主动收进托盘的面板才可回收');
  assert.match(sched, /!target\.isVisible\(\)/, '回收前核对面板仍隐藏');
  assert.match(sched, /target\.destroy\(\)/, '回收必须真销毁渲染进程');
  const createIdx = main.indexOf('function createWindow()');
  const create = main.slice(createIdx, main.indexOf('\n}', createIdx) + 2);
  assert.match(create, /cancelHideRecycle\(\)/, '重建时旧计时器必须作废，避免刚开的面板被误杀');
  assert.match(create, /if \(win === w\) win = null;/, '销毁后 win 必须置 null 供 showWin 重建（守卫：只清当前窗口）');
  const showIdx = main.indexOf('function showWin()');
  const show = main.slice(showIdx, main.indexOf('\n}', showIdx) + 2);
  assert.match(show, /cancelHideRecycle\(\)/, 'showWin 必须撤销回收计时器');
  assert.match(show, /!win \|\| win\.isDestroyed\(\)/, 'showWin 必须在窗口销毁后重建');
  const closeIdx = main.indexOf("w.on('close', (e) => {");
  const close = main.slice(closeIdx, main.indexOf("\n  });", closeIdx) + 6);
  assert.match(close, /scheduleHideRecycle\(\)/, '收进托盘后必须安排回收');
  assert.match(close, /mainHiddenToTray = true/, '回收前提：标记为主动收进托盘');
  const bootIdx = main.indexOf('const bootSettings = await store.loadSettings();');
  assert.match(main.slice(bootIdx, bootIdx + 200), /trayRendererRecycle = bootSettings\.trayRendererRecycle !== false/,
    '启动时必须读盘初始化开关（缺省 true）');
  assert.match(main, /readTrayRecycleSetting\(\)/, 'settings.json 变更必须热更新开关');
});

test('P3 daemon：/api/settings GET 回 trayRendererRecycle（缺省 true），PUT 收 boolean 落盘并回 200', () => {
  const d = read('src', 'daemon.js');
  assert.match(d, /trayRendererRecycle: settings\.trayRendererRecycle !== false/, 'GET 回包缺省必须 true');
  assert.match(d, /if \(typeof body\?\.trayRendererRecycle === 'boolean'\) \{\s*\n\s*await saveSettings\(\{ trayRendererRecycle: body\.trayRendererRecycle \}\)/,
    'PUT 缺 boolean 校验 + saveSettings 落盘');
  assert.match(d, /json\(res, 200, \{ ok: true, panelKeyEnabled: panelKeyRequired\(\), locale: getLocale\(\), trayRendererRecycle: body\.trayRendererRecycle \}\)/,
    '单独保存开关必须回 200（静默下载开关同款 400 误报教训）');
});

test('P4 面板：轻量化开关仅桌面壳显示、默认开、change 即 PUT、四语文案齐备', () => {
  const p = read('src', 'panel.html');
  assert.match(p, /id="cfg-tray-recycle-field" hidden/, '字段必须默认 hidden（NAS/纯浏览器不渲染）');
  assert.match(p, /const desktopShell = Boolean\(window\.creditdaddy && window\.creditdaddy\.update\)/);
  assert.match(p, /field\.hidden = !desktopShell/, '非桌面壳要真的藏起来');
  assert.match(p, /json: \{ trayRendererRecycle: e\.target\.checked \}/, 'change 即 PUT 落盘');
  assert.match(p, /state\.trayRendererRecycle = d\.trayRendererRecycle !== false/, '读取时缺省 true');
  assert.match(p, /fillTrayRecycle\(\)/, '打开设置弹窗必须填充开关');
  for (const loc of ['en', 'ja', 'ko', 'zh-TW']) {
    const dict = read('src', 'i18n', `${loc}.json`);
    assert.ok(dict.includes('托盘时回收面板渲染进程'), `${loc} 词典缺开关词条`);
    assert.ok(dict.includes('常驻轻量化'), `${loc} 词典缺分组词条`);
  }
});
