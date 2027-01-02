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
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

test('P1 桌面壳：GPU 默认不禁用（白框防线），仅设置显式开启时在 ready 前禁用 + 合并音视频服务，网络服务不合并（daemon 隔离）', () => {
  const main = read('desktop', 'main.js');
  const readyIdx = main.indexOf('app.whenReady().then(boot)');
  assert.ok(readyIdx > 0, 'app.whenReady 引导没了？');
  const early = main.slice(0, readyIdx);
  // issue #95：GPU 开关默认关——默认路径（设置无该字段 / 读失败）绝不能出现无条件禁用调用
  assert.match(early, /let gpuMode = \{ disabled: false, updateWindowTransparent: true \}/,
    'GPU 模式默认必须与 1.9.1 行为一致（不禁用、更新窗透明）');
  assert.match(early, /if \(gpuMode\.disabled && process\.platform === 'win32' && typeof app\.disableHardwareAcceleration === 'function'\) \{/,
    '禁用调用必须被 gpuMode.disabled 守卫（默认路径不触达）');
  assert.match(early, /JSON\.parse\(raw\)\.disableHardwareAcceleration === true/,
    '开关判定必须是 === true（手改 JSON 塞非 true 值不触发）');
  // 白框防线（T-620）：禁 GPU 时更新窗降级为不透明——透明与禁用互斥，由 resolveGpuMode 同源判定
  assert.match(early, /gpuMode = \{ disabled: on, updateWindowTransparent: !on \}/,
    '禁用与更新窗透明必须互斥（同一次读取决定，防止各改各的再打架）');
  assert.match(main, /const uwTransparent = gpuMode\.updateWindowTransparent;/,
    '更新窗必须按 gpuMode 决定透明性');
  assert.match(main, /transparent: uwTransparent,/, '更新窗 transparent 必须引用 uwTransparent');
  assert.match(main, /hasShadow: !uwTransparent,/, '实底模式走系统投影');
  assert.match(main, /solid: uwTransparent \? '' : '1'/, '实底模式必须传给 update-window.html');
  assert.match(read('desktop', 'update-window.html'), /html\.solid \.card \{/, 'update-window.html 必须有实底模式样式');
  assert.match(read('desktop', 'update-window.html'), /get\('solid'\) === '1'/, 'update-window.html 必须读取 solid 参数');
  assert.match(early, /appendSwitch\('disable-features',\s*'AudioServiceOutOfProcess,VideoCaptureService'\)/,
    '必须在 ready 前把音视频服务合并到主进程');
  assert.doesNotMatch(early, /NetworkServiceInProcess/, '网络服务必须保持独立进程——daemon 崩溃隔离不能丢');
});

test('P2 桌面壳：隐藏后按可调延时回收渲染进程（默认 10 分钟）；撤销可解析；重建与托盘点击不受影响', () => {
  const main = read('desktop', 'main.js');
  for (const fn of ['function cancelHideRecycle()', 'function scheduleHideRecycle()', 'async function readTrayRecycleSetting()']) {
    assert.ok(main.includes(fn), `模块级函数缺失：${fn}（跨函数不可见事故同款）`);
  }
  const schedIdx = main.indexOf('function scheduleHideRecycle()');
  const sched = main.slice(schedIdx, main.indexOf('\n}', schedIdx) + 2);
  assert.match(sched, /trayRecycleDelayMs\);/, '回收延时必须来自 trayRecycleDelayMs（issue #95 可调档位，默认 10 分钟）');
  assert.match(main, /let trayRecycleDelayMs = 10 \* 60 \* 1000;/, '延时缺省必须 10 分钟（现状不变）');
  assert.match(main, /async function readTrayRecycleDelayMs\(\)/, '延时读取函数必须存在');
  assert.match(main, /trayRecycleDelayMs = await readTrayRecycleDelayMs\(\);/, 'settings.json 变更必须热更新延时');
  assert.match(sched, /cancelHideRecycle\(\)/, '重新计时前必须撤销旧定时器');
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
  assert.match(d, /if \(typeof body\?\.trayRendererRecycle === 'boolean'\) \{\s*\n\s*await saveSettings\(\{ trayRendererRecycle: body\.trayR/,
    'PUT 缺 boolean 校验 + saveSettings 落盘');
  assert.match(d, /json\(res, 200, \{ ok: true, panelKeyEnabled: panelKeyRequired\(\), locale: getLocale\(\), trayRendererRecycle: body\.tra/,
    '单独保存开关必须回 200（静默下载开关同款 400 误报教训）');
  // issue #95：回收延时与 GPU 开关走同一模式
  assert.match(d, /trayRendererRecycleDelayMs: normalizeTrayRecycleDelayMs\(settings\.trayRendererRecycleDelayMs\)/,
    'GET 必须回归一化后的延时档位（白名单外的存量脏值不下发）');
  assert.match(d, /disableHardwareAcceleration: settings\.disableHardwareAcceleration === true/, 'GET 回 GPU 开关（缺省 false）');
  assert.match(d, /if \(body\?\.trayRendererRecycleDelayMs !== undefined\) \{/, 'PUT 收延时档位');
  assert.match(d, /if \(typeof body\.trayRendererRecycleDelayMs === 'number' && Number\.isFinite\(body\.trayRendererRecycleDelayMs\) && ms !== body\.trayRendererRecycleDelayMs\) \{\s*\n\s*return json\(res, 400,/,
    '数字白名单外必须 400（不静默归一，防止面板显示与实际不符）');
  assert.match(d, /if \(typeof body\.disableHardwareAcceleration !== 'boolean'\) \{\s*\n\s*return json\(res, 400,/,
    'GPU 开关非 boolean 必须 400');
});

test('P4 面板：轻量化开关仅桌面壳显示、默认开、change 即 PUT、四语文案齐备', async () => {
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
    for (const k of ['回收延时', '禁用 GPU 硬件加速', '已保存，重启桌面壳后生效']) {
      assert.ok(dict.includes(`"${k}"`), `${loc} 词典缺 issue #95 词条「${k}」`);
    }
  }
  // 档位一致性：面板下拉的四个值必须与 src/trayRecycle.js 白名单完全相同（两份清单防漂移）
  const traySrc = read('src', 'trayRecycle.js');
  const panel = read('src', 'panel.html');
  const mod = await import(pathToFileURL(path.join(ROOT, 'src', 'trayRecycle.js')).href);
  for (const o of mod.TRAY_RECYCLE_DELAY_OPTIONS) {
    assert.ok(panel.includes(`[${o.value},`), `panel.html 下拉缺档位 ${o.value}`);
  }
  assert.ok(mod.TRAY_RECYCLE_DELAY_OPTIONS.length === 4, 'trayRecycle 档位清单变了要同步面板与测试');
  assert.equal(mod.TRAY_RECYCLE_DELAY_DEFAULT, 600000, '默认档位必须 10 分钟');
});
