/**
 * Antigravity（反重力）额度客户端 —— 只读，不代理推理、不推 10Router。
 *
 * 协议照 10router 现成实现（open-sse/services/usage/google.js +
 * antigravityWeeklyQuota.js + providers/registry/antigravity.js）。默认走
 * v1internal:retrieveUserQuotaSummary：按模型族分「5 小时 / 每周」两个窗口，
 * 归一化成 0–100 百分比（上游只给 remainingFraction，没有绝对条数）；
 * summary 拿不到分组时回落 v1internal:fetchAvailableModels 的逐模型配额。
 *
 * projectId 来源：账号 meta.projectId（登录/前次查询落库）→ loadCodeAssist 实时解析。
 * refresh token 是 Google 标准非轮换 refresh，CD 是唯一持有者（这条线不进同步表）。
 */

import { FETCH_TIMEOUT_MS } from './constants.js';
import { t } from './i18n.js';
import { refreshAccessToken } from './antigravityAuth.js';
import { fetchJsonRace } from './zcodeClient.js';

const IDE_BASE = 'https://daily-cloudcode-pa.googleapis.com';
const LOAD_PROJECT_URL = 'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist';
const SUMMARY_URLS = [
  'https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary',
  'https://daily-cloudcode-pa.sandbox.googleapis.com/v1internal:retrieveUserQuotaSummary',
  'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary',
];
const MODELS_URL = `${IDE_BASE}/v1internal:fetchAvailableModels`;
const GEMINI_QUOTA_URL = `${IDE_BASE}/v1internal:retrieveUserQuota`;
// 10R #98：消费级/免费档 Antigravity 账号的 loadCodeAssist 不返回
// cloudaicompanionProject，onboardUser 对这类账号也只回 done:true；
// 官方消费级共享哨兵项目才是这些账号的正确 project，三个 quota RPC 都认它。
const CONSUMER_PROJECT_ID = 'aicode-consumers';
const GEMINI_WINDOW_MS = 6 * 60 * 60 * 1000;
const USER_AGENT = 'antigravity/ide/2.32.1 darwin/arm64';
const CLIENT_METADATA = { ideType: 9, platform: 5, pluginType: 2 };   // platform=5=Windows（本机口径）

function authError(message) {
  return Object.assign(new Error(message), { auth: true });
}

async function req(url, { method = 'GET', headers = {}, body, fetchImpl = null } = {}) {
  // 生产默认走 fetchJsonRace：CD 直连 Google 在用户网络里会 fetch failed，
  // 面板代理配置 / HTTPS_PROXY 经这条才生效（与换票/登录统一）。
  if (fetchImpl === null) {
    return fetchJsonRace(url, {
      method,
      headers: { Accept: 'application/json', ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}),
      timeoutMs: FETCH_TIMEOUT_MS,
    });
  }
  return fetchImpl(url, {
    method,
    headers: { Accept: 'application/json', ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
}

/** 带一次 refresh 重试的请求；新 token 对通过 ctx.onRefresh 回写账号库 */
async function withAuth(account, ctx, fn) {
  const doFetch = (token, extra = {}) => fn(token, ctx.fetchImpl || null, extra);
  let r = await doFetch(account.token);
  if (r.status !== 401 && r.status !== 403) return r;
  if (!account.refreshToken) throw authError(t('Antigravity 凭据已过期，请重新浏览器登录'));
  let tokens;
  try {
    tokens = await refreshAccessToken(account.refreshToken, { fetchImpl: ctx.fetchImpl || undefined });
  } catch {
    throw authError(t('Antigravity 凭据已过期且续期失败，请重新浏览器登录'));
  }
  await ctx.onRefresh?.({ token: tokens.access_token, refreshToken: tokens.refresh_token || account.refreshToken, expiresAt: tokens.expires_in ? new Date(Date.now() + Number(tokens.expires_in) * 1000).toISOString() : null });
  return doFetch(tokens.access_token, { refreshed: true });
}

/**
 * 将 loadCodeAssist 响应归一化为结构化套餐规格：
 *   - tier      官方完整方案名（优先 paidTier.name，其次非占位 currentTier.name，free-tier 回退 'Free'）
 *   - tierId    官方档位 ID（如 g1-pro-tier / g1-ultra-tier / free-tier）
 *   - planLabel 适合卡片描边小徽标的短标签（如 Pro · Trial / Pro / Ultra / Free）
 *   - isTrial   是否为试用版（Trial）
 */
export function normalizeAntigravityPlan(data) {
  const d = data || {};
  const paid = d.paidTier && typeof d.paidTier === 'object' ? d.paidTier : null;
  const cur = d.currentTier && typeof d.currentTier === 'object' ? d.currentTier : null;
  const paidName = paid?.name ? String(paid.name).trim() : '';
  const curName = cur?.name ? String(cur.name).trim() : '';
  const defaultTier = Array.isArray(d.allowedTiers)
    ? d.allowedTiers.find((x) => x?.isDefault && x?.id)
    : null;
  const tierId = String(paid?.id || cur?.id || defaultTier?.id || '').trim() || null;
  const isTrial = /\btrial\b/i.test(`${paidName} ${paid?.description || ''} ${paid?.upgradeSubscriptionText || ''}`);
  // currentTier.name 在消费级账号上固定是产品占位名 "Antigravity"，不作为套餐名展示
  const meaningfulCurName = curName && !/^antigravity$/i.test(curName) ? curName : '';
  let tier = paidName || meaningfulCurName || null;
  if (!tier && tierId === 'free-tier') tier = 'Free';
  if (!tier && tierId && tierId !== 'standard-tier') tier = tierId;

  const hint = `${paidName} ${tierId || ''} ${meaningfulCurName}`.toLowerCase();
  let planLabel = null;
  if (/ultra/.test(hint)) planLabel = isTrial ? 'Ultra · Trial' : 'Ultra';
  else if (/\bpro\b/.test(hint)) planLabel = isTrial ? 'Pro · Trial' : 'Pro';
  else if (tierId === 'free-tier' || /\bfree\b/.test(hint)) planLabel = 'Free';
  else if (paidName) planLabel = paidName;
  else if (meaningfulCurName) planLabel = meaningfulCurName;

  return { tier, tierId, planLabel, isTrial };
}

/** loadCodeAssist → projectId / 结构化套餐规格；失败返回 null（额度接口可自己带 project 兜底） */
export async function loadCodeAssist(token, { fetchImpl = null } = {}) {
  try {
    const res = await req(LOAD_PROJECT_URL, {
      method: 'POST',
      fetchImpl,
      headers: { Authorization: `Bearer ${token}`, 'User-Agent': USER_AGENT, 'Content-Type': 'application/json' },
      body: { metadata: CLIENT_METADATA, mode: 1 },
    });
    if (!res.ok) return null;
    const d = await res.json().catch(() => null);
    const project = d?.cloudaicompanionProject;
    const projectId = typeof project === 'string' ? project.trim() : (project?.id ? String(project.id).trim() : '');
    return { projectId: projectId || null, ...normalizeAntigravityPlan(d) };
  } catch { return null; }
}

function normalizeReset(v) {
  if (!v) return null;
  const n = Number(v);
  if (Number.isFinite(n) && n > 0) return new Date(n < 1e12 ? n * 1000 : n).toISOString();
  const ms = Date.parse(String(v));
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

function fraction(b) {
  const top = b?.remainingFraction;
  // 上游既发过数字也发过 {remainingFraction: 0.6} 的嵌套对象——“数字型”必须排除对象，
  // 否则 Number({...}) = NaN 会把嵌套形态整个丢掉（实测 10R 双形态兼容口径）
  if (top !== null && typeof top !== 'object' && Number.isFinite(Number(top))) return Number(top);
  const nested = Number(b?.remaining?.remainingFraction ?? top?.remainingFraction);
  return Number.isFinite(nested) ? nested : null;
}

/** 窗口判定：显式 window 优先，否则看 bucketId / displayName 文本 */
function bucketWindow(b) {
  const s = `${b?.window || ''} ${b?.bucketId || ''} ${b?.displayName || ''}`.toLowerCase();
  if (/5h|five[\s_-]?hour|hourly/.test(s)) return '5h';
  if (/weekly|week/.test(s)) return 'weekly';
  return null;
}

/** summary 响应 → 统一 parts（每族 5h + 每周，百分比口径），与面板 percentScale 行匹配 */
export function parseQuotaSummary(data) {
  const root = data || {};
  const groups = Array.isArray(root.groups) ? root.groups
    : Array.isArray(root.quotaSummary?.groups) ? root.quotaSummary.groups : [];
  const parts = [];
  for (const g of groups) {
    if (!g || typeof g !== 'object') continue;
    const family = String(g.displayName || '').trim() || t('模型组');
    const seen = new Set();
    const buckets = (Array.isArray(g.buckets) ? g.buckets : [])
      .filter((b) => b && typeof b === 'object' && b.disabled !== true)
      .sort((a, b) => (bucketWindow(a) === '5h' ? 0 : bucketWindow(a) === 'weekly' ? 1 : 2) - (bucketWindow(b) === '5h' ? 0 : bucketWindow(b) === 'weekly' ? 1 : 2));
    for (const b of buckets) {
      const w = bucketWindow(b);
      if (!w || seen.has(w)) continue;
      const f = fraction(b);
      if (f === null || f < 0) continue;
      seen.add(w);
      const remainingPct = Math.max(0, Math.min(100, f * 100));
      const resetAt = normalizeReset(b.resetTime);
      parts.push({
        name: `${family} · ${w === '5h' ? t('5 小时窗口') : t('每周窗口')}`,
        total: 0,
        used: 0,
        remaining: 0,
        remainingPercentage: remainingPct,
        percentScale: true,
        recurring: true,
        resetAt,
        // 无 resetAt 且满额 = 不限量；不再显示「重置」
        unlimited: !resetAt && f >= 1,
      });
    }
  }
  return parts;
}

/** fetchAvailableModels 兜底：逐模型配额（同样百分比口径） */
/**
 * 10R 2026-12-01 组合桶：daily-host 的 retrieveUserQuotaSummary 只回 Claude/GPT 组时，
 * retrieveUserQuota 里的 gemini-* 逐模型桶要按「剩余比例取最保守值」聚合成
 * Gemini Models 的 5h / 每周两行（reset 超过 6h 判 weekly）。
 */
export function parseGeminiQuota(data, now = Date.now()) {
  const buckets = Array.isArray(data?.buckets) ? data.buckets : [];
  const best = {};
  for (const b of buckets) {
    if (!/^gemini/i.test(String(b?.modelId || ''))) continue;
    if (b?.disabled === true) continue;
    const f = fraction(b);
    if (f === null || f < 0) continue;
    const remaining = Math.min(1, f);
    const resetMs = Date.parse(String(b?.resetTime ?? ''));
    const validReset = Number.isFinite(resetMs);
    const w = validReset && resetMs - now > GEMINI_WINDOW_MS ? 'weekly' : '5h';
    const resetAt = validReset ? new Date(resetMs).toISOString() : null;
    const prev = best[w];
    // 最保守：剩余少的赢；一样低则取更早重置（真正卡住额度的那条）
    if (!prev || remaining < prev.remaining ||
      (remaining === prev.remaining && resetAt && (!prev.resetAt || resetAt < prev.resetAt))) {
      best[w] = { remaining, resetAt };
    }
  }
  return Object.entries(best).map(([w, v]) => ({
    name: `Gemini Models · ${w === '5h' ? t('5 小时窗口') : t('每周窗口')}`,
    total: 0, used: 0, remaining: 0,
    remainingPercentage: Math.max(0, Math.min(100, Math.round(v.remaining * 10000) / 100)),
    percentScale: true, recurring: true,
    resetAt: v.resetAt,
    unlimited: !v.resetAt && v.remaining >= 1,
  }));
}

export function parseModelQuotas(data, { importantModels = null } = {}) {
  const models = data?.models;
  if (!models || typeof models !== 'object') return [];
  const parts = [];
  for (const [key, info] of Object.entries(models)) {
    const qi = info?.quotaInfo;
    if (!qi) continue;
    if (importantModels && !importantModels.includes(key)) continue;
    const f = fraction(qi);
    if (f === null || f < 0) continue;
    parts.push({
      name: info.displayName || key,
      total: 0,
      used: 0,
      remaining: 0,
      remainingPercentage: Math.max(0, Math.min(100, f * 100)),
      percentScale: true,
      recurring: true,
      resetAt: normalizeReset(qi.resetTime),
    });
  }
  return parts;
}

export function isThirdPartyQuotaPart(part) {
  return /claude|gpt|anthropic|openai|\b3p\b/i.test(String(part?.name || ''));
}

/**
 * 依据 fetchAvailableModels 响应判断账号是否真实可用第三方模型（Claude / GPT）。
 * - 响应缺少非空 models 对象时返回 null（未知，不贸然删组，避免接口临时失败误伤付费号）；
 * - 存在至少一个未禁用且带 quotaInfo 的第三方模型返回 true；
 * - models 非空但所有第三方模型均为 disabled 或缺失时返回 false（如 Google AI Pro · Trial）。
 */
export function hasAvailableThirdPartyModel(data) {
  const models = data?.models;
  if (!models || typeof models !== 'object') return null;
  const entries = Object.entries(models);
  if (!entries.length) return null;
  for (const [key, info] of entries) {
    if (!info || typeof info !== 'object') continue;
    const provider = String(info.modelProvider || '');
    const isThirdParty = provider === 'MODEL_PROVIDER_ANTHROPIC'
      || provider === 'MODEL_PROVIDER_OPENAI'
      || /claude|gpt/i.test(key)
      || /claude|gpt/i.test(String(info.displayName || ''));
    if (!isThirdParty) continue;
    if (info.disabled === true || /-disabled$/i.test(key)) continue;
    if (info.quotaInfo && typeof info.quotaInfo === 'object') return true;
  }
  return false;
}

/** 额度查询（providers.js 入口）。返回统一 quota 结构，parts 走 percentScale 百分比行。 */
export async function fetchAntigravityQuota(account, ctx = {}) {
  const fetchImpl = ctx.fetchImpl || fetch;
  const headers = (token) => ({
    Authorization: `Bearer ${token}`,
    'User-Agent': USER_AGENT,
    'Content-Type': 'application/json',
    'X-Client-Name': 'antigravity',
    'X-Client-Version': '2.32.1',
  });
  // 1) projectId：库里有就用，没现成的实时 loadCodeAssist 解析并回写 meta。
  // 10R #98：消费级账号 loadCodeAssist 没有 cloudaicompanionProject，
  // 正确项目就是官方共享哨兵 aicode-consumers——绝不用它判断「额度读不到」。
  let projectId = account.meta?.projectId || null;
  let tier = account.meta?.tier || null;
  let tierId = account.meta?.tierId || null;
  let planLabel = account.meta?.planLabel || null;
  let isTrial = Boolean(account.meta?.isTrial || /\btrial\b/i.test(String(tier || '')));
  // 已有 projectId 但尚未补齐套餐规格（如老版本落库的 meta.tier=null）时补拉一次 loadCodeAssist
  if (!projectId || !planLabel) {
    const hadProject = Boolean(projectId);
    const sub = await loadCodeAssist(account.token, { fetchImpl });
    if (sub) {
      projectId = sub.projectId || projectId || CONSUMER_PROJECT_ID;
      tier = sub.tier || tier;
      tierId = sub.tierId || tierId;
      planLabel = sub.planLabel || planLabel;
      isTrial = Boolean(sub.isTrial || (sub.tier ? /\btrial\b/i.test(sub.tier) : isTrial));
      await ctx.onMeta?.({
        projectId,
        tier: tier || null,
        tierId: tierId || null,
        planLabel: planLabel || null,
        isTrial,
        ...(hadProject ? {} : { consumerFallback: !sub.projectId }),
      });
    } else if (!hadProject) {
      projectId = CONSUMER_PROJECT_ID;
      await ctx.onMeta?.({ projectId, tier: tier || null, consumerFallback: true });
    }
  }

  // 2) summary 三主机依次尝试，第一份带可用 groups 的胜出（10R daily-first 口径）
  let lastStatus = 0;
  let parts = [];
  for (const url of SUMMARY_URLS) {
    const r = await withAuth(account, ctx, (token, f) => req(url, { method: 'POST', fetchImpl: f, headers: headers(token), body: { project: projectId } }));
    lastStatus = r.status;
    if (!r.ok || r.status === 401 || r.status === 403) continue;
    const raw = await r.json().catch(() => null);
    parts = parseQuotaSummary(raw);
    if (parts.length) break;
  }

  // 2.5) 实测 Google AI Pro · Trial：retrieveUserQuotaSummary 仍会下发假的
  // Claude/GPT 100% 满额组，但 fetchAvailableModels 中 Claude/GPT 全部 disabled 且无 quotaInfo。
  // 当 summary 含第三方组时用 fetchAvailableModels 复核；明确不可用（或失败但 tier 明确为 Trial）时剔除。
  let modelsRaw = null;
  let modelsFetched = false;
  if (parts.some(isThirdPartyQuotaPart)) {
    const mr = await withAuth(account, ctx, (token, f) => req(MODELS_URL, { method: 'POST', fetchImpl: f, headers: headers(token), body: { project: projectId } }));
    modelsFetched = true;
    if (mr.ok) modelsRaw = await mr.json().catch(() => null);
    const available = hasAvailableThirdPartyModel(modelsRaw);
    if (available === false || (available === null && isTrial)) {
      parts = parts.filter((p) => !isThirdPartyQuotaPart(p));
    }
  }

  // 3) 组合桶（10R 2026-12-01）：daily summary 只回 Claude/GPT 组时，
  // retrieveUserQuota 的 gemini-* 桶按最保守剩余聚合成 Gemini Models 5h/每周两行。
  if (!parts.some((p) => p.name.startsWith('Gemini Models'))) {
    const r = await withAuth(account, ctx, (token, f) => req(GEMINI_QUOTA_URL, { method: 'POST', fetchImpl: f, headers: headers(token), body: { project: projectId } }));
    if (r.ok) {
      const raw = await r.json().catch(() => null);
      parts.push(...parseGeminiQuota(raw));
    }
  }

  // 4) summary + 组合桶全挂 → fetchAvailableModels 兜底（复用 2.5 已拉到的结果，避免重复请求）
  if (!parts.length) {
    if (!modelsFetched) {
      const r = await withAuth(account, ctx, (token, f) => req(MODELS_URL, { method: 'POST', fetchImpl: f, headers: headers(token), body: { project: projectId } }));
      if (r.status === 401 || r.status === 403) throw authError(t('Antigravity 凭据已过期，请重新浏览器登录'));
      if (r.ok) modelsRaw = await r.json().catch(() => null);
    }
    if (modelsRaw) parts = parseModelQuotas(modelsRaw);
  }
  if (!parts.length) throw new Error(t('Antigravity 额度读取失败（HTTP {status}），上游可能暂不可用', { status: lastStatus || '—' }));

  const watched = parts.filter((p) => Number.isFinite(p.remainingPercentage));
  const avg = watched.length ? Math.round(watched.reduce((s, p) => s + p.remainingPercentage, 0) / watched.length) : 0;
  return {
    total: 100,
    used: 100 - avg,
    remaining: avg,
    remainingPercentage: avg,
    percentScale: true,
    exceeded: watched.length > 0 && watched.every((p) => p.remainingPercentage <= 0),
    plan: tier || null,
    planLabel: planLabel || null,
    tierId: tierId || null,
    isTrial,
    planExpiresAt: null,
    parts,
  };
}

/** 账号身份校验（userinfo；只认有 sub 的响应） */
export async function verifyAntigravityAccount(account) {
  const { fetchUserInfo } = await import('./antigravityAuth.js');
  const ui = await fetchUserInfo(account.token);
  if (!ui.sub) {
    const e = new Error(t('Antigravity 凭据已失效或 userinfo 读不到身份，请重新浏览器登录'));
    e.auth = true;
    throw e;
  }
  return { name: ui.name || ui.email || null, uid: String(ui.sub), email: ui.email || null };
}
