#!/usr/bin/env node
/**
 * 反重力额度卡「官方环形百分比」DOM 桩（零依赖）：
 * 从 src/panel.html 抽真实内联脚本，在 vm 里跑五个账号的真实 renderProd / creditHtml，
 * 核对优化后布局：账号两列并排、桶卡 2×2，左列上下放「模型·周期 + 重置时间」（常规流不重叠），
 * 右列放「SVG 圆环 + 三态彩色百分比」（≥70 绿 / 0<p<70 橙 / 0% 置灰并隐去圆点留空轨）；
 * 完整桶名进 title，族零传染/缺桶 0% 逻辑保留。出口码 0 + stdout 含 ANTIGRAVITY COMPACT OK。
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const NOW = Date.parse('2026-12-02T11:00:00.000Z');  // 北京 12-02 19:00，避开东八区日界
const origNow = Date.now;
Date.now = () => NOW;
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'src', 'panel.html'), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
if (!scripts.length) { console.error('COMPACT FAIL: panel.html 没有内联脚本'); process.exit(1); }

const fails = [];
const check = (cond, msg) => { if (!cond) fails.push(msg); };

const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
const elements = new Map();
function makeElement(id) {
  const classes = new Set();
  const el = {
    id, tagName: 'DIV', children: [], listeners: {}, _innerHTML: '', textContent: '', value: '', checked: false,
    disabled: false, hidden: false, src: '', alt: '', title: '', placeholder: '', type: '', multiple: false, dataset: {},
    style: new Proxy({}, { get: () => '', set: () => true }),
    classList: { add(c) { classes.add(c); }, remove(c) { classes.delete(c); }, contains(c) { return classes.has(c); },
      toggle(c, on) { if (on === undefined) on = !classes.has(c); on ? classes.add(c) : classes.delete(c); return on; } },
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }, removeEventListener() {}, dispatchEvent() { return true; },
    setAttribute() {}, getAttribute() { return null; }, hasAttribute() { return false; }, removeAttribute() {},
    appendChild(c) { this.children.push(c); return c; }, removeChild() {}, remove() {}, insertAdjacentHTML() {},
    focus() {}, blur() {}, click() {}, reset() {}, scrollIntoView() {}, querySelector() { return null; }, querySelectorAll() { return []; },
    closest() { return null; }, getBoundingClientRect() { return { width: 0, height: 0, top: 0, left: 0 }; }, contains() { return false; }, select() {},
    options: [], selectedOptions: [], _classes: classes,
  };
  Object.defineProperty(el, 'innerHTML', { get() { return this._innerHTML || ''; }, set(v) { this._innerHTML = String(v); } });
  return el;
}
const elemFor = (id) => { if (!elements.has(id)) elements.set(id, makeElement(id)); return elements.get(id); };
const document = {
  getElementById(id) { return ids.has(id) ? elemFor(id) : null; },
  querySelector(sel) { const m = /^#([\w-]+)$/.exec(sel); return m && ids.has(m[1]) ? elemFor(m[1]) : makeElement('sel:' + sel); },
  querySelectorAll() { return []; }, createElement(tag) { const el = makeElement('created-' + tag); el.tagName = String(tag).toUpperCase(); return el; },
  createTextNode(t) { return { textContent: t }; }, addEventListener() {}, removeEventListener() {},
  body: makeElement('body'), documentElement: makeElement('html'), head: makeElement('head'), hidden: false, title: '', cookie: '',
};
const sandbox = {
  console: { log() {}, warn() {}, error() {}, info() {}, debug() {}, table() {}, group() {} }, document,
  Date: class extends Date { constructor(...args) { super(...args); } static now() { return NOW; } },
  fetch: async () => ({ ok: false, status: 503, headers: new Map(), json: async () => ({}), text: async () => '' }),
  localStorage: { getItem(k) { return ({ qd_hidden_components: '[]', qd_comp_onboarded: '1' })[k] ?? null; }, setItem() {}, removeItem() {}, clear() {}, key() { return null; }, get length() { return 0; } },
  sessionStorage: { getItem() { return null; }, setItem() {}, removeItem() {}, clear() {}, key() { return null; }, get length() { return 0; } },
  location: { href: 'http://127.0.0.1:47860/', origin: 'http://127.0.0.1:47860', protocol: 'http:', host: '127.0.0.1:47860',
    hostname: '127.0.0.1', port: '47860', search: '', pathname: '/', hash: '', reload() {}, assign() {}, replace() {} },
  history: { back() {}, forward() {}, pushState() {}, replaceState() {}, state: null },
  navigator: { clipboard: { writeText: async () => {} }, userAgent: 'stub', platform: 'stub', language: 'zh', onLine: true },
  alert() {}, confirm() { return true; }, prompt() { return null; }, open() { return null; }, close() {}, scroll() {}, scrollTo() {},
  matchMedia: undefined, URL, Blob, Event, CustomEvent: Event, AbortController, AbortSignal: globalThis.AbortSignal,
  NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 }, FormData: class {}, requestAnimationFrame: (fn) => setTimeout(fn, 16), cancelAnimationFrame: clearTimeout,
  getComputedStyle: () => ({ getPropertyValue() { return ''; } }), setTimeout, clearTimeout,
  setInterval: () => 0, clearInterval: () => {},
  queueMicrotask, performance: { now: () => Date.now() }, crypto: globalThis.crypto, structuredClone, TextEncoder, TextDecoder,
  addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
};
sandbox.window = sandbox; sandbox.globalThis = sandbox; sandbox.self = sandbox;
const ctx = vm.createContext(sandbox);
for (const s of scripts) vm.runInContext(s, ctx, { filename: 'panel.html' });
const evalIn = (expr) => vm.runInContext(expr, ctx, { filename: 'compact-assert' });

const accounts = [
  ['ag-dev', '.dev', [100, 100, 100, 100], 'acctPro'],
  ['ag-cn', '余师洋', [100, 100, 100, 100], null],
  ['ag-ai', '.ai', [100, 0, 0, 0], 'quotaTrial'],  // 12-04 截图实况：Gemini·每周真 0 → 同族 Gemini·5h 强制 0；Claude 族真 0 保留显示
  ['ag-mid', '.mid', [85.35, 59.17, 100, 100], null],  // 圆环与百分比数字按三态着色（≥70 绿 / 0<p<70 橙 / 0% 置灰）
  ['ag-partial', '.partial', [100, 26.57], 'partial'],  // Trial/免费号上游只回 Gemini 两桶：缺的 Claude 两格直接隐藏，不再补 0% 占位
];
const names = ['Gemini Models · 5 小时窗口', 'Gemini Models · 每周窗口', 'Claude and GPT models · 5 小时窗口', 'Claude and GPT models · 每周窗口'];
const shortNames = ['Gemini · 5h', 'Gemini · 每周', 'Claude · GPT · 5h', 'Claude · 每周'];
const resetAt = ['2026-12-02T13:00:00.000Z', '2026-12-09T11:00:00.000Z', '2026-12-02T13:00:00.000Z', '2026-12-02T22:46:00.000Z'].map((x) => new Date(x).toISOString());
for (const [id, name, pcts, kind] of accounts) {
  const parts = (kind === 'partial' ? names.slice(0, 2) : names).map((n, i) => ({ name: n, remainingPercentage: pcts[i], resetAt: resetAt[i], recurring: true }));
  // 套餐徽章三条数据路径：ag-dev 用账号字段 agTier（额度未回来时回退）；
  // ag-ai 用本轮额度返回的 planLabel/isTrial（优先且最新，带 trial 样式）；ag-cn 两边都没有 → 不渲染
  const acct = `state.accounts.push({ id: '${id}', provider: 'antigravity', product: 'antigravity', name: '${name}', email: '${name}@gmail.com', token: '', meta: {}${id === 'ag-dev' ? ", agTier: 'Pro'" : ''} }); true`;
  evalIn(acct);
  const q = { parts, total: 0, remaining: 0, remainingPercentage: pcts[0] };
  if (id === 'ag-ai') { q.planLabel = 'Pro · Trial'; q.isTrial = true; q.plan = 'Google AI Pro · Trial'; }
  evalIn(`state.quotas[${JSON.stringify(id)}] = ${JSON.stringify(q)}; true`);
}
evalIn(`state.status = { todayDone: {}, todayByProduct: {}, currentUid: {} };
  state.view = 'antigravity'; state.region = ''; state.busy = {}; state.loadErrors = {};`);

evalIn('render(); true');
const listHtml = elemFor('list')._innerHTML;
check(elemFor('list').classList.contains('ag-list'), '反重力列表容器没拿到 ag-list');
const cards = listHtml.split('<div class="card"').slice(1);
check(cards.length === accounts.length, `反重力页应渲染 ${accounts.length} 张卡，实际 ${cards.length} 张`);

const tier = (p) => (p <= 0 ? 'zero' : p >= 70 ? 'hi' : 'mid');
for (const [idx, [id, name, pcts, kind]] of accounts.entries()) {
  const partial = kind === 'partial';
  const card = cards[idx] || '';
  check(card.includes(`data-id="${id}"`), `第 ${idx + 1} 张卡不是 ${id}`);
  check(card.includes(`>${name}<`) || card.includes(name), `${name} 账号名未渲染`);
  check(/<div class="ag-grid" data-cells="\d+">/.test(card), `${name} 未使用 ag-grid 小卡行（缺 data-cells 计数）`);
  const expectedCells = partial ? 2 : 4;
  check((card.match(/class="ag-cell(?:\s+is-zero)?"/g) || []).length === expectedCells, `${name} 的 ag-cell 不是 ${expectedCells} 个（缺桶应隐藏不补 0%）`);
  check(card.includes(`data-cells="${expectedCells}"`), `${name} 的 data-cells 计数不是 ${expectedCells}`);
  const cells = card.split(/<div class="ag-cell(?:\s+is-zero)?">/).slice(1);
  const rawCells = card.match(/<div class="ag-cell(?:\s+is-zero)?">/g) || [];
  for (let i = 0; i < 4; i++) {
    const cell = cells[i] || '';
    const rawOpen = rawCells[i] || '';
    if (partial && i >= 2) {
      // 01-01 定稿：上游没下发该窗口 → 整格隐藏，不再有 0% 占位卡
      check(!rawOpen && !cell, `${name} 第 ${i + 1} 个缺桶应整格隐藏，实际仍渲染`);
      continue;
    }
    check(cell.includes(shortNames[i]) || cell.includes(names[i]), `${name} 第 ${i + 1} 桶缺短名`);
    check(cell.includes(names[i]), `${name} 第 ${i + 1} 桶完整名未进 title`);
    const p = pcts[i] ?? 0;
    // 12-04 test.15 定稿：大字百分比统一正文黑（.tr-q-val 无 hi/mid/low 上色类），
    // 颜色只留给水位条（三档配色不变）；族零传染后显示值与水位条都按 0 算（low 红）
    const expected = (pcts[i] === undefined && partial) ? 0 : p;
    const famIdx = i < 2 ? 0 : 1;
    const shown = (id === 'ag-ai' && i === 0) ? 0 : expected;  // ag-ai 每周真 0 → 同族 5h 被传染为 0
    const shownCls = tier(shown);
    // 12-07 优化版：左列 ag-info（模型名+重置行）与右列 tr-ring（SVG 圆环+彩色百分比）并排不重叠
    check(/<div class="ag-info"/.test(cell), `${name} 第 ${i + 1} 桶缺左列 ag-info 容器`);
    check(/<span class="tr-ring/.test(cell), `${name} 第 ${i + 1} 桶缺 SVG 圆环`);
    check(/<svg viewBox="0 0 18 18"/.test(cell), `${name} 第 ${i + 1} 桶圆环不是 SVG`);
    check(new RegExp('class="ring-fg ' + shownCls + '"').test(cell), `${name} 第 ${i + 1} 桶圆环分档不对（应 ${shownCls}）`);
    const circumference = 2 * Math.PI * 6.5;
    const expectedDash = (circumference * shown / 100).toFixed(2);
    check(cell.includes('stroke-dasharray="' + expectedDash + ' ' + circumference.toFixed(2) + '"'), `${name} 第 ${i + 1} 桶圆环弧长不对（应 ${expectedDash}/${circumference.toFixed(2)}）`);
    check(cell.includes('<span class="ring-val ' + shownCls + '">' + String(shown) + '%</span>'), `${name} 第 ${i + 1} 桶环形百分比数值或分档类不对（应为 ${shownCls} ${shown}%）`);
    if (shown === 0) {
      check(rawOpen.includes('is-zero'), `${name} 第 ${i + 1} 桶 0% 桶卡容器未标 is-zero 置灰`);
      check(cell.includes('class="tr-ring is-zero"'), `${name} 第 ${i + 1} 桶 0% 未标 is-zero`);
    } else {
      check(!rawOpen.includes('is-zero'), `${name} 第 ${i + 1} 桶非 0% 不应标 is-zero`);
    }
    // 12-04 test.16：重置行每桶必有，绝不留白——被传染显「随每周窗口重置恢复」，
    // 正常显倒计时，其余（含缺桶占位）显「暂无重置信息」灰字
    check(/<div class="tr-reset/.test(cell), `${name} 第 ${i + 1} 桶缺重置行（0% 也不能空着）`);
    if (id === 'ag-ai' && i === 0) {
      check(cell.includes('随每周窗口重置恢复'), '.ai 被族零传染的 5h 桶没显示「随每周窗口重置恢复」');
      check(!cell.includes('后重置'), '.ai 被传染桶不该残留自己的倒计时');
    }
  }
  check(card.includes('2 小时 后重置') || id === 'ag-ai', `${name} 缺 5h 倒计时`);
  if (!partial) check(card.includes('7 天 后重置'), `${name} 缺每周倒计时`);
  if (id === 'ag-ai') {
    // 12-04 test.15：每周真 0（数据在、值为 0）→ 同族 5h 显示 0%；
    // test.16：被传染桶改显「随每周窗口重置恢复」，每周桶自己的倒计时保留；
    // 12-07 置灰规则：0% 整体置灰（ring-val.zero），不再用红色
    check(card.includes('ring-val zero">0%</span>'), '.ai 族零传染后 5h 桶没显示灰色 0%');
    check(card.includes('随每周窗口重置恢复'), '.ai 缺「随每周窗口重置恢复」行');
  }
  check(card.includes('data-act="quota"'), `${name} 的手动刷新按钮丢了`);
  check(card.includes('data-act="del"'), `${name} 的删除按钮丢了`);
  // 套餐徽章：ag-dev 走账号字段回退（额度未回来也显示）；ag-ai 走额度 planLabel 优先且带 trial 样式；ag-cn 无档位不渲染
  if (id === 'ag-dev') check(/class="ag-tier"[^>]*>Pro<\/span>/.test(card), `${name} 缺套餐徽标（账号字段回退路径）`);
  if (id === 'ag-ai') check(/class="ag-tier trial"[^>]*title="[^"]*"[^>]*>Pro · Trial<\/span>/.test(card), `${name} 缺 Pro · Trial 试用徽标（额度字段优先路径）`);
  if (id === 'ag-cn') check(!card.includes('ag-tier'), `${name} 无档位时不应渲染徽标`);
  // 00:14 反馈：凭据状态用呼吸灯小圆点（.dot.on.pulse），文字进 title
  check(/class="dot on( probe-warn)? pulse"/.test(card), `${name} 标题行缺凭据状态呼吸灯`);
  check(/class="dot on( probe-warn)? pulse" style="width:8px;height:8px" title="[^"]+"/.test(card), `${name} 凭据呼吸灯缺悬停说明`);
  // 12-04 定稿：账号卡硬两列并排（固定 2 列，≤900px 降级单列）+ 凭据状态呼吸灯；meta 右列不占宽
  check(/\.list\.ag-list\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/.test(html), '账号卡硬两列（固定 2 列）不在样式表');
  check(/@media \(max-width: 900px\)\s*\{\s*\.list\.ag-list\s*\{[^}]*grid-template-columns:\s*1fr/.test(html), '窄窗（≤900px）降级单列不在样式表');
  check(/\.ag-list \.card > \.meta \.mi\.right\s*\{\s*display:\s*none/.test(html), 'meta 右列（凭据状态行）未在极简行隐藏');

}

// 产品页顶部统计：反重力不是积分单位，应显示「有效套餐 5 / 5」而不是「剩余积分 -」
check(elemFor('s-credits-label').textContent === '有效套餐', '反重力页顶部统计标题应为「有效套餐」，实际：' + elemFor('s-credits-label').textContent);
check(elemFor('s-credits').textContent === '5 / 5', '反重力页顶部有效套餐计数应为 5 / 5，实际：' + elemFor('s-credits').textContent);

// 仪表盘卡片：反重力只监控 5h/每周窗口百分比，不得套用 ZCode「活动领取：手动领取，或在标签页开自动轮询」
evalIn(`state.accounts.push({ id: 'zc1', provider: 'zcode', product: 'zcode', name: 'Z', token: '', meta: {} });
  state.quotas.zc1 = { total: 100, remaining: 80, parts: [] };
  state.view = 'dash'; render(); true`);
const prodsHtml = elemFor('prods')._innerHTML || '';
const agDashCard = (prodsHtml.split('data-view="antigravity"')[1] || '').split('<div class="prodcard"')[0] || '';
const zcDashCard = (prodsHtml.split('data-view="zcode"')[1] || '').split('<div class="prodcard"')[0] || '';
check(agDashCard.includes('额度体系') && agDashCard.includes('5h / 每周窗口百分比'), '仪表盘 Antigravity 卡片缺「额度体系：5h / 每周窗口百分比」');
check(agDashCard.includes('有效套餐') && agDashCard.includes('5 / 5') && agDashCard.includes('<div class="meter"><span style="width:100%"></span></div>'), '仪表盘 Antigravity 卡片缺「有效套餐 5 / 5」或进度条');
check(agDashCard.indexOf('有效套餐') < agDashCard.indexOf('额度体系'), '仪表盘 Antigravity 卡片「有效套餐」应置顶在「额度体系」上方');
check(!agDashCard.includes('活动领取') && !agDashCard.includes('手动领取'), '仪表盘 Antigravity 卡片仍错显示 ZCode 的「活动领取」文案');
check(zcDashCard.includes('活动领取') && zcDashCard.includes('手动领取') && zcDashCard.includes('<div class="meter"><span style="width:100%"></span></div>'), '仪表盘 ZCode 卡片「活动领取」或有效套餐进度条缺失');
check(zcDashCard.indexOf('有效套餐') < zcDashCard.indexOf('活动领取'), '仪表盘 ZCode 卡片「有效套餐」应置顶在「活动领取」上方');

evalIn(`state.view = 'qoder'; state.accounts = [{ id: 'q1', provider: 'qoder', product: 'qoder', name: 'Q', token: '', meta: {} }];
  state.quotas.q1 = { total: 100, used: 30, remaining: 70, remainingPercentage: 70, parts: [] }; render(); true`);
check(!elemFor('list').classList.contains('ag-list'), '切到 Qoder 页后 ag-list 没摘掉');
check(!elemFor('list')._innerHTML.includes('ag-grid'), 'Qoder 页混进了反重力额度卡');

// CSS 门钉：浅灰圆角小卡 flex 左右双区 + 绿色(≥70)/橙色(0<p<70)/置灰(0%)三态配色 + 禁止反重力卡出现红色 var(--err)
check(/\.ag-cell\s*\{[^}]*display:\s*flex[^}]*justify-content:\s*space-between[^}]*border-radius:\s*9px[^}]*background:\s*var\(--tertiary\)/.test(html), 'ag-cell 的 flex 左右双区样式不在样式表');
check(/\.ag-cell\.is-zero\s*\{[^}]*background:/.test(html), 'ag-cell 0% 置灰弱化背景样式不在样式表');
check(/\.ag-cell\.is-zero \.tr-q-name\s*\{\s*color:\s*var\(--text-3\)/.test(html), 'ag-cell 0% 标题置灰样式不在样式表');
check(/\.ag-cell \.ag-info\s*\{[^}]*flex-direction:\s*column/.test(html), 'ag-info 左侧上下排版样式不在样式表');
check(!/\.ag-cell \.tr-reset\s*\{[^}]*position:\s*absolute/.test(html), 'tr-reset 仍为绝对定位（会与右侧圆环重叠）');
check(/\.ag-cell \.tr-reset\.soon\s*\{\s*color:\s*var\(--ok\)/.test(html), 'ag-cell 临近重置高亮未使用绿色 var(--ok)');
check(/\.ag-cell \.tr-ring\s*\{[^}]*display:\s*inline-flex[^}]*gap:\s*5px/.test(html), '环形百分比容器样式不在样式表（圆环+文字并排、不撑宽）');
check(/\.ag-cell \.tr-ring \.ring-fg\.mid\s*\{\s*stroke:\s*var\(--warn\)/.test(html), '圆环橙色档配色不在样式表');
check(/\.ag-cell \.tr-ring \.ring-val\s*\{[^}]*color:\s*var\(--ok\)/.test(html), '百分比数字默认绿档配色不在样式表');
check(/\.ag-cell \.tr-ring \.ring-val\.mid\s*\{\s*color:\s*var\(--warn\)/.test(html), '百分比数字橙色档配色不在样式表');
check(/\.ag-cell \.tr-ring \.ring-val\.zero\s*\{\s*color:\s*var\(--text-3\)/.test(html), '百分比数字 0% 置灰配色不在样式表');
check(/\.ag-cell \.tr-ring\.is-zero \.ring-fg\s*\{\s*opacity:\s*0/.test(html), '0% 圆环未隐藏起点圆点');
check(!/\.ag-cell[^}]*var\(--err\)/.test(html), 'ag-cell 样式中仍残留红色 var(--err)');
check(/\.ag-tier\s*\{[^}]*border:\s*1px solid var\(--border\)[^}]*border-radius:\s*6px/.test(html), '套餐描边小徽标样式不在样式表');
check(/\.ag-tier\.trial\s*\{[^}]*border-style:\s*dashed[^}]*color:\s*(?:var\(--warn\)|color-mix\()/.test(html), 'Trial 试用徽标虚线描边+警示色样式不在样式表');
check(/\.ag-cell\s*\{[^}]*display:\s*flex/.test(html) && !/该窗口暂无额度数据/.test(html), '缺桶 0% 占位文案应已从面板移除（改为整格隐藏）');

Date.now = origNow;
if (fails.length) {
  console.error('COMPACT FAIL:\n- ' + fails.join('\n- '));
  process.exit(1);
}
console.log('ANTIGRAVITY COMPACT OK: 账号卡硬两列并排、桶卡 2×2（有数据才画格，缺桶整格隐藏），套餐徽标 Pro/Pro · Trial（额度字段优先+账号字段回退，Trial 虚线警示色），0% 真耗尽置灰，呼吸灯齐全');
process.exit(0);
