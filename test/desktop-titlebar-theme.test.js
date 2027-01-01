/**
 * 桌面主窗口自定义标题栏（隐藏系统条 + 随主题着色原生按钮）单测守卫。
 * 覆盖：
 *   - 全部 8 套具名主题 + auto（9 种模式）titleBarOverlay 配色完整性与亮度对比度；
 *   - 渐变/毛玻璃主题透明底色贯通，纯色主题与顶边 --color-canvas 一致；
 *   - darwin / 无窗口 / 已销毁 / setTitleBarOverlay 抛错等安全兜底；
 *   - preload titleBarMode 与 panel.html 浏览器零影响 / 拖拽与 no-drag 隔离。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

function hexToRgb(hex) {
  const s = hex.replace('#', '').slice(0, 6);
  return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16));
}
function relLuminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrastRatio(hexA, hexB) {
  const la = relLuminance(hexA);
  const lb = relLuminance(hexB);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

// 从 desktop/main.js 提取真实的常量与函数，避免测试与源码漂移
function loadTitlebarHelpers({ platform = 'win32', shouldUseDarkColors = false, win = null } = {}) {
  const main = read('desktop', 'main.js');
  const start = main.indexOf("const THEME_IDS = ['light',");
  const end = main.indexOf('function currentShellTheme()');
  assert.ok(start > 0 && end > start, '未找到 desktop/main.js 标题栏主题段');
  const snippet = main.slice(start, end);
  const ctx = vm.createContext({
    process: { platform },
    nativeTheme: { shouldUseDarkColors },
    path,
    fs: { existsSync: () => false, readFileSync: () => '', writeFileSync: () => {} },
    app: { getPath: () => '' },
    win,
  });
  vm.runInContext(
    `${snippet}\nglobalThis.__tb = { THEME_IDS, TITLEBAR_HEIGHT, TITLEBAR_OVERLAY_MAP, normalizeTheme, themeBgOf, titleBarOverlayOf, applyMainTitleBarOverlay };`,
    ctx,
  );
  return ctx.__tb;
}

const EXPECTED_THEMES = ['light', 'dark', 'brutal', 'gruvbox', 'nord', 'dracula', 'glass-light', 'glass-dark'];
const THEME_CANVAS = {
  light: '#ece9e3',
  dark: '#0e0e11',
  brutal: '#fff6e5',
  gruvbox: '#1e1e1e',
  nord: '#262c36',
  dracula: '#1f2029',
  'glass-light': '#eef2f8',
  'glass-dark': '#141822',
};

test('全部 8 套具名主题 + auto 均完整映射 titleBarOverlay 且亮暗对比度达标（>= 7:1）', () => {
  const tbLight = loadTitlebarHelpers({ shouldUseDarkColors: false });
  const tbDark = loadTitlebarHelpers({ shouldUseDarkColors: true });

  assert.deepEqual([...tbLight.THEME_IDS], EXPECTED_THEMES);
  assert.equal(tbLight.TITLEBAR_HEIGHT, 32);

  for (const t of EXPECTED_THEMES) {
    assert.ok(Object.hasOwn(tbLight.TITLEBAR_OVERLAY_MAP, t), `缺主题映射: ${t}`);
    const ov = tbLight.titleBarOverlayOf(t);
    assert.equal(ov.height, 32, `${t} 高度应为 32`);
    assert.match(ov.color, /^(#[0-9a-f]{6}|#00000000)$/i, `${t} color 格式异常: ${ov.color}`);
    assert.match(ov.symbolColor, /^#[0-9a-f]{6}$/i, `${t} symbolColor 格式异常: ${ov.symbolColor}`);

    const bgForCheck = ov.color === '#00000000' ? THEME_CANVAS[t] : ov.color;
    const ratio = contrastRatio(bgForCheck, ov.symbolColor);
    assert.ok(ratio >= 7, `${t} 按钮对比度不足: ${ratio.toFixed(2)} (${ov.symbolColor} on ${bgForCheck})`);

    // 返回副本，防止调用方误改全局表
    ov.color = '#ff0000';
    assert.notEqual(tbLight.titleBarOverlayOf(t).color, '#ff0000');
  }

  // 全部 8 套主题统一全透明叠加底色，顶部背景与模态遮罩均自然贯通无缺口
  for (const t of EXPECTED_THEMES) {
    assert.equal(tbLight.titleBarOverlayOf(t).color, '#00000000', `${t} 应使用全透明叠加色`);
  }

  // auto / 空值 / 未知值按系统深浅回退
  assert.deepEqual(tbLight.titleBarOverlayOf('auto'), tbLight.titleBarOverlayOf('light'));
  assert.deepEqual(tbDark.titleBarOverlayOf('auto'), tbDark.titleBarOverlayOf('dark'));
  assert.deepEqual(tbLight.titleBarOverlayOf(''), tbLight.titleBarOverlayOf('light'));
  assert.deepEqual(tbDark.titleBarOverlayOf('unknown-theme'), tbDark.titleBarOverlayOf('dark'));
});

test('applyMainTitleBarOverlay 具备非 win32/linux、空窗、已销毁、缺失方法与异常兜底', () => {
  const calls = [];
  const goodWin = { isDestroyed: () => false, setTitleBarOverlay: (opt) => calls.push(opt) };

  // win32 正常调用
  assert.equal(loadTitlebarHelpers({ platform: 'win32', win: goodWin }).applyMainTitleBarOverlay('glass-dark'), true);
  assert.equal(calls.length, 1);
  assert.deepEqual({ ...calls[0] }, { color: '#00000000', symbolColor: '#f2f2f7', height: 32 });

  // linux 正常调用
  assert.equal(loadTitlebarHelpers({ platform: 'linux', win: goodWin }).applyMainTitleBarOverlay('nord'), true);
  assert.equal(calls.length, 2);
  assert.deepEqual({ ...calls[1] }, { color: '#00000000', symbolColor: '#eceff4', height: 32 });

  // macOS 不调用（保留红绿灯）
  assert.equal(loadTitlebarHelpers({ platform: 'darwin', win: goodWin }).applyMainTitleBarOverlay('dark'), false);
  assert.equal(calls.length, 2);

  // 空窗口 / 已销毁 / 无该方法 / 抛错均不崩溃
  assert.equal(loadTitlebarHelpers({ platform: 'win32', win: null }).applyMainTitleBarOverlay('dark'), false);
  assert.equal(
    loadTitlebarHelpers({
      platform: 'win32',
      win: { isDestroyed: () => true, setTitleBarOverlay: () => { throw new Error('should not call'); } },
    }).applyMainTitleBarOverlay('dark'),
    false,
  );
  assert.equal(
    loadTitlebarHelpers({ platform: 'win32', win: { isDestroyed: () => false } }).applyMainTitleBarOverlay('dark'),
    false,
  );
  assert.equal(
    loadTitlebarHelpers({
      platform: 'win32',
      win: { isDestroyed: () => false, setTitleBarOverlay: () => { throw new Error('boom'); } },
    }).applyMainTitleBarOverlay('dark'),
    false,
  );
});

test('main.js / preload.js / panel.html 标题栏接线与浏览器零影响守卫', () => {
  const main = read('desktop', 'main.js');
  const preload = read('desktop', 'preload.js');
  const panel = read('src', 'panel.html');

  // main.js：平台区分、初始背景色跟随主题、实时 IPC 同步、绝不误伤透明更新窗
  assert.match(main, /const isMac = process\.platform === 'darwin';/);
  assert.match(main, /const supportsOverlay = process\.platform === 'win32' \|\| process\.platform === 'linux';/);
  assert.match(main, /titleBarStyle:\s*'hiddenInset'/);
  assert.match(main, /titleBarStyle:\s*'hidden',\s*\r?\n\s*titleBarOverlay:\s*titleBarOverlayOf\(initialTheme\)/);
  assert.match(main, /backgroundColor:\s*themeBgOf\(initialTheme\)/);
  assert.match(main, /ipcMain\.on\('ui:theme'[\s\S]*?applyMainTitleBarOverlay\(shellTheme\)/);
  assert.doesNotMatch(main, /updateWin\.setTitleBarOverlay\(/, '绝不能对透明更新窗调用 setTitleBarOverlay');

  // preload.js 暴露轻量标识
  assert.match(preload, /titleBarMode:\s*process\.platform === 'darwin' \? 'inset' : 'overlay'/);

  // panel.html：默认隐藏（普通浏览器零影响），仅 desktop-titlebar 下启用拖拽条与安全区
  assert.match(panel, /\.app-titlebar\s*\{\s*display:\s*none;\s*\}/);
  assert.match(panel, /html\.desktop-titlebar \.app-titlebar\s*\{[^}]*height:\s*32px;[^}]*-webkit-app-region:\s*drag;/);
  assert.match(panel, /html\.desktop-titlebar\.tb-inset \.app-titlebar\s*\{\s*padding-left:\s*78px;/);
  assert.match(panel, /html\.desktop-titlebar \.wrap\s*\{\s*padding-top:\s*42px;\s*\}/);
  assert.match(panel, /html\.desktop-titlebar \.upd-backdrop\s*\{\s*-webkit-app-region:\s*no-drag;/);
  assert.match(panel, /function initDesktopTitlebar\(\)/);
  assert.match(panel, /window\.creditdaddy && window\.creditdaddy\.titleBarMode/);
  assert.match(panel, /initDesktopTitlebar\(\);\s*\r?\ninitTheme\(\);/);
});
