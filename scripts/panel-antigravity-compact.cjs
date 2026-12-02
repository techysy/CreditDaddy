#!/usr/bin/env node
/**
 * 反重力额度卡「折中方案」DOM 桩（零依赖）：
 * 从 src/panel.html 抽真实内联脚本，在 vm 里跑三个账号的真实 renderProd / creditHtml，
 * 核对每个账号一行卡、右侧四个原生窗口桶横排（短名 + 百分比 + 三档细条 + 倒计时），
 * 完整桶名进 title；列表容器拿到 ag-list（单列窄行），非反重力页不受影响。
 *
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

// 三个账号 × 四个原生窗口桶（照用户截图：.dev / 余师洋 / .ai）
const accounts = [
  ['ag-dev', '.dev', [100, 100, 100, 100]],
  ['ag-cn', '余师洋', [100, 100, 100, 100]],
  ['ag-ai', '.ai', [14.98, 29.6, 100, 0]],
];
const names = ['Gemini Models · 5 小时窗口', 'Gemini Models · 每周窗口', 'Claude and GPT models · 5 小时窗口', 'Claude and GPT models · 每周窗口'];
const shortNames = ['Gemini · 5h', 'Gemini · 每周', 'Claude · GPT · 5h', 'Claude · 每周'];
const resetAt = ['2026-12-02T13:00:00.000Z', '2026-12-09T11:00:00.000Z', '2026-12-02T13:00:00.000Z', '2026-12-02T22:46:00.000Z'].map((x) => new Date(x).toISOString());
for (const [id, name, pcts] of accounts) {
  const parts = names.map((n, i) => ({ name: n, remainingPercentage: pcts[i], resetAt: resetAt[i], recurring: true }));
  evalIn(`state.accounts.push({ id: '${id}', provider: 'antigravity', product: 'antigravity', name: '${name}', email: '${name}@gmail.com', token: '', meta: {} }); true`);
  evalIn(`state.quotas[${JSON.stringify(id)}] = ${JSON.stringify({ parts, total: 0, remaining: 0, remainingPercentage: pcts[0] })}; true`);
}
evalIn(`state.status = { todayDone: {}, todayByProduct: {}, currentUid: {} };
  state.view = 'antigravity'; state.region = ''; state.busy = {}; state.loadErrors = {};`);

evalIn('render(); true');
const listHtml = elemFor('list')._innerHTML;
check(elemFor('list').classList.contains('ag-list'), '反重力列表容器没拿到 ag-list（折中窄行布局没生效）');
const cards = listHtml.split('<div class="card"').slice(1);
check(cards.length === 3, `反重力页应渲染 3 张卡，实际 ${cards.length} 张`);

for (const [idx, [id, name, pcts]] of accounts.entries()) {
  const card = cards[idx] || '';
  check(card.includes(`data-id="${id}"`), `第 ${idx + 1} 张卡不是 ${id}`);
  check(card.includes(`>${name}<`) || card.includes(name), `${name} 账号名未渲染`);
  check(card.includes('<div class="ag-grid">'), `${name} 未使用 ag-grid 横排`);
  check((card.match(/class="ag-cell"/g) || []).length === 4, `${name} 的 ag-cell 不是 4 个（应四个窗口桶横排）`);
  for (let i = 0; i < 4; i++) {
    check(card.includes(shortNames[i]) || card.includes(names[i]), `${name} 缺第 ${i + 1} 桶短名：${shortNames[i]}`);
    check(card.includes(names[i]), `${name} 第 ${i + 1} 桶完整名未进 title`);
    const p = pcts[i];
    check(new RegExp('>' + String(p).replace('.', '\\.') + '%</span>').test(card), `${name} 第 ${i + 1} 桶百分比应为 ${p}%`);
    check(new RegExp('tr-meter"><span class="(hi|mid|low)" style="width:' + p.toFixed(1) + '%"').test(card), `${name} 第 ${i + 1} 桶三档水位条不对`);
  }
  check(card.includes('2 小时 后重置'), `${name} 缺 5h 倒计时`);
  check(card.includes('7 天 后重置'), `${name} 缺每周倒计时`);
  if (id === 'ag-ai') check(card.includes('11 小时46 分 后重置'), '.ai 的 0% 桶倒计时丢了');
  check(card.includes('data-act="quota"'), `${name} 的手动刷新按钮丢了`);
  check(card.includes('data-act="del"'), `${name} 的删除按钮丢了`);
  check(card.includes('凭据状态') || card.includes('有效期至'), `${name} 的凭据状态行丢了`);
}

// 非反重力页不受影响
evalIn(`state.view = 'qoder'; state.accounts = [{ id: 'q1', provider: 'qoder', product: 'qoder', name: 'Q', token: '', meta: {} }];
  state.quotas.q1 = { total: 100, used: 30, remaining: 70, remainingPercentage: 70, parts: [] }; render(); true`);
check(!elemFor('list').classList.contains('ag-list'), '切到 Qoder 页后 ag-list 没摘掉');
check(!elemFor('list')._innerHTML.includes('ag-grid'), 'Qoder 页混进了反重力额度行');

// CSS 门钉：单列窄行 + 左信息右四桶的格区必须真在样式表里
check(/\.list\.ag-list\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/.test(html), 'ag-list 的单列窄行规则不在样式表');
check(/\.ag-list \.card\s*\{[^}]*grid-template-areas:\s*"head quota" "meta quota"/.test(html), '折中卡的左右格区规则不在样式表');
check(/\.ag-grid\s*\{[^}]*display:\s*flex/.test(html), 'ag-grid 的四桶横排规则不在样式表');

Date.now = origNow;
if (fails.length) {
  console.error('COMPACT FAIL:\n- ' + fails.join('\n- '));
  process.exit(1);
}
console.log('ANTIGRAVITY COMPACT OK: 3 账号均为一行四桶横排，百分比/三档条/倒计时与完整 title 齐全');
process.exit(0);
