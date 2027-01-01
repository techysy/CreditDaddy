/**
 * 视觉语言守卫（对齐 10Router tests/unit/ui-capsule-visual-language.test.js）：
 * 面板的「iOS 27 悬浮胶囊」样式是纯视觉改造，行为测试抓不到——圆角 14px 还是 22px 面板都能跑。
 * 这里用源码断言钉住容易被后续编辑悄悄改回去的部分：
 *   - 三档圆角 / 浮起投影 / 画布 tokens 在场（亮、暗、狂野派生都有覆盖）；
 *   - body 画布晕染 + 狂野派不叠晕染；
 *   - 胶囊是默认且唯一的风格：回退开关（html.capsule-off / cfg-capsule-ui / initCapsuleUi）
 *     已按 12-24 用户拍板移除，反向钉住不得复活；
 *   - 头部「每日定时」状态灯双源（scheduler 优先 + 本地镜像），保存后即时翻灯不等 30s 轮询。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');

test('胶囊 tokens：三档圆角 + 浮起投影 + 独立画布（亮/暗/狂野都有）', () => {
  assert.match(html, /--radius-panel:\s*22px/);
  assert.match(html, /--radius-card:\s*16px/);
  assert.match(html, /--radius-pill:\s*10px/);
  assert.match(html, /--shadow-card:/);
  assert.match(html, /--shadow-float:/);
  assert.match(html, /--color-canvas:\s*#ece9e3/);
  const darkBlock = html.slice(html.indexOf('html[data-theme="dark"] {'), html.indexOf('html[data-theme="dark"] {') + 1400);
  const brutalBlock = html.slice(html.indexOf('html[data-theme="brutal"] {'), html.indexOf('html[data-theme="brutal"] {') + 1600);
  assert.match(darkBlock, /--color-canvas:\s*#0e0e11/);
  assert.match(brutalBlock, /--radius-panel:\s*8px/);
});

test('画布晕染：body 叠淡品牌色，狂野派不叠晕染', () => {
  assert.match(html, /html\[data-theme="brutal"\] body,\s*html\[data-theme="gruvbox"\] body,/);
});

test('胶囊是唯一默认风格：回退开关已按用户拍板移除，不得复活', () => {
  assert.ok(!/html\.capsule-off/.test(html), 'html.capsule-off 回退样式应已删除');
  assert.ok(!/cfg-capsule-ui/.test(html), '外观菜单里的胶囊开关应已删除');
  assert.ok(!/initCapsuleUi|CAPSULE_UI_KEY|qd_capsule_ui/.test(html), '胶囊开关 JS 与 localStorage 键应已删除');
  // 新风格 tokens 仍在场（去掉开关不等于去掉风格）
  assert.match(html, /--radius-panel:\s*22px/);
  assert.match(html, /\.nav button \{ border-radius: var\(--radius-nav\); \}/);
});

test('每日定时状态灯：scheduler 优先 + 本地镜像，保存后即时翻灯不等 30s 轮询', () => {
  // 渲染处双源
  assert.match(html, /const xSchDp = \(\(state\.status && state\.status\.scheduler && state\.status\.scheduler\.xiaohuanxiong\) \|\| \{\}\)\.dailyPlan \|\| null;/);
  assert.match(html, /const xLocDp = state\.xhxPlan \|\| null;/);
  // putXhxPlan / loadXhxPlan 都同步镜像进 state.status.scheduler
  assert.match(html, /state\.status\.scheduler\.xiaohuanxiong = \{ dailyPlan: r\.dailyPlan \|\| null \};/);
  assert.match(html, /state\.status\.scheduler\.xiaohuanxiong = \{ dailyPlan: d\.dailyPlan \|\| null \};/);
});

test('小浣熊横幅与冗余登录入口已移除：定时/推荐活动归头部工具组', () => {
  assert.ok(!/data-xhx-scan/.test(html), '横幅「扫码登录」直达按钮应与顶部「添加账号」合并，不得保留');
  assert.ok(!/未排每日定时签到：点右上角「每日定时」选一个你电脑前的时间/.test(html), '横幅不应再有长段定时提示');
  assert.match(html, /id="xhx-act-btn" data-note="xiaohuanxiong"/, '「推荐活动」应移到顶部工具组');
  assert.match(html, /state\.view === 'xiaohuanxiong'\) \{\s*\/\/[\s\S]{0,240}?n\.style\.display = 'none';/);
});

test('Loomy 状态芯片已移除：客户端状态只由头部「打开客户端」呼吸灯表达', () => {
  assert.ok(!/function loomyClientChip/.test(html), 'loomyClientChip 函数与头部呼吸灯重复，应已删除');
  assert.ok(!/客户端：未安装（本机导入 \/ 切换需要 Windows Loomy 客户端）/.test(html), 'Loomy 客户端状态文案应已删除');
  assert.match(html, /state\.view === 'loomy'\) \{\s*\/\/[\s\S]{0,240}?n\.style\.display = 'none';/);
});

test('小浣熊邀请链接：推荐活动弹窗带用户提供的 refer 链接（可复制、可仅查看打开）', () => {
  assert.match(html, /https:\/\/xiaohuanxiong\.com\/events\/refer\?code=e91c1334d7574d83bef9227110158ebb/);
  assert.match(html, /xhx-invite-copy/);
  assert.match(html, /xhx-invite-open/);
  assert.match(html, /openInvitePage\(XHX_INVITE_URL\)/);
});

test('全局产品线：无状态灯已表达却仍重复出现的文字芯片，也无过期自动签到描述', () => {
  // mirasim / catpaw / loomy 三处客户端状态芯片与头部「打开客户端」呼吸灯重复，全部移除（同 DuMate/AutoClaw 口径）
  assert.ok(!/function (mirasimClientChip|catpawClientChip|loomyClientChip)/.test(html), '客户端状态文字芯片应已全部移除');
  assert.ok(!/T\('[^']*客户端：未安装|T\('[^']*客户端：未运行|T\(' · 未登录'\)/.test(html), '不应再渲染与呼吸灯重复的客户端状态文字');
  // 全局自动签到与产品专属排程的口径必须准确
  assert.match(html, /作用于全局自动签到轮（ZCode 活动领取、小浣熊每日定时各自单独排程）/);
  assert.match(html, /灵犀每日签到按全局自动签到轮执行/);
  assert.match(html, /每日签到按全局自动签到轮领积分/);
  // 小浣熊推荐活动不再声称「余额卡积分任务行」（余额卡只有四桶，无该行）
  assert.ok(!/余额卡的「积分任务」行展示进度/.test(html), '小浣熊余额卡无「积分任务」行');
  assert.match(html, /具体进度可到官网活动页查看/);
});

test('新装机默认收紧 + 首次启动组件引导：老装机偏好完全尊重', () => {
  const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');
  const boot = fs.readFileSync(path.join(ROOT, 'scripts/panel-boot-smoke.cjs'), 'utf8');
  assert.match(panel, /const DEFAULT_VISIBLE_COMP = \['workbuddy', 'minimax', 'loomy', 'dumate', 'lobsterai', 'autoclaw', 'free', 'tenrouter'\]/);
  assert.match(panel, /const DEFAULT_HIDDEN_COMP = COMPONENTS\.filter/);
  assert.match(panel, /state\.newInstall = raw === null && !onboarded/);
  assert.match(panel, /id="m-comp-onboard"/);
  assert.match(panel, /localStorage\.setItem\(ONBOARD_KEY, '1'\)/);
  // 添加账号时自动开启其产品线，避免引导后被隐藏挡住
  assert.match(panel, /if \(product && state\.hidden\.has\(product\)/);
  // 老装机迁移只补 catpaw，不二次收紧既有偏好
  assert.match(panel, /if \(raw !== null && localStorage\.getItem\('qd_hidden_comp_migrated'\) !== '1'\)/);
  // 面板冒烟按老装机全显口径运行
  assert.match(boot, /qd_hidden_components: '\[\]'/);
});

test('按需安装不误报 + 默认主题阴影加深', () => {
  const main = fs.readFileSync(path.join(ROOT, 'desktop/main.js'), 'utf8');
  assert.match(html, /没装另一版是「用户按需安装」，不是错误/);
  assert.match(html, /未检测到该版本客户端/);
  assert.ok(!/Tt\('未找到 QwenWork 国际版客户端'\)|Tt\('未找到 Qoder 国际版客户端'\)|Tt\('未找到 Trae 国际版客户端'\)/.test(main), '「未找到 XX 国际版客户端」误报应已移除');
  // 默认主题阴影加深：卡片/面板浮起层次清楚
  assert.match(html, /--shadow-card:\s*0 2px 4px rgba\(15,23,42,\.08\), 0 12px 28px -10px rgba\(15,23,42,\.24\)/);
  assert.match(html, /--color-canvas:\s*#ece9e3/);
  assert.match(html, /\.panel \{[\s\S]{0,160}box-shadow: var\(--shadow-float\);/);
});

test('移植 10Router 五套主题：九档外观菜单、胶囊兼容、玻璃磨砂层', () => {
  for (const name of ['gruvbox', 'nord', 'dracula', 'glass-light', 'glass-dark']) {
    assert.match(html, new RegExp(`html\\[data-theme="${name}"\\] \\{`), '缺主题 CSS: ' + name);
    assert.match(html, new RegExp(`data-theme-mode="${name}"`), '缺主题按钮: ' + name);
  }
  assert.match(html, /--shadow-card: 0 2px 4px rgba\(15,23,42,\.08\)/, '默认主题阴影加深不应被主题移植覆盖');
  assert.match(html, /backdrop-filter: blur\(10px\)/, '玻璃主题需磨砂层');
  assert.match(html, /const THEME_MODE_IDS = new Set\(THEME_MODES\.map/);
  assert.match(html, /const DARK_THEMES = new Set\(\['dark', 'gruvbox', 'nord', 'dracula', 'glass-dark'\]\)/);
});

test('默认 8 组件为已知支持签到线，且已有账号产品线绝不藏掉', () => {
  const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');
  assert.match(panel, /const DEFAULT_VISIBLE_COMP = \['workbuddy', 'minimax', 'loomy', 'dumate', 'lobsterai', 'autoclaw', 'free', 'tenrouter'\]/);
  assert.match(panel, /\.nav \{ display: flex; flex-wrap: wrap;/);
});

test('组合菜单毛玻璃 + 主题色板分组选择器', () => {
  const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');
  assert.match(panel, /--menu-bg: rgba\(255,255,255,\.72\); --menu-blur: blur\(16px\) saturate\(1\.4\)/);
  assert.match(panel, /html\[data-theme="dark"\] \{ --menu-bg: rgba\(22,22,26,\.82\); \}/, '暗色主题菜单需不透明度兜底');
  assert.match(panel, /\.hmenu-pop, \.setpop \.modal \{[\s\S]{0,240}backdrop-filter: var\(--menu-blur\)/);
  assert.match(panel, /id="theme-preset-seg"/);
  assert.match(panel, /id="theme-glass-seg"/);
  assert.match(panel, /data-i18n="预设配色"/);
  assert.match(panel, /data-i18n="毛玻璃"/);
  assert.match(panel, /const THEME_SWATCH = \{/);
  assert.match(panel, /const cls = 'theme-swatch'/);
  assert.match(panel, /btn\.classList\.toggle\('on', on\);/);
});

test('跟随系统改为小开关：默认组与毛玻璃组各自跟随系统浅/深', () => {
  const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');
  assert.match(panel, /id="cfg-follow-system" class="tz"/);
  assert.ok(!/data-theme-mode="auto"/.test(panel), '独立的「跟随系统」主题档应已移除');
  assert.match(panel, /const FOLLOW_SYS_KEY = 'qd_follow_system'/);
  assert.match(panel, /if \(saved === 'glass-light' \|\| saved === 'glass-dark'\) return sysDark\(\) \? 'glass-dark' : 'glass-light'/);
  assert.match(panel, /if \(followSystemOn\(\)\) applyTheme\(effectiveTheme\(\)\)/);
  assert.match(panel, /setFollowSystemPref\(/);
});

test('外观独立弹窗 + 隐藏组件升级后不再复活', () => {
  const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');
  assert.match(panel, /id="m-appearance"/);
  assert.ok(!/id="theme-seg"/.test(panel.slice(panel.indexOf('id="hmenu-pop"'), panel.indexOf('id="m-appearance"'))), '主题选择不应留在聚合菜单里');
  assert.match(panel, /openModal\('m-appearance'\)/);
  // 重绘为 CreditDaddy 专属微型面板样张（顶栏金色 Logo + 横向胶囊导航 + 双列额度卡）+ 组头跟随系统小开关（默认开）
  assert.match(panel, /class="ap-group-follow"/);
  assert.match(panel, /function renderThemeSwatch\(/);
  assert.match(panel, /class="sw-cd-nav"/);
  assert.match(panel, /class="sw-cd-grid"/);
  assert.match(panel, /class="sw-cd-meter"/);
  assert.ok(!/sw-side/.test(panel), '缩略图应体现 CD 顶部胶囊导航+双列额度卡特色，不照搬 10R 侧栏');
  assert.match(panel, /return v === null \? true : v === '1';/, 'qd_follow_system 首次启动应默认开启');
  assert.match(panel, /data-follow-mirror/, '默认与毛玻璃两个分组头部都提供同步小开关');
  // 仪表盘总览内的 KPI 栏去掉全局卡片阴影/描边，不再出现直角阴影块
  assert.match(panel, /\.dash-panel \.kpi,[\s\S]{0,180}box-shadow: none;/);
  // 分组顺序对齐 10Router：默认 → 毛玻璃 → 预设配色（两个跟随系统组相邻在上）
  const apBlock = panel.slice(panel.indexOf('id="m-appearance"'), panel.indexOf('id="m-free-notice"'));
  assert.ok(apBlock.indexOf('id="theme-seg"') < apBlock.indexOf('id="theme-glass-seg"')
    && apBlock.indexOf('id="theme-glass-seg"') < apBlock.indexOf('id="theme-preset-seg"'),
    '毛玻璃分组应位于默认分组下方、预设配色上方');
  // 聚合菜单精简收窄并充实高频入口（外观只放带当前徽章的快捷行；产品线与组件替换自定义安装目录）
  assert.match(panel, /id="hm-appearance"/);
  assert.match(panel, /id="hm-theme-cur"/);
  assert.match(panel, /id="hm-comp-mgr"/);
  assert.match(panel, /id="hm-backup"/);
  assert.ok(!panel.slice(panel.indexOf('id="hmenu-pop"'), panel.indexOf('id="hmenu-ver"')).includes('id="hm-client-dirs"'), '自定义安装目录应已移出聚合菜单');
  assert.match(panel, /id="cfg-client-dirs-open"/, '自定义安装目录仍应保留在面板设置 → 通用');
  assert.match(panel, /id="btn-dash-comp-manage"/, '仪表盘总览工具栏应提供「管理显示」入口');
  assert.match(panel, /class="hmenu-links"/);
  // 用户手动隐藏后的产品线，装新版本不会再被自动放出
  assert.ok(!/for \(const id of owned\) if \(state\.hidden\.delete\(id\)\)/.test(panel), '隐藏组件不得在 loadAccounts 时自动复活');
});

test('公告与捐赠弹窗底色跟随外观弹窗同一套主题 token（ap-modal）', () => {
  const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');
  // 2026-12-27 用户反馈：公告 / 捐赠弹窗原来用 .modal 的 var(--surface)，和外观弹窗的 --ap-bg 两套底色，看起来发灰
  for (const id of ['m-donate', 'm-announcements']) {
    const block = panel.slice(panel.indexOf(`id="${id}"`), panel.indexOf('</div>\n</div>', panel.indexOf(`id="${id}"`)));
    assert.match(block, /<div class="modal ap-modal"[^>]*>/, `${id} 的弹窗必须带 ap-modal 类`);
  }
  assert.match(panel, /\.ap-modal\s*\{[^}]*background:\s*var\(--ap-bg\)/, '.ap-modal 用外观弹窗那套 --ap-bg 底色');
  assert.match(panel, /\.ap-modal\s*\{[^}]*box-shadow:\s*var\(--ap-shadow\)/);
  // 每个主题都定义了 --ap-bg（外观弹窗用的是什么色，公告/捐赠就是什么色）
  // 每组主题的 --ap-bg 定义在场（:root 是亮色默认；其余各自覆盖）
  const defs = panel.match(/--ap-bg:/g) || [];
  assert.ok(defs.length >= 8, '每个主题都要有 --ap-bg，实得 ' + defs.length);
  assert.match(panel, /html\[data-theme="glass-light"\] \{[^}]*--ap-bg: rgba\(255, 255, 255, \.92\)/);
  assert.match(panel, /html\[data-theme="glass-dark"\] \{[^}]*--ap-bg: rgba\(25, 28, 38, \.94\)/);
  assert.match(panel, /html\[data-theme="brutal"\] \{[^}]*--ap-bg: #fffdf7/);
});

test('公告/捐赠/外观弹窗与虚化主窗体分层：统一 ap-mask 毛玻璃遮罩 + 实底更高的 ap-modal', () => {
  const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');
  for (const id of ['m-donate', 'm-announcements', 'm-appearance']) {
    assert.ok(panel.includes(`<div class="mask ap-mask" id="${id}">`), `${id} 必须带 ap-mask（毛玻璃遮罩）`);
    assert.ok(panel.slice(panel.indexOf(`id="${id}"`)).includes('class="modal ap-modal"'), `${id} 弹窗必须带 ap-modal`);
  }
  assert.match(panel, /\.mask\.ap-mask\s*\{[^}]*backdrop-filter:\s*blur\(4px\)/, 'ap-mask 应虚化后面的主窗体');
  // .ap-modal 必须排在 .modal 的 background: var(--surface) 之后，否则被普通弹窗底色覆盖（test.20 曾踩过）
  const modalBg = panel.indexOf('  .modal { width: 560px;');
  const apBg = panel.search(/  \.ap-modal \{\r?\n    background: var\(--ap-bg\);/);
  assert.ok(modalBg > 0 && apBg > modalBg, '.ap-modal 必须排在 .modal 底色规则之后');
  // 玻璃主题下的弹窗实底必须比主窗体 .panel 更不透明，才能从虚化背景中浮出来
  assert.match(panel, /html\[data-theme="glass-light"\] \{\s*--ap-bg: rgba\(255, 255, 255, \.92\)/);
  assert.match(panel, /html\[data-theme="glass-dark"\] \{\s*--ap-bg: rgba\(25, 28, 38, \.94\)/);
});

test('组合菜单「关于」区：检查更新/更新日志统一列表行，3 列轻胶囊 + 底部降噪重启 + 单行版本脚注', () => {
  const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');
  const hmenu = panel.slice(panel.indexOf('id="hmenu-pop"'), panel.indexOf('id="hmenu-ver"'));
  assert.match(hmenu, /id="hm-update"[\s\S]*?id="changelog-brief-btn"[\s\S]*?<div class="hmenu-links">[\s\S]*?id="hm-home"[\s\S]*?id="hm-feishu"[\s\S]*?id="feedback-btn"[\s\S]*?<\/div>[\s\S]*?<div class="hmenu-group hmenu-actions">[\s\S]*?id="hm-restart"/,
    '关于区应为列表行（检查更新/更新日志）+ 3 列链接轻胶囊（项目主页/飞书交流群/提交 Issue）+ 底部独立重启操作');
  assert.match(panel, /\.hmenu-links \{ display: grid; grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/, '三项外部/反馈链接应排成 3 列紧凑轻胶囊');
  assert.match(panel, /\.hmenu-links \.hmenu-item \{[\s\S]{0,120}flex-direction: row;/, '3 列轻胶囊应保持图标与短文案单排横排');
  assert.match(panel, /\.hmenu-item\.hmenu-restart \{[\s\S]{0,220}background: transparent;/, '重启按钮默认应为克制弱描边，不再使用通栏红底色块');
  assert.match(panel, /\.hmenu-item\.hmenu-restart:hover \{[\s\S]{0,120}color: var\(--hmenu-restart-hover-fg\);/, '重启按钮悬停时使用低饱和柔红提示破坏性操作');
  assert.match(panel, /class="hmenu-disclaimer"/, '底部免责声明应使用精简均衡样式');
  assert.match(panel, /const isNonRelease = isPrerelease \|\| Boolean\(b && b\.channel && b\.channel !== 'release'\) \|\| Boolean\(b && b\.dirty\);/, '正式版只留版本号，测试/开发构建同行追加短哈希');
  assert.match(panel, /withIcon\('hm-comp-mgr', I\.tune\)/);
  assert.match(panel, /withIcon\('hm-feishu', I\.feishu\)/);
});

test('会话池/选择会话/通用对话框/Google 会话槽统一 ap-mask + ap-modal 且层级递增', () => {
  const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');
  for (const id of ['m-dialog', 'm-pool', 'm-pick', 'm-google']) {
    assert.ok(panel.includes(`<div class="mask ap-mask" id="${id}">`), `${id} 必须带 ap-mask（毛玻璃遮罩，防止和主窗体融为一体）`);
    const slice = panel.slice(panel.indexOf(`id="${id}"`), panel.indexOf(`id="${id}"`) + 160);
    assert.match(slice, /class="modal ap-modal(?:\s+sm)?"/, `${id} 弹窗必须带 ap-modal（跟随主题实底）`);
    assert.match(panel, new RegExp(`#${id} \\.modal-title`), `${id} 标题栏应拉通到边并带底边`);
  }
  const zOf = (re, label) => {
    const m = panel.match(re);
    assert.ok(m, `未找到 ${label} 的 z-index`);
    return Number(m[1]);
  };
  const zMask = zOf(/\.mask\s*\{[^}]*z-index:\s*(\d+)/, '.mask');
  const zPick = zOf(/#m-pick\s*\{\s*z-index:\s*(\d+)/, '#m-pick');
  const zPool = zOf(/#m-pool\s*\{\s*z-index:\s*(\d+)/, '#m-pool');
  const zDialog = zOf(/#m-dialog\s*\{\s*z-index:\s*(\d+)/, '#m-dialog');
  const zToast = zOf(/#toast\s*\{[^}]*z-index:\s*(\d+)/, '#toast');
  assert.ok(zMask < zPick && zPick < zPool && zPool < zDialog && zDialog < zToast,
    `层级必须递增: .mask(${zMask}) < #m-pick(${zPick}) < #m-pool(${zPool}) < #m-dialog(${zDialog}) < #toast(${zToast})`);
  // 玻璃主题 .modal 规则不得覆盖 .ap-modal 的 --ap-blur
  assert.match(panel, /html\[data-theme="glass-light"\] \.modal:not\(\.ap-modal\),\s*html\[data-theme="glass-dark"\] \.modal:not\(\.ap-modal\)/);
  // 会话池槽卡使用 --ap-card-bg / --ap-card-border
  assert.match(panel, /background:var\(--ap-card-bg\);border:1px solid var\(--ap-card-border\);border-radius:10px/);
  // 会话池默认显示 5 个槽，点击「添加会话槽」可按需扩展到 9 个
  assert.match(panel, /const COOKIE_SLOT_DEFAULT = 5;/);
  assert.match(panel, /const COOKIE_SLOT_MAX = 9;/);
  assert.match(panel, /data-pool-add="1"/);
  // ESC 只关最顶层可见弹窗（避免在二级改名弹窗按 ESC 连带关掉下层会话池）
  assert.match(panel, /const top = open\.reduce\(\(best, el\) => \{\s*\r?\n\s*const z = Number\.parseInt\(getComputedStyle\(el\)\.zIndex, 10\) \|\| 0;/);
});

test('网页会话紧凑卡片与站点显隐管理弹窗（m-free-sites）：统一 ap-mask + ap-modal 且防溢出', () => {
  const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');
  assert.ok(panel.includes('<div class="mask ap-mask" id="m-free-sites">'), 'm-free-sites 必须带 ap-mask');
  const slice = panel.slice(panel.indexOf('id="m-free-sites"'), panel.indexOf('id="m-free-sites"') + 160);
  assert.match(slice, /class="modal ap-modal"/, 'm-free-sites 必须带 ap-modal（跟随主题实底）');
  assert.match(panel, /#m-free-sites \.modal-title/, 'm-free-sites 标题栏应拉通到边并带底边');
  assert.match(panel, /#free-sites-modal-list\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/, '弹窗列表需锁定单列防开关被挤出可视区');
  assert.match(panel, /\.free-acc-risk-txt\s*\{[^}]*-webkit-line-clamp:\s*2/, '豆包风控提示内层截断防第三行渗进 padding');
  assert.match(panel, /const FREE_HIDDEN_KEY = 'qd_hidden_free_sites';/, '必须保留原有显隐持久化存储键');
  assert.match(panel, /id="btn-free-manage"/, '工具栏应提供「管理显示」入口');
  assert.match(panel, /data-open-free-sites="1"/, '隐藏提示条应提供「点选管理」入口');
  assert.match(panel, /id="fs-show-all"/, '弹窗内应保留「全部显示」快捷按钮');
  // 10r 图标库同步的 10 个可见网页会话站点图标均须存在且与 PROD_ICONS 逐字节一致
  const mIcons = panel.match(/const PROD_ICONS = (\{.*?\});/);
  assert.ok(mIcons, '未找到 PROD_ICONS');
  const icons = JSON.parse(mIcons[1]);
  for (const id of ['tokenharbor', 'xiaomi-mimo', 'deepseek', 'crowllm', 'modelscope', 'river', 'longcat', 'doubao', 'lingxi', 'meoo']) {
    const file = path.join(ROOT, 'src/assets/providers', `${id}.png`);
    assert.ok(fs.existsSync(file), `缺少网页会话站点图标文件: ${id}.png`);
    const expected = 'data:image/png;base64,' + fs.readFileSync(file).toString('base64');
    assert.equal(icons[id], expected, `PROD_ICONS.${id} 与 src/assets/providers/${id}.png 不一致`);
  }
  // 小浣熊独立产品线图标仍须在场（自身导航/卡片使用）
  assert.ok(icons.xiaohuanxiong, 'PROD_ICONS.xiaohuanxiong 仍需保留供独立产品线使用');
  assert.match(panel, /prodIconImg\(site\.provider \|\| site\.id, 'free-card-ico'\)/, '网页会话卡片标题应渲染站点图标');
  assert.match(panel, /\.free-grid\s*\{[^}]*align-items:\s*stretch/, '网页会话同行卡片应按最高高度对齐');
  assert.match(panel, /\.free-acc-list\.is-multi\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/, '超过 2 个账号时应切为 2×2 紧凑网格');
  assert.match(panel, /rows\.length > 2 \? 'free-acc-list is-multi' : 'free-acc-list'/);
  // 拖动排序与主页面双向关联（复用 qd_free_site_order + 键盘排序 + 不丢失隐藏/子集外站点顺序）
  assert.match(panel, /const FREE_ORDER_KEY = 'qd_free_site_order';/, '必须复用原有排序持久化存储键');
  assert.match(panel, /function moveFreeSiteOrder\(/, '主页面与管理弹窗应共用排序变更 helper');
  assert.match(panel, /function syncFreeOrderViews\(/, '排序后应双向同步主页面与弹窗视图');
  assert.match(panel, /data-free-site-row="/, '弹窗行应带拖动标识');
  assert.match(panel, /data-free-site-grip="/, '弹窗行应提供独立拖动把手与键盘排序焦点');
  assert.match(panel, /id="free-sites-live"/, '弹窗应提供 aria-live 排序播报区域');
  assert.match(panel, /onReorder:\s*\(drag,\s*targetId,\s*before\)\s*=>\s*\{\s*if \(!moveFreeSiteOrder\(drag\.id,\s*targetId,\s*before\)\) return;\s*syncFreeOrderViews\(\);/, '主页面拖拽应尊重 before/after 并反向同步弹窗');
});

test('产品线开关方案 B（#m-comp-mgr + #m-comp-onboard）：ap-mask/ap-modal、独立开关与拖拽把手、统一网页会话', () => {
  const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');
  for (const id of ['m-comp-mgr', 'm-comp-onboard']) {
    assert.ok(panel.includes(`<div class="mask ap-mask" id="${id}">`), `${id} 必须带 ap-mask`);
    const slice = panel.slice(panel.indexOf(`id="${id}"`), panel.indexOf(`id="${id}"`) + 180);
    assert.match(slice, /class="modal ap-modal"/, `${id} 必须带 ap-modal`);
    assert.match(panel, new RegExp(`#${id} \\.modal-title`), `${id} 标题栏应拉通到边并带底边`);
  }
  assert.match(panel, /#m-comp-mgr \.modal,\s*#m-comp-onboard \.modal\s*\{[^}]*width:\s*min\(820px,/, '弹窗宽度应采用方案 B 的大尺寸居中规格');
  assert.match(panel, /id="btn-comp-mgr-open"/, '设置页应提供独立弹窗入口按钮');
  assert.match(panel, /id="cm-search"/, '管理弹窗应提供搜索框');
  assert.match(panel, /data-cm-filter="checkin"/, '管理弹窗应提供筛选胶囊');
  assert.match(panel, /id="cm-enable-all"/, '管理弹窗应提供全部开启按钮');
  assert.match(panel, /id="cm-reset-default"/, '管理弹窗应提供恢复默认按钮');
  assert.match(panel, /data-drag-comp-mgr="/, '拖拽把手应独立于开关');
  assert.match(panel, /data-comp-mgr-toggle="/, '显隐开关应独立于拖拽把手');
  assert.match(panel, /function updateCompMgrCardInPlace\(/, '切换开关应原地更新单卡不丢滚动位置');
  // 统一网页会话文案（不再显示旧称「账号会话」）
  assert.match(panel, /\{ id: 'free', label: '网页会话' \}/, 'COMPONENTS 中 free 标签应为「网页会话」');
  assert.match(panel, /<button data-view="free" title="网页会话">/, '导航标题应为「网页会话」');
  assert.match(panel, /data-am-tab="web"><span data-i18n="网页会话">网页会话<\/span>/, '10Router 账号管理弹窗标签应为「网页会话」');
  assert.ok(!/避免首次安装时 17 个入口铺满面板/.test(panel), '首次引导文案不应再停在旧表述');
  // 既有持久化契约不得破坏
  assert.match(panel, /const HIDDEN_COMP_KEY = 'qd_hidden_components';/);
  assert.match(panel, /const COMP_ORDER_KEY = 'qd_comp_order';/);
  assert.match(panel, /const ONBOARD_KEY = 'qd_comp_onboarded';/);
  // QwenWork 双款图标须覆盖 glass-light / glass-dark / gruvbox / nord / dracula 全部 9 套主题
  assert.match(panel, /html\[data-theme="glass-light"\] \.qw-icon-light,/);
  assert.match(panel, /html\[data-theme="glass-dark"\] \.qw-icon-dark\s*\{/);
});

test('仪表盘总览方案 A：标题旁小胶囊 + 顶栏去重 + 按内容配宽 3 列紧凑分格（无冗余进度条）', () => {
  const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');
  // 标题旁小胶囊在场，仪表盘页隐藏顶栏重复的 #sched / .head-sep
  assert.match(panel, /id="dash-sched"/);
  assert.match(panel, /<body data-view="dash">/);
  assert.match(panel, /document\.body\.dataset\.view = state\.view;/);
  assert.match(panel, /body\[data-view="dash"\] \.sched-chip,\s*body\[data-view="dash"\] \.head-sep \{ display: none; \}/);
  // 方案 A：中间列按内容自适应宽度、百分比紧跟数值，不再强行三等分甩空中间
  assert.match(panel, /\.dash-panel \.kpis \{ display: grid; grid-template-columns: minmax\(0, 1\.25fr\) auto minmax\(0, 1\.35fr\);/);
  assert.match(panel, /\.dash-panel \.kpi-claim \.kpi-head \{ justify-content: flex-start; gap: 7px; \}/);
  // 按 #3141 拍板，总览内不再渲染重复进度条
  assert.ok(!/\.dash-meter/.test(panel), '总览卡片不应再保留与下方产品卡重复的进度条');
  // 右侧 5 个按钮顺序与 ID 兼容
  const tb = panel.slice(panel.indexOf('id="view-dash"'), panel.indexOf('id="kpis"'));
  assert.match(tb, /id="btn-checkin-all"[\s\S]*?id="btn-add-dash"[\s\S]*?id="btn-dash-comp-manage"[\s\S]*?id="btn-import-dash"[\s\S]*?id="btn-export-dash"/);
});

test('10Router 账号管理弹窗方案 B：ap-mask/ap-modal、紧凑清单表格、分段 Tab 与保留未显示渠道配置', () => {
  const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');
  // 迁入 ap-mask + ap-modal 且标题拉通
  assert.ok(panel.includes('<div class="mask ap-mask" id="m-am">'), 'm-am 必须带 ap-mask');
  const slice = panel.slice(panel.indexOf('id="m-am"'), panel.indexOf('id="m-am"') + 180);
  assert.match(slice, /class="modal ap-modal"/, 'm-am 必须带 ap-modal');
  assert.match(panel, /#m-am \.modal-title/, 'm-am 标题栏应拉通到边并带底边');
  assert.match(panel, /#m-am \.modal\s*\{[^}]*width:\s*min\(720px,/, 'm-am 宽度应为方案 B 的 720px 居中规格');
  // 固定头尾 + 分段 Tab + 密码状态胶囊 + 紧凑矩阵表格 + 筛选胶囊
  assert.match(panel, /data-am-tab="sync"/);
  assert.match(panel, /data-am-tab="web"/);
  assert.match(panel, /id="am-pw-chip"/);
  assert.match(panel, /hasAdminPassword/, '密码胶囊应读取后端真实的 hasAdminPassword');
  assert.match(panel, /#am-pw::placeholder\s*\{[^}]*font-family:\s*-apple-system/, '密码框 placeholder 需复位无衬线字体防中文过宽截断');
  assert.match(panel, /#am-sync \.lbl\s*\{\s*color:\s*inherit;\s*\}/, '主按钮文字需继承 --btn-fg，避免被全局 .lbl 的灰字覆盖');
  assert.match(panel, /class="am-tbl-wrap"><table class="am-tbl">/);
  assert.match(panel, /data-am-filter="/);
  assert.match(panel, /orderedFreeSites\(state\.cookieSites\.filter/, '网页会话 Tab 应保持与主页面一致的排序');
  // 陈旧副标已移除、额度卡与连接标签均已包 T()
  assert.ok(!/把本机 Qoder \/ WorkBuddy \/ ZCode 账号推为 10Router 上游连接。/.test(panel), '陈旧顶部副标应已移除');
  assert.match(panel, /T\('额度卡'\)/);
  assert.match(panel, /T\('账号连接'\)/);
  // 提取真实 AM_CHANNELS 与 buildAmSavePayload 在沙箱中核验「保留未显示渠道配置」不回归
  const chMatch = panel.match(/const AM_CHANNELS = \[[\s\S]*?\n\];/);
  const fnMatch = panel.match(/function buildAmSavePayload\(cfg, visibleChannels, draft\) \{[\s\S]*?\n\}/);
  assert.ok(chMatch && fnMatch, '未找到 AM_CHANNELS 或 buildAmSavePayload');
  const ctx = vm.createContext({ Set });
  vm.runInContext(`${chMatch[0]}\n${fnMatch[0]}\nglobalThis.__run = (cfg, visIds, pushIds, syncIds) => {\n  const vis = AM_CHANNELS.filter(c => visIds.includes(c.provider));\n  return buildAmSavePayload(cfg, vis, { push: new Set(pushIds), sync: new Set(syncIds) });\n};`, ctx);
  // 用例 1：qwenwork / deepseek / workbuddy-intl 当前暂无账号未渲染，但原配置里有它们
  const res1 = ctx.__run(
    {
      accountSync: { enabled: false, providers: ['qoder', 'qwenwork', 'workbuddy'] },
      quotaPushDisabledProviders: ['minimax-global', 'tokenharbor'],
    },
    ['qoder', 'workbuddy', 'tokenharbor'],
    [],          // 把可见的 qoder/tokenharbor 额度卡全取消
    ['qoder'],   // 只保留可见的 qoder 连接，取消 workbuddy 连接
  );
  assert.equal(res1.accountSyncEnabled, false, '应保留 accountSync.enabled=false 原值，不得硬写回 true');
  assert.ok(res1.accountSyncProviders.includes('qwenwork'), '未显示的 qwenwork 同步白名单不得被静默移除');
  assert.ok(res1.accountSyncProviders.includes('qoder'), '可见且勾选的 qoder 应保留');
  assert.ok(!res1.accountSyncProviders.includes('workbuddy'), '可见且取消勾选的 workbuddy 应移除');
  assert.ok(res1.quotaPushDisabledProviders.includes('minimax-global'), '未显示且原已排除的 minimax-global 应保留排除');
  assert.ok(!res1.quotaPushDisabledProviders.includes('deepseek'), '未显示且原未排除的 deepseek 不得被误加入排除列表');
  assert.ok(res1.quotaPushDisabledProviders.includes('qoder'), '可见且取消勾选的 qoder 应加入排除列表');
  assert.ok(res1.quotaPushDisabledProviders.includes('tokenharbor'), '可见且取消勾选的 tokenharbor 应加入排除列表');
  assert.ok(res1.quotaPushDisabledProviders.includes('workbuddy-intl'), 'pushable:false 渠道即使未显示也恒排除');
  // 用例 2：原 accountSync.providers 为空数组（表示全部候选渠道）时，局部保存不静默丢弃未显示的 syncable 渠道
  const res2 = ctx.__run(
    { accountSync: { enabled: true, providers: [] }, quotaPushDisabledProviders: [] },
    ['qoder'],
    ['qoder'],
    ['qoder'],
  );
  assert.ok(res2.accountSyncProviders.includes('workbuddy'), '空数组迁移时应保留未显示的 syncable 渠道 workbuddy');
  assert.ok(res2.accountSyncProviders.includes('qwenwork'), '空数组迁移时应保留未显示的 syncable 渠道 qwenwork');
  assert.ok(!res2.accountSyncProviders.includes('deepseek'), '非 syncable 渠道 deepseek 不应进连接同步白名单');
  assert.ok(!res2.quotaPushDisabledProviders.includes('deepseek'), '未显示且原未排除的 deepseek 不得被误排除');
  // ZCode 已下线，不再出现在 AM_CHANNELS，计数自动减 1；旧配置残留 zcode 不报错且不误伤其他渠道
  const chList = vm.runInContext('AM_CHANNELS.map(c => c.provider)', ctx);
  assert.ok(!chList.includes('zcode'), 'AM_CHANNELS 不应再包含已下线的 zcode');
  const res3 = ctx.__run(
    { accountSync: { enabled: true, providers: ['zcode', 'qoder'] }, quotaPushDisabledProviders: ['zcode'] },
    ['qoder'],
    ['qoder'],
    ['qoder'],
  );
  assert.ok(res3.accountSyncProviders.includes('qoder'), '残留 zcode 不应影响其他渠道保存');
});

test('多积分段卡片分段式展示、无明细积分条兜底、灵犀 3 账号对齐排版', () => {
  const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');
  // 1. 左侧「剩余 X 积分」防折行成竖排两行
  assert.match(panel, /\.credit\s*\{[^}]*white-space:\s*nowrap;[^}]*flex-shrink:\s*0;/);
  // 2. 非紧凑多积分段（LobsterAI / Loomy / ZCode）改为分段标签 + 分段进度条，去冗余文案
  assert.match(panel, /\.credit-segs\s*\{/);
  assert.match(panel, /\.credit-seg\s*\{/);
  assert.match(panel, /function shortPartName\(/);
  assert.match(panel, /const SHORT_PART_LABELS = \{/);
  assert.match(panel, /const isStatusOnlyPart = \(x\) => a\.product === 'lobsterai'/);
  // 3. 办公小浣熊等 parts: [] 且 used: 0 时必须仍能渲染可见进度条
  assert.match(panel, /const activeParts = parts\.filter\(\(x\) => x\.remaining > 0\);/);
  assert.match(panel, /const remRatio = Math\.max\(0, Math\.min\(1, rem \/ total\)\);/);
  // 4. 网页会话 3+ 账号保持纯双列等宽紧凑 2 行（奇数末项不跨列），统一精简前缀与连签文案
  assert.match(panel, /\.free-acc-list\.is-multi \.free-acc-meta\s*\{[^}]*flex-wrap:\s*wrap;/);
  assert.ok(!/\.free-acc-list\.is-multi > \.free-acc-row:last-child:nth-child\(odd\)/.test(panel), '奇数末项不应跨列通栏，须与首行等宽');
  assert.match(panel, /const isCompactSlot = rows\.length > 2;/);
  assert.match(panel, /T\('已领·\{n\}天', \{ n: streakMatch\[1\] \}\)/);
  // 5. 提取 creditHtml 实跑三类边界数据（LobsterAI / 办公小浣熊满额、部分、耗尽）
  const fnMatch = panel.match(/function creditHtml\(a\) \{[\s\S]*?\nconst CREDIT_LINE_CUR_BADGE =/);
  assert.ok(fnMatch, '未找到 creditHtml');
  const code = fnMatch[0].replace(/\nconst CREDIT_LINE_CUR_BADGE =$/, '\nconst CREDIT_LINE_CUR_BADGE = new Set(["qwenwork", "autoclaw"]);');
  const ctx = vm.createContext({
    state: { quotas: {} },
    T: (s) => s,
    esc: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    fmtNum: (n) => Number(n).toLocaleString('en-US'),
    fmtTime: (iso) => String(iso || '').slice(0, 16).replace('T', ' '),
    localDayKeyOf: (iso) => String(iso || '').slice(0, 10),
    isClientCurrent: () => false,
    CLIENT_LABEL: {},
    I: { credit: '<svg></svg>' },
    Map, Set, Array, Number, Math, String, RegExp, Date,
  });
  vm.runInContext(code, ctx);
  // LobsterAI #187
  ctx.state.quotas.lb1 = {
    unit: '积分', plan: '免费', total: 13105.07, used: 0, remaining: 13105.07, exceeded: false, empty: false,
    parts: [
      { name: '免费积分', total: 300, used: 300, remaining: 0, expiresAt: '2026-12-21T15:59:59.000Z', recurring: false, unit: '积分' },
      { name: '奖励积分（签到/邀请）', total: 13400, used: 294.93, remaining: 13105.07, expiresAt: null, recurring: false, unit: '积分' },
      { name: '每日签到', total: 100, used: 0, remaining: 100, expiresAt: null, recurring: true, unit: '积分' },
    ],
  };
  const lbHtml = vm.runInContext('creditHtml({ id: "lb1", product: "lobsterai" })', ctx);
  assert.match(lbHtml, /class="credit-segs"/, 'LobsterAI 应渲染分段标签容器');
  assert.match(lbHtml, />免费<[\s\S]*?>0<\/b><i>\/300<\/i>/, 'LobsterAI 免费段应精简为「免费」');
  assert.match(lbHtml, />奖励<[\s\S]*?>13,105\.07<\/b><i>\/13,400<\/i>/, 'LobsterAI 奖励段应精简为「奖励」');
  assert.match(lbHtml, /is-checkin[\s\S]*?>签到</, 'LobsterAI 签到应独立为签到状态段');
  assert.ok(!lbHtml.includes('免费 · 免费积分'), '不得再重复出现「免费 · 免费积分」');
  assert.match(lbHtml, /class="seg"/, 'LobsterAI 分段进度条应有有效段');
  assert.match(lbHtml, /class="seg used"/, 'LobsterAI 已耗部分应渲染灰尾段');
  // 办公小浣熊：满额 (used===0, parts:[]) / 部分已用 / 已耗尽
  ctx.state.quotas.xhxFull = { total: 13300, used: 0, remaining: 13300, parts: [] };
  const xhxFull = vm.runInContext('creditHtml({ id: "xhxFull", product: "xiaohuanxiong" })', ctx);
  assert.match(xhxFull, /class="seg" style="flex:1\.0000 1 0"/, '小浣熊满额时必须显示 100% 可见绿条');
  assert.ok(!xhxFull.includes('seg used'), '小浣熊满额时不应出现灰尾段');
  ctx.state.quotas.xhxPart = { total: 13300, used: 3300, remaining: 10000, parts: [] };
  const xhxPart = vm.runInContext('creditHtml({ id: "xhxPart", product: "xiaohuanxiong" })', ctx);
  assert.match(xhxPart, /class="seg" style="flex:0\.7519 1 0"/, '小浣熊部分已用时必须渲染剩余绿段');
  assert.match(xhxPart, /class="seg used" style="flex:0\.2481 1 0"/, '小浣熊部分已用时必须渲染已用灰段');
  ctx.state.quotas.xhxZero = { total: 13300, used: 13300, remaining: 0, parts: [] };
  const xhxZero = vm.runInContext('creditHtml({ id: "xhxZero", product: "xiaohuanxiong" })', ctx);
  assert.ok(!xhxZero.includes('class="seg"'), '小浣熊已耗尽时不应有绿段');
  assert.match(xhxZero, /class="seg used" style="flex:1\.0000 1 0"/, '小浣熊已耗尽时必须显示 100% 灰条');
  // ZCode 多槽位 Token：大数压缩为 M/K，满额不重复 /tot，完整精确值保留在 title
  ctx.state.quotas.zc1 = {
    unit: 'Token', plan: 'ZCode Start Plan', total: 8000000, used: 39559, remaining: 7960441, exceeded: false, empty: false,
    parts: [
      { name: 'GLM-5.4', total: 3000000, used: 39559, remaining: 2960441, expiresAt: '2027-01-01T15:59:59.000Z', recurring: false, unit: 'Token' },
      { name: 'GLM-5.3-Flash', total: 5000000, used: 0, remaining: 5000000, expiresAt: '2027-01-01T15:59:59.000Z', recurring: false, unit: 'Token' },
    ],
  };
  const zcHtml = vm.runInContext('creditHtml({ id: "zc1", product: "zcode" })', ctx);
  assert.match(zcHtml, />GLM-5\.4<[\s\S]*?>2\.96M<\/b><i>\/3M<\/i>/, 'ZCode 消耗槽应精简为 2.96M/3M');
  assert.match(zcHtml, />GLM-5\.3-Flash<[\s\S]*?>5M<\/b>/, 'ZCode 满额槽应精简为 5M');
  assert.ok(!zcHtml.includes('5M</b><i>/5M'), 'ZCode 满额槽不应冗余重复 /5M');
  assert.ok(zcHtml.includes('2,960,441/3,000,000 Token'), 'ZCode 悬停 title 应保留精确数值');
});
