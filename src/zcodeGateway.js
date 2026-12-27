/**
 * ZCode 免费额度网关 — 已于 2026-12-26（1.9.0-test.19）下架。
 *
 * 下架原因：上游 Start Plan 禁止把额度代理到非 ZCode 客户端，违规代理会被直接停用账号
 * （3012「你的 Start Plan 因违规使用（例如将其代理到非 ZCode 客户端）已被停用」）。
 * 本版起 daemon 不再注册数据面路由（/gateway/zcode/v1/messages、/gateway/zcode/v1/models
 * 与旧别名 /gateway/v1/messages、/v1/messages 均回 404）与管理 API（/api/zcode-gateway 回 410），
 * 桌面壳也去掉了备用整链委托；handleGateway 恒回 410、gatewayStatus 只回下架状态，
 * 绝不再打上游、不轮换账号。
 *
 * 文件保留原因：gateway-models / robustness-audit 等既有回归用例仍 import 本模块的函数名
 * （GATEWAY_MODELS、remoteAllowed、recentLabelsInWindow 等），旧逻辑留作模块态不删。
 * 恢复线见 CHANGELOG 1.9.0-test.19 条目：git revert 本笔即可（同 Croli 下架配方）。
 */

import { claimToken, fetchCaptchaConfig, fetchJsonRace, fetchZcodeQuota } from './zcodeClient.js';
import { prefetchOsKey } from './zcrypto.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ZCode 4.2.1 客户端指纹（2026-12-25 与 10Router #242 同步实证）：
// zcode-plan/anthropic/v1/messages 对 GLM-5.4 实施双重硬校验——
//   1) User-Agent 版本号 >= 4.1.0，必须是三段 ZCode/4.2.1（四段 PE 版本不行），不发 X-ZCode-App-Version；
//   2) system[0..1] 必须精确匹配 4.2.1 双段通用提示词前缀（旧 zcodePlanShape.json 三段 system 直接 405 [3012]）。
// 保留 currentDate 提醒块与 metadata 会话形状；提示词已脱敏（见 issue #16）。
const __dirname = path.dirname(fileURLToPath(import.meta.url));
let PLAN_SHAPE = null;
try { PLAN_SHAPE = JSON.parse(readFileSync(path.join(__dirname, 'zcodeSystemPrefix.json'), 'utf8')); } catch {}
const ZCODE_PLAN_UA = 'ZCode/4.2.1';

import { getZcodeCaptchaProvider } from './zcodeAutoClaim.js';
import { gatewayHostSuggestion } from './tenrouter.js';

// 整链补全提供者（桌面版注册）：隐藏窗口内「真 Chromium 求解验证码 + 同源发起补全」，
// 规避 Node fetch 的 TLS 指纹风控。签名 ({ captchaCfg, jwt, rawBody }) → { status, contentType, body }。
let completionProvider = null;
export function setZcodeCompletionProvider(fn) { completionProvider = typeof fn === 'function' ? fn : null; }
export function getZcodeCompletionProvider() { return completionProvider; }
import { loadAccounts, loadSettings, saveSettings, loadState, withState } from './store.js';
import crypto from 'node:crypto';
import os from 'node:os';
import { logger, summarizeAttempts } from './logger.js';
import { t } from './i18n.js';
import { formatDurationMs } from './formatDuration.js';
import { sendAnthropicModelList } from './gatewayModels.js';

// Start Plan 补全端点已确认的模型。
export const GATEWAY_MODELS = ['GLM-5.3-Flash'];

const PLAN_MESSAGES_URL = 'https://zcode.z.ai/api/v1/zcode-plan/anthropic/v1/messages';
const CAPTCHA_CACHE_TTL_MS = 30_000;
const ACCOUNT_COOLING_MS = 5 * 60_000;   // 额度不足（402）等「非限流」失败的冷却
const MAX_ATTEMPTS = 6;
// 429 限流的退避阶梯：30s → 1min → 2min → 5min → 10min，之后一直停在 10min。
// 前四档基本翻倍（上游限流窗口多在分钟级，起步 30s 能快速恢复），
// 2min → 5min 那跳是陡的（×2.5）：说明再往后就是真被持续限流了，给到 10min 兜底后不再涨，
// 避免「一直被限流的号」被永久排除在轮换之外。见 markRateLimited。
const RATE_LIMIT_BACKOFF_MS = [30_000, 60_000, 120_000, 300_000, 600_000];
// 上游补全墙钟上限（响应头到齐后 body 仍可流式跑这么久）
const UPSTREAM_TIMEOUT_MS = 600_000;
// 连接段（DNS/TCP/TLS/首字节）限时：上游黑洞挂死时几秒内换下一条路 / 代理兜底，
// 而不是吊满 10 分钟——这是「网关很慢 / 卡住」体感的主要来源
const UPSTREAM_CONNECT_MS = 15_000;

// ── 下架说明（2026-12-26，1.9.0-test.19）──

// ZCode 体验包接口（/gateway/zcode/v1/messages）已下架：上游 Start Plan 禁止把额度代理到非 ZCode 客户端，
// 违规代理会直接停用账号（3012「你的 Start Plan 因违规使用…已被停用」）。
// 本模块保留旧函数名与模块态，只为既有回归用例（gateway-models / robustness-audit 等）能继续 import；
// daemon 已不再注册数据面路由与管理 API，handleGateway 恒回 410。

// ── 账号轮换状态（进程内；重启即清零） ──

let rrIndex = 0;
const cooling = new Map();  // accountId → 冷却截止(ms)
// accountId → 连续 429 次数（成功即清零）：决定本次 429 走到退避阶梯的哪一档
const coolingStreak = new Map();
const dead = new Map();     // accountId → 拉黑时的凭据指纹（指纹变化 = 已重新登录导入，自动复活）
// 上游账号级停用（3012 "Start Plan 因违规使用…已被停用"）：accountId → { reason, at, fingerprint }。
// 与 dead（JWT 失效）分开打标：停用号退出轮换，但日志/面板能看出「已停用」与上游原文；
// 凭据更新（重新登录导入或换新号）即自动复活，不会永久挡住恢复后的号。
const suspended = new Map();
// 会话粘滞（用户选 A）：sessionId → { accountId, at }。同一段对话的多轮固定用同一个号，
// TTL 到期让位给轮转，避免冷会话长期占号。声明放这里是因为 __resetForTests 要清它。
const sessionSticky = new Map();

function markCooling(id, ms = ACCOUNT_COOLING_MS) { cooling.set(id, Date.now() + ms); }

/**
 * 429 限流：按连续次数走退避阶梯（30s → 1min → 2min → 5min → 10min 封顶）。
 * 上游限流窗口通常在分钟级，从 30s 起步能快速恢复，又不会像固定 5 分钟那样
 * 一直撞在限流窗口里（日志里清一色「冷却 5 分钟」就是这么来的）。
 * 成功时 resetCoolingStreak 清零，所以偶发 429 不会累积。
 */
function markRateLimited(id) {
  const streak = (coolingStreak.get(id) || 0) + 1;
  coolingStreak.set(id, streak);
  const ms = RATE_LIMIT_BACKOFF_MS[Math.min(streak, RATE_LIMIT_BACKOFF_MS.length) - 1];
  cooling.set(id, Date.now() + ms);
  return ms;
}

/** 账号补全成功：清零连续 429 计数（下次 429 重新从 30 秒起算） */
function resetCoolingStreak(id) { coolingStreak.delete(id); }

/**
 * 账号被删除时清掉它在各轮换 Map 里的残留（daemon DELETE /api/accounts/:id 调用）。
 * 账号 id 每次导入都是新 UUID，删了不清理的话这些条目永远不会被任何人再触碰。
 */
export function forgetAccount(id) {
  cooling.delete(id);
  coolingStreak.delete(id);
  dead.delete(id);
  suspended.delete(id);
  quotaCache.delete(id);
  for (const [k, v] of sessionSticky) if (v?.accountId === id) sessionSticky.delete(k);
}

/**
 * 测试专用：把某账号的冷却截止拨到指定时间戳（0 = 立即到期，用于快进冷却窗口）。
 * 生产不走这里——冷却窗口只能自然到期。
 */
export function __setCoolingForTests(accountId, untilMs) { cooling.set(accountId, untilMs); }

/** 测试专用：清空进程内轮换/冷却/拉黑/验证码缓存/统计状态 */
export function __resetForTests() {
  rrIndex = 0;
  cooling.clear();
  coolingStreak.clear();
  dead.clear();
  suspended.clear();
  quotaCache.clear();
  sessionSticky.clear();
  marksHydrated = false;
  captchaCache = null;
  stats.lastCallAt = null;
  stats.calls = 0;
  stats.lastAccount = null;
  recentEntries.length = 0;
}
function markDead(account) {
  dead.set(account.id, credFingerprint(account));
  cooling.set(account.id, Number.MAX_SAFE_INTEGER);
}

/** 拉黑时的凭据指纹：重新登录/重新导入会整体替换 meta.credentials，指纹变化即可复活 */
function credFingerprint(a) {
  return `${a.meta?.credentials?.zcodejwttoken || ''}|${a.token || ''}`;
}

/**
 * 账号是否仍处于拉黑状态。拉黑记的是「当时那份凭据」的指纹：
 * 重新登录导入换了 JWT 后指纹不匹配 → 自动复活（清黑名单与冷却）。
 */
function isDead(account) {
  const fp = dead.get(account.id);
  if (fp === undefined) return false;
  if (fp === credFingerprint(account)) return true;
  dead.delete(account.id);
  cooling.delete(account.id);
  coolingStreak.delete(account.id);
  logger.debug('ZCODE-GW', '{label} 凭据已更新,解除拉黑', { label: account.name || account.uid || account.id });
  return false;
}

/**
 * 账号是否仍处于上游停用状态（3012 账号级封禁）。同样按凭据指纹判定，
 * 重新登录导入换了 JWT 即自动复活——封禁解不开，只能申诉或换新凭据/新号。
 */
function isSuspended(account) {
  const rec = suspended.get(account.id);
  if (!rec) return false;
  if (rec.fingerprint === credFingerprint(account)) return true;
  suspended.delete(account.id);
  logger.debug('ZCODE-GW', '{label} 凭据已更新,解除停用标记', { label: account.name || account.uid || account.id });
  return false;
}

function markSuspended(account, reason) {
  suspended.set(account.id, {
    reason: String(reason || 'Start Plan 因违规使用已被停用').slice(0, 300),
    at: new Date().toISOString(),
    fingerprint: credFingerprint(account),
  });
}

/**
 * 可参与轮换的账号（有可解析 plan JWT、未冷却/未拉黑），队首 = 本次主用号。
 * @param {string|null} sessionId 调用方带来的会话标识；命中粘滞时该号优先
 */
async function rotationQueue(sessionId = null) {
  const all = (await loadAccounts()).filter((a) => a.provider === 'zcode');
  await hydrateMarks();
  // claimToken 解的是 enc:v2:os 密文（同步判定，resolveOsKey 已绝不 spawn，2026-11-30 卡死
  // 事故）：先把 OS Key 异步预取进缓存，否则网关会把所有 zcode 号当成「没有 plan JWT」跳过
  if (all.length) await prefetchOsKey().catch(() => {});
  const now = Date.now();
  const ready = [];
  for (const a of all) {
    if (isDead(a) || isSuspended(a)) continue;
    if (isQuotaExhausted(a.id)) continue; // 0 额度打标，不再轮换
    if ((cooling.get(a.id) || 0) > now) continue;
    try { claimToken(a); ready.push(a); } catch { /* 快照里没有 plan JWT，跳过 */ }
  }
  if (!ready.length) return [];

  // 会话粘滞优先：同一段对话的多轮固定用同一个号（用户选 A）。
  // 粘住的号必须仍在可用集里——被拉黑/冷却/打标后粘滞自动让位给轮转。
  if (sessionId) {
    const pinned = stickyFor(sessionId);
    if (pinned) {
      const hit = ready.find((a) => a.id === pinned);
      if (hit) return [hit, ...ready.filter((a) => a.id !== pinned)];
    }
  }

  // 轮转：每个请求换一个队首，让多任务分摊到各账号（rrIndex 是「下一轮的起点」，
  // 每轮自增 1）。老实现只把 rrIndex 归一化到 ready.length 内、从不自增，
  // 于是队首恒为账号库里的第一个号——「多任务全走一个账号」就是这么来的。
  const start = rrIndex % ready.length;
  rrIndex += 1;
  return [...ready.slice(start), ...ready.slice(0, start)];
}

/** 队列为空时说清原因（与 rotationQueue 同序分类）——额度耗尽不该提示「重新登录导入」 */
async function unavailableReason() {
  const all = (await loadAccounts()).filter((a) => a.provider === 'zcode');
  if (!all.length) return '没有 ZCode 账号：请在 ZCode 登录后本机导入';
  const now = Date.now();
  const n = { dead: 0, suspended: 0, exhausted: 0, cooling: 0, noJwt: 0 };
  for (const a of all) {
    if (isSuspended(a)) n.suspended++;
    else if (isDead(a)) n.dead++;
    else if (isQuotaExhausted(a.id)) n.exhausted++;
    else if ((cooling.get(a.id) || 0) > now) n.cooling++;
    else n.noJwt++; // 未拉黑/停用/打标/冷却却不在队列 → 快照里没有可解析的 plan JWT
  }
  if (n.noJwt === all.length) {
    return '没有可用的 ZCode 账号（需要账号快照里有 zcodejwttoken：在 ZCode 重新登录后本机导入）';
  }
  const parts = [];
  if (n.suspended) parts.push(`${n.suspended} 个 Start Plan 已停用（上游判定违规代理，需联系 ZCode 支持申诉或换号，凭据更新后自动解除标记）`);
  if (n.exhausted) parts.push(`${n.exhausted} 个额度耗尽（${Math.round(QUOTA_TTL_MS / 60_000)} 分钟内自动重探，无需重新登录）`);
  if (n.cooling) parts.push(`${n.cooling} 个临时冷却中（稍后自动恢复）`);
  if (n.dead) parts.push(`${n.dead} 个 JWT 已失效（需在 ZCode 重新登录后本机导入）`);
  if (n.noJwt) parts.push(`${n.noJwt} 个缺少 zcodejwttoken（需在 ZCode 重新登录后本机导入）`);
  return `没有可用的 ZCode 账号：${parts.join('；')}`;
}

// ── 验证码（与活动领取共用桌面版隐藏窗口求解器；30s 内复用同一 token） ──

let captchaCache = null; // { param, region, at }

// 调用统计（进程内）：面板「10Router 已接入」活标签的数据源
const stats = { lastCallAt: null, calls: 0, lastAccount: null };
const RECENT_ACCOUNTS_MAX = 4;   // 面板「接口使用中」徽标的覆盖范围：窗口内最近服役过的前 N 个号
// 「接口使用中」只认近 30 分钟内真正服役过的号（2026-11-07 用户反馈：无时间衰减时
// 调用过一次的号永远挂着徽章，四张卡全亮，看起来像只剩一个号在轮转）。
const RECENT_WINDOW_MS = 30 * 60_000;
const recentEntries = [];   // { label, at } 最新在前，按 label 去重（保留最新一次）
function recordRecentAccount(label, at = Date.now()) {
  if (!label) return;
  recentEntries.unshift({ label, at });
  const seen = new Set();
  for (let i = recentEntries.length - 1; i >= 0; i--) {
    if (seen.has(recentEntries[i].label)) recentEntries.splice(i, 1);
    else seen.add(recentEntries[i].label);
  }
  if (recentEntries.length > 32) recentEntries.length = 32;
}
/** 窗口内的服役名单（最新在前、去重、封顶）：gatewayStatus.recentAccounts 的口径。 */
export function recentLabelsInWindow(entries, now = Date.now(), windowMs = RECENT_WINDOW_MS, cap = RECENT_ACCOUNTS_MAX) {
  const seen = new Set();
  const out = [];
  for (const e of entries) {
    if (!e || typeof e.at !== 'number' || now - e.at > windowMs) continue;
    if (seen.has(e.label)) continue;
    seen.add(e.label);
    out.push(e.label);
    if (out.length >= cap) break;
  }
  return out;
}
/** 测试专用：注入指定时间的服役记录（控制窗口过滤的新旧）。 */
export function _recordRecentForTests(label, at) {
  recordRecentAccount(label, at);
}

// 额度打标：0 额度账号不再轮换（额度缓存 10 分钟，到期自动重探；
// 1005/1113 失败时也会即时探测确认——剩余>0 视为瞬时错误继续用）
const QUOTA_TTL_MS = 10 * 60_000;
const quotaCache = new Map(); // accountId → { remaining, at }

let marksHydrated = false;
async function hydrateMarks() {
  if (marksHydrated) return;
  marksHydrated = true;
  try {
    const st = await loadState();
    const saved = st?.zcodeGatewayExhausted || {};
    for (const [id, e] of Object.entries(saved)) {
      if (e && Date.now() - e.at < QUOTA_TTL_MS && !quotaCache.has(id)) quotaCache.set(id, e);
    }
  } catch { /* 状态读不到就从零开始 */ }
}

async function persistMark(accountId, entry) {
  try {
    await withState((st) => {
      st.zcodeGatewayExhausted = { ...(st.zcodeGatewayExhausted || {}), [accountId]: entry };
    });
  } catch { /* 持久化失败不影响内存态 */ }
}

/**
 * 账号刚领到新额度（活动领取成功）：清掉内存里的耗尽打标与额度不足导致的冷却。
 * 网关下架后不再有轮换队首，留着只为让旧调用方安全空转；state.json 里残留的 zcodeGatewayExhausted 不再改写。
 */
export async function clearQuotaMark(accountId) {
  quotaCache.delete(accountId);
  if (!dead.has(accountId)) cooling.delete(accountId);
  resetCoolingStreak(accountId);
}

function isQuotaExhausted(id) {
  const q = quotaCache.get(id);
  return Boolean(q && Date.now() - q.at < QUOTA_TTL_MS && q.remaining <= 0);
}

async function probeQuota(account) {
  const r = await fetchZcodeQuota(account).catch(() => null);
  const remaining = Number(r?.remaining);
  if (Number.isFinite(remaining)) {
    quotaCache.set(account.id, { remaining, at: Date.now() });
    return remaining;
  }
  return null;
}

async function ensureCaptcha(force = false) {
  if (!force && captchaCache && Date.now() - captchaCache.at < CAPTCHA_CACHE_TTL_MS) return captchaCache;
  const provider = getZcodeCaptchaProvider();
  if (!provider) {
    throw Object.assign(new Error('本环境没有验证码提供者（网关补全需要桌面版 CreditDaddy 运行）'), { code: 'NO_CAPTCHA_PROVIDER' });
  }
  const cfg = await fetchCaptchaConfig();
  if (!cfg.enabled || !cfg.sceneId) {
    throw Object.assign(new Error('验证码配置不可用'), { code: 'NO_CAPTCHA_CONFIG' });
  }
  const { captchaParam, region } = await provider(cfg);
  captchaCache = { param: captchaParam, region, at: Date.now() };
  return captchaCache;
}

function invalidateCaptcha() { captchaCache = null; }

// ── 数据面 ──

/** 友好化上游错误描述 */
function formatUpstreamError(status, text) {
  const content = String(text || '').trim();

  // HTML 错误页面 → 提取关键信息
  if (content.includes('<html>') || content.includes('<h1>')) {
    const titleMatch = content.match(/<h1[^>]*>(.*?)<\/h1>/i);
    if (titleMatch) return `HTML 错误页：${titleMatch[1].trim()}`;
    return 'HTML 错误页（上游服务异常）';
  }

  // JSON 错误 → 提取业务码和消息
  try {
    const json = JSON.parse(content);
    const codes = [json.code, json.status, json.error?.code];
    const codeStr = codes.find(c => typeof c === 'number');
    // 上游 zcode-plan 实际用 msg（不是 message/error.message），漏读会把 3012 中文原因吞成 [code:3012]
    const msg = json.message || json.msg || json.error?.message || json.error?.msg || '';
    return codeStr ? (msg ? `[code:${codeStr}] ${msg}` : `[code:${codeStr}]`) : '未知错误';
  } catch {
    // 普通文本错误 → 截断显示
    const preview = content.length > 60 ? `${content.slice(0, 60)}...` : content;
    return preview || '(无响应内容)';
  }
}

function readRawBody(req, limitBytes = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limitBytes) {
        // 只 pause 不 destroy：destroy 会把 socket 打死，调用方随后写的 413 就发不出去，
        // 客户端只看到 ECONNRESET，分不清「自己请求体写太大」和「网络断了」。
        // 响应写完（res 'finish'）再由调用方收尾断开。
        req.pause();
        reject(Object.assign(new Error(`request body too large (limit ${Math.floor(limitBytes / 1024 / 1024)}MB)`), { status: 413 }));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// 业务码可能包在 HTTP 200 里（上游对部分错误回 200 + {code}），两类都要看。
// 裸数字必须加 \b 词边界：否则 "code":4010 会被当成 401 认证失败（→ 账号被永久拉黑），
// 耗时 10050ms / request-id=11137 / 30071 也会被当成额度耗尽或验证码（→ 冷却 30 分钟 / 空跑一次验证码）。
// 3012 有两种完全不同的语义（2026-12-26 01:03 实测）：
//   a) 旧「不支持此客户端 / This client is not supported」= 指纹问题，直接透传不重解验证码；
//   b) 新「Start Plan 因违规使用（例如将其代理到非 ZCode 客户端）已被停用」= 账号级封禁，
//      换号/改指纹都解不开，只能申诉或换号；打标退出轮换，避免同号每请求白打一轮。
// 从上游 3012 原文里取 msg（兼容 msg / message / error.message），保留原文进日志与面板。
function parse3012Reason(text) {
  const s = String(text || '');
  if (!/\b3012\b/.test(s)) return null;
  let msg = '';
  try {
    const j = JSON.parse(s);
    msg = String(j.msg || j.message || j.error?.msg || j.error?.message || '');
  } catch { /* 非 JSON：整段当原因 */ }
  if (!msg) msg = s.replace(/^\s*\{.*?"code"\s*:\s*3012[^}]*\}\s*$/, '').trim() || s.slice(0, 300);
  return { reason: msg.slice(0, 300), isSuspended: /停用|suspend|disabled|violation|违规/i.test(msg) };
}

const isCaptchaError = (status, text) =>
  /"code"\s*:\s*3007\b|\b3007\b|captcha|unusual activity/i.test(text);

const isAuthError = (status, text) =>
  status === 401 || /"code"\s*:\s*401\b|\b401\b|令牌已过期|验证不正确/.test(text);

const isExhausted = (status, text) =>
  status === 402 || /"code"\s*:\s*(1005|1113)\b|\b(1113|1005)\b|余额不足|无可用资源包|exceed quota|insufficient/i.test(text);

// 上游成功也会带 code（0 / 200），别把它们当业务错误——与 zcodeClient.businessOk 同一口径
const BUSINESS_OK = new Set([0, 200]);

/**
 * 从调用方 body 的 metadata 里取会话标识。宽容解析三种形状：
 *   {"user_id": "{\"session_id\":\"ses_x\",\"account_uuid\":\"...\"}"}   （上游同形，最常见）
 *   {"session_id": "ses_x"}                                             （裸字段）
 *   {"user_id": "ses_x"}                                                （字符串直给）
 * @returns {{sessionId: string|null, accountUuid: string|null}}
 */
export function parseSessionMeta(metadata) {
  const out = { sessionId: null, accountUuid: null };
  if (!metadata || typeof metadata !== 'object') return out;
  // 顶层直给的会话字段也算（调用方可能直接放 metadata.session_id）
  out.sessionId = String(metadata.session_id || metadata.conversation_id || metadata.chat_id || '').slice(0, 64) || null;
  const uid = metadata.user_id ?? metadata.userId ?? metadata.user;
  let obj = null;
  if (typeof uid === 'object') obj = uid;
  else if (typeof uid === 'string') {
    const s = uid.trim();
    if (!s) return out;
    if (s.startsWith('{')) {
      try { obj = JSON.parse(s); } catch { out.sessionId = s.slice(0, 64); return out; }
    } else out.sessionId = s.slice(0, 64);
  }
  if (obj && typeof obj === 'object') {
    out.sessionId = String(obj.session_id || obj.sessionId || obj.conversation_id || obj.chat_id || out.sessionId || '').slice(0, 64) || out.sessionId;
    out.accountUuid = String(obj.account_uuid || obj.accountUuid || '').slice(0, 64) || null;
  }
  return out;
}

// ── 会话粘滞：同一会话的多轮对话固定用同一个号 ──
// 用户选 A：同一段对话不跳号（跳号会让上下文承接出现割裂），新会话才轮转。
// 只粘「活着的」会话：TTL 到期即让位给轮转，避免某个冷会话长期占着一个号不放。
const SESSION_STICKY_TTL_MS = 30 * 60_000;

/** 取会话当前粘住的号（过期即失效） */
function stickyFor(sessionId) {
  const e = sessionSticky.get(sessionId);
  if (!e) return null;
  if (Date.now() - e.at >= SESSION_STICKY_TTL_MS) {
    sessionSticky.delete(sessionId);
    return null;
  }
  return e.accountId;
}

/** 会话粘住的号仍可用才粘；否则落到轮转队首，由调用方重新绑定 */
function touchSticky(sessionId, accountId) {
  if (!sessionId) return;
  // 每段对话一个新 session id，安静会话的条目只有等它自己再被查到才会过期——
  // 长期运行的网关上单调增长。超阈值时整表清一遍过期项。
  if (sessionSticky.size > 500) {
    const now = Date.now();
    for (const [k, v] of sessionSticky) if (now - (v?.at || 0) >= SESSION_STICKY_TTL_MS) sessionSticky.delete(k);
  }
  sessionSticky.set(sessionId, { accountId, at: Date.now() });
}
/** 从上游 JSON 信封里取业务码；字符串数字（"3007"）也认，取不到返回 null */
function businessCode(v) {
  if (!v || typeof v !== 'object' || v.code === undefined || v.code === null) return null;
  const n = Number(v.code);
  return Number.isFinite(n) ? n : null;
}
// 组装与 ZCode 4.2.1 官方客户端一致的 plan 请求（10Router #242 同口径）。
// 版本指纹固定三段 ZCode/4.2.1，不发 X-ZCode-App-Version：
// 四段 PE 版本 / ZCode/unknown / 三段 4.0.0 都会被 405 [3012] 硬拒（GLM-5.4 起生效）。
// system[0..1] 精确匹配 4.2.1 双段前缀，调用方原 system（string 或 array）追加在后保留。
function buildPlanRequest(rawBody, { token, userId }) {
  let bodyObj;
  try { bodyObj = JSON.parse(rawBody); } catch { bodyObj = null; }
  if (!bodyObj || typeof bodyObj !== 'object') bodyObj = { model: 'glm-5.3-flash', messages: [] };
  const rawMeta = parseSessionMeta(bodyObj.metadata);
  // 客户端形状：system = 4.2.1 双段前缀 + 调用方原 system；首条 user 消息前插 currentDate 提醒块；
  // metadata.user_id = 会话形状字符串
  if (PLAN_SHAPE) {
    const prefix = PLAN_SHAPE.system || [];
    const firstTwoMatch = prefix.length >= 2 &&
      Array.isArray(bodyObj.system) &&
      bodyObj.system.length >= 2 &&
      bodyObj.system[0]?.type === 'text' &&
      bodyObj.system[0]?.text === prefix[0].text &&
      bodyObj.system[1]?.type === 'text' &&
      bodyObj.system[1]?.text === prefix[1].text;
    if (!firstTwoMatch) {
      const rest = typeof bodyObj.system === 'string' && bodyObj.system.length > 0
        ? [{ type: 'text', text: bodyObj.system }]
        : Array.isArray(bodyObj.system)
          ? bodyObj.system.map((b) => (b && typeof b === 'object' ? { ...b } : { type: 'text', text: String(b ?? '') }))
          : [];
      bodyObj.system = [...prefix.map((b) => ({ ...b })), ...rest];
    }
    const msgs = Array.isArray(bodyObj.messages) ? bodyObj.messages : [];
    const reminderText = PLAN_SHAPE.reminderText
      ? PLAN_SHAPE.reminderText.replace(/Today's date is [^.]+\./, `Today's date is ${new Date().toISOString().slice(0, 10)}.`)
      : null;
    if (reminderText) {
      const first = msgs[0];
      const firstIsUser = first?.role === 'user';
      const already = firstIsUser && typeof first.content === 'string' && first.content.includes('<system-reminder>');
      if (!already) {
        const block = { type: 'text', text: reminderText };
        if (firstIsUser && Array.isArray(first.content)) first.content = [block, ...first.content];
        else if (firstIsUser) first.content = [block, { type: 'text', text: String(first.content ?? '') }];
        else msgs.unshift({ role: 'user', content: [block, { type: 'text', text: '.' }] });
      }
      bodyObj.messages = msgs;
    }
    // 会话标识：调用方传了就原样透传（会话粘滞的锚点），没传才随机生成。
    // 注意上游只认这一个字段——网关此前每次都 new 一个新 session_id，
    // 于是上游眼里每请求都是新会话，同一段对话的上下文连续性也丢了。
    bodyObj.metadata = {
      user_id: JSON.stringify({
        account_uuid: rawMeta?.accountUuid || '',
        session_id: rawMeta?.sessionId || 'ses_' + crypto.randomUUID().slice(0, 16),
      }),
    };
  }
  const headers = {
    'Content-Type': 'application/json',
    Accept: '*/*',
    'accept-encoding': 'identity', // 网关不做压缩透传——转发链上有字符串化环节，gzip 字节会损坏
    'User-Agent': ZCODE_PLAN_UA,
    'X-ZCode-Agent': 'glm',
    'X-Title': 'Z Code@cli',
    'HTTP-Referer': 'https://zcode.z.ai',
    'X-Client-Language': 'zh-CN',
    'X-Client-Timezone': Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
    'X-Platform': 'win32-x64',
    'X-Os-Category': 'windows',
    'X-Os-Version': os.release?.() || '10.0.19045',
    'X-Release-Channel': 'production',
    'x-zcode-session-type': 'main',
    'x-zcode-trace-id': crypto.randomUUID(),
    'x-request-id': crypto.randomUUID(),
    'anthropic-version': '2023-06-01',
    Authorization: `Bearer ${token}`,
  };
  return { headers, body: JSON.stringify(bodyObj) };
}

const LOOPBACK_RE = /^(::1|::ffff:127\.0\.0\.1|127\.0\.0\.1)$/;
function isLoopbackRemote(remote) {
  return !remote || LOOPBACK_RE.test(String(remote));
}

/** 规范化远端地址（剥 IPv4-mapped IPv6 前缀），与白名单条目比对 */
export function remoteHost(remote) {
  return String(remote || '').replace(/^::ffff:/i, '').trim();
}

/** 白名单匹配：精确 IP / 主机名，或 `*` 结尾的前缀通配（如 192.168.31.*） */
export function remoteAllowed(remote, allowList) {
  const host = remoteHost(remote);
  if (!host) return false;
  return (Array.isArray(allowList) ? allowList : []).some((entry) => {
    const e = String(entry || '').trim();
    if (!e) return false;
    if (e.endsWith('*')) {
      // 通配要求带点段尾：防止 192.168.31.1* 这类把 .100-.199 整段一起放行的怪手。
      // 要扩整段子网，把写法统一为 192.168.31.*（带尾句点）。
      const prefix = e.slice(0, -1);
      if (!prefix.endsWith('.')) return false;
      return host.toLowerCase().startsWith(prefix.toLowerCase());
    }
    return host.toLowerCase() === e.toLowerCase();
  });
}

/**
 * 网关数据面入口（已下架，2026-12-26）：daemon 不再注册 /gateway/zcode/* 路由；
 * 直接调用本函数恒回 410 + 下架说明，绝不再打上游、不轮换账号。
 */
export async function handleGateway(req, res) {
  res.writeHead(410, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'ZCode 体验包接口已下架：上游 Start Plan 禁止代理到非官方客户端，违规会被停用账号。ZCode 的签到、活动领取、额度与用量同步不受影响。', code: 'ZCODE_GATEWAY_RETIRED' }));
  return true;
}

// ── 面板状态 ──

export async function gatewayStatus() {
  const settings = await loadSettings();
  return {
    retired: true,
    enabled: false,
    endpoint: '/gateway/zcode/v1/messages',
    // 开关已下架：即使 settings 里还留着旧的 zcodeGateway / zcodeGatewayLan，也一律视为关
    lan: false,
    allow: [],
    legacySettings: { zcodeGateway: settings.zcodeGateway === true, zcodeGatewayLan: settings.zcodeGatewayLan === true },
    note: 'ZCode 体验包接口已下架：上游 Start Plan 禁止代理到非官方客户端，违规会被停用账号。ZCode 的签到、活动领取、额度与用量同步不受影响。',
  };
}
