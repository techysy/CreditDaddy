#!/usr/bin/env node
/**
 * 反重力「空间优先」布局 DOM 桩（零依赖）：
 * 从 src/panel.html 抽真实内联脚本，在 vm 里跑三个账号的真实 renderProd / creditHtml，
 * 核对每个账号只显示 5h / 7d 两列（按窗口取最保守剩余、最早重置，逐桶明细进 title），
 * 列表容器拿到 ag-list（单列窄行），非反重力页不受影响。
 *
 * 出口码 0 + stdout 含 ANTIGRAVITY COMPACT OK 表示全部断言通过。
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Date.now 桩必须在读取面板脚本之前装好：内联脚本里的 Date 对象引用的是当前全局
const NOW = Date.parse('2026-12-02T11:00:00.000Z');  // 北京 12-02 19:00，避开东八区日界
const origNow = Date.now;
Date.now = () => NOW;
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'src', 'panel.html'), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
if (!scripts.length) { console.error('COMPACT FAIL: panel.html 没有内联脚本'); process.exit(1); }

const fails = [];
const check = (cond, msg) => { if (!cond) fails.push(msg); };

// ── 最小 DOM 桩：只为 renderProd / cardHtml 服务 ──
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
  setInterval: () => 0, clearInterval: () => {},  // 禁止面板启动链里的常驻轮询挂住桩进程
  queueMicrotask, performance: { now: () => Date.now() }, crypto: globalThis.crypto, structuredClone, TextEncoder, TextDecoder,
  addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
};
sandbox.window = sandbox; sandbox.globalThis = sandbox; sandbox.self = sandbox;
const ctx = vm.createContext(sandbox);
for (const s of scripts) vm.runInContext(s, ctx, { filename: 'panel.html' });
const evalIn = (expr) => vm.runInContext(expr, ctx, { filename: 'compact-assert' });

// ── 三个账号 × 四个独立的窗口桶（照用户截图：.dev / 余师洋 / .ai）──
const accounts = [
  ['ag-dev', '.dev', [100, 100, 100, 100]],
  ['ag-cn', '余师洋', [100, 100, 100, 100]],
  ['ag-ai', '.ai', [14.98, 29.6, 100, 0]],
];
const names = ['Gemini Models · 5 小时窗口', 'Gemini Models · 每周窗口', 'Claude and GPT models · 5 小时窗口', 'Claude and GPT models · 每周窗口'];
const resetAt = ['2026-12-02T13:00:00.000Z', '2026-12-09T11:00:00.000Z', '2026-12-02T13:00:00.000Z', '2026-12-02T22:46:00.000Z'].map((x) => new Date(x).toISOString());
for (const [id, name, pcts] of accounts) {
  const parts = names.map((n, i) => ({ name: n, remainingPercentage: pcts[i], resetAt: resetAt[i], recurring: true }));
  evalIn(`state.accounts.push({ id: '${id}', provider: 'antigravity', product: 'antigravity', name: '${name}', email: '${name}@gmail.com', token: '', meta: {} }); true`);
  evalIn(`state.quotas[${JSON.stringify(id)}] = ${JSON.stringify({ parts, total: 0, remaining: 0, remainingPercentage: pcts[0] })}; true`);
}
evalIn(`state.status = { todayDone: {}, todayByProduct: {}, currentUid: {} };
  state.view = 'antigravity'; state.region = ''; state.busy = {}; state.loadErrors = {};`);

// 反重力页真实渲染（renderProd → cardHtml → creditHtml）
evalIn('render(); true');
const listHtml = elemFor('list')._innerHTML;
check(elemFor('list').classList.contains('ag-list'), '反重力列表容器没拿到 ag-list（极简窄行布局没生效）');
const cards = listHtml.split('<div class="card"').slice(1);
check(cards.length === 3, `反重力页应渲染 3 张卡，实际 ${cards.length} 张`);

for (const [idx, [id, name, pcts]] of accounts.entries()) {
  const card = cards[idx] || '';
  check(card.includes(`data-id="${id}"`), `第 ${idx + 1} 张卡不是 ${id}`);
  check(card.includes(`>${name}<`) || card.includes(name), `${name} 账号名未渲染`);
  check(card.includes('<div class="ag-grid">'), `${name} 未使用 ag-grid 极简行`);
  check((card.match(/class="ag-cell"/g) || []).length === 2, `${name} 的 ag-cell 不是 2 个（5h/7d）`);
  for (const k of ['5h', '7d']) check(card.includes(`>${k}<`), `${name} 缺 ${k} 列`);
  // 聚合：每列取四桶里最保守的剩余百分比，最早重置时间
  const min5h = Math.min(pcts[0], pcts[2]), min7d = Math.min(pcts[1], pcts[3]);
  for (const [k, p] of [['5h', min5h], ['7d', min7d]]) {
    check(new RegExp('>' + String(p).replace('.', '\\.') + '%</span>').test(card), `${name} 的 ${k} 聚合值应为 ${p}%`);
    check(new RegExp('tr-meter"><span class="(hi|mid|low)" style="width:' + p.toFixed(1) + '%"').test(card), `${name} 的 ${k} 水位条不对`);
  }
  // 逐桶明细进 title：四个原生桶名都还在，悬停可见
  for (const n of names) check(card.includes(n), `${name} 的 title 缺逐桶明细：${n}`);
  check(card.includes('2 小时 后重置'), `${name} 缺 5h 倒计时`);
  check(card.includes('7 天 后重置'), `${name} 缺 7d 倒计时`);
  // 凭据状态 / 刷新按钮 / 删除按钮不能在极简里丢掉
  check(card.includes('data-act="quota"'), `${name} 的手动刷新按钮丢了`);
  check(card.includes('data-act="del"'), `${name} 的删除按钮丢了`);
  check(card.includes('凭据状态') || card.includes('有效期至'), `${name} 的凭据状态行丢了`);
}

// 非反重力页不受影响：容器不能带 ag-list，额度不走 ag-grid
evalIn(`state.view = 'qoder'; state.accounts = [{ id: 'q1', provider: 'qoder', product: 'qoder', name: 'Q', token: '', meta: {} }];
  state.quotas.q1 = { total: 100, used: 30, remaining: 70, remainingPercentage: 70, parts: [] }; render(); true`);
check(!elemFor('list').classList.contains('ag-list'), '切到 Qoder 页后 ag-list 没摘掉');
check(!elemFor('list')._innerHTML.includes('ag-grid'), 'Qoder 页混进了反重力额度行');

// CSS 门钉：单列窄行 + 右对齐两列必须真在样式表里（DOM 桩不执行 CSS，只能核文本）
check(/\.list\.ag-list\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/.test(html), 'ag-list 的单列窄行规则不在样式表');
check(/\.ag-grid\s*\{[^}]*display:\s*flex/.test(html), 'ag-grid 的两列极简行规则不在样式表');

Date.now = origNow;
if (fails.length) {
  console.error('COMPACT FAIL:\n- ' + fails.join('\n- '));
  process.exit(1);
}
console.log('ANTIGRAVITY COMPACT OK: 3 账号均为 5h/7d 极简两列，聚合值与 title 明细齐全');
process.exit(0);  // 面板脚本注册了常驻轮询，断言结束即退出（不靠事件循环自然清空）
