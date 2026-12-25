/**
 * 验证码窗视觉守卫（2026-12-25，1.9.0-test.15）：
 * 阿里云滑块验证（ZCode 活动领取 / 办公小浣熊每日签到共用 zcodeCaptchaVerify）从 data: 白底页
 * 改成 desktop/captcha-window.html —— 和面板、更新窗同一套 CreditDaddy 视觉语言
 * （22px 面板圆角 / 浮起投影 / 胶囊药丸 / 黑底主按钮 / 品牌橙 logo 底），主题跟随面板。
 *
 * 这些是纯视觉改造，行为测试抓不到，用源码断言钉住：
 *   - 令牌齐备（亮/暗/狂野 + 8 套主题块），狂野派硬边硬投影；
 *   - 主题从 query 读 + 广播兜底，不写死白底；
 *   - 主进程不再内嵌 data:text/html 的验证码页，走 loadFile('captcha-window.html') + preload；
 *   - 面板切主题时把生效主题推给壳（ui:theme），壳记录并按它开窗；
 *   - 打包清单包含新文件（漏了 → 装完窗口白屏 NPE）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const html = read('desktop', 'captcha-window.html');
const main = read('desktop', 'main.js');
const preload = read('desktop', 'preload.js');
const panel = read('src', 'panel.html');
const pkg = JSON.parse(read('desktop', 'package.json'));

test('令牌齐备：亮/暗/狂野 + 8 套主题块 + 毛玻璃光斑底', () => {
  assert.match(html, /--radius-panel:\s*22px/);
  assert.match(html, /--radius-card:\s*16px/);
  assert.match(html, /--radius-pill:\s*10px/);
  assert.match(html, /--shadow-float:/);
  assert.match(html, /--shadow-card:/);
  assert.match(html, /--logo:\s*#FF8A14/);
  assert.match(html, /--logo-soft:\s*rgba\(255,\s*138,\s*20,\s*\.14\)/);
  for (const t of ['dark', 'brutal', 'gruvbox', 'nord', 'dracula', 'glass-light', 'glass-dark']) {
    assert.ok(html.includes(`:root[data-theme="${t}"]`), `缺主题块 data-theme="${t}"`);
  }
  // 狂野派：硬边 + 硬投影（与面板同名主题同口径）
  assert.match(html, /:root\[data-theme="brutal"\] \.card \{[^}]*border:\s*2px solid #14131a;[^}]*box-shadow:\s*5px 5px 0 0 #14131a;/);
  // 毛玻璃：彩色光斑底 + 卡片磨砂
  assert.match(html, /:root\[data-theme="glass-light"\] body \{[^}]*radial-gradient\(circle/);
  assert.match(html, /:root\[data-theme="glass-dark"\] body \{[^}]*radial-gradient\(circle/);
  assert.match(html, /:root\[data-theme="glass-light"\] \.card, :root\[data-theme="glass-dark"\] \.card \{[^}]*backdrop-filter/);
});

test('主题不写死：从 query 读 + 广播兜底，只认 8 套主题并回退系统深浅', () => {
  assert.match(html, /var THEMES = \['light', 'dark', 'brutal', 'gruvbox', 'nord', 'dracula', 'glass-light', 'glass-dark'\]/);
  assert.match(html, /q\.get\('theme'\)/);
  assert.match(html, /matchMedia\('\(prefers-color-scheme: dark\)'\)/);
  assert.match(html, /document\.documentElement\.setAttribute\('data-theme', theme\)/);
  // 壳推的 cap:state 也能改主题（页面重载 / 主题切换不丢）
  assert.match(html, /if \(s\.theme && THEMES\.indexOf\(s\.theme\) >= 0\) document\.documentElement\.setAttribute\('data-theme', s\.theme\)/);
});

test('状态双态：静默（正在自动验证…）↔ 等待（按住滑块拖到最右），由 cap:state phase 驱动', () => {
  assert.match(html, /data-phase="silent"/);
  assert.match(html, /card\.setAttribute\('data-phase', phase === 'waiting' \? 'waiting' : 'silent'\)/);
  assert.match(html, /正在自动验证/);
  assert.match(html, /请按住滑块/);
  // 主进程在 INTERACTIVE 时推 waiting（不再只 show 窗）
  assert.match(main, /webContents\.send\('cap:state', \{ phase: 'waiting' \}\)/);
});

test('主进程：验证码窗改走 loadFile + preload，不再内嵌 data:text/html 白底页', () => {
  assert.doesNotMatch(main, /typeof p==='string'\?p:\(p&&p\.captchaVerifyParam\)/u, '旧内嵌页的压缩脚本应已删除');
  assert.match(main, /const CAPTCHA_HTML = path\.join\(__dirname, 'captcha-window\.html'\)/);
  assert.match(main, /const CAPTCHA_PRELOAD = path\.join\(__dirname, 'preload-captcha\.js'\)/);
  assert.match(main, /preload: CAPTCHA_PRELOAD/);
  assert.match(main, /capWin\.loadFile\(CAPTCHA_HTML, \{ query: pageParams \}\)/);
  // 主题从 currentShellTheme() 进 query（面板推来的 lastTheme，未推过回退系统深浅）；窗口底色同步
  assert.match(main, /theme: shellTheme/);
  assert.match(main, /const shellTheme = currentShellTheme\(\)/);
  assert.match(main, /const themeBg = themeBgOf\(lastTheme\)/);
  assert.match(main, /function themeBgOf\(theme\)/);
  assert.match(main, /function currentShellTheme\(\) \{[\s\S]{0,120}nativeTheme\.shouldUseDarkColors/);
  // 窗口贴合：fit 监听在 loadFile 之前挂（页面脚本最先调 fit）
  const fitIdx = main.indexOf("channel === 'cap:fit'");
  const loadIdx = main.indexOf('capWin.loadFile(CAPTCHA_HTML');
  assert.ok(fitIdx > 0 && loadIdx > fitIdx, 'cap:fit 监听必须先于 loadFile 注册');
});

test('面板切主题 → 壳记录 → 小窗按它开（ui:theme / lastTheme / ui:theme-get 三件套）', () => {
  assert.match(preload, /setUiTheme: \(theme\) => ipcRenderer\.send\('ui:theme', String\(theme \|\| ''\)\)/);
  assert.match(main, /ipcMain\.on\('ui:theme'/);
  assert.match(main, /ipcMain\.handle\('ui:theme-get'/);
  assert.match(main, /const THEME_IDS = \['light', 'dark', 'brutal', 'gruvbox', 'nord', 'dracula', 'glass-light', 'glass-dark'\]/);
  assert.match(main, /function normalizeTheme\(v\)/);
  // applyTheme 每次生效（切换 / initTheme / 跟随系统）都推一次
  assert.match(panel, /function applyTheme\(t\) \{[\s\S]{0,300}window\.creditdaddy\.setUiTheme\(t\)/);
});

test('打包清单含新文件（漏了装完窗口白屏）', () => {
  for (const f of ['captcha-window.html', 'preload-captcha.js', 'update-window.html', 'preload-update.js']) {
    assert.ok(pkg.build.files.includes(f), `desktop/package.json files 缺 ${f}`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'desktop', 'preload-captcha.js')));
  assert.ok(fs.existsSync(path.join(ROOT, 'desktop', 'captcha-window.html')));
});

test('页面不挂外部样式/脚本（除了阿里云验证码 SDK 这一个必须的外链）', () => {
  const externals = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
  for (const u of externals) assert.match(u, /aliyunCaptcha|AliyunCaptcha|\.\/?icon/, `意外的外链脚本 ${u}`);
  // SDK 在 JS 里动态注入（保持旧行为：onload 后 initAliyunCaptcha）
  assert.match(html, /o\.alicdn\.com\/captcha-frontend\/aliyunCaptcha\/AliyunCaptcha\.js/);
  assert.match(html, /window\.initAliyunCaptcha\(/);
  assert.match(html, /startTracelessVerification\(\)/);
});
