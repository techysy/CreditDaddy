/**
 * 在线公告 Feed 服务（对齐 10Router /api/announcements）：
 *   - 10 分钟内存 TTL 缓存；
 *   - 默认请求先返回当前缓存，过期时非阻塞后台刷新；
 *   - 传 ?check=1 时同步阻塞刷新后返回；
 *   - 按顺序从 GitHub raw → fastly.jsdelivr → cdn.jsdelivr → Gitee raw 拉取，
 *     全部失败时兜底返回随包根目录 announcements.json（始终返回合法结构）。
 *   - 在线源成功时也要与随包 announcements.json 并集（按 id 去重，在线源优先）：
 *     只推到测试线 / 还没推到 main 的公告条，在在线源里不存在，不能被在线源整份覆盖掉
 *     （2026-12-27 实锤：ZCode 体验包接口下架条随 1.9.0-test.19 进包，但 main 的在线源只有 8 条，
 *     面板公告里看不到下架说明）。
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ANNOUNCEMENTS_CACHE_TTL_MS = 10 * 60 * 1000;
export const ANNOUNCEMENTS_FETCH_TIMEOUT_MS = 6000;

export const ANNOUNCEMENTS_CANDIDATE_URLS = [
  'https://raw.githubusercontent.com/techysy/CreditDaddy/refs/heads/main/announcements.json',
  'https://fastly.jsdelivr.net/gh/techysy/CreditDaddy@main/announcements.json',
  'https://cdn.jsdelivr.net/gh/techysy/CreditDaddy@main/announcements.json',
  'https://gitee.com/techysy/CreditDaddy/raw/main/announcements.json',
];

function loadBundledAnnouncements() {
  try {
    const raw = JSON.parse(readFileSync(new URL('../announcements.json', import.meta.url), 'utf8'));
    return normalizeFeed(raw) || { items: [] };
  } catch {
    return { items: [] };
  }
}

const BUNDLED_ANNOUNCEMENTS = loadBundledAnnouncements();

// 与 src/panel.html 的 ANN_PERMANENT_IDS 保持一致：永久生效声明即使未显式写 pinned: true 也会被视作置顶
const PERMANENT_ANNOUNCEMENT_IDS = new Set(['2026-11-25-free-opensource-official']);

/**
 * 解析可选的置顶排序权重 pinOrder：
 * 仅接受有限数值（数字或非空数字字符串），拒绝布尔、null、空字符串、NaN、Infinity、数组/对象等非法值，非法返回 null。
 */
export function parsePinOrder(val) {
  if (val === null || val === undefined || typeof val === 'boolean') return null;
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return null;
    return val === 0 ? 0 : val;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    if (!Number.isFinite(n)) return null;
    return n === 0 ? 0 : n;
  }
  return null;
}

export function normalizeFeed(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const items = Array.isArray(data.items) ? data.items : [];
  return {
    ...data,
    items,
  };
}

/**
 * 在线源 + 随包兜底的并集：按 id 去重，在线源优先（同 id 用在线源的版本，方便在线源订正文案与动态调整 pinOrder）；
 * 若在线源未传（或传了非法值）但随包为永久/置顶条且带有有效 pinOrder，则保留随包 pinOrder；
 * 随包里独有的条（还没推到 main 的新公告）保留，排在在线源之后。
 */
export function mergeFeeds(remoteFeed, bundledFeed) {
  const remote = normalizeFeed(remoteFeed) || { items: [] };
  const bundled = normalizeFeed(bundledFeed) || { items: [] };
  if (!bundled.items.length) return remote;
  const bundledPinned = new Set();
  const bundledPinOrders = new Map();
  for (const it of bundled.items) {
    if (!it || !it.id) continue;
    const isPinned = Boolean(it.pinned);
    if (isPinned) bundledPinned.add(it.id);
    if (isPinned || PERMANENT_ANNOUNCEMENT_IDS.has(it.id)) {
      const order = parsePinOrder(it.pinOrder);
      if (order !== null) bundledPinOrders.set(it.id, order);
    }
  }
  let changed = false;
  const remoteItems = (bundledPinned.size || bundledPinOrders.size)
    ? remote.items.map((it) => {
      if (!it || !it.id) return it;
      const needPin = bundledPinned.has(it.id) && !it.pinned;
      const needPinOrder = bundledPinOrders.has(it.id) && parsePinOrder(it.pinOrder) === null;
      if (!needPin && !needPinOrder) return it;
      changed = true;
      return {
        ...it,
        ...(needPin ? { pinned: true } : {}),
        ...(needPinOrder ? { pinOrder: bundledPinOrders.get(it.id) } : {}),
      };
    })
    : remote.items;
  const seen = new Set(remoteItems.map((it) => it && it.id).filter(Boolean));
  const extra = bundled.items.filter((it) => it && it.id && !seen.has(it.id));
  if (!extra.length && !changed) return remote;
  return { ...remote, items: [...remoteItems, ...extra] };
}

export function createAnnouncementsService({
  bundledFeed = BUNDLED_ANNOUNCEMENTS,
  candidateUrls = ANNOUNCEMENTS_CANDIDATE_URLS,
  ttlMs = ANNOUNCEMENTS_CACHE_TTL_MS,
  timeoutMs = ANNOUNCEMENTS_FETCH_TIMEOUT_MS,
  fetchImpl = (...args) => globalThis.fetch(...args),
  nowFn = () => Date.now(),
} = {}) {
  const safeFallback = normalizeFeed(bundledFeed) || { items: [] };
  const memoryCache = {
    feed: safeFallback,
    fetchedAt: 0,
  };
  let inFlightPromise = null;

  async function fetchRemoteFeed() {
    if (inFlightPromise) return inFlightPromise;
    inFlightPromise = (async () => {
      const urls = (Array.isArray(candidateUrls) ? candidateUrls : []).filter(Boolean);
      for (const url of urls) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const res = await fetchImpl(url, {
            cache: 'no-store',
            signal: controller.signal,
          });
          if (!res || !res.ok) continue;
          const json = await res.json();
          const norm = normalizeFeed(json);
          if (norm && norm.items.length > 0) {
            memoryCache.feed = mergeFeeds(norm, safeFallback);
            memoryCache.fetchedAt = nowFn();
            return { ok: true, source: url, feed: memoryCache.feed };
          }
        } catch {
          // 单个源超时 / 网络错误 / 非法 JSON → 顺延下一个镜像源
        } finally {
          clearTimeout(timer);
        }
      }
      return { ok: false, source: 'bundled', feed: memoryCache.feed || safeFallback };
    })().finally(() => {
      inFlightPromise = null;
    });
    return inFlightPromise;
  }

  async function getAnnouncements({ check = false } = {}) {
    const isStale = memoryCache.fetchedAt === 0 || (nowFn() - memoryCache.fetchedAt > ttlMs);
    if (check) {
      await fetchRemoteFeed();
    } else if (isStale) {
      // 非阻塞后台刷新：先立即返回当前缓存 / 随包兜底数据
      fetchRemoteFeed().catch(() => {});
    }
    return memoryCache.feed || safeFallback;
  }

  function getState() {
    return {
      feed: memoryCache.feed,
      fetchedAt: memoryCache.fetchedAt,
      inFlight: Boolean(inFlightPromise),
    };
  }

  return {
    getAnnouncements,
    fetchRemoteFeed,
    getState,
  };
}

const defaultService = createAnnouncementsService();

export function getAnnouncements(opts) {
  return defaultService.getAnnouncements(opts);
}

export function getBundledAnnouncements() {
  return BUNDLED_ANNOUNCEMENTS;
}

// ── 公告关联的独立 md 文档（弹窗内阅读）：GET /api/announce-doc?name=docs/xxx.md ──
// 白名单只放行 docs/ 下的单层 .md 文件；解析后必须落在应用根 docs/ 内（防路径穿越）。
// 随包兜底读随包文件（与 announcements.json 同级：dev = <repo>/docs/，打包后 = resources/creditdaddy/docs/）；
// ?check=1 走与公告同款的在线镜像链（把 announcements.json 换成对应 md 路径），10 分钟内存缓存，失败回退随包内容。
export const ANNOUNCE_DOC_NAME_RE = /^docs\/[a-z0-9._-]+\.md$/;
export const ANNOUNCE_DOC_CACHE_TTL_MS = 10 * 60 * 1000;
const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 归一化文档名：接受 docs/xxx.md、xxx.md、xxx（自动补 docs/ 与 .md）；非法一律 null */
export function normalizeAnnounceDocName(raw) {
  if (typeof raw !== 'string') return null;
  let name = raw.trim();
  if (!name) return null;
  if (!name.startsWith('docs/')) {
    if (/^[a-z0-9_-]+$/.test(name)) name = 'docs/' + name + '.md';        // 裸文件名（无点、无扩展名）→ 补 docs/ 与 .md
    else if (/^[a-z0-9._-]+\.md$/.test(name)) name = 'docs/' + name;     // 裸 .md 文件名 → 补 docs/
  }
  if (!ANNOUNCE_DOC_NAME_RE.test(name)) return null;
  const base = name.slice('docs/'.length);
  if (!base || base.startsWith('..') || base === '.md') return null;
  return name;
}

/** 解析文档绝对路径：解析结果必须落在应用根 docs/ 内且是直接子文件，否则 null（路径穿越拒绝） */
export function resolveAnnounceDocPath(name, appRoot = APP_ROOT) {
  const norm = normalizeAnnounceDocName(name);
  if (!norm) return null;
  const docsRoot = path.resolve(appRoot, 'docs');
  const abs = path.resolve(appRoot, norm);
  const rel = path.relative(docsRoot, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  if (rel.includes(path.sep) || rel.includes('/') || rel.includes('\\')) return null;
  return { name: norm, abs };
}

/** 在线镜像地址：与公告候选源同链，把末尾 announcements.json 换成对应 md 相对路径 */
export function announceDocCandidateUrls(name, candidateUrls = ANNOUNCEMENTS_CANDIDATE_URLS) {
  return (Array.isArray(candidateUrls) ? candidateUrls : [])
    .filter(Boolean)
    .map((u) => String(u).replace(/announcements\.json$/, name));
}

export function createAnnounceDocService({
  appRoot = APP_ROOT,
  candidateUrls = ANNOUNCEMENTS_CANDIDATE_URLS,
  ttlMs = ANNOUNCE_DOC_CACHE_TTL_MS,
  timeoutMs = ANNOUNCEMENTS_FETCH_TIMEOUT_MS,
  fetchImpl = (...args) => globalThis.fetch(...args),
  nowFn = () => Date.now(),
  readBundledDoc = (resolved) => readFileSync(resolved.abs, 'utf8'),
} = {}) {
  const cache = new Map();       // name → { markdown, source, fetchedAt }
  const inFlight = new Map();    // name → Promise<string|null>

  function readBundled(resolved) {
    try {
      const text = readBundledDoc(resolved);
      return typeof text === 'string' && text.trim() ? text : null;
    } catch {
      return null;
    }
  }

  async function fetchRemoteDoc(name) {
    if (inFlight.has(name)) return inFlight.get(name);
    const p = (async () => {
      for (const url of announceDocCandidateUrls(name, candidateUrls)) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const res = await fetchImpl(url, { cache: 'no-store', signal: controller.signal });
          if (!res || !res.ok) continue;
          const text = await res.text();
          if (typeof text === 'string' && text.trim()) return text;
        } catch {
          // 单个镜像超时 / 网络错误 → 顺延下一个
        } finally {
          clearTimeout(timer);
        }
      }
      return null;
    })().finally(() => {
      inFlight.delete(name);
    });
    inFlight.set(name, p);
    return p;
  }

  /**
   * 取公告文档：
   *   check=true  → 阻塞拉在线最新（成功写缓存并回 source:'online'），全挂回退随包文件（source:'bundled'）
   *   check=false → 缓存新鲜直接回；否则回随包文件（非阻塞后台刷新，对齐公告 Feed 行为）
   * 返回 { ok:true, name, markdown, source:'online'|'bundled' } 或 { ok:false, status:400|404, error }
   */
  async function getDoc({ name, check = false } = {}) {
    const resolved = resolveAnnounceDocPath(name, appRoot);
    if (!resolved) return { ok: false, status: 400, error: '无效的文档路径' };
    const key = resolved.name;
    const hit = cache.get(key);
    const fresh = hit && (nowFn() - hit.fetchedAt <= ttlMs);
    const done = (markdown, source) => ({ ok: true, name: key, markdown, source });

    if (check) {
      const online = await fetchRemoteDoc(key);
      if (online !== null) {
        cache.set(key, { markdown: online, source: 'online', fetchedAt: nowFn() });
        return done(online, 'online');
      }
      const bundled = readBundled(resolved);
      if (bundled !== null) return done(bundled, 'bundled');
      if (hit) return done(hit.markdown, hit.source);
      return { ok: false, status: 404, error: '文档不存在' };
    }

    if (fresh) return done(hit.markdown, hit.source);
    const bundled = readBundled(resolved);
    if (!inFlight.has(key)) {
      fetchRemoteDoc(key).then((online) => {
        if (online !== null) cache.set(key, { markdown: online, source: 'online', fetchedAt: nowFn() });
      }).catch(() => {});
    }
    if (bundled !== null) return done(bundled, 'bundled');
    if (hit) return done(hit.markdown, hit.source);
    return { ok: false, status: 404, error: '文档不存在' };
  }

  return { getDoc, fetchRemoteDoc };
}

const defaultDocService = createAnnounceDocService();

export function getAnnounceDoc(opts) {
  return defaultDocService.getDoc(opts);
}
