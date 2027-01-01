/**
 * 通用 Webhook 消息通知通道与安全发送层（零外部依赖）。
 *
 * 自动按 URL 识别并兼容：
 *  - 飞书 / Lark 群机器人（open.feishu.cn / open.larksuite.com）：interactive 卡片 + 可选 HMAC-SHA256 加签
 *  - 钉钉群机器人（oapi.dingtalk.com）：markdown 消息 + 可选 HMAC-SHA256 query 加签
 *  - 企业微信群机器人（qyapi.weixin.qq.com）：markdown 消息
 *  - ntfy（ntfy.sh 或含 /ntfy/ 特征 / channelType='ntfy'）：纯文本/Markdown POST + 可选 Bearer token
 *  - 通用 HTTPS Webhook：统一 JSON 载荷（title / markdown / text / stats / timestamp）
 *
 * 安全要点：
 *  - 配置存在本机 settings.json 的 notify 键（atomicWrite 0600 权限），不进 WebDAV 备份迁移。
 *  - 对外视图（publicNotifyConfig）只回脱敏 URL 与 hasSecret/hasWebhookUrl 布尔，绝不回显明文。
 *  - 严格 SSRF 防护：强制 https://（测试钩子除外），拒绝回环/链路本地/内嵌口令，redirect: 'manual'。
 *  - 复用 zcodeClient.fetchJsonRace 统一出口（默认跟随全局代理策略，可按开关强制直连）。
 *  - 单次 10s 超时、仅网络错/5xx 重试 1 次、进程内滑动窗口限流、错误日志脱敏。
 */

import crypto from 'node:crypto';
import { loadSettings, withSettings } from './store.js';
import { isBlockedDavHost } from './webdav.js';
import { fetchJsonRace } from './zcodeClient.js';
import { logger } from './logger.js';

export const NOTIFY_TIMEOUT_MS = 10_000;
const RETRY_DELAY_MS = 1_500;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_PER_WINDOW = 5;

const FEISHU_ALLOWED_HOSTS = new Set(['open.feishu.cn', 'open.larksuite.com']);
const FEISHU_HOOK_PATH_PREFIX = '/open-apis/bot/v2/hook/';
const DINGTALK_HOSTS = new Set(['oapi.dingtalk.com']);
const WECOM_HOSTS = new Set(['qyapi.weixin.qq.com']);
const NTFY_HOSTS = new Set(['ntfy.sh']);
const ALLOWED_CHANNELS = new Set(['auto', 'feishu', 'dingtalk', 'wecom', 'ntfy', 'generic']);
const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const CHANNEL_LABEL = {
  feishu: '飞书 / Lark',
  dingtalk: '钉钉',
  wecom: '企业微信',
  ntfy: 'ntfy',
  generic: '通用 Webhook',
};

export class NotifyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'NotifyError';
    this.code = code;
  }
}

// ── 测试注入钩子（生产代码绝不调用） ──
let testFetchImpl = null;
let testAllowLocal = false;
let testRetryDelayMs = RETRY_DELAY_MS;
let testNowMs = null;

export function _setNotifyTestHooks({ fetchImpl = null, allowLocal = false, retryDelayMs = RETRY_DELAY_MS, nowMs = null } = {}) {
  testFetchImpl = fetchImpl;
  testAllowLocal = Boolean(allowLocal);
  testRetryDelayMs = Number.isFinite(retryDelayMs) && retryDelayMs >= 0 ? retryDelayMs : RETRY_DELAY_MS;
  testNowMs = nowMs;
}

export function _resetNotifyRateLimitForTests() {
  recentSentAt.length = 0;
}

const nowMs = () => (typeof testNowMs === 'function' ? testNowMs() : Date.now());

// ── 通道识别 ──
export function detectWebhookChannel(url, hint = 'auto') {
  const h = typeof hint === 'string' ? hint.trim().toLowerCase() : 'auto';
  if (h && h !== 'auto' && ALLOWED_CHANNELS.has(h)) return h;
  const s = typeof url === 'string' ? url.trim() : '';
  if (!s) return 'generic';
  try {
    const u = new URL(s);
    const host = u.hostname.toLowerCase();
    const p = u.pathname.toLowerCase();
    if (FEISHU_ALLOWED_HOSTS.has(host) && p.startsWith(FEISHU_HOOK_PATH_PREFIX)) return 'feishu';
    if (DINGTALK_HOSTS.has(host) && p.includes('/robot/send')) return 'dingtalk';
    if (WECOM_HOSTS.has(host) && p.includes('/webhook/send')) return 'wecom';
    if (NTFY_HOSTS.has(host) || host.startsWith('ntfy.')) return 'ntfy';
    return 'generic';
  } catch {
    return 'generic';
  }
}

// ── 脱敏工具 ──
export function maskWebhookUrl(url) {
  const s = typeof url === 'string' ? url.trim() : '';
  if (!s) return '';
  try {
    const u = new URL(s);
    const parts = u.pathname.split('/').filter(Boolean);
    const last = parts[parts.length - 1] || '';
    const maskedLast = last.length >= 10
      ? `${last.slice(0, 4)}…${last.slice(-4)}`
      : '***';
    const prefix = parts.slice(0, -1).join('/');
    // 隐藏 query 参数中的 token/key/access_token
    const hasQuery = Boolean(u.search && u.search.length > 1);
    return `${u.origin}/${prefix ? prefix + '/' : ''}${maskedLast}${hasQuery ? '?***' : ''}`;
  } catch {
    return '***';
  }
}

export function maskEmail(email) {
  const s = String(email || '').trim();
  const at = s.indexOf('@');
  if (at <= 0 || at === s.length - 1) return '';
  const local = s.slice(0, at);
  const domain = s.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  const domHead = dot > 0 ? domain.slice(0, dot) : domain;
  const domTail = dot > 0 ? domain.slice(dot) : '';
  const mLocal = local.length <= 2 ? `${local[0]}***` : `${local.slice(0, 2)}***`;
  const mDom = domHead.length <= 1 ? `${domHead}***` : `${domHead[0]}***`;
  return `${mLocal}@${mDom}${domTail}`;
}

export function maskAccountName(name) {
  const raw = String(name || '').trim();
  if (!raw) return '账号***';
  if (raw.includes('@')) {
    const m = maskEmail(raw);
    if (m) return m;
  }
  const digits = raw.replace(/\s+/g, '');
  if (/^(?:\+?86)?1[3-9]\d{9}$/.test(digits)) {
    const body = digits.slice(-11);
    return `${body.slice(0, 3)}****${body.slice(-4)}`;
  }
  if (raw.length <= 2) return `${raw[0]}*`;
  if (raw.length <= 5) return `${raw.slice(0, 1)}***${raw.slice(-1)}`;
  return `${raw.slice(0, 2)}***${raw.slice(-2)}`;
}

export function sanitizeLogText(text, cfg = null) {
  let s = String(text || '');
  const secrets = [];
  const urls = [];
  if (cfg?.webhookUrl) urls.push(cfg.webhookUrl);
  if (cfg?.feishu?.webhookUrl) urls.push(cfg.feishu.webhookUrl);
  if (cfg?.secret) secrets.push(cfg.secret);
  if (cfg?.feishu?.secret) secrets.push(cfg.feishu.secret);
  if (Array.isArray(cfg?.channels)) {
    for (const ch of cfg.channels) {
      if (ch?.webhookUrl) urls.push(ch.webhookUrl);
      if (ch?.secret) secrets.push(ch.secret);
    }
  }
  for (const url of urls) s = s.split(url).join(maskWebhookUrl(url));
  for (const secret of secrets) s = s.split(secret).join('***');
  s = s.replace(/https?:\/\/[^\s"'<>]*\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9_-]+/gi, (m) => maskWebhookUrl(m));
  s = s.replace(/https?:\/\/oapi\.dingtalk\.com\/robot\/send[^\s"'<>]*/gi, (m) => maskWebhookUrl(m));
  s = s.replace(/https?:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send[^\s"'<>]*/gi, (m) => maskWebhookUrl(m));
  return s.slice(0, 300);
}

// ── 校验与归一化 ──
export function validateDailyTime(v) {
  const s = String(v || '').trim();
  if (!HHMM_RE.test(s)) {
    throw new NotifyError('BAD_TIME', '每日推送时间格式无效，请使用 HH:MM（如 09:00）');
  }
  return s;
}

/** 通用 Webhook URL 校验（支持飞书 / 钉钉 / 企业微信 / ntfy / 任意 HTTPS Webhook，严守 SSRF 防护） */
export function validateWebhookUrl(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    throw new NotifyError('BAD_URL', 'Webhook 地址不是合法 URL');
  }
  if (parsed.username || parsed.password) {
    throw new NotifyError('BAD_URL', 'Webhook 地址不能内嵌用户名或口令');
  }
  if (testAllowLocal && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
    return parsed.toString();
  }
  if (parsed.protocol !== 'https:') {
    throw new NotifyError('BAD_URL', 'Webhook 地址必须使用 https:// 协议');
  }
  const host = parsed.hostname.toLowerCase();
  if (isBlockedDavHost(host)) {
    throw new NotifyError('BAD_URL', 'Webhook 地址不能指向本机回环或链路本地地址');
  }
  if (!parsed.pathname || parsed.pathname === '/') {
    throw new NotifyError('BAD_URL', 'Webhook 地址缺少有效路径');
  }
  return parsed.toString();
}

/** 飞书官方 Webhook 严格校验（保留供兼容调用与安全测试） */
export function validateFeishuWebhookUrl(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    throw new NotifyError('BAD_URL', 'Webhook 地址不是合法 URL');
  }
  if (parsed.username || parsed.password) {
    throw new NotifyError('BAD_URL', 'Webhook 地址不能内嵌用户名或口令');
  }
  if (testAllowLocal && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
    return parsed.toString();
  }
  if (parsed.protocol !== 'https:') {
    throw new NotifyError('BAD_URL', 'Webhook 地址必须使用 https:// 协议');
  }
  const host = parsed.hostname.toLowerCase();
  if (isBlockedDavHost(host)) {
    throw new NotifyError('BAD_URL', 'Webhook 地址不能指向本机回环或链路本地地址');
  }
  if (!FEISHU_ALLOWED_HOSTS.has(host)) {
    throw new NotifyError('BAD_URL', '飞书 Webhook 仅支持官方域名（open.feishu.cn / open.larksuite.com）');
  }
  if (!parsed.pathname.startsWith(FEISHU_HOOK_PATH_PREFIX) || parsed.pathname.length <= FEISHU_HOOK_PATH_PREFIX.length) {
    throw new NotifyError('BAD_URL', '飞书 Webhook 路径必须以 /open-apis/bot/v2/hook/ 开头');
  }
  return parsed.toString();
}

function newChannelId() {
  return `ch_${crypto.randomBytes(4).toString('hex')}`;
}

function normalizeChannel(raw, fallbackDirectOnly = false) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const idRaw = typeof src.id === 'string' ? src.id.trim() : '';
  const id = idRaw && /^[A-Za-z0-9_-]{1,40}$/.test(idRaw) ? idRaw : newChannelId();
  const typeRaw = String(src.type || src.channelType || 'auto').trim().toLowerCase();
  const type = ALLOWED_CHANNELS.has(typeRaw) ? typeRaw : 'auto';
  const webhookUrl = typeof src.webhookUrl === 'string' ? src.webhookUrl.trim() : '';
  const secret = typeof src.secret === 'string' ? src.secret : '';
  const detected = webhookUrl ? detectWebhookChannel(webhookUrl, type) : (type !== 'auto' ? type : 'generic');
  const defaultName = CHANNEL_LABEL[detected] || 'Webhook';
  const name = typeof src.name === 'string' && src.name.trim()
    ? src.name.trim().slice(0, 32)
    : defaultName;
  return {
    id,
    name,
    type,
    enabled: src.enabled !== false,
    webhookUrl,
    secret,
    directOnly: src.directOnly !== undefined ? src.directOnly === true : fallbackDirectOnly === true,
  };
}

export function normalizeNotifyConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const feishu = src.feishu && typeof src.feishu === 'object' ? src.feishu : {};
  const dailyTime = typeof feishu.dailyTime === 'string' && HHMM_RE.test(feishu.dailyTime)
    ? feishu.dailyTime
    : (typeof src.dailyTime === 'string' && HHMM_RE.test(src.dailyTime) ? src.dailyTime : '09:00');
  const legacyUrl = typeof src.webhookUrl === 'string' && src.webhookUrl.trim()
    ? src.webhookUrl.trim()
    : (typeof feishu.webhookUrl === 'string' ? feishu.webhookUrl.trim() : '');
  const legacySecret = typeof src.secret === 'string' && src.secret.length > 0
    ? src.secret
    : (typeof feishu.secret === 'string' ? feishu.secret : '');
  const legacyType = ALLOWED_CHANNELS.has(String(src.channelType || '').toLowerCase())
    ? String(src.channelType).toLowerCase()
    : 'auto';
  const directOnly = src.directOnly === true;
  const enabled = src.enabled === true;

  let channels;
  if (Array.isArray(src.channels)) {
    const seen = new Set();
    channels = [];
    for (const item of src.channels) {
      const ch = normalizeChannel(item, directOnly);
      if (seen.has(ch.id)) ch.id = newChannelId();
      seen.add(ch.id);
      channels.push(ch);
    }
  } else if (legacyUrl || legacySecret) {
    channels = [normalizeChannel({
      id: 'default',
      name: '',
      type: legacyType,
      enabled: feishu.enabled !== undefined ? feishu.enabled === true : true,
      webhookUrl: legacyUrl,
      secret: legacySecret,
      directOnly,
    }, directOnly)];
  } else {
    channels = [];
  }

  const primary = channels.find((c) => c.enabled && c.webhookUrl)
    || channels.find((c) => c.webhookUrl)
    || channels[0]
    || null;
  const webhookUrl = primary ? primary.webhookUrl : '';
  const secret = primary ? primary.secret : '';
  const channelType = primary ? primary.type : legacyType;
  const primaryEnabled = primary ? primary.enabled : (feishu.enabled !== undefined ? feishu.enabled === true : enabled);

  return {
    enabled,
    dailyReportEnabled: src.dailyReportEnabled !== false,
    dailyTime,
    alertOnFlip: src.alertOnFlip !== false,
    maskAccount: src.maskAccount !== false,
    directOnly,
    channels,
    channelType,
    webhookUrl,
    secret,
    // 兼容旧结构：外部若仍读 cfg.feishu.* 可无缝拿到主通道地址与密钥
    feishu: {
      enabled: primaryEnabled && enabled,
      webhookUrl,
      secret,
    },
    lastDailyRunDay: typeof src.lastDailyRunDay === 'string' ? src.lastDailyRunDay : null,
    lastDailySentAt: typeof src.lastDailySentAt === 'string' ? src.lastDailySentAt : null,
    lastAlertAt: typeof src.lastAlertAt === 'string' ? src.lastAlertAt : null,
    lastError: typeof src.lastError === 'string' ? src.lastError : null,
  };
}

export async function loadNotifyConfig() {
  const settings = await loadSettings();
  return normalizeNotifyConfig(settings.notify);
}

/** 对外脱敏视图：每个通道仅回掩码 URL 与 hasSecret 布尔，绝不回显明文 */
export function publicNotifyConfig(cfg, { nextDailyRunAt = null } = {}) {
  const c = normalizeNotifyConfig(cfg);
  const pubChannels = c.channels.map((ch) => ({
    id: ch.id,
    name: ch.name,
    type: ch.type,
    detectedChannel: ch.webhookUrl ? detectWebhookChannel(ch.webhookUrl, ch.type) : (ch.type !== 'auto' ? ch.type : null),
    enabled: ch.enabled,
    hasWebhookUrl: Boolean(ch.webhookUrl),
    webhookUrlMasked: ch.webhookUrl ? maskWebhookUrl(ch.webhookUrl) : '',
    hasSecret: Boolean(ch.secret),
    directOnly: ch.directOnly,
  }));
  const activeCount = pubChannels.filter((ch) => ch.enabled && ch.hasWebhookUrl).length;
  const detected = c.webhookUrl ? detectWebhookChannel(c.webhookUrl, c.channelType) : null;
  const masked = c.webhookUrl ? maskWebhookUrl(c.webhookUrl) : '';
  return {
    enabled: c.enabled,
    dailyReportEnabled: c.dailyReportEnabled,
    dailyTime: c.dailyTime,
    alertOnFlip: c.alertOnFlip,
    maskAccount: c.maskAccount,
    directOnly: c.directOnly,
    channels: pubChannels,
    activeChannelCount: activeCount,
    channelType: c.channelType,
    detectedChannel: detected,
    hasWebhookUrl: Boolean(c.webhookUrl),
    webhookUrlMasked: masked,
    hasSecret: Boolean(c.secret),
    feishu: {
      enabled: c.feishu.enabled,
      hasWebhookUrl: Boolean(c.webhookUrl),
      webhookUrlMasked: masked,
      hasSecret: Boolean(c.secret),
    },
    lastDailyRunDay: c.lastDailyRunDay,
    lastDailySentAt: c.lastDailySentAt,
    lastAlertAt: c.lastAlertAt,
    lastError: c.lastError,
    nextDailyRunAt: nextDailyRunAt || null,
  };
}

export function isNotifyReady(cfg) {
  const c = normalizeNotifyConfig(cfg);
  return Boolean(c.enabled && c.channels.some((ch) => ch.enabled && ch.webhookUrl));
}

/**
 * 保存配置（同时支持多通道 patch.channels[] 与旧版单通道字段）：
 *  - 各通道 webhookUrl / secret 留空（且未传 clearWebhook / clearSecret）时保持原值。
 */
export async function saveNotifyConfig(patch = {}) {
  return withSettings((settings) => {
    const cur = normalizeNotifyConfig(settings.notify);
    const fPatch = patch.feishu && typeof patch.feishu === 'object' ? patch.feishu : {};
    const nextEnabled = patch.enabled !== undefined ? patch.enabled === true : cur.enabled;
    const nextDirectOnly = patch.directOnly !== undefined ? patch.directOnly === true : cur.directOnly;

    let nextChannels;
    if (Array.isArray(patch.channels)) {
      const prevById = new Map(cur.channels.map((c) => [c.id, c]));
      const seen = new Set();
      nextChannels = [];
      for (const rawItem of patch.channels) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const reqId = typeof rawItem.id === 'string' && rawItem.id.trim() ? rawItem.id.trim() : '';
        const prev = reqId ? prevById.get(reqId) : null;
        let id = prev ? prev.id : (reqId && /^[A-Za-z0-9_-]{1,40}$/.test(reqId) ? reqId : newChannelId());
        if (seen.has(id)) id = newChannelId();
        seen.add(id);

        const typeRaw = rawItem.type !== undefined ? String(rawItem.type).toLowerCase() : (prev ? prev.type : 'auto');
        const type = ALLOWED_CHANNELS.has(typeRaw) ? typeRaw : 'auto';
        let webhookUrl = prev ? prev.webhookUrl : '';
        if (rawItem.clearWebhook === true) {
          webhookUrl = '';
        } else if (typeof rawItem.webhookUrl === 'string' && rawItem.webhookUrl.trim()) {
          webhookUrl = validateWebhookUrl(rawItem.webhookUrl);
        }

        let secret = prev ? prev.secret : '';
        if (rawItem.clearSecret === true) {
          secret = '';
        } else if (typeof rawItem.secret === 'string' && rawItem.secret.length > 0) {
          secret = rawItem.secret.trim();
        }

        const chEnabled = rawItem.enabled !== undefined ? rawItem.enabled === true : (prev ? prev.enabled : true);
        if (chEnabled && !webhookUrl) {
          throw new NotifyError('NOT_CONFIGURED', '已启用的通道必须填写 Webhook 地址');
        }
        const detected = webhookUrl ? detectWebhookChannel(webhookUrl, type) : (type !== 'auto' ? type : 'generic');
        const nameRaw = typeof rawItem.name === 'string' ? rawItem.name.trim().slice(0, 32) : '';
        const name = nameRaw || (prev ? prev.name : (CHANNEL_LABEL[detected] || 'Webhook'));
        const chDirectOnly = rawItem.directOnly !== undefined
          ? rawItem.directOnly === true
          : (prev ? prev.directOnly : nextDirectOnly);

        nextChannels.push({ id, name, type, enabled: chEnabled, webhookUrl, secret, directOnly: chDirectOnly });
      }
      if (nextEnabled && !nextChannels.some((c) => c.enabled && c.webhookUrl)) {
        throw new NotifyError('NOT_CONFIGURED', '开启消息通知前请至少启用一个已配置地址的通道');
      }
    } else {
      // 旧版单通道保存路径：映射更新首个通道（或创建 default）
      const prev = cur.channels[0] || null;
      const nextChannelType = patch.channelType !== undefined && ALLOWED_CHANNELS.has(String(patch.channelType).toLowerCase())
        ? String(patch.channelType).toLowerCase()
        : (prev ? prev.type : cur.channelType);
      let nextUrl = prev ? prev.webhookUrl : cur.webhookUrl;
      if (patch.clearWebhook === true || fPatch.clearWebhook === true) {
        nextUrl = '';
      } else if (typeof patch.webhookUrl === 'string' && patch.webhookUrl.trim()) {
        nextUrl = validateWebhookUrl(patch.webhookUrl);
      } else if (typeof fPatch.webhookUrl === 'string' && fPatch.webhookUrl.trim()) {
        nextUrl = validateWebhookUrl(fPatch.webhookUrl);
      }

      let nextSecret = prev ? prev.secret : cur.secret;
      if (patch.clearSecret === true || fPatch.clearSecret === true) {
        nextSecret = '';
      } else if (typeof patch.secret === 'string' && patch.secret.length > 0) {
        nextSecret = patch.secret.trim();
      } else if (typeof fPatch.secret === 'string' && fPatch.secret.length > 0) {
        nextSecret = fPatch.secret.trim();
      }

      const chEnabled = fPatch.enabled !== undefined ? fPatch.enabled === true : (prev ? prev.enabled : true);
      if (nextEnabled && !nextUrl) {
        throw new NotifyError('NOT_CONFIGURED', '开启消息通知前请先填写 Webhook 地址');
      }
      if (nextUrl || nextSecret || prev) {
        const updatedFirst = normalizeChannel({
          id: prev ? prev.id : 'default',
          name: prev ? prev.name : '',
          type: nextChannelType,
          enabled: nextUrl ? chEnabled : false,
          webhookUrl: nextUrl,
          secret: nextSecret,
          directOnly: nextDirectOnly,
        }, nextDirectOnly);
        nextChannels = prev ? [updatedFirst, ...cur.channels.slice(1)] : [updatedFirst];
      } else {
        nextChannels = [];
      }
    }

    const primary = nextChannels.find((c) => c.enabled && c.webhookUrl) || nextChannels[0] || null;
    const next = {
      enabled: nextEnabled,
      dailyReportEnabled: patch.dailyReportEnabled !== undefined ? patch.dailyReportEnabled === true : cur.dailyReportEnabled,
      dailyTime: patch.dailyTime !== undefined ? validateDailyTime(patch.dailyTime) : cur.dailyTime,
      alertOnFlip: patch.alertOnFlip !== undefined ? patch.alertOnFlip === true : cur.alertOnFlip,
      maskAccount: patch.maskAccount !== undefined ? patch.maskAccount === true : cur.maskAccount,
      directOnly: nextDirectOnly,
      channels: nextChannels,
      channelType: primary ? primary.type : 'auto',
      webhookUrl: primary ? primary.webhookUrl : '',
      secret: primary ? primary.secret : '',
      feishu: {
        enabled: nextEnabled && Boolean(primary && primary.enabled),
        webhookUrl: primary ? primary.webhookUrl : '',
        secret: primary ? primary.secret : '',
      },
      lastDailyRunDay: cur.lastDailyRunDay,
      lastDailySentAt: cur.lastDailySentAt,
      lastAlertAt: cur.lastAlertAt,
      lastError: cur.lastError,
    };

    settings.notify = next;
    return next;
  });
}

/** 仅供内部调度器记录运行状态（不覆盖用户配置） */
export async function updateNotifyRuntime(patch = {}) {
  return withSettings((settings) => {
    const cur = normalizeNotifyConfig(settings.notify);
    if (patch.lastDailyRunDay !== undefined) cur.lastDailyRunDay = patch.lastDailyRunDay;
    if (patch.lastDailySentAt !== undefined) cur.lastDailySentAt = patch.lastDailySentAt;
    if (patch.lastAlertAt !== undefined) cur.lastAlertAt = patch.lastAlertAt;
    if (patch.lastError !== undefined) cur.lastError = patch.lastError ? sanitizeLogText(patch.lastError, cur) : null;
    settings.notify = cur;
    return cur;
  });
}

// ── 签名与多通道载荷构造 ──
/**
 * 飞书自定义机器人 HMAC-SHA256 签名：
 * stringToSign = `${timestamp}\n${secret}`
 * sign = Base64(HMAC-SHA256(key = stringToSign, data = ""))
 */
export function signFeishuPayload(secret, timestampSec) {
  const ts = String(timestampSec);
  const stringToSign = `${ts}\n${secret}`;
  const sign = crypto.createHmac('sha256', stringToSign).update('').digest('base64');
  return { timestamp: ts, sign };
}

/**
 * 钉钉自定义机器人 HMAC-SHA256 签名：
 * stringToSign = `${timestampMs}\n${secret}`
 * sign = Base64(HMAC-SHA256(key = secret, data = stringToSign))
 */
export function signDingtalkPayload(secret, timestampMs) {
  const ts = String(timestampMs);
  const stringToSign = `${ts}\n${secret}`;
  const sign = crypto.createHmac('sha256', secret).update(stringToSign).digest('base64');
  return { timestamp: ts, sign };
}

export function buildFeishuCard({ title, template = 'blue', markdownBody = '', elements = null, note = '' } = {}) {
  const cardElements = [];
  if (Array.isArray(elements) && elements.length) {
    cardElements.push(...elements);
  } else if (markdownBody) {
    cardElements.push({ tag: 'markdown', content: String(markdownBody) });
  }
  if (note) {
    cardElements.push({ tag: 'hr' });
    cardElements.push({
      tag: 'note',
      elements: [{ tag: 'plain_text', content: String(note) }],
    });
  }
  return {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true },
      header: {
        template,
        title: { tag: 'plain_text', content: String(title || 'CreditDaddy 通知') },
      },
      elements: cardElements,
    },
  };
}

/** 把飞书卡片 / markdown 统一转换成纯 markdown 文本（无裸反引号） */
function stripBackticks(s) {
  return String(s || '').replace(/`+/g, '');
}

/**
 * 根据目标 Webhook 通道组装请求 URL / Headers / Body。
 * 统一输入：{ title, template, elements, markdownBody, textSummary, note, stats }
 */
export function buildWebhookRequest({ url, channelType = 'auto', secret = '', message = {}, tsMs = nowMs() } = {}) {
  const channel = detectWebhookChannel(url, channelType);
  const title = stripBackticks(message.title || 'CreditDaddy 通知');
  const note = stripBackticks(message.note || '');
  const fallbackMd = [message.markdownBody || '', note ? `\n---\n${note}` : ''].filter(Boolean).join('\n').trim();
  const mdText = stripBackticks(message.textSummary || fallbackMd || title);
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };

  if (channel === 'feishu') {
    const cardPayload = message.card || buildFeishuCard({
      title,
      template: message.template || 'blue',
      elements: message.elements || null,
      markdownBody: message.markdownBody || '',
      note,
    });
    const bodyObj = { ...cardPayload };
    if (secret) {
      const { timestamp, sign } = signFeishuPayload(secret, Math.floor(tsMs / 1000));
      bodyObj.timestamp = timestamp;
      bodyObj.sign = sign;
    }
    return { channel, url, headers, body: JSON.stringify(bodyObj) };
  }

  if (channel === 'dingtalk') {
    let targetUrl = url;
    if (secret) {
      const u = new URL(url);
      const { timestamp, sign } = signDingtalkPayload(secret, tsMs);
      u.searchParams.set('timestamp', timestamp);
      u.searchParams.set('sign', sign);
      targetUrl = u.toString();
    }
    const bodyObj = {
      msgtype: 'markdown',
      markdown: {
        title,
        text: `### ${title}\n\n${mdText}`,
      },
    };
    return { channel, url: targetUrl, headers, body: JSON.stringify(bodyObj) };
  }

  if (channel === 'wecom') {
    const bodyObj = {
      msgtype: 'markdown',
      markdown: {
        content: `### ${title}\n\n${mdText}`,
      },
    };
    return { channel, url, headers, body: JSON.stringify(bodyObj) };
  }

  if (channel === 'ntfy') {
    // Node fetch (undici) 要求 HTTP Header 必须是 ByteString (<=255)，中文标题直接放 Title 会抛 TypeError；
    // 按 RFC 2047 UTF-8 Base64 编码，ntfy 官方与自建服务端均原生解码还原。
    const safeTitle = /[^\x20-\x7e]/.test(title)
      ? `=?UTF-8?B?${Buffer.from(title, 'utf8').toString('base64')}?=`
      : title;
    const ntfyHeaders = {
      'Content-Type': 'text/plain; charset=utf-8',
      Title: safeTitle,
      Markdown: 'yes',
    };
    if (secret) ntfyHeaders.Authorization = `Bearer ${secret}`;
    return { channel, url, headers: ntfyHeaders, body: mdText };
  }

  // generic JSON Webhook
  const bodyObj = {
    source: 'CreditDaddy',
    title,
    text: mdText,
    markdown: mdText,
    ...(message.stats ? { stats: message.stats } : {}),
    timestamp: new Date(tsMs).toISOString(),
  };
  const body = JSON.stringify(bodyObj);
  if (secret) {
    headers['X-CreditDaddy-Signature'] = crypto.createHmac('sha256', secret).update(body).digest('hex');
  }
  return { channel, url, headers, body };
}

// ── 滑动窗口限流 ──
const recentSentAt = [];

function checkRateLimit() {
  const now = nowMs();
  while (recentSentAt.length && (now - recentSentAt[0]) >= RATE_WINDOW_MS) {
    recentSentAt.shift();
  }
  if (recentSentAt.length >= RATE_MAX_PER_WINDOW) {
    return false;
  }
  recentSentAt.push(now);
  return true;
}

const delay = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

async function sendToSingleChannel(ch, message, conf) {
  const url = validateWebhookUrl(ch.webhookUrl);
  const reqSpec = buildWebhookRequest({
    url,
    channelType: ch.type || 'auto',
    secret: ch.secret || '',
    message,
    tsMs: nowMs(),
  });

  const doFetch = testFetchImpl || fetchJsonRace;
  const maxAttempts = 2;
  let lastErr = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await doFetch(reqSpec.url, {
        method: 'POST',
        headers: reqSpec.headers,
        body: reqSpec.body,
        timeoutMs: NOTIFY_TIMEOUT_MS,
        redirect: 'manual',
        directOnly: ch.directOnly === true,
      });

      if (res.status >= 300 && res.status < 400) {
        throw new NotifyError('REDIRECT_BLOCKED', `Webhook 返回重定向 HTTP ${res.status}，已拦截`);
      }

      const rawText = await res.text().catch(() => '');
      let data = null;
      try { data = rawText ? JSON.parse(rawText) : null; } catch { /* 非 JSON（如 ntfy / 通用文本应答） */ }

      if (res.status >= 500) {
        lastErr = new NotifyError('UPSTREAM_5XX', `Webhook 接口返回 HTTP ${res.status}`);
        if (attempt < maxAttempts) { await delay(testRetryDelayMs); continue; }
        throw lastErr;
      }

      if (!res.ok) {
        const msg = sanitizeLogText(data?.errmsg || data?.msg || data?.message || data?.error || `HTTP ${res.status}`, conf);
        throw new NotifyError('HTTP_ERROR', `Webhook 接口返回失败：${msg}`);
      }

      // 飞书：{ code: 0 } / { StatusCode: 0 }；钉钉 / 企业微信：{ errcode: 0 }
      if (data && typeof data === 'object') {
        if (data.code !== undefined && Number(data.code) !== 0) {
          const msg = sanitizeLogText(data?.msg || data?.StatusMessage || `code=${data.code}`, conf);
          throw new NotifyError('WEBHOOK_ERROR', `机器人拒绝消息：${msg}`);
        }
        if (data.StatusCode !== undefined && Number(data.StatusCode) !== 0) {
          const msg = sanitizeLogText(data?.StatusMessage || data?.msg || `code=${data.StatusCode}`, conf);
          throw new NotifyError('WEBHOOK_ERROR', `机器人拒绝消息：${msg}`);
        }
        if (data.errcode !== undefined && Number(data.errcode) !== 0) {
          const msg = sanitizeLogText(data?.errmsg || `errcode=${data.errcode}`, conf);
          throw new NotifyError('WEBHOOK_ERROR', `机器人拒绝消息：${msg}`);
        }
      }

      return { ok: true, id: ch.id, name: ch.name, attempt, channel: reqSpec.channel };
    } catch (err) {
      if (err instanceof NotifyError) {
        lastErr = err;
        if (err.code !== 'UPSTREAM_5XX' || attempt >= maxAttempts) throw err;
        continue;
      }
      const msg = sanitizeLogText(err?.message || String(err), conf);
      lastErr = new NotifyError('NETWORK_ERROR', `Webhook 推送网络异常：${msg}`);
      if (attempt < maxAttempts) { await delay(testRetryDelayMs); continue; }
      throw lastErr;
    }
  }
  throw lastErr || new NotifyError('UNKNOWN', 'Webhook 推送失败');
}

/**
 * 统一多通道 Webhook 发送入口（自动并发推送所有已启用通道，限流按批次计 1 次）。
 * 失败分类：
 *  - 单通道失败不拖累其他通道，全部失败时抛出首个错误
 *  - 指定 channelId 时仅发送到该通道
 */
export async function sendWebhookMessage(message, { cfg = null, isTest = false, channelId = null } = {}) {
  const conf = cfg ? normalizeNotifyConfig(cfg) : await loadNotifyConfig();
  if (!isTest && !conf.enabled) {
    throw new NotifyError('DISABLED', '消息通知未开启');
  }
  let targets = conf.channels.filter((c) => c.webhookUrl && (channelId ? c.id === channelId : c.enabled));
  if (!targets.length && isTest && !channelId) {
    targets = conf.channels.filter((c) => c.webhookUrl);
  }
  if (!targets.length) {
    throw new NotifyError('NOT_CONFIGURED', '尚未配置或启用任何 Webhook 通道');
  }

  if (!isTest && !checkRateLimit()) {
    throw new NotifyError('RATE_LIMITED', '通知发送过于频繁，已触发每分钟限流保护');
  }

  const settled = await Promise.allSettled(targets.map((ch) => sendToSingleChannel(ch, message, conf)));
  const okResults = [];
  const failed = [];
  for (let i = 0; i < settled.length; i++) {
    const s = settled[i];
    const ch = targets[i];
    if (s.status === 'fulfilled') {
      okResults.push(s.value);
    } else {
      const err = s.reason instanceof NotifyError ? s.reason : new NotifyError('UNKNOWN', sanitizeLogText(s.reason?.message || String(s.reason), conf));
      failed.push({ id: ch.id, name: ch.name, error: err });
      logger.warn('NOTIFY', '通道 {name} 推送失败：{err}', { name: ch.name, err: err.message });
    }
  }

  if (!okResults.length) {
    throw failed[0]?.error || new NotifyError('UNKNOWN', '所有通知通道均发送失败');
  }

  const first = okResults[0];
  return {
    ok: true,
    attempt: first.attempt,
    channel: first.channel,
    sentCount: okResults.length,
    totalCount: targets.length,
    results: okResults,
    ...(failed.length ? { failed: failed.map((f) => ({ id: f.id, name: f.name, error: f.error.message })) } : {}),
  };
}

/** 向后兼容别名：保留原 sendFeishuCard 接口，内部走通用发送层 */
export async function sendFeishuCard(cardPayload, { cfg = null, isTest = false, textSummary = '', title = '' } = {}) {
  const conf = cfg ? normalizeNotifyConfig(cfg) : await loadNotifyConfig();
  try {
    return await sendWebhookMessage(
      { card: cardPayload, title: title || cardPayload?.card?.header?.title?.content || 'CreditDaddy 通知', textSummary },
      { cfg: conf, isTest },
    );
  } catch (err) {
    if (err instanceof NotifyError && err.code === 'WEBHOOK_ERROR' && detectWebhookChannel(conf.webhookUrl, conf.channelType) === 'feishu') {
      throw new NotifyError('FEISHU_ERROR', err.message);
    }
    throw err;
  }
}

function buildTestPayloadForChannel(ch, saved) {
  const channel = detectWebhookChannel(ch.webhookUrl, ch.type);
  const channelName = CHANNEL_LABEL[channel] || CHANNEL_LABEL.generic;
  const tsText = new Date(nowMs()).toLocaleString('zh-CN', { hour12: false });
  const pushTip = saved.dailyReportEnabled
    ? `可随时点击发送今日日报，或等待每日 ${saved.dailyTime} 定时推送。`
    : '可随时点击发送今日日报，如需自动推送请开启每日定时日报。';
  const mdLines = [
    '✅ **通知通道已连通**，后续将按你的设置发送每日签到日报与异常翻转提醒。',
    '',
    `- 通道名称：${ch.name || channelName}（${channelName}）`,
    `- 签名/令牌：${ch.secret ? '已启用' : '未启用'}`,
    `- 网络出口：${ch.directOnly ? '仅直连' : '跟随全局代理策略'}`,
    `- 测试时间：${tsText}`,
    '',
    pushTip,
  ];
  const note = '仅含脱敏汇总与状态，不含任何 Cookie / Token / 密钥。';
  const card = buildFeishuCard({
    title: 'CreditDaddy 通知测试',
    template: 'blue',
    markdownBody: mdLines.join('\n'),
    note,
  });
  return {
    title: 'CreditDaddy 通知测试',
    template: 'blue',
    markdownBody: mdLines.join('\n'),
    textSummary: `${mdLines.join('\n')}\n\n${note}`,
    note,
    card,
  };
}

/**
 * 发送测试消息：
 *  - 若传入 draft.channel（单通道测试），仅测该通道（留空字段按 id 回退已存值）
 *  - 若传入 draft.channels 或无参数，向全部已启用通道逐一发送测试消息
 */
export async function sendTestNotify(draft = null) {
  const saved = await loadNotifyConfig();
  const prevById = new Map(saved.channels.map((c) => [c.id, c]));

  const resolveDraftChannel = (raw, fallbackDirectOnly) => {
    const reqId = typeof raw?.id === 'string' ? raw.id.trim() : '';
    const prev = reqId ? prevById.get(reqId) : null;
    const rawUrl = typeof raw?.webhookUrl === 'string' && raw.webhookUrl.trim() ? raw.webhookUrl : '';
    const url = rawUrl ? validateWebhookUrl(rawUrl) : (prev ? prev.webhookUrl : '');
    const clearSec = raw?.clearSecret === true;
    const rawSec = typeof raw?.secret === 'string' && raw.secret.length > 0 ? raw.secret : '';
    const secret = clearSec ? '' : (rawSec ? rawSec.trim() : (prev ? prev.secret : ''));
    const typeRaw = raw?.type !== undefined ? String(raw.type).toLowerCase() : (prev ? prev.type : 'auto');
    const type = ALLOWED_CHANNELS.has(typeRaw) ? typeRaw : 'auto';
    const detected = url ? detectWebhookChannel(url, type) : 'generic';
    const name = (typeof raw?.name === 'string' && raw.name.trim()) ? raw.name.trim().slice(0, 32) : (prev ? prev.name : (CHANNEL_LABEL[detected] || 'Webhook'));
    const directOnly = raw?.directOnly !== undefined ? raw.directOnly === true : (prev ? prev.directOnly : fallbackDirectOnly);
    return { id: prev ? prev.id : (reqId || newChannelId()), name, type, enabled: true, webhookUrl: url, secret, directOnly };
  };

  if (draft && typeof draft === 'object' && draft.channel && typeof draft.channel === 'object') {
    const target = resolveDraftChannel(draft.channel, draft.directOnly === true || saved.directOnly);
    if (!target.webhookUrl) throw new NotifyError('NOT_CONFIGURED', '请先填写 Webhook 地址');
    const payload = buildTestPayloadForChannel(target, saved);
    const res = await sendWebhookMessage(payload, { cfg: { ...saved, channels: [target] }, isTest: true, channelId: target.id });
    logger.info('NOTIFY', 'Webhook 测试消息发送成功（{channel}）', { channel: target.name });
    return res;
  }

  let targets = [];
  if (draft && typeof draft === 'object' && Array.isArray(draft.channels)) {
    targets = draft.channels
      .filter((c) => c && c.enabled !== false)
      .map((c) => resolveDraftChannel(c, draft.directOnly === true || saved.directOnly))
      .filter((c) => c.webhookUrl);
  } else if (draft && typeof draft === 'object' && (draft.webhookUrl || draft.feishu?.webhookUrl)) {
    const fDraft = draft.feishu && typeof draft.feishu === 'object' ? draft.feishu : {};
    const single = resolveDraftChannel({
      id: saved.channels[0]?.id || 'default',
      type: draft.channelType || saved.channelType,
      webhookUrl: draft.webhookUrl || fDraft.webhookUrl || '',
      secret: draft.secret || fDraft.secret || '',
      clearSecret: draft.clearSecret === true || fDraft.clearSecret === true,
      directOnly: draft.directOnly,
    }, saved.directOnly);
    if (single.webhookUrl) targets = [single];
  } else {
    targets = saved.channels.filter((c) => c.enabled && c.webhookUrl);
    if (!targets.length) targets = saved.channels.filter((c) => c.webhookUrl);
  }

  if (!targets.length) {
    throw new NotifyError('NOT_CONFIGURED', '请先填写并启用至少一个 Webhook 通道');
  }

  const settled = await Promise.allSettled(
    targets.map((ch) => sendWebhookMessage(buildTestPayloadForChannel(ch, saved), { cfg: { ...saved, channels: [ch] }, isTest: true, channelId: ch.id })),
  );
  const okResults = [];
  const failed = [];
  for (let i = 0; i < settled.length; i++) {
    const s = settled[i];
    const ch = targets[i];
    if (s.status === 'fulfilled') okResults.push({ id: ch.id, name: ch.name, channel: s.value.channel });
    else failed.push({ id: ch.id, name: ch.name, error: s.reason?.message || String(s.reason) });
  }
  if (!okResults.length) {
    throw new NotifyError('WEBHOOK_ERROR', failed[0]?.error || '测试消息发送失败');
  }
  logger.info('NOTIFY', 'Webhook 测试消息发送成功：{ok}/{total} 个通道', { ok: okResults.length, total: targets.length });
  return { ok: true, sentCount: okResults.length, totalCount: targets.length, results: okResults, ...(failed.length ? { failed } : {}) };
}
