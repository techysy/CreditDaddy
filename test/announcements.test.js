import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

process.env.CREDITDADDY_HOME = await fs.mkdtemp(path.join(os.tmpdir(), 'creditdaddy-ann-'));

const {
  ANNOUNCEMENTS_CANDIDATE_URLS,
  ANNOUNCEMENTS_CACHE_TTL_MS,
  createAnnouncementsService,
  getBundledAnnouncements,
} = await import('../src/announcements.js');
const { startDaemon } = await import('../src/daemon.js');
const { closeArchiveStream } = await import('../src/logger.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 零依赖 vm 执行桩：把 panel.html 内联脚本跑起来，供公告前端逻辑测试直接调用其函数。
 * fetchImpl 可注入，用于模拟 /api/announcements 的各种返回（正常 / 空 items / 抛错）。
 */
async function loadPanelAnnCtx(html, fetchImpl) {
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, 'panel.html 未找到内联脚本');
  const store = {};
  const elements = new Map();
  const makeEl = (id) => ({
    id, _innerHTML: '', textContent: '', hidden: false, disabled: false, value: '', checked: false,
    dataset: {}, style: new Proxy({}, { get: () => '', set: () => true }),
    classList: { add(){}, remove(){}, toggle(){ return false; }, contains(){ return false; } },
    addEventListener(){}, removeEventListener(){}, querySelector(){ return null; }, querySelectorAll(){ return []; },
    get innerHTML() { return this._innerHTML; }, set innerHTML(v) { this._innerHTML = String(v); },
  });
  const doc = {
    getElementById(id) { if (!elements.has(id)) elements.set(id, makeEl(id)); return elements.get(id); },
    querySelector() { return makeEl('q'); },
    querySelectorAll() { return []; },
    createElement(t) { return makeEl(t); },
    addEventListener(){}, removeEventListener(){},
    documentElement: makeEl('html'), body: makeEl('body'), head: makeEl('head'),
  };
  const ctx = {
    console, document: doc,
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    sessionStorage: { getItem: () => null, setItem(){}, removeItem(){} },
    location: { href: 'http://127.0.0.1:47860/', origin: 'http://127.0.0.1:47860', search: '', pathname: '/', hash: '', reload(){} },
    navigator: { language: 'zh-CN', clipboard: { writeText: async () => {} } },
    fetch: fetchImpl || (async () => ({ ok: true, status: 200, headers: new Map(), json: async () => ({ items: [] }), text: async () => '{}' })),
    URL, Blob, Event, CustomEvent: Event, AbortController, AbortSignal: globalThis.AbortSignal,
    NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 }, FormData: class {},
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {}, queueMicrotask,
    requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    matchMedia: undefined,
    addEventListener(){}, removeEventListener(){}, dispatchEvent(){ return true; },
  };
  ctx.window = ctx; ctx.globalThis = ctx; ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(scriptMatch[1], ctx);
  return { ctx, doc, store };
}

test('announcements.json：数据结构与首期公告字段完备', async () => {
  const raw = JSON.parse(await fs.readFile(path.join(ROOT, 'announcements.json'), 'utf8'));
  assert.ok(raw._format && typeof raw._format === 'object', '缺少 _format 规范说明');
  assert.match(String(raw.updatedAt || ''), /^\d{4}-\d{2}-\d{2}$/, 'updatedAt 应为 YYYY-MM-DD');
  // 保留既有 10 条公告不动，新增跨年/新年祝福等条目时允许适度超出 10 条；面板仍按 ANN_MAX_DISPLAY=10 展示
  assert.ok(Array.isArray(raw.items) && raw.items.length >= 3 && raw.items.length <= 12, '随包公告条数应在合理范围（3~12 条）');

  const ids = new Set();
  for (const it of raw.items) {
    assert.ok(typeof it.id === 'string' && it.id.length > 0 && !ids.has(it.id), `id 必须唯一且非空: ${it.id}`);
    ids.add(it.id);
    assert.match(it.date, /^\d{4}-\d{2}-\d{2}$/, `date 须为 YYYY-MM-DD: ${it.id}`);
    assert.ok(['feature', 'promo', 'info', 'warning', 'critical'].includes(it.level), `非法 level: ${it.level}`);
    assert.ok(typeof it.title === 'string' && it.title.length > 0);
    assert.ok(typeof it.body === 'string' && it.body.length > 0);
    assert.ok(typeof it.titleEn === 'string' && it.titleEn.length > 0);
    assert.ok(typeof it.bodyEn === 'string' && it.bodyEn.length > 0);
    if (it.link) assert.match(it.link, /^https:\/\//);
  }

  const allText = raw.items.map((x) => `${x.title} ${x.body}`).join('\n');
  assert.match(allText, /GitHub Releases/, '应包含 GitHub Releases 官方渠道声明');
  assert.match(allText, /豆包.*个人|飞书企业/, '应包含豆包仅限个人账号/飞书企业号不支持说明');
  // ZCode 体验包接口（本地补全代理）下架条必须在随包公告里（1.9.0-test.19 起）
  const zcRetired = raw.items.find((x) => x.id === '2026-12-26-zcode-gateway-retired');
  assert.ok(zcRetired, '随包公告必须含 ZCode 体验包接口下架条');
  assert.match(zcRetired.title + zcRetired.body, /下架/);
  assert.ok(zcRetired.body.includes('/gateway/zcode/v1/messages'), '下架条应写明接口路径');
  assert.match(zcRetired.bodyEn, /retired/i);
  // 2027 新年快乐公告应在顶部且中英文齐全
  assert.equal(raw.items[0].id, '2026-12-31-happy-new-year-2027');
  assert.equal(raw.items[0].date, '2027-01-01');
  assert.match(raw.items[0].title, /新年快乐/);
  assert.match(raw.items[0].titleEn, /Happy New Year 2027/i);
  // 反倒卖永久声明带 doc 字段（弹窗内直接阅读 md 正文），原 link 保留作「在浏览器打开」入口
  const freeNotice = raw.items.find((x) => x.id === '2026-11-25-free-opensource-official');
  assert.equal(freeNotice.doc, 'docs/anti-resale-notice.md', '反倒卖公告应带 doc 字段');
  assert.match(freeNotice.link, /anti-resale-notice\.md$/, '原 link 保留');
  // Croli 2026-11-28 再次下架——公告文案本轮不动线上（挂「已下架」条由用户另行拍板），
  // 这里不再反向钉「不得出现下架」。
});

test('10Router 联动公告的用量来源清单必须与代码事实一致（下架线不得再列）', async () => {
  const raw = JSON.parse(await fs.readFile(path.join(ROOT, 'announcements.json'), 'utf8'));
  const { SOURCES, SOURCE_LABEL } = await import('../src/usageSync.js');
  const item = raw.items.find((x) => /10Router/.test(x.title));
  assert.ok(item, '10Router 联动条必须在场');

  // 公告里「真实用量（…）」括号内的清单，每一项都必须仍是现役用量来源。
  // 取法：中文取「真实用量（X / Y / Z 等）」、英文取 "real usage (X, Y, Z, etc.)"
  const grab = (s) => {
    const m = s.match(/真实用量（([^）]+)）/) || s.match(/real usage \(([^)]+)\)/i);
    assert.ok(m, '公告未找到用量来源清单，改措辞时记得同步本用例：' + s.slice(0, 60));
    return m[1].split(/[/,，]/).map((x) => x.replace(/\s*(?:等|etc\.?)\s*$/i, '').trim()).filter(Boolean);
  };
  const zhNames = grab(item.body);
  const enNames = grab(item.bodyEn);
  // 名称 → 来源 id 的允许表（公告用产品名，代码用 id；两侧都要能对上）
  const alias = { zcode: 'ZCode', opencode: 'OpenCode', mirasim: 'mirasim', mimo: '小米 MiMo', catpaw: '妙手', '10r': '10Router 本机', qwenwork: '千问办公', autoclaw: 'AutoClaw' };
  const aliasEn = { zcode: 'ZCode', opencode: 'OpenCode', mirasim: 'mirasim', mimo: 'Xiaomi MiMo', catpaw: 'CatPaw', '10r': '10Router', qwenwork: 'QwenWork', autoclaw: 'AutoClaw' };
  for (const [names, table, other] of [[zhNames, alias, aliasEn], [enNames, aliasEn, alias]]) {
    for (const n of names) {
      const id = Object.keys(table).find((k) => table[k].toLowerCase() === n.toLowerCase() || other[k].toLowerCase() === n.toLowerCase() || k.toLowerCase() === n.toLowerCase());
      assert.ok(id, `公告列出的用量来源「${n}」在代码里没有对应来源 id（SOURCES = ${SOURCES.join(', ')}）`);
      assert.ok(SOURCES.includes(id), `公告列出的「${n}」(=${id}) 已不在 SOURCES 里（产品线下架后公告必须同步摘除）`);
    }
  }
  // 已下架的 Croli 绝不允许再出现在这条公告里（2026-11-28 二次下架）
  assert.doesNotMatch(item.body + item.bodyEn, /croli/i, 'Croli 已二次下架，公告不得仍列为可同步用量来源');
  // 现役来源要点到（否则公告落后于功能）
  assert.match(item.body, /千问办公/, '公告应提及千问办公用量来源');
  assert.match(item.body, /AutoClaw/, '公告应提及 AutoClaw 用量来源');
});

test('announcements 服务：在线源成功也要与随包公告并集（随包独有的新条不能被在线源覆盖掉）', async () => {
  const { mergeFeeds } = await import('../src/announcements.js');
  // 1) 在线源 8 条 + 随包多一条下架说明（id 不在在线源里）→ 并集保留，且随包独有条排在在线源之后
  const merged = mergeFeeds(
    { updatedAt: '2026-12-24', items: [{ id: 'a', date: '2026-12-24', level: 'info', title: '在线公告' }] },
    { items: [{ id: 'zcode-retired', date: '2026-12-26', level: 'warning', title: '下架条' }, { id: 'a', date: '2026-12-20', level: 'info', title: '旧版本' }] },
  );
  assert.deepEqual(merged.items.map((x) => x.id), ['a', 'zcode-retired'], '随包独有的条必须保留');
  assert.equal(merged.items[0].title, '在线公告', '同 id 在线源优先');
  // 2) 随包没有独有条时与在线源完全一致
  const same = mergeFeeds({ items: [{ id: 'a', title: '在线公告' }] }, { items: [{ id: 'a', title: '随包' }] });
  assert.deepEqual(same.items.map((x) => x.id), ['a']);
  // 3) 服务层：远端成功 → 返回并集
  const svc = createAnnouncementsService({
    bundledFeed: { updatedAt: '2026-12-26', items: [{ id: 'bundled-only', date: '2026-12-26', level: 'warning', title: '随包独有' }] },
    candidateUrls: ['https://primary.test/announcements.json'],
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ updatedAt: '2026-12-24', items: [{ id: 'remote-1', date: '2026-12-24', level: 'info', title: '远程公告' }] }) }),
  });
  const feed = await svc.getAnnouncements({ check: true });
  assert.deepEqual(feed.items.map((x) => x.id), ['remote-1', 'bundled-only'], '在线源 + 随包独有条都应返回');
});

test('announcements 服务：候选源顺序正确（GitHub raw → fastly → cdn → Gitee）', () => {
  assert.equal(ANNOUNCEMENTS_CANDIDATE_URLS[0], 'https://raw.githubusercontent.com/techysy/CreditDaddy/refs/heads/main/announcements.json');
  assert.equal(ANNOUNCEMENTS_CANDIDATE_URLS[1], 'https://fastly.jsdelivr.net/gh/techysy/CreditDaddy@main/announcements.json');
  assert.equal(ANNOUNCEMENTS_CANDIDATE_URLS[2], 'https://cdn.jsdelivr.net/gh/techysy/CreditDaddy@main/announcements.json');
  assert.equal(ANNOUNCEMENTS_CANDIDATE_URLS[3], 'https://gitee.com/techysy/CreditDaddy/raw/main/announcements.json');
});

test('announcements 服务：TTL 缓存、非阻塞后台刷新与 ?check=1 强制刷新', async () => {
  let now = 1_000_000;
  let remoteVersion = 1;
  const calls = [];
  const svc = createAnnouncementsService({
    bundledFeed: { updatedAt: '2026-11-25', items: [{ id: 'bundled-1', date: '2026-11-25', level: 'info', title: '兜底公告' }] },
    candidateUrls: ['https://primary.test/announcements.json'],
    ttlMs: ANNOUNCEMENTS_CACHE_TTL_MS,
    nowFn: () => now,
    fetchImpl: async (url) => {
      calls.push(url);
      const v = remoteVersion;
      await new Promise((r) => setTimeout(r, 20));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          updatedAt: '2026-11-25',
          items: [{ id: `remote-${v}`, date: '2026-11-25', level: 'feature', title: `远程公告 v${v}` }],
        }),
      };
    },
  });

  // 1. 首次非 check 请求：立即返回兜底，后台异步刷新
  const first = await svc.getAnnouncements({ check: false });
  assert.equal(first.items[0].id, 'bundled-1', '首次过期应非阻塞先返回随包兜底');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(calls.length, 1, '后台刷新应被触发一次');

  // 2. TTL 内再次请求：命中内存缓存，不发新请求
  now += 60 * 1000;
  const cached = await svc.getAnnouncements({ check: false });
  assert.equal(cached.items[0].id, 'remote-1');
  assert.equal(calls.length, 1, 'TTL 内不得重复请求远端');

  // 3. TTL 过期后非 check：先返回旧缓存，同时非阻塞后台刷新
  remoteVersion = 2;
  now += ANNOUNCEMENTS_CACHE_TTL_MS + 1000;
  const staleImmediate = await svc.getAnnouncements({ check: false });
  assert.equal(staleImmediate.items[0].id, 'remote-1', '过期时非 check 仍应立即返回旧缓存');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(calls.length, 2, '过期后应触发后台刷新');
  const refreshed = await svc.getAnnouncements({ check: false });
  assert.equal(refreshed.items[0].id, 'remote-2');

  // 4. ?check=1 强制同步刷新，并发请求复用同一飞行中 promise
  remoteVersion = 3;
  const [a, b] = await Promise.all([
    svc.getAnnouncements({ check: true }),
    svc.getAnnouncements({ check: true }),
  ]);
  assert.equal(a.items[0].id, 'remote-3');
  assert.equal(b.items[0].id, 'remote-3');
  assert.equal(calls.length, 3, '并发 check=1 应单飞去重');
});

test('announcements 服务：依次回源镜像并在全挂时兜底随包 announcements.json', async () => {
  const attempted = [];
  const svc = createAnnouncementsService({
    bundledFeed: getBundledAnnouncements(),
    candidateUrls: [
      'https://u1.test/a.json',
      'https://u2.test/a.json',
      'https://u3.test/a.json',
      'https://u4.test/a.json',
    ],
    fetchImpl: async (url) => {
      attempted.push(url);
      if (url.includes('u1')) throw new Error('network down');
      if (url.includes('u2')) return { ok: false, status: 502, json: async () => ({}) };
      if (url.includes('u3')) return { ok: true, status: 200, json: async () => ({ items: [] }) };
      return {
        ok: true,
        status: 200,
        json: async () => ({ updatedAt: '2026-11-25', items: [{ id: 'mirror-4', date: '2026-11-25', level: 'promo', title: 'Gitee 备源成功' }] }),
      };
    },
  });

  const okFeed = await svc.getAnnouncements({ check: true });
  assert.deepEqual(attempted, [
    'https://u1.test/a.json',
    'https://u2.test/a.json',
    'https://u3.test/a.json',
    'https://u4.test/a.json',
  ]);
  assert.equal(okFeed.items[0].id, 'mirror-4');

  // 全部镜像都不可用时，始终返回随包兜底
  const bundled = getBundledAnnouncements();
  const failSvc = createAnnouncementsService({
    bundledFeed: bundled,
    candidateUrls: ['https://bad1.test/a.json', 'https://bad2.test/a.json'],
    fetchImpl: async () => { throw new Error('offline'); },
  });
  const fallbackFeed = await failSvc.getAnnouncements({ check: true });
  assert.equal(fallbackFeed.items.length, bundled.items.length);
  assert.equal(fallbackFeed.items[0].id, bundled.items[0].id);
});

test('daemon HTTP：GET /api/announcements 与 ?check=1 始终返回 200 合法结构', async () => {
  const { server, port } = await startDaemon(0, '127.0.0.1');
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/announcements`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control') || '', /max-age=60/);
    const body = await res.json();
    assert.ok(Array.isArray(body.items) && body.items.length >= 3);

    const resCheck = await fetch(`http://127.0.0.1:${port}/api/announcements?check=1`);
    assert.equal(resCheck.status, 200);
    const bodyCheck = await resCheck.json();
    assert.ok(Array.isArray(bodyCheck.items) && bodyCheck.items.length >= 3);
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
});

test('panel.html：捐赠反倒卖声明、公告按钮/弹窗、90天过滤、10条上限与中英文切换', async () => {
  const html = await fs.readFile(path.join(ROOT, 'src/panel.html'), 'utf8');

  // 1. #m-donate 反倒卖声明
  const donateBlock = html.slice(html.indexOf('id="m-donate"'), html.indexOf('id="m-announcements"'));
  assert.ok(donateBlock.includes('本软件永久免费开源，唯一官方发布渠道是 GitHub Releases——任何付费购买的版本均非官方。'));
  assert.ok(donateBlock.includes('https://github.com/techysy/CreditDaddy/releases'));

  // 2. 公告按钮在捐赠按钮左侧且含红点角标
  const annBtnPos = html.indexOf('id="announcements-btn"');
  const donateBtnPos = html.indexOf('id="donate-btn"');
  assert.ok(annBtnPos > 0 && donateBtnPos > annBtnPos, '公告按钮应位于捐赠支持按钮左侧');
  assert.ok(html.includes('id="announcements-badge"'));

  // 3. 五种等级色卡样式与狂野派适配存在
  for (const cls of ['.ann-card.lvl-critical', '.ann-card.lvl-warning', '.ann-card.lvl-promo', '.ann-card.lvl-feature', '.ann-card.lvl-info']) {
    assert.ok(html.includes(cls), `缺少样式 ${cls}`);
  }
  assert.ok(html.includes('html[data-theme="brutal"] .ann-card'));

  // 4. 在 vm 中验证前端公告数据处理逻辑（90 天过滤、10 条门禁、排序、中英文、已读持久化）
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch);
  const store = {};
  const elements = new Map();
  const makeEl = (id) => ({
    id, _innerHTML: '', textContent: '', hidden: false, disabled: false, value: '', checked: false,
    dataset: {}, style: new Proxy({}, { get: () => '', set: () => true }),
    classList: { add(){}, remove(){}, toggle(){ return false; }, contains(){ return false; } },
    addEventListener(){}, removeEventListener(){}, querySelector(){ return null; }, querySelectorAll(){ return []; },
    get innerHTML() { return this._innerHTML; }, set innerHTML(v) { this._innerHTML = String(v); },
  });
  const doc = {
    getElementById(id) { if (!elements.has(id)) elements.set(id, makeEl(id)); return elements.get(id); },
    querySelector() { return makeEl('q'); },
    querySelectorAll() { return []; },
    createElement(t) { return makeEl(t); },
    addEventListener(){}, removeEventListener(){},
    documentElement: makeEl('html'), body: makeEl('body'), head: makeEl('head'),
  };
  const ctx = {
    console, document: doc,
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    sessionStorage: { getItem: () => null, setItem(){}, removeItem(){} },
    location: { href: 'http://127.0.0.1:47860/', origin: 'http://127.0.0.1:47860', search: '', pathname: '/', hash: '', reload(){} },
    navigator: { language: 'zh-CN', clipboard: { writeText: async () => {} } },
    fetch: async () => ({ ok: true, status: 200, headers: new Map(), json: async () => ({ items: [] }), text: async () => '{}' }),
    URL, Blob, Event, CustomEvent: Event, AbortController, AbortSignal: globalThis.AbortSignal,
    NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 }, FormData: class {},
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {}, queueMicrotask,
    requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    matchMedia: undefined,
    addEventListener(){}, removeEventListener(){}, dispatchEvent(){ return true; },
  };
  ctx.window = ctx; ctx.globalThis = ctx; ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(scriptMatch[1], ctx);

  const today = new Date().toISOString().slice(0, 10);
  const oldDate = new Date(Date.now() - 95 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const rawItems = [
    { id: 'old', date: oldDate, level: 'critical', title: '过期公告' },
    { id: 'info-1', date: today, level: 'info', title: '信息卡', titleEn: 'Info Card', body: '中文正文', bodyEn: 'English Body', link: 'https://example.com' },
    { id: 'crit-1', date: today, level: 'critical', title: '紧急卡', titleEn: 'Critical Card', body: '紧急内容', bodyEn: 'Critical Body' },
  ];
  for (let i = 0; i < 10; i++) {
    rawItems.push({ id: `extra-${i}`, date: today, level: 'promo', title: `活动 ${i}`, body: '活动正文' });
  }
  const normalized = ctx.normalizeAnnouncementsFeed({ items: rawItems });
  assert.equal(normalized.some((x) => x.id === 'old'), false, '超过 90 天的公告应自动隐藏');
  assert.equal(normalized[0].id, 'crit-1', 'critical 应排在最前面');
  assert.equal(normalized[normalized.length - 1].id, 'info-1', 'info 应排在最后面');
  assert.equal(normalized.length, 12);

  // 未读红点只统计最新 10 条（MAX_DISPLAY = 10 → 9+）
  store['cd.announcements.cache'] = JSON.stringify({ items: normalized });
  assert.equal(ctx.computeUnreadAnnouncements(), 10);
  ctx.renderAnnouncementsBadge();
  assert.equal(doc.getElementById('announcements-badge').textContent, '9+');
  assert.equal(doc.getElementById('announcements-badge').hidden, false);

  // 全部标为已读后，红点清零且持久化到 localStorage
  ctx.markAnnouncementsSeen(normalized.map((x) => x.id));
  assert.equal(ctx.computeUnreadAnnouncements(), 0);
  assert.equal(doc.getElementById('announcements-badge').hidden, true);
  assert.ok(JSON.parse(store['cd.announcements.seen']).includes('crit-1'));

  // 英文切换：英文界面优先显示 titleEn/bodyEn 与 Learn more
  ctx.__testEnItems = [normalized[0], normalized[normalized.length - 1]];
  vm.runInContext(`
    state.locale = 'en';
    I18N_DICT = { '了解更多': 'Learn more', '仅展示最新 10 条公告，更早条目已自动隐藏。': 'Showing the latest 10 announcements — older entries are hidden.' };
    renderAnnouncementsBody(__testEnItems);
  `, ctx);
  const enHtml = doc.getElementById('announcements-body').innerHTML;
  assert.ok(enHtml.includes('Critical Card'));
  assert.ok(enHtml.includes('English Body'));
  assert.ok(enHtml.includes('Learn more'));
});

test('panel.html：空结果不得覆盖非空公告缓存（源临时故障不再显示「暂无公告」）', async () => {
  const html = await fs.readFile(path.join(ROOT, 'src/panel.html'), 'utf8');
  const today = new Date().toISOString().slice(0, 10);
  const cachedItems = [
    { id: 'keep-1', date: today, level: 'critical', title: '保留公告一', body: '正文一' },
    { id: 'keep-2', date: today, level: 'feature', title: '保留公告二', body: '正文二' },
  ];
  const feedResponse = (items) => async () => ({
    ok: true, status: 200, headers: new Map(),
    json: async () => ({ items }),
    text: async () => JSON.stringify({ items }),
  });

  // ── A. 弹窗：源返回空 items，本地缓存非空 → 缓存不动、按缓存渲染并标「缓存模式」 ──
  const a = await loadPanelAnnCtx(html, feedResponse([]));
  a.store['cd.announcements.cache'] = JSON.stringify({ items: cachedItems });
  await a.ctx.openAnnouncementsModal(true);
  assert.deepEqual(JSON.parse(a.store['cd.announcements.cache']).items.map((x) => x.id), ['keep-1', 'keep-2'],
    '在线源返回空时不得用空数组覆盖已缓存的公告');
  const bodyA = a.doc.getElementById('announcements-body').innerHTML;
  assert.ok(bodyA.includes('保留公告一'), '应继续展示缓存公告');
  assert.ok(!bodyA.includes('暂无公告'), '不得显示「暂无公告」');
  assert.ok(bodyA.includes('当前显示最近缓存'), '应提示当前为缓存模式');

  // ── B. 弹窗：源返回非空 → 正常覆盖缓存并渲染新内容 ──
  const b = await loadPanelAnnCtx(html, feedResponse([{ id: 'fresh-1', date: today, level: 'info', title: '新公告', body: '新正文' }]));
  b.store['cd.announcements.cache'] = JSON.stringify({ items: cachedItems });
  await b.ctx.openAnnouncementsModal(true);
  assert.deepEqual(JSON.parse(b.store['cd.announcements.cache']).items.map((x) => x.id), ['fresh-1'], '非空结果应覆盖缓存');
  assert.ok(b.doc.getElementById('announcements-body').innerHTML.includes('新公告'));

  // ── C. 弹窗：缓存本就为空且源也为空 → 才允许显示「暂无公告」 ──
  const c = await loadPanelAnnCtx(html, feedResponse([]));
  await c.ctx.openAnnouncementsModal(true);
  assert.ok(c.doc.getElementById('announcements-body').innerHTML.includes('暂无公告'));

  // ── D. 后台静默同步同样不得覆盖缓存 ──
  const d = await loadPanelAnnCtx(html, feedResponse([]));
  d.store['cd.announcements.cache'] = JSON.stringify({ items: cachedItems });
  d.store['cd.announcements.syncedAt'] = JSON.stringify(0);
  await d.ctx.syncAnnouncementsCache();
  assert.deepEqual(JSON.parse(d.store['cd.announcements.cache']).items.map((x) => x.id), ['keep-1', 'keep-2'],
    '后台同步拿到空结果同样不得清空缓存');
  assert.equal(Number(d.store['cd.announcements.syncedAt']) > 0, true, '拿到空结果也算同步过，不应每次都重试');
});

test.after(() => closeArchiveStream());

test('panel.html：公告默认只显示窗体放得下的条目，底部「更多」展开/收起', async () => {
  const html = await fs.readFile(path.join(ROOT, 'src/panel.html'), 'utf8');
  assert.match(html, /#m-announcements \.modal \{[^}]*max-height:\s*min\(680px, calc\(100vh - 72px\)\)/, '公告窗体随内容自适应、封顶视口可用高度，不留空白');
  assert.match(html, /\.ann-more\s*\{/, '底部「更多」按钮样式在场');
  assert.match(html, /let annExpanded = false;/, '默认折叠');
  assert.match(html, /for \(let i = 0; i < Math\.min\(items\.length, ANN_MAX_DISPLAY\); i\+\+\)[\s\S]{0,300}if \(i > 0 && next \+ moreH > avail\) break;/, '按实测卡片高度 + 窗体可用高度裁切');
  assert.match(html, /ann-more-btn[\s\S]{0,160}annExpanded = !annExpanded;/, '更多/收起可切换');
  assert.match(html, /'更多（\{n\} 条）'/, '更多按钮显示剩余条数');
  assert.match(html, /'收起'/, '展开后可收起');
  assert.match(html, /annExpanded = false;\s*\n\s*openModal\('m-announcements'\)/, '每次打开弹窗重置为默认折叠');
});

test('pinOrder：normalizeAnnouncementsFeed 自定义置顶顺序、合法值解析、非法值忽略与向后兼容', async () => {
  const html = await fs.readFile(path.join(ROOT, 'src/panel.html'), 'utf8');
  const { ctx } = await loadPanelAnnCtx(html);
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  // 1. 混排：有 pinOrder 的排在无 pinOrder 之前；pinOrder 升序优先于 level；未置顶条忽略 pinOrder
  const mixed = ctx.normalizeAnnouncementsFeed({
    items: [
      { id: 'unpinned-order', date: today, level: 'critical', pinOrder: -999, title: '未置顶但带 pinOrder' },
      { id: 'pin-no-order-crit', date: today, level: 'critical', pinned: true, title: '置顶无权重-紧急' },
      { id: 'pin-no-order-promo', date: today, level: 'promo', pinned: true, title: '置顶无权重-活动' },
      { id: 'pin-order-100', date: yesterday, level: 'info', pinned: true, pinOrder: 100, title: '置顶权重100-info' },
      { id: 'pin-order-2-crit', date: today, level: 'critical', pinned: true, pinOrder: 2, title: '置顶权重2-critical' },
      { id: 'pin-order-2-promo-old', date: yesterday, level: 'promo', pinned: true, pinOrder: 2, title: '置顶权重2-promo-旧' },
      { id: 'pin-order-2-promo-new', date: today, level: 'promo', pinned: true, pinOrder: 2, title: '置顶权重2-promo-新' },
      { id: 'pin-order-1.5', date: yesterday, level: 'info', pinned: true, pinOrder: 1.5, title: '置顶权重1.5' },
      { id: 'pin-order-str-1', date: yesterday, level: 'info', pinned: true, pinOrder: '1', title: '置顶权重字符串1' },
      { id: 'pin-order-0', date: yesterday, level: 'info', pinned: true, pinOrder: 0, title: '置顶权重0' },
      { id: 'pin-order-neg', date: yesterday, level: 'info', pinned: true, pinOrder: -2.5, title: '置顶权重负数' },
      { id: 'unpinned-info', date: today, level: 'info', title: '普通信息' },
    ],
  });

  assert.deepEqual(mixed.map((x) => x.id), [
    'pin-order-neg',          // -2.5
    'pin-order-0',            // 0
    'pin-order-str-1',        // 1 (数字字符串)
    'pin-order-1.5',          // 1.5 (小数)
    'pin-order-2-crit',       // 2, critical (同权重按 level 升序)
    'pin-order-2-promo-new',  // 2, promo, today (同权重同 level 按日期倒序)
    'pin-order-2-promo-old',  // 2, promo, yesterday
    'pin-order-100',          // 100 (有 pinOrder 的 info 仍排在无 pinOrder 的 critical 前面)
    'pin-no-order-crit',      // null, critical
    'pin-no-order-promo',     // null, promo
    'unpinned-order',         // 未置顶：忽略 pinOrder，按 level critical 排在 info 前
    'unpinned-info',          // 未置顶：info
  ]);
  assert.equal(mixed.find((x) => x.id === 'unpinned-order').pinOrder, null, '未置顶条 pinOrder 应归一化为 null');
  assert.equal(mixed.find((x) => x.id === 'pin-order-str-1').pinOrder, 1, '非空数字字符串应解析为数字');
  assert.equal(Object.is(mixed.find((x) => x.id === 'pin-order-0').pinOrder, 0), true);

  // 2. 非法 pinOrder 值全部忽略（置为 null，不报错、退回 level/date 排序）
  const badValues = [null, undefined, '', '   ', true, false, NaN, Infinity, -Infinity, 'abc', [], [1], {}];
  const badItems = badValues.map((val, idx) => ({
    id: `bad-${idx}`,
    date: today,
    level: 'info',
    pinned: true,
    pinOrder: val,
    title: `非法值 ${idx}`,
  }));
  badItems.push({ id: 'neg-zero', date: today, level: 'info', pinned: true, pinOrder: '-0', title: '负零' });
  const badNorm = ctx.normalizeAnnouncementsFeed({ items: badItems });
  assert.equal(badNorm[0].id, 'neg-zero', '有效数值 -0 应归一化为 0 并排在无权重条前面');
  assert.equal(Object.is(badNorm[0].pinOrder, 0), true, '-0 应归一化为 +0');
  for (let i = 0; i < badValues.length; i++) {
    assert.equal(badNorm.find((x) => x.id === `bad-${i}`).pinOrder, null, `非法值 index=${i} 应被忽略为 null`);
  }

  // 3. 永久置顶条（ANN_PERMANENT_IDS）即使未显式写 pinned: true 也能使用 pinOrder
  const perm = ctx.normalizeAnnouncementsFeed({
    items: [
      { id: 'other-pin', date: today, level: 'critical', pinned: true, pinOrder: 2, title: '其他置顶' },
      { id: '2026-11-25-free-opensource-official', date: '2026-11-25', level: 'info', pinOrder: 1, title: '永久声明' },
    ],
  });
  assert.deepEqual(perm.map((x) => x.id), ['2026-11-25-free-opensource-official', 'other-pin']);
  assert.equal(perm[0].pinned, true);
  assert.equal(perm[0].pinOrder, 1);
});

test('pinOrder：mergeFeeds 在线源覆盖、随包保留与 schema 说明完备', async () => {
  const { mergeFeeds, parsePinOrder } = await import('../src/announcements.js');

  // parsePinOrder 边界值
  assert.equal(parsePinOrder(3), 3);
  assert.equal(parsePinOrder(0), 0);
  assert.equal(parsePinOrder(-1.5), -1.5);
  assert.equal(parsePinOrder(' 2 '), 2);
  assert.equal(Object.is(parsePinOrder('-0'), 0), true);
  for (const bad of [null, undefined, '', '  ', true, false, NaN, Infinity, -Infinity, 'x', [], [1], {}]) {
    assert.equal(parsePinOrder(bad), null);
  }

  // 1. 在线源已有有效 pinOrder（含 0）→ 以在线源为准，方便远程动态调整顺序
  const overridden = mergeFeeds(
    {
      items: [
        { id: 'a', pinned: true, pinOrder: 5, title: '在线A' },
        { id: 'b', pinned: true, pinOrder: 0, title: '在线B' },
      ],
    },
    {
      items: [
        { id: 'a', pinned: true, pinOrder: 1, title: '随包A' },
        { id: 'b', pinned: true, pinOrder: 2, title: '随包B' },
      ],
    },
  );
  assert.equal(overridden.items[0].pinOrder, 5, '在线源有效 pinOrder 应覆盖随包');
  assert.equal(overridden.items[1].pinOrder, 0, '在线源 pinOrder: 0 也必须生效覆盖随包');

  // 2. 在线源未传或传非法 pinOrder，而随包为置顶/永久条且带有效 pinOrder → 保留随包 pinOrder
  const retained = mergeFeeds(
    {
      items: [
        { id: 'a', title: '在线A无pinned无order' },
        { id: 'b', pinned: true, pinOrder: '', title: '在线B非法order' },
        { id: '2026-11-25-free-opensource-official', title: '在线永久条无order' },
        { id: 'c', pinned: true, title: '在线C随包未置顶' },
      ],
    },
    {
      items: [
        { id: 'a', pinned: true, pinOrder: 1, title: '随包A' },
        { id: 'b', pinned: true, pinOrder: 2, title: '随包B' },
        { id: '2026-11-25-free-opensource-official', pinOrder: 3, title: '随包永久条' },
        { id: 'c', pinned: false, pinOrder: 4, title: '随包C未置顶' },
        { id: 'd', pinned: true, pinOrder: -1, title: '随包独有D' },
      ],
    },
  );
  const byId = Object.fromEntries(retained.items.map((x) => [x.id, x]));
  assert.equal(byId.a.pinned, true);
  assert.equal(byId.a.pinOrder, 1);
  assert.equal(byId.b.pinOrder, 2);
  assert.equal(byId['2026-11-25-free-opensource-official'].pinOrder, 3);
  assert.equal(byId.c.pinOrder, undefined, '随包未置顶条的 pinOrder 不得覆盖/注入在线源');
  assert.equal(byId.d.pinOrder, -1, '随包独有条应完整保留 pinOrder');

  // 3. 无需合并变更时直接复用原 item 引用（不无谓克隆）
  const origRemote = { items: [{ id: 'a', pinned: true, pinOrder: 2 }] };
  const unchanged = mergeFeeds(origRemote, { items: [{ id: 'a', pinned: true, pinOrder: 1 }] });
  assert.deepEqual(unchanged, origRemote);
  assert.equal(unchanged.items[0], origRemote.items[0]);

  // 4. announcements.json _format 包含 pinOrder 说明，且现有条目未擅自改动展示顺序
  const raw = JSON.parse(await fs.readFile(path.join(ROOT, 'announcements.json'), 'utf8'));
  assert.match(String(raw._format.pinOrder || ''), /pinOrder|权重/, '_format 应说明 pinOrder 字段');
  assert.equal(raw.items.some((x) => x.pinOrder !== undefined), false, '未拍板具体顺序前不擅自给现有条目写 pinOrder');
});

test('panel.html：带 doc 的公告卡片显示「查看详情」，弹窗内安全渲染 md（转义/链接白名单/未闭合不吞字）', async () => {
  const html = await fs.readFile(path.join(ROOT, 'src/panel.html'), 'utf8');
  const today = new Date().toISOString().slice(0, 10);
  const items = [
    { id: 'doc-1', date: today, level: 'critical', title: '反倒卖声明', titleEn: 'Anti-resale', body: '正文', link: 'https://github.com/techysy/CreditDaddy/blob/main/docs/anti-resale-notice.md', doc: 'docs/anti-resale-notice.md' },
    { id: 'link-1', date: today, level: 'info', title: '普通链接', body: '正文', link: 'https://example.com' },
    { id: 'doc-bad', date: today, level: 'info', title: '非法 doc', body: '正文', doc: '../secret.md' },
  ];
  const MD = [
    '# 一级标题',
    '',
    '> 引用 **加粗** 与 `行内码`',
    '',
    '- 列表一 [官网](https://example.com/a)',
    '- 列表二 <https://example.com/b>',
    '',
    '1. 有序一',
    '2. 有序二',
    '',
    '```',
    'const x = 1;',
    '```',
    '',
    '---',
    '',
    '<script>alert(1)</script>',
    '[x](javascript:alert(1))',
    '[d](data:text/html,<script>alert(2)</script>)',
    '**未闭合粗体',
  ].join('\n');
  const { ctx, doc: panelDoc } = await loadPanelAnnCtx(html, async (url) => {
    if (String(url).includes('/api/announce-doc')) {
      return { ok: true, status: 200, headers: new Map(), json: async () => ({ name: 'docs/anti-resale-notice.md', markdown: MD, source: 'bundled' }), text: async () => '{}' };
    }
    return { ok: true, status: 200, headers: new Map(), json: async () => ({ items }), text: async () => JSON.stringify({ items }) };
  });

  // 1. 归一化：只认 docs/xxx.md 白名单，非法 doc 丢弃
  const normalized = ctx.normalizeAnnouncementsFeed({ items });
  assert.equal(normalized.find((x) => x.id === 'doc-1').doc, 'docs/anti-resale-notice.md');
  assert.equal(normalized.find((x) => x.id === 'link-1').doc, '');
  assert.equal(normalized.find((x) => x.id === 'doc-bad').doc, '', '非法 doc 字段应被丢弃');

  // 2. 卡片按钮：「查看详情」只在带 doc 的条目出现；普通 link 条目仍「了解更多」
  ctx.renderAnnouncementsBody(normalized);
  const listHtml = panelDoc.getElementById('announcements-body').innerHTML;
  assert.ok(listHtml.includes('data-ann-doc="docs/anti-resale-notice.md"'), '带 doc 条目应渲染查看详情按钮');
  assert.ok(listHtml.includes('查看详情'));
  assert.equal((listHtml.match(/ann-doc-open/g) || []).length, 1, '仅 doc 条目出查看详情按钮');
  assert.ok(listHtml.includes('href="https://example.com"'), '普通 link 条目仍保留了解更多链接');
  assert.ok(listHtml.includes('了解更多'));

  // 3. md 渲染安全：script 转义、javascript:/data: 链接拦截为纯文本、http 链接放行、未闭合不吞字
  const mdHtml = ctx.annRenderMarkdown(MD);
  assert.ok(mdHtml.includes('<h1>一级标题</h1>'));
  assert.ok(mdHtml.includes('<blockquote>'));
  assert.ok(mdHtml.includes('<strong>加粗</strong>'));
  assert.ok(mdHtml.includes('<code class="cl-code">行内码</code>'));
  assert.ok(mdHtml.includes('<ul><li>列表一 <a class="cl-link" href="https://example.com/a"'));
  assert.ok(mdHtml.includes('href="https://example.com/b"'), '自动链接 <https://…> 应渲染为链接');
  assert.ok(mdHtml.includes('<ol><li>有序一</li><li>有序二</li></ol>'));
  assert.ok(mdHtml.includes('<pre><code>const x = 1;</code></pre>'));
  assert.ok(mdHtml.includes('<hr>'));
  assert.ok(!/<script/i.test(mdHtml), 'script 标签必须被转义，绝不能原样输出');
  assert.ok(mdHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'script 内容应以转义文本展示');
  assert.ok(!/href="javascript:/i.test(mdHtml), 'javascript: 链接必须拦截');
  assert.ok(!/href="data:/i.test(mdHtml), 'data: 链接必须拦截');
  assert.ok(mdHtml.includes('javascript:alert(1)'), '被拦截的链接按纯文本展示（不吞字）');
  assert.ok(mdHtml.includes('**未闭合粗体'), '未闭合粗体标记原样转义不吞字');
  assert.ok(!mdHtml.includes('<strong>未闭合'), '未闭合标记不得吞掉后续内容');
  // 未闭合代码围栏：余下内容整段按代码展示（不吞字、不丢内容）
  const unclosed = ctx.annRenderMarkdown('```\nline1\nline2');
  assert.ok(unclosed.includes('<pre><code>line1\nline2</code></pre>'));

  // 4. 弹窗内阅读视图：打开 → 标题 + 渲染正文 + 在浏览器打开 + 返回公告列表；返回回列表
  await ctx.openAnnDocView('docs/anti-resale-notice.md', 'doc-1');
  const docHtml = panelDoc.getElementById('announcements-body').innerHTML;
  assert.ok(docHtml.includes('反倒卖声明'), '阅读视图应显示公告标题');
  assert.ok(docHtml.includes('<h1>一级标题</h1>'), '阅读视图应渲染 md 正文');
  assert.ok(docHtml.includes('返回公告列表'));
  assert.ok(docHtml.includes('在浏览器打开'));
  assert.ok(docHtml.includes('href="https://github.com/techysy/CreditDaddy/blob/main/docs/anti-resale-notice.md"'), '在浏览器打开指向原 link');
  ctx.closeAnnDocView();
  const backHtml = panelDoc.getElementById('announcements-body').innerHTML;
  assert.ok(backHtml.includes('查看详情'), '返回后应回到公告列表');

  // 5. 加载失败：窗内错误提示 + 重试，不弹浏览器
  const { ctx: failCtx, doc: failDoc } = await loadPanelAnnCtx(html, async (url) => {
    if (String(url).includes('/api/announce-doc')) throw new Error('offline');
    return { ok: true, status: 200, headers: new Map(), json: async () => ({ items }), text: async () => JSON.stringify({ items }) };
  });
  const failNorm = failCtx.normalizeAnnouncementsFeed({ items });
  failCtx.renderAnnouncementsBody(failNorm);
  await failCtx.openAnnDocView('docs/anti-resale-notice.md', 'doc-1');
  const errHtml = failDoc.getElementById('announcements-body').innerHTML;
  assert.ok(errHtml.includes('文档加载失败'), '加载失败应在窗内提示');
  assert.ok(errHtml.includes('offline'), '应带错误原因');
  assert.ok(errHtml.includes('ann-doc-retry-btn'), '应提供重试按钮');
  assert.ok(errHtml.includes('返回公告列表'), '失败态也能返回列表');
});
