/**
 * 更新窗（desktop/update-window.html）、面板兜底更新弹窗（#m-update）与右上角菜单（#hmenu）主题适配守卫。
 *
 * 根因：
 * 1) 独立更新窗原本只认 :root 亮色 + @media(prefers-color-scheme: dark)，完全没有接入面板 8 套主题；
 * 2) v1.9.1-test.1 实测反馈更新窗外层有直角彩框套内层圆角卡的双层割裂感，且浮在主窗上方缺乏遮罩隔离。
 *    现改为透明无边框单层卡片（transparent: true + hasShadow: false + backgroundColor: '#00000000'），
 *    并用主进程 update:win-open IPC 联动主窗体毛玻璃遮罩（.upd-backdrop）且多重事件兜底防卡死。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

test('独立更新窗 update-window.html 为透明无外框单层卡片，完整覆盖 8 套显式主题 + 仅未指定时跟随系统深浅', () => {
  const html = read('desktop', 'update-window.html');
  for (const t of ['dark', 'brutal', 'gruvbox', 'nord', 'dracula', 'glass-light', 'glass-dark']) {
    assert.ok(html.includes(`:root[data-theme="${t}"]`), `update-window.html 缺主题块 data-theme="${t}"`);
  }
  assert.match(html, /@media \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme\]\)/,
    '暗色媒体查询必须限定 :root:not([data-theme])，防止盖住用户显式选择的浅色主题');
  assert.match(html, /html,\s*body\s*\{[^}]*background:\s*transparent/, 'html/body 必须透明，避免出现外层直角底框');
  assert.doesNotMatch(html, /radial-gradient\(/, '单层卡片不应再画外层彩色渐变矩形背景');
  assert.match(html, /\.card\s*\{[^}]*background:\s*var\(--ap-bg\);[^}]*border:\s*1px solid var\(--ap-border\);[^}]*border-radius:\s*var\(--radius-panel\);/,
    '更新窗必须使用与 ap-modal 同源的单一圆角卡片');
  assert.match(html, /\.card-head\s*\{[^}]*-webkit-app-region:\s*drag;/, '融合标题栏必须支持拖拽');
  assert.match(html, /#closeBtn\s*\{[^}]*-webkit-app-region:\s*no-drag;/, '关闭按钮必须设为 no-drag');
  assert.match(html, /<div class="titleLine">\s*<h1 id="title"><\/h1>\s*<span id="version"><\/span>\s*<\/div>/,
    '版本徽章应与标题同行，避免独占一行显得松散');
  assert.match(html, /id="metaRow"/, '体积/构建号应使用紧凑 meta 芯片行');
  assert.match(html, /#buttons\s*\{[^}]*border-top:\s*1px solid var\(--border-subtle\)/, '操作栏应有轻分隔线收口');
  assert.doesNotMatch(html, /\.tile\.ok\s*\{\s*background:\s*rgba\(22,\s*163,\s*74/,
    '.tile.ok 不应硬编码浅色 rgba');
  assert.doesNotMatch(html, /\.tile\.err\s*\{\s*background:\s*rgba\(220,\s*38,\s*38/,
    '.tile.err 不应硬编码浅色 rgba');
  assert.match(html, /\.tile\.ok\s*\{\s*background:\s*var\(--ok-soft\)/);
  assert.match(html, /\.tile\.err\s*\{\s*background:\s*var\(--err-soft\)/);
  assert.match(html, /:root\[data-theme="brutal"\] \.card\s*\{[^}]*border:\s*2px solid #14131a;/);
  assert.match(html, /:root\[data-theme="brutal"\]\s*\{[^}]*--ap-shadow:\s*6px 6px 0 0 #14131a;/);
  assert.match(html, /new URLSearchParams\(location\.search\)\.get\('theme'\)/);
  assert.match(html, /if \(api && typeof api\.onTheme === 'function'\) api\.onTheme\(applyTheme\)/);
  assert.match(html, /if \(boot\.theme\) applyTheme\(boot\.theme\)/);
});

test('主进程与 preload 联通透明单卡更新窗主题 + 主窗体遮罩隔离联动（防卡死）', () => {
  const main = read('desktop', 'main.js');
  const preloadUpd = read('desktop', 'preload-update.js');
  const preload = read('desktop', 'preload.js');
  assert.match(preloadUpd, /onTheme:\s*\(cb\)\s*=>[\s\S]*?'update:win-theme'/);
  assert.match(preload, /isWindowOpen:\s*\(\)\s*=>\s*ipcRenderer\.invoke\('update-window-open'\)/);
  assert.match(preload, /onWindowOpen:\s*\(cb\)\s*=>[\s\S]*?'update:win-open'/);
  // issue #95：透明性由 gpuMode 决定——默认透明（1.9.1 现状），禁 GPU 时降级为实底防白框
  assert.match(main, /transparent: uwTransparent,/, '更新窗透明性必须引用 uwTransparent（gpuMode 派生）');
  assert.match(main, /hasShadow: !uwTransparent,/, '实底模式走系统投影');
  assert.match(main, /backgroundColor: uwTransparent \? '#00000000' : undefined,/, '透明窗才设全零背景色');
  const earlyStartup = main.slice(0, main.indexOf('app.whenReady().then(boot)'));
  // 默认路径（gpuMode 默认值）绝不能触达 disableHardwareAcceleration——调用必须被守卫包裹
  assert.match(earlyStartup, /if \(gpuMode\.disabled && process\.platform === 'win32' && typeof app\.disableHardwareAcceleration === 'function'\) \{[\s\S]{0,200}?app\.disableHardwareAcceleration\(\);\s*\n\s*\}/,
    '禁 GPU 只能由设置显式开启且带 win32 + 方法存在守卫（issue #95），默认路径保持 1.9.1 行为');
  assert.doesNotMatch(earlyStartup, /^app\.disableHardwareAcceleration\(\)/m, '不得出现无守卫的顶层禁用调用');
  assert.doesNotMatch(main, /updateWin\.setBackgroundColor\(/, '绝不能对透明更新窗调用 setBackgroundColor，否则会刷回直角底色');
  assert.match(main, /loadFile\(UPDATE_HTML,\s*\{\s*query:\s*\{\s*theme:\s*shellTheme,\s*solid:/, 'loadFile 必须带主题与 solid 参数（issue #95 实底模式）');
  assert.match(main, /ipcMain\.handle\('update:win-bootstrap'[\s\S]*?theme:\s*currentShellTheme\(\)/);
  assert.match(main, /ipcMain\.on\('ui:theme'[\s\S]*?updateWin\.webContents\.send\('update:win-theme',\s*shellTheme\)/);
  assert.match(main, /uw\.on\('show',\s*\(\)\s*=>\s*pushUpdateWinOpen\(true\)\)/);
  assert.match(main, /uw\.on\('hide',\s*\(\)\s*=>\s*pushUpdateWinOpen\(false\)\)/);
  assert.match(main, /uw\.webContents\.on\('render-process-gone'[\s\S]*?pushUpdateWinOpen\(false\)/);
  assert.match(main, /if \(updateWin === uw\) updateWin = null;\s*\r?\n\s*pushUpdateWinOpen\(false\);/);
  assert.match(main, /ipcMain\.handle\('update-window-open',\s*\(\)\s*=>\s*isUpdateWinVisible\(\)\)/);
  assert.match(main, /w\.on\('focus'[\s\S]*?pushUpdateWinOpen\(isUpdateWinVisible\(\)\)/);
});

test('面板 #m-update 兜底弹窗、.upd-backdrop 联动遮罩与 #hmenu 检查更新入口适配全部主题并统一字重层级', () => {
  const panel = read('src', 'panel.html');
  assert.match(panel, /<div class="upd-backdrop" id="upd-backdrop" aria-hidden="true"><\/div>/);
  assert.match(panel, /\.upd-backdrop\s*\{[^}]*backdrop-filter:\s*blur\(4px\)/);
  assert.match(panel, /html\[data-theme="brutal"\] \.upd-backdrop\s*\{[^}]*backdrop-filter:\s*none/);
  assert.match(panel, /updBridge\.onWindowOpen\(setUpdBackdrop\)/);
  assert.match(panel, /<div class="mask ap-mask" id="m-update">/);
  assert.match(panel, /:where\(#m-update\) \.hint\s*\{[^}]*color:\s*var\(--text-2\)/);
  assert.match(panel, /html\[data-theme="glass-light"\] #m-update \.meter/);
  assert.match(panel, /html\[data-theme="glass-dark"\] #m-update \.meter/);
  assert.match(panel, /html\[data-theme="brutal"\] #m-update \.meter/);
  assert.match(panel, /#hm-update\s*\{[^}]*background:\s*var\(--hmenu-chip-bg\);[^}]*border:\s*1px solid var\(--hmenu-chip-border\)/);
  assert.match(panel, /#hm-update:has\(\.has-upd\)/);
  assert.match(panel, /#hm-ver-hint\s*\{[^}]*border-radius:\s*999px/);
  assert.match(panel, /arrowRight:\s*svg\(/, '必须定义 Lucide SVG arrowRight 图标');
  assert.match(panel, /hmVerHint\.innerHTML\s*=\s*I\.arrowRight\s*\+\s*'<span>v'\s*\+\s*esc\(s\.version\)\s*\+\s*'<\/span>'/,
    '#hm-ver-hint 新版本箭头必须走 SVG 图标，禁用字符箭头 →');
  assert.doesNotMatch(panel, /hmVerHint\.textContent\s*=\s*'→/, '不应再使用文本箭头 →');
  assert.match(panel, /html\[data-theme="glass-light"\] \.hmenu-item:hover/);
  assert.match(panel, /html\[data-theme="glass-dark"\] \.hmenu-item:hover/);
});
