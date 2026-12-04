#!/usr/bin/env node
/**
 * 反重力额度卡「示意图复刻」DOM 桩（零依赖）：
 * 从 src/panel.html 抽真实内联脚本，在 vm 里跑三个账号的真实 renderProd / creditHtml，
 * 核对你批准的那张图：账号一行卡，右侧四个**独立浅灰圆角小卡**横排，每桶大字百分比
 * 按绿/黄/红分档上色、粗水位条、重置倒计时、完整桶名进 title；不是小字细线版。
 * 出口码 0 + stdout 含 ANTIGRAVITY COMPACT OK 表示全部断言通过。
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
  localStorage: { getItem() { return null; }, setItem() {}, removeItem() {}, clear() {}, key() { return null; }, get length() { return 0; } },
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
  ['ag-dev', '.dev', [100, 100, 100, 100]],
  ['ag-cn', '余师洋', [100, 100, 100, 100]],
  ['ag-ai', '.ai', [14.9, 29.6, 0, 0]],  // mid 档见第二桶（29.6），low 档见后两桶
  ['ag-partial', '.partial', [100, 26.57], true],  // 只回 2 桶，另 2 桶应补 0% 占位
];
const names = ['Gemini Models · 5 小时窗口', 'Gemini Models · 每周窗口', 'Claude and GPT models · 5 小时窗口', 'Claude and GPT models · 每周窗口'];
const shortNames = ['Gemini · 5h', 'Gemini · 每周', 'Claude · GPT · 5h', 'Claude · 每周'];
const resetAt = ['2026-12-02T13:00:00.000Z', '2026-12-09T11:00:00.000Z', '2026-12-02T13:00:00.000Z', '2026-12-02T22:46:00.000Z'].map((x) => new Date(x).toISOString());
for (const [id, name, pcts, partial] of accounts) {
  const parts = (partial ? names.slice(0, 2) : names).map((n, i) => ({ name: n, remainingPercentage: pcts[i], resetAt: resetAt[i], recurring: true }));
  evalIn(`state.accounts.push({ id: '${id}', provider: 'antigravity', product: 'antigravity', name: '${name}', email: '${name}@gmail.com', token: '', meta: {}, agTier: ${JSON.stringify(id === 'ag-dev' ? 'Pro' : (id === 'ag-ai' ? 'Pro' : null))} }); true`);
  evalIn(`state.quotas[${JSON.stringify(id)}] = ${JSON.stringify({ parts, total: 0, remaining: 0, remainingPercentage: pcts[0] })}; true`);
}
evalIn(`state.status = { todayDone: {}, todayByProduct: {}, currentUid: {} };
  state.view = 'antigravity'; state.region = ''; state.busy = {}; state.loadErrors = {};`);

evalIn('render(); true');
const listHtml = elemFor('list')._innerHTML;
check(elemFor('list').classList.contains('ag-list'), '反重力列表容器没拿到 ag-list');
const cards = listHtml.split('<div class="card"').slice(1);
check(cards.length === 4, `反重力页应渲染 4 张卡，实际 ${cards.length} 张`);

const tier = (p) => (p >= 70 ? 'hi' : p >= 30 ? 'mid' : 'low');
for (const [idx, [id, name, pcts, partial]] of accounts.entries()) {
  const card = cards[idx] || '';
  check(card.includes(`data-id="${id}"`), `第 ${idx + 1} 张卡不是 ${id}`);
  check(card.includes(`>${name}<`) || card.includes(name), `${name} 账号名未渲染`);
  check(card.includes('<div class="ag-grid">'), `${name} 未使用 ag-grid 小卡行`);
  check((card.match(/class="ag-cell"/g) || []).length === 4, `${name} 的 ag-cell 不是 4 个`);
  const cells = card.split('<div class="ag-cell">').slice(1);
  for (let i = 0; i < 4; i++) {
    const cell = cells[i] || '';
    check(cell.includes(shortNames[i]) || cell.includes(names[i]), `${name} 第 ${i + 1} 桶缺短名`);
    if (partial && i >= 2) {
      check(cell.includes('该窗口暂无额度数据'), `${name} 第 ${i + 1} 个缺桶未标「暂无额度数据」`);
    } else check(cell.includes(names[i]), `${name} 第 ${i + 1} 桶完整名未进 title`);
    const p = pcts[i] ?? 0, cls = tier(p);
    // 示意图要点：大字百分比按绿/黄/红分档上色 + 粗三档水位条，不是小字细线
    check(cell.includes('class="' + cls + '">' + String(p) + '%</span>'), `${name} 第 ${i + 1} 桶大字百分比缺少 ${cls} 配色（${p}%）`);
    check(new RegExp('tr-meter"><span class="' + cls + '" style="width:' + p.toFixed(1) + '%"').test(cell), `${name} 第 ${i + 1} 桶粗水位条分档不对`);
    if (!partial || i < 2) check(/<div class="tr-reset"/.test(cell), `${name} 第 ${i + 1} 桶缺独立倒计时行`);
  }
  check(card.includes('2 小时 后重置'), `${name} 缺 5h 倒计时`);
  if (!partial) check(card.includes('7 天 后重置'), `${name} 缺每周倒计时`);
  if (id === 'ag-ai') check(card.includes('2 小时 后重置'), '.ai 的 5h 桶倒计时丢了');
  check(card.includes('data-act="quota"'), `${name} 的手动刷新按钮丢了`);
  check(card.includes('data-act="del"'), `${name} 的删除按钮丢了`);
  // 00:24 反馈：官方客户端的 Pro 档位徽标——描边圆角小牌，名字旁边
  if (id === 'ag-dev' || id === 'ag-ai') check(/class="ag-tier"[^>]*>PRO<\/span>/.test(card), `${name} 缺 Pro 档位徽标`);
  if (id === 'ag-cn') check(!card.includes('ag-tier'), `${name} 无 tier 时不应渲染档位徽标`);
  // 00:14 反馈：凭据状态用呼吸灯小圆点（.dot.on.pulse），文字进 title
  check(/class="dot on( probe-warn)? pulse"/.test(card), `${name} 标题行缺凭据状态呼吸灯`);
  check(/class="dot on( probe-warn)? pulse" style="width:8px;height:8px" title="[^"]+"/.test(card), `${name} 凭据呼吸灯缺悬停说明`);
  // 12-04 定稿：账号卡硬两列并排（固定 2 列，≤900px 降级单列）+ 凭据状态呼吸灯；meta 右列不占宽
  check(/\.list\.ag-list\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/.test(html), '账号卡硬两列（固定 2 列）不在样式表');
  check(/@media \(max-width: 900px\)\s*\{\s*\.list\.ag-list\s*\{[^}]*grid-template-columns:\s*1fr/.test(html), '窄窗（≤900px）降级单列不在样式表');
  check(/\.ag-list \.card > \.meta \.mi\.right\s*\{\s*display:\s*none/.test(html), 'meta 右列（凭据状态行）未在极简行隐藏');

}

evalIn(`state.view = 'qoder'; state.accounts = [{ id: 'q1', provider: 'qoder', product: 'qoder', name: 'Q', token: '', meta: {} }];
  state.quotas.q1 = { total: 100, used: 30, remaining: 70, remainingPercentage: 70, parts: [] }; render(); true`);
check(!elemFor('list').classList.contains('ag-list'), '切到 Qoder 页后 ag-list 没摘掉');
check(!elemFor('list')._innerHTML.includes('ag-grid'), 'Qoder 页混进了反重力额度卡');

// CSS 门钉：浅灰圆角小卡 + 21px 大字 + 7px 粗条 + 三档配色必须真在样式表里
check(/\.ag-cell\s*\{[^}]*border-radius:\s*10px[^}]*background:\s*var\(--tertiary\)/.test(html), 'ag-cell 的浅灰圆角小卡样式不在样式表（底色用面板 --tertiary）');
check(/\.ag-cell \.tr-q-val\s*\{[^}]*font-size:\s*21px[^}]*color:\s*var\(--ok\)/.test(html), '大字绿色百分比样式不在样式表');
check(/\.ag-cell \.tr-q-val\.mid\s*\{[^}]*color:\s*var\(--warn\)/.test(html), '黄色档百分比样式不在样式表（用主题 --warn）');
check(/\.ag-cell \.tr-q-val\.low\s*\{[^}]*color:\s*var\(--err\)/.test(html), '红色档百分比样式不在样式表');
check(/\.ag-cell \.tr-meter\s*\{[^}]*height:\s*7px/.test(html), '7px 粗水位条样式不在样式表');
check(/\.ag-tier\s*\{[^}]*border:\s*1px solid var\(--border\)[^}]*border-radius:\s*6px/.test(html), 'Pro 档位描边小徽标样式不在样式表');

Date.now = origNow;
if (fails.length) {
  console.error('COMPACT FAIL:\n- ' + fails.join('\n- '));
  process.exit(1);
}
console.log('ANTIGRAVITY COMPACT OK: 账号卡硬两列并排（固定 2 列，≤900px 单列降级）、桶卡 2×2（5h+每周同系列同排），呼吸灯/Pro/三档配色齐全，缺桶补 0%');
process.exit(0);
