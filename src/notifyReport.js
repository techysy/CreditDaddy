/**
 * 每日签到日报汇总、异常状态翻转检测与每日定时调度器。
 *
 * 与现有模块的边界：
 *  - 只读 accounts.json / state.json 汇总脱敏报表，绝不接触 token / cookie / refreshToken / credentials。
 *  - 状态翻转记忆落在 state.json 的 notifyAnomalyState 键（via withState 串行写入）。
 *  - 每日定时调度复用 xhxDailyPlan / zcodeDailyPlan 范式：1h 钳制 setTimeout + localDayKey() 去重 + 重启过点补发。
 */

import { loadAccounts, loadSettings, loadState, withState } from './store.js';
import { PROVIDER_LABEL, productOf } from './constants.js';
import { productImpl } from './providers.js';
import { logger } from './logger.js';
import {
  loadNotifyConfig,
  isNotifyReady,
  updateNotifyRuntime,
  sendWebhookMessage,
  buildFeishuCard,
  maskAccountName,
  sanitizeLogText,
} from './notify.js';

// 与 checkin.js 同源口径：Qoder 每日 UTC+8 10:00 翻日，其余 00:00 翻日
const DAY_REFRESH_HOUR_UTC8 = { qoder: 10, 'qoder-cn': 10 };
const CHECKIN_UNIT = {
  lingxi: '灵点',
  doubao: '额度',
  meoo: '秒悟积分',
  loomy: '积分',
  dumate: '积分',
  quwork: '积分',
  autoclaw: '积分',
  'autoclaw-cn': '积分',
  lobsterai: '积分',
  xiaohuanxiong: '积分',
};

export function bizDayKey(nowMs = Date.now(), provider = 'qoder') {
  const h = DAY_REFRESH_HOUR_UTC8[provider] ?? 0;
  return new Date(nowMs + (8 - h) * 3600 * 1000).toISOString().slice(0, 10);
}

export function localDayKey(nowMs = Date.now()) {
  const d = new Date(nowMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function slotMinutes(hhmm) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm || '').trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

const VERIFY_MSG_RE = /(安全验证|人机验证|风险验证|完成验证|拖动滑块|滑块验证|极验|geetest|captcha|verification\s*required|need\s*verify)/i;
const RISK_MSG_RE = /(临时风控|触发风控|风控限制|官方风控|风控冷却|风控拦截|710010702|risk\s*blocked)/i;
const AUTH_MSG_RE = /(无权进行此操作|未登录|未授权|未提供有效的认证|认证信息|认证失败|会话已过期|登录已?过期|登录已?失效|凭据已?失效|token\s*(?:已?过期|已?失效|无效)|invalid[_\s-]*token|unauthorized|\b401\b|auth[_\s-]*expired|login[_\s-]*required)/i;

const ISSUE_META = {
  auth: { label: '登录失效', order: 1 },
  failed: { label: '失败', order: 2 },
  risk: { label: '临时风控', order: 3 },
  verify: { label: '需验证', order: 4 },
};

function fmtNum(n) {
  const rounded = Math.round(Number(n) * 100) / 100;
  return rounded.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function displayAccount(account, shouldMask) {
  const raw = account?.name || account?.email || account?.uid || account?.id || '账号';
  return shouldMask ? maskAccountName(raw) : String(raw);
}

function cleanText(raw) {
  return String(raw || '')
    .replace(/`+/g, '')
    .replace(/https?:\/\/[^\s"'<>]*\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9_-]+/gi, '***')
    .replace(/\s+/g, ' ')
    .trim();
}

function shortError(err, maxLen = 42) {
  const s = cleanText(err);
  if (!s) return '领取失败';
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

/** 提炼精炼可行动的异常原因（去废话、去截断尾巴、无裸反引号） */
function conciseIssueReason(kind, rawErr, { cooldownSkipped = false, isWebDead = false, isProbeDead = false } = {}) {
  const s = cleanText(rawErr);
  if (kind === 'verify') {
    if (/安全验证/.test(s)) return '需安全验证，请在客户端手动领取';
    if (/滑块/.test(s)) return '需完成滑块验证，请在客户端手动领取';
    return '需人工验证，请在客户端手动领取';
  }
  if (kind === 'risk') {
    if (cooldownSkipped || /冷却中|已暂停其余账号|不再重试/.test(s)) {
      return '风控冷却中，本轮已跳过';
    }
    const codeMatch = /(?:code\s*[:=]?\s*)?(\d{6,})/i.exec(s);
    const triesMatch = /已试\s*(\d+)\s*次/.exec(s);
    if (codeMatch && triesMatch) return `官方拦截 (${codeMatch[1]}，已试 ${triesMatch[1]} 次)，稍后再试`;
    if (codeMatch) return `官方拦截 (${codeMatch[1]})，稍后再试`;
    if (triesMatch) return `官方临时风控（已试 ${triesMatch[1]} 次），稍后再试`;
    return s && s.length <= 24 && !/不是\s*CreditDaddy/.test(s) ? s : '官方临时风控，稍后再试';
  }
  if (kind === 'auth') {
    if (isWebDead) return '网页会话已过期，请重新登录';
    if (isProbeDead) {
      const codeMatch = /\b(401|403)\b/.exec(s);
      return codeMatch ? `凭据失效 (${codeMatch[1]})，请重新登录` : '凭据失效，请重新登录';
    }
    if (/无权进行此操作|未提供有效的认证|认证信息/.test(s)) {
      return '未登录或认证无效，请重新登录';
    }
    return '登录已失效，请重新登录';
  }
  return shortError(s || '领取失败');
}

function classifyFailureKind(lr) {
  const msg = `${lr?.riskBrief || ''} ${lr?.message || ''} ${lr?.error || ''}`;
  if (lr?.needVerify || VERIFY_MSG_RE.test(msg)) return 'verify';
  if (lr?.riskBlocked || lr?.cooldownSkipped || RISK_MSG_RE.test(msg)) return 'risk';
  if (lr?.authExpired || AUTH_MSG_RE.test(msg)) return 'auth';
  return 'failed';
}

function formatIssueLine(item) {
  const tag = ISSUE_META[item.kind]?.label || '失败';
  // 不把含 *** 的脱敏账号名包进 **...**，避免 Markdown 定界符冲突
  return `- **${tag}** · ${item.pLabel} / ${item.account} — ${item.reason}`;
}

function formatBalanceText(p) {
  if (!p || p.balanceCount <= 0 || p.balanceMixedCurrency) return '';
  const val = fmtNum(p.balanceSum);
  if (p.total === 1) return `余额 ${val}`;
  if (p.balanceCount === p.total) return `总余额 ${val}`;
  return `余额合计 ${val}（${p.balanceCount}/${p.total} 号）`;
}

function formatProviderStatus(p) {
  const bits = [];
  const onlyNone = p.claimed === 0 && p.failed === 0 && p.auth === 0 && p.verify === 0 && p.risk === 0 && p.limited === 0 && p.pending === 0 && p.none > 0;
  const onlyPending = p.claimed === 0 && p.failed === 0 && p.auth === 0 && p.verify === 0 && p.risk === 0 && p.limited === 0 && p.none === 0 && p.pending > 0;
  const onlyLimited = p.claimed === 0 && p.failed === 0 && p.auth === 0 && p.verify === 0 && p.risk === 0 && p.none === 0 && p.pending === 0 && p.limited > 0;

  if (onlyNone) {
    bits.push(`0/${p.total} 无活动`);
  } else if (onlyPending) {
    bits.push(`0/${p.total} 待领`);
  } else if (onlyLimited) {
    bits.push(`0/${p.total} 本机限领`);
  } else {
    bits.push(`${p.claimed}/${p.total} 已领`);
    if (p.auth > 0) bits.push(`${p.auth} 登录失效`);
    if (p.failed > 0) bits.push(`${p.failed} 失败`);
    if (p.risk > 0) bits.push(`${p.risk} 临时风控`);
    if (p.verify > 0) bits.push(`${p.verify} 需验证`);
    if (p.limited > 0) bits.push(`${p.limited} 本机限领`);
    if (p.none > 0) bits.push(`${p.none} 无活动`);
    if (p.pending > 0) bits.push(`${p.pending} 待领`);
  }
  return bits.join(' · ');
}

function providerGroupOrder(p) {
  if (p.auth > 0 || p.failed > 0 || p.risk > 0 || p.verify > 0) return 0; // 异常置前
  if (p.claimed > 0) return 1; // 正常已领
  return 2; // 无活动 / 待领 / 限领
}

function providerIcon(p) {
  if (p.auth > 0 || p.failed > 0 || p.risk > 0 || p.verify > 0) return '⚠️';
  if (p.claimed > 0 && p.claimed === p.total) return '✅';
  if (p.claimed > 0) return '🔹';
  if (p.none === p.total) return '⏭';
  if (p.pending === p.total) return '⏳';
  return '⏭';
}

function kpiColumn(value, label, color = '') {
  const numText = color ? `<font color='${color}'>**${value}**</font>` : `**${value}**`;
  return {
    tag: 'column',
    width: 'weighted',
    weight: 1,
    vertical_align: 'center',
    elements: [
      {
        tag: 'markdown',
        text_align: 'center',
        content: `${numText}\n${label}`,
      },
    ],
  };
}

/**
 * 构造当日签到汇总数据与飞书卡片（纯函数，便于单测验证脱敏与跨日界口径）。
 */
export function buildDailyReportData({ accounts = [], state = {}, settings = null, hiddenComponents = null, nowMs = Date.now(), maskAccount = true } = {}) {
  const memo = state?.qoderDailyDone && typeof state.qoderDailyDone === 'object' ? state.qoderDailyDone : {};
  const rawHidden = Array.isArray(hiddenComponents)
    ? hiddenComponents
    : (Array.isArray(settings?.hiddenComponents) ? settings.hiddenComponents : []);
  const hiddenSet = new Set(rawHidden.map((id) => String(id || '').trim()).filter(Boolean));
  const byProvider = new Map();
  const issues = [];
  let totalClaimed = 0;
  let totalFailed = 0;
  let totalAuth = 0;
  let totalVerify = 0;
  let totalRisk = 0;
  let totalNone = 0;
  let totalLimited = 0;
  let totalPending = 0;

  for (const a of accounts) {
    if (!a || !a.provider) continue;
    const provider = String(a.provider);
    if (hiddenSet.has(productOf(provider))) continue;
    const impl = productImpl(provider);
    const hasCheckin = Boolean(impl && typeof impl.checkin === 'function');
    const pLabel = PROVIDER_LABEL[provider] || provider;
    const acctText = displayAccount(a, maskAccount);

    // 网页会话失效 / 纯额度线探活失效 → 归入登录失效
    if (String(provider).startsWith('qoder') && a.meta?.qoderWebDead) {
      issues.push({
        provider,
        pLabel,
        account: acctText,
        kind: 'auth',
        reason: conciseIssueReason('auth', '', { isWebDead: true }),
      });
    }
    if (!hasCheckin) {
      if (a.meta?.lastProbe?.status === 'dead') {
        totalAuth += 1;
        issues.push({
          provider,
          pLabel,
          account: acctText,
          kind: 'auth',
          reason: conciseIssueReason('auth', a.meta.lastProbe.error, { isProbeDead: true }),
        });
      }
      continue;
    }

    const todayFor = bizDayKey(nowMs, provider);
    const lr = a.lastResult && typeof a.lastResult === 'object' ? a.lastResult : null;
    const lrAt = lr?.at ? Date.parse(lr.at) : NaN;
    const lrToday = Number.isFinite(lrAt) && bizDayKey(lrAt, provider) === todayFor;

    let bucket = byProvider.get(provider);
    if (!bucket) {
      bucket = {
        provider,
        label: pLabel,
        unit: CHECKIN_UNIT[provider] || 'Credits',
        total: 0,
        claimed: 0,
        failed: 0,
        auth: 0,
        verify: 0,
        risk: 0,
        none: 0,
        limited: 0,
        pending: 0,
        gainedSum: 0,
        hasGainAmount: false,
        maxStreak: 0,
        balanceSum: 0,
        balanceCount: 0,
        balanceCurrency: '',
        balanceMixedCurrency: false,
        latestBalance: null,
        latestBalanceAt: -1,
      };
      byProvider.set(provider, bucket);
    }
    bucket.total += 1;

    // 余额快照汇总（同渠道同币种多账号求和；展示时区分单号余额/多号总余额/部分合计）
    const qs = a.meta?.quotaSnapshot;
    if (qs && qs.isCreditBalance && Number.isFinite(Number(qs.total))) {
      const amt = Number(qs.total);
      const cur = typeof qs.currency === 'string' ? qs.currency.trim().toUpperCase() : '';
      if (bucket.balanceCount === 0) {
        bucket.balanceCurrency = cur;
        bucket.balanceSum = amt;
        bucket.balanceCount = 1;
      } else if (bucket.balanceCurrency === cur) {
        bucket.balanceSum += amt;
        bucket.balanceCount += 1;
      } else {
        bucket.balanceMixedCurrency = true;
      }
      const at = qs.at ? Date.parse(qs.at) : 0;
      if (at >= bucket.latestBalanceAt) {
        bucket.latestBalanceAt = at;
        bucket.latestBalance = amt;
      }
    }

    if (lr && Number.isFinite(Number(lr.streakDays)) && Number(lr.streakDays) > bucket.maxStreak) {
      bucket.maxStreak = Number(lr.streakDays);
    }

    // 状态归类：小浣熊优先看上游权威 claim 状态；若今日明确为验证/风控/登录失效/失败，绝不误算为已领或普通失败
    const xhxClaimed = provider === 'xiaohuanxiong'
      && a.meta?.xhxClaim?.businessDate === todayFor
      && a.meta?.xhxClaim?.status === 'claimed';

    if (xhxClaimed || (lrToday && lr.status === 'checked-in')) {
      bucket.claimed += 1;
      totalClaimed += 1;
      if (lrToday && lr?.status === 'checked-in' && Number.isFinite(Number(lr.amount)) && Number(lr.amount) > 0) {
        bucket.gainedSum += Number(lr.amount);
        bucket.hasGainAmount = true;
      }
    } else if (lrToday && lr.status === 'already') {
      bucket.claimed += 1;
      totalClaimed += 1;
    } else if (lrToday && (lr.needVerify || VERIFY_MSG_RE.test(`${lr.riskBrief || ''} ${lr.message || ''}`)) && (lr.status === 'limited' || lr.status === 'failed')) {
      bucket.verify += 1;
      totalVerify += 1;
      issues.push({
        provider,
        pLabel,
        account: acctText,
        kind: 'verify',
        reason: conciseIssueReason('verify', lr.riskBrief || lr.message),
      });
    } else if (lrToday && (lr.riskBlocked || lr.cooldownSkipped || RISK_MSG_RE.test(`${lr.riskBrief || ''} ${lr.message || ''}`)) && (lr.status === 'limited' || lr.status === 'failed')) {
      bucket.risk += 1;
      totalRisk += 1;
      issues.push({
        provider,
        pLabel,
        account: acctText,
        kind: 'risk',
        reason: conciseIssueReason('risk', lr.riskBrief || lr.message, { cooldownSkipped: Boolean(lr.cooldownSkipped) }),
      });
    } else if (lrToday && lr.status === 'limited') {
      bucket.limited += 1;
      totalLimited += 1;
    } else if (lrToday && lr.status === 'no-activity') {
      bucket.none += 1;
      totalNone += 1;
    } else if (lrToday && lr.status === 'failed') {
      const kind = classifyFailureKind(lr);
      if (kind === 'auth') {
        bucket.auth += 1;
        totalAuth += 1;
      } else {
        bucket.failed += 1;
        totalFailed += 1;
      }
      issues.push({
        provider,
        pLabel,
        account: acctText,
        kind,
        reason: conciseIssueReason(kind, lr.message || lr.error),
      });
    } else if (memo[a.id] === todayFor) {
      bucket.claimed += 1;
      totalClaimed += 1;
    } else {
      bucket.pending += 1;
      totalPending += 1;
    }
  }

  // 需处理账号按严重度排序：登录失效 > 失败 > 临时风控 > 需验证
  issues.sort((a, b) => {
    const oa = ISSUE_META[a.kind]?.order ?? 9;
    const ob = ISSUE_META[b.kind]?.order ?? 9;
    if (oa !== ob) return oa - ob;
    const pc = a.pLabel.localeCompare(b.pLabel, 'zh-CN');
    return pc !== 0 ? pc : a.account.localeCompare(b.account, 'zh-CN');
  });

  // 渠道明细分组排序：异常置前 → 已领 → 无活动/待领/限领，组内按名称排序
  const providers = [...byProvider.values()].sort((a, b) => {
    const ga = providerGroupOrder(a);
    const gb = providerGroupOrder(b);
    if (ga !== gb) return ga - gb;
    return a.label.localeCompare(b.label, 'zh-CN');
  });

  const dateObj = new Date(nowMs);
  const mmdd = `${String(dateObj.getMonth() + 1).padStart(2, '0')}-${String(dateObj.getDate()).padStart(2, '0')}`;
  const hhmm = `${String(dateObj.getHours()).padStart(2, '0')}:${String(dateObj.getMinutes()).padStart(2, '0')}`;

  const totalNeedAction = totalFailed + totalAuth + totalRisk + totalVerify;
  const hasFatal = totalFailed > 0 || totalAuth > 0 || issues.some((i) => i.kind === 'auth' || i.kind === 'failed');
  const template = hasFatal
    ? 'red'
    : (totalRisk > 0 || totalVerify > 0)
      ? 'orange'
      : 'green';

  const kpiNeedAction = issues.length;
  const actionColor = hasFatal ? 'red' : (kpiNeedAction > 0 ? 'orange' : 'green');
  const breakdownBits = [];
  if (totalAuth > 0) breakdownBits.push(`登录失效 **${totalAuth}**`);
  if (totalFailed > 0) breakdownBits.push(`失败 **${totalFailed}**`);
  if (totalRisk > 0) breakdownBits.push(`临时风控 **${totalRisk}**`);
  if (totalVerify > 0) breakdownBits.push(`需验证 **${totalVerify}**`);
  const webDeadExtra = issues.filter((i) => i.reason.includes('网页会话已过期')).length;
  if (webDeadExtra > 0 && totalNeedAction === 0) breakdownBits.push(`会话过期 **${webDeadExtra}**`);
  const extraOverviewBits = [];
  if (totalLimited > 0) extraOverviewBits.push(`本机限领 **${totalLimited}**`);
  if (totalPending > 0) extraOverviewBits.push(`待领 **${totalPending}**`);

  const overviewNotes = [];
  if (breakdownBits.length > 0) {
    overviewNotes.push(`需处理细分：${breakdownBits.join(' · ')}`);
  } else if (issues.length > 0) {
    overviewNotes.push(`另有 **${issues.length}** 项会话提醒，请查看下方列表`);
  } else if (totalPending === 0 && totalLimited === 0) {
    overviewNotes.push('✅ **今日全部完成**，无异常账号');
  } else {
    overviewNotes.push('✅ **今日无异常账号**');
  }
  if (extraOverviewBits.length) {
    overviewNotes.push(extraOverviewBits.join(' · '));
  }

  const issueLines = [];
  if (issues.length) {
    issueLines.push(`**⚠️ 需处理账号（${issues.length}）**`);
    for (const item of issues.slice(0, 12)) {
      issueLines.push(formatIssueLine(item));
    }
    if (issues.length > 12) {
      issueLines.push(`- …其余 ${issues.length - 12} 项请在面板中查看`);
    }
  }

  const providerLines = [];
  if (providers.length) {
    providerLines.push('**分渠道明细**');
    for (const p of providers) {
      const extras = [];
      if (p.hasGainAmount && p.gainedSum > 0) extras.push(`+${fmtNum(p.gainedSum)} ${p.unit}`);
      if (p.maxStreak > 0) extras.push(`连签 ${p.maxStreak} 天`);
      const balText = formatBalanceText(p);
      if (balText) extras.push(balText);
      const extraText = extras.length ? `（${extras.join('，')}）` : '';
      providerLines.push(`${providerIcon(p)} **${p.label}**：${formatProviderStatus(p)}${extraText}`);
    }
  } else {
    providerLines.push('当前暂无需要签到的账号。');
  }

  const elements = [
    {
      tag: 'column_set',
      flex_mode: 'trisect',
      background_style: 'grey',
      horizontal_spacing: 'default',
      columns: [
        kpiColumn(totalClaimed, '已领', 'green'),
        kpiColumn(kpiNeedAction, '需处理', actionColor),
        kpiColumn(totalNone, '无活动', 'grey'),
      ],
    },
    {
      tag: 'markdown',
      content: overviewNotes.join('\n'),
    },
  ];
  if (issueLines.length) {
    elements.push({ tag: 'hr' });
    elements.push({ tag: 'markdown', content: issueLines.join('\n') });
  }
  elements.push({ tag: 'hr' });
  elements.push({ tag: 'markdown', content: providerLines.join('\n') });

  const title = `CreditDaddy 每日签到日报 · ${mmdd}`;
  const note = `仅含脱敏汇总与状态，不含任何 Cookie / Token / 密钥；数据生成于 ${hhmm}`;
  const card = buildFeishuCard({
    title,
    template,
    elements,
    note,
  });

  // 通用 Markdown / 纯文本摘要（供钉钉 / 企微 / ntfy / 通用 Webhook 直接复用，无裸反引号）
  const textSections = [
    `总览：已领 **${totalClaimed}** · 需处理 **${kpiNeedAction}** · 无活动 **${totalNone}**`,
    ...overviewNotes,
  ];
  if (issueLines.length) textSections.push('', ...issueLines);
  textSections.push('', ...providerLines);
  textSections.push('', note);

  return {
    title,
    template,
    note,
    card,
    textSummary: textSections.join('\n'),
    stats: {
      totalClaimed,
      totalNeedAction,
      totalFailed,
      totalAuth,
      totalVerify,
      totalRisk,
      totalNone,
      totalLimited,
      totalPending,
      issuesCount: issues.length,
    },
    providers,
    issues,
  };
}

// ── 异常状态翻转即时提醒 ──
/**
 * 检测本批事件相对历史 state.notifyAnomalyState 的状态翻转：
 *  - 新进入异常态（failed / auth / verify / risk / dead / webDead）→ 推 1 条合并卡片并记录新状态；
 *  - 持续同一异常态 → 静默跳过（防轰炸）；
 *  - 恢复正常（ok / checked-in / already）→ 清除记忆，不发通知。
 */
export async function handleAnomalyFlips(events = [], { nowMs = Date.now(), cfg = null } = {}) {
  if (!Array.isArray(events) || !events.length) return { sent: false, flipped: 0 };
  const conf = cfg ? cfg : await loadNotifyConfig();
  if (!isNotifyReady(conf) || !conf.alertOnFlip) return { sent: false, flipped: 0 };

  const state = await loadState();
  const prevMap = state?.notifyAnomalyState && typeof state.notifyAnomalyState === 'object'
    ? { ...state.notifyAnomalyState }
    : {};

  const toAlert = [];
  const nextMap = { ...prevMap };
  let stateChanged = false;

  for (const ev of events) {
    if (!ev || !ev.accountId) continue;
    const prev = prevMap[ev.accountId] || null;
    if (ev.kind === 'ok') {
      if (prev) {
        delete nextMap[ev.accountId];
        stateChanged = true;
      }
      continue;
    }
    if (!['failed', 'auth', 'verify', 'risk', 'dead', 'webDead'].includes(ev.kind)) continue;
    if (prev && prev.kind === ev.kind) continue; // 同态持续，不重复提醒
    const pLabel = PROVIDER_LABEL[ev.provider] || ev.provider || '未知渠道';
    const acctText = conf.maskAccount ? maskAccountName(ev.name || ev.accountId) : String(ev.name || ev.accountId);
    const metaKind = (ev.kind === 'dead' || ev.kind === 'webDead') ? 'auth' : ev.kind;
    const reason = conciseIssueReason(metaKind, ev.reason, {
      isWebDead: ev.kind === 'webDead',
      isProbeDead: ev.kind === 'dead',
    });
    toAlert.push({ accountId: ev.accountId, kind: ev.kind, metaKind, pLabel, account: acctText, reason });
    nextMap[ev.accountId] = { kind: ev.kind, at: new Date(nowMs).toISOString() };
    stateChanged = true;
  }

  if (!toAlert.length) {
    if (stateChanged) {
      await withState((fresh) => { fresh.notifyAnomalyState = nextMap; });
    }
    return { sent: false, flipped: 0 };
  }

  const hasFatal = toAlert.some((a) => a.metaKind === 'failed' || a.metaKind === 'auth');
  const lines = toAlert.slice(0, 12).map((a) => {
    const tag = ISSUE_META[a.metaKind]?.label || '失败';
    return `- **${tag}** · ${a.pLabel} / ${a.account} — ${a.reason}`;
  });
  if (toAlert.length > 12) {
    lines.push(`- …其余 ${toAlert.length - 12} 个账号请在面板中查看`);
  }
  const title = `CreditDaddy 账号异常提醒（${toAlert.length}）`;
  const mdBody = ['检测到以下账号状态新变为异常（同一状态仅提醒一次，恢复后自动重置）：', '', ...lines].join('\n');
  const note = '仅含脱敏汇总与状态，不含任何 Cookie / Token / 密钥。';
  const card = buildFeishuCard({
    title,
    template: hasFatal ? 'red' : 'orange',
    markdownBody: mdBody,
    note,
  });

  try {
    const sendRes = await sendWebhookMessage(
      { title, template: hasFatal ? 'red' : 'orange', markdownBody: mdBody, textSummary: `${mdBody}\n\n${note}`, note, card },
      { cfg: conf },
    );
    const partialErr = Array.isArray(sendRes?.failed) && sendRes.failed.length
      ? `部分通道失败：${sendRes.failed.map((f) => `${f.name}（${f.error}）`).join('；')}`
      : null;
    await withState((fresh) => { fresh.notifyAnomalyState = nextMap; });
    await updateNotifyRuntime({ lastAlertAt: new Date(nowMs).toISOString(), lastError: partialErr });
    logger.info('NOTIFY', '异常翻转提醒已发送：{n} 个账号', { n: toAlert.length });
    return { sent: true, flipped: toAlert.length, ...(partialErr ? { failed: sendRes.failed } : {}) };
  } catch (err) {
    const msg = sanitizeLogText(err?.message || String(err), conf);
    await updateNotifyRuntime({ lastError: msg }).catch(() => {});
    logger.warn('NOTIFY', '异常翻转提醒发送失败：{err}', { err: msg });
    return { sent: false, flipped: toAlert.length, error: msg };
  }
}

/** 把 checkin.js 一轮 results 转成异常翻转事件 */
export function checkinResultsToAnomalyEvents(results = []) {
  const events = [];
  for (const r of results) {
    if (!r || !r.accountId) continue;
    const base = {
      accountId: r.accountId,
      provider: r.provider,
      name: String(r.account || '').replace(/^\[[^\]]+\]\s*/, '') || r.accountId,
    };
    if (r.status === 'checked-in' || r.status === 'already') {
      events.push({ ...base, kind: 'ok' });
    } else if ((r.status === 'limited' || r.status === 'failed') && (r.needVerify || VERIFY_MSG_RE.test(`${r.riskBrief || ''} ${r.message || ''}`))) {
      events.push({ ...base, kind: 'verify', reason: r.riskBrief || r.message || '需安全验证' });
    } else if ((r.status === 'limited' || r.status === 'failed') && (r.riskBlocked || r.cooldownSkipped || RISK_MSG_RE.test(`${r.riskBrief || ''} ${r.message || ''}`))) {
      events.push({ ...base, kind: 'risk', reason: r.riskBrief || r.message || '触发风控暂停' });
    } else if (r.status === 'failed') {
      const kind = classifyFailureKind(r);
      events.push({ ...base, kind, reason: r.error || r.message || '领取失败' });
    }
  }
  return events;
}

/** 把 ZCode 自动领取一轮 results 汇总推送（受 dailyPlan.notify 与全局通知开关控制，按日+状态指纹去重防轰炸） */
export async function notifyZcodeClaimResults(results = [], { nowMs = Date.now(), cfg = null, force = false } = {}) {
  if (!Array.isArray(results) || !results.length) return { sent: false, skipped: 'empty' };
  const conf = cfg ? cfg : await loadNotifyConfig();
  if (!isNotifyReady(conf)) return { sent: false, skipped: 'disabled' };

  let claimed = 0;
  let partial = 0;
  let already = 0;
  let failed = 0;
  let needManual = 0;
  const rows = [];
  const fpParts = [];

  for (const r of results) {
    if (!r) continue;
    const rawName = r.account || r.accountId || 'ZCode';
    const acct = conf.maskAccount ? maskAccountName(rawName) : String(rawName);
    const rawMsg = cleanText(r.message || '');
    const st = String(r.status || '');
    let tag = '结果';
    let icon = '•';
    let msg = shortError(rawMsg, 50);
    if (st === 'checked-in') { claimed += 1; tag = '已领取'; icon = '✅'; }
    else if (st === 'partial') { partial += 1; tag = '部分领取'; icon = '🔹'; }
    else if (st === 'already') { already += 1; tag = '今日已领'; icon = '✅'; }
    else if (st === 'limited' || r.needManual || VERIFY_MSG_RE.test(rawMsg) || /验证码|手动领取/.test(rawMsg)) {
      needManual += 1;
      tag = '需手动验证';
      icon = '⚠️';
      const cntMatch = /有\s*(\d+)\s*个活动需要验证码/.exec(rawMsg);
      msg = cntMatch ? `${cntMatch[1]} 个活动需验证码，请在面板手动领取` : '需要验证码，请在面板手动领取';
    }
    else if (st === 'failed') { failed += 1; tag = '失败'; icon = '⚠️'; }
    rows.push(`${icon} **${tag}** · ${acct}${msg ? ` — ${msg}` : ''}`);
    fpParts.push(`${r.accountId || acct}:${st}:${msg}`);
  }

  if (!rows.length) return { sent: false, skipped: 'empty' };
  // 仅在真正成功领取（checked-in / partial）时才推送，避免失败/需验证码/已领过反复打扰
  if (!force && claimed === 0 && partial === 0) {
    return { sent: false, skipped: already > 0 ? 'already-only' : 'no-claim' };
  }
  const day = localDayKey(nowMs);
  const fingerprint = `${day}|${fpParts.sort().join(';')}`;
  const state = await loadState();
  if (!force && state?.zcodeNotifyState?.fingerprint === fingerprint) {
    return { sent: false, skipped: 'duplicate' };
  }

  const hhmm = `${String(new Date(nowMs).getHours()).padStart(2, '0')}:${String(new Date(nowMs).getMinutes()).padStart(2, '0')}`;
  const template = failed > 0 ? 'red' : (needManual > 0 || partial > 0) ? 'orange' : 'green';
  const title = `ZCode 自动领取结果 · ${day.slice(5)}`;
  const summaryBits = [];
  if (claimed > 0) summaryBits.push(`已领取 **${claimed}**`);
  if (partial > 0) summaryBits.push(`部分领取 **${partial}**`);
  if (needManual > 0) summaryBits.push(`需手动 **${needManual}**`);
  if (failed > 0) summaryBits.push(`失败 **${failed}**`);
  if (already > 0) summaryBits.push(`已领过 **${already}**`);

  const note = `仅含脱敏汇总与状态，不含任何 Cookie / Token / 密钥；数据生成于 ${hhmm}`;
  const mdBody = [
    `**汇总**：${summaryBits.join(' · ')}`,
    '',
    ...rows.slice(0, 12),
    ...(rows.length > 12 ? [`- …其余 ${rows.length - 12} 个账号请在面板中查看`] : []),
  ].join('\n');

  const elements = [
    {
      tag: 'column_set',
      flex_mode: 'trisect',
      background_style: 'grey',
      horizontal_spacing: 'default',
      columns: [
        kpiColumn(claimed + partial, '本次领取', 'green'),
        kpiColumn(needManual + failed, '需处理', failed > 0 ? 'red' : (needManual > 0 ? 'orange' : 'green')),
        kpiColumn(already, '已领过', 'grey'),
      ],
    },
    { tag: 'hr' },
    { tag: 'markdown', content: rows.slice(0, 12).join('\n') + (rows.length > 12 ? `\n- …其余 ${rows.length - 12} 个账号请在面板中查看` : '') },
  ];

  const card = buildFeishuCard({ title, template, elements, note });

  try {
    const sendRes = await sendWebhookMessage(
      {
        title,
        template,
        elements,
        markdownBody: mdBody,
        textSummary: `${mdBody}\n\n${note}`,
        note,
        card,
        stats: { claimed, partial, already, needManual, failed },
      },
      { cfg: conf },
    );
    const partialErr = Array.isArray(sendRes?.failed) && sendRes.failed.length
      ? `部分通道失败：${sendRes.failed.map((f) => `${f.name}（${f.error}）`).join('；')}`
      : null;
    await withState((fresh) => {
      fresh.zcodeNotifyState = { fingerprint, at: new Date(nowMs).toISOString() };
    });
    await updateNotifyRuntime({ lastAlertAt: new Date(nowMs).toISOString(), lastError: partialErr });
    logger.info('NOTIFY', 'ZCode 自动领取结果通知已发送（领取 {ok}，需处理 {need}）', {
      ok: claimed + partial,
      need: needManual + failed,
    });
    return { sent: true, stats: { claimed, partial, already, needManual, failed }, ...(partialErr ? { failed: sendRes.failed } : {}) };
  } catch (err) {
    const msg = sanitizeLogText(err?.message || String(err), conf);
    await updateNotifyRuntime({ lastError: msg }).catch(() => {});
    logger.warn('NOTIFY', 'ZCode 自动领取通知发送失败：{err}', { err: msg });
    return { sent: false, error: msg };
  }
}

/** 每日定时日报调度器（对齐 xhxDailyPlan 范式） */
let dailyTimer = null;
let dailyNextAt = null;
let dailyRunning = false;

export function nextDailyNotifyRunAt(nowMs = Date.now(), cfg = null) {
  if (!cfg || !isNotifyReady(cfg) || !cfg.dailyReportEnabled) return null;
  const slot = slotMinutes(cfg.dailyTime);
  if (slot === null) return null;
  const d = new Date(nowMs);
  const today = localDayKey(nowMs);
  if (cfg.lastDailyRunDay !== today) {
    const todayTarget = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() + slot * 60_000;
    return todayTarget > nowMs ? todayTarget : nowMs + 60 * 60 * 1000;
  }
  const tomorrow = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
  return tomorrow + slot * 60_000;
}

export function getNotifyNextRunAt() {
  return dailyNextAt;
}

export function clearNotifyScheduler() {
  if (dailyTimer) {
    clearTimeout(dailyTimer);
    dailyTimer = null;
  }
  dailyNextAt = null;
}

export async function runDailyNotifyNow({ nowMs = Date.now(), force = false } = {}) {
  if (dailyRunning) return { sent: false, skipped: 'running' };
  dailyRunning = true;
  try {
    const cfg = await loadNotifyConfig();
    if (!isNotifyReady(cfg) || (!force && !cfg.dailyReportEnabled)) {
      return { sent: false, skipped: 'disabled' };
    }
    const today = localDayKey(nowMs);
    if (!force) {
      const slot = slotMinutes(cfg.dailyTime);
      const now = new Date(nowMs);
      const due = slot !== null && (now.getHours() * 60 + now.getMinutes()) >= slot;
      if (!due || cfg.lastDailyRunDay === today) {
        return { sent: false, skipped: cfg.lastDailyRunDay === today ? 'already-sent' : 'not-due' };
      }
    }
    const [accounts, state, settings] = await Promise.all([loadAccounts(), loadState(), loadSettings()]);
    const report = buildDailyReportData({
      accounts,
      state,
      settings,
      nowMs,
      maskAccount: cfg.maskAccount,
    });
    const sendRes = await sendWebhookMessage(
      {
        title: report.title,
        template: report.template,
        card: report.card,
        textSummary: report.textSummary,
        note: report.note,
        stats: report.stats,
      },
      { cfg, isTest: force },
    );
    const partialErr = Array.isArray(sendRes?.failed) && sendRes.failed.length
      ? `部分通道失败：${sendRes.failed.map((f) => `${f.name}（${f.error}）`).join('；')}`
      : null;
    await updateNotifyRuntime({
      lastDailyRunDay: today,
      lastDailySentAt: new Date(nowMs).toISOString(),
      lastError: partialErr,
    });
    logger.info('NOTIFY', '每日签到日报已发送（已领 {ok}，需处理 {need}，无活动 {none}）', {
      ok: report.stats.totalClaimed,
      need: report.stats.issuesCount,
      none: report.stats.totalNone,
    });
    return {
      sent: true,
      stats: report.stats,
      sentCount: sendRes?.sentCount ?? 1,
      totalCount: sendRes?.totalCount ?? 1,
      ...(partialErr ? { failed: sendRes.failed } : {}),
    };
  } catch (err) {
    const cfg = await loadNotifyConfig().catch(() => null);
    const msg = sanitizeLogText(err?.message || String(err), cfg);
    await updateNotifyRuntime({ lastError: msg }).catch(() => {});
    logger.warn('NOTIFY', '每日签到日报发送失败：{err}', { err: msg });
    return { sent: false, error: msg };
  } finally {
    dailyRunning = false;
  }
}

export async function resyncNotifyScheduler() {
  clearNotifyScheduler();
  const cfg = await loadNotifyConfig();
  const nextAt = nextDailyNotifyRunAt(Date.now(), cfg);
  if (nextAt === null) return null;
  const delayMs = Math.min(Math.max(nextAt - Date.now(), 1_000), 60 * 60 * 1000);
  dailyNextAt = new Date(nextAt).toISOString();
  dailyTimer = setTimeout(() => {
    dailyTimer = null;
    dailyNextAt = null;
    runDailyNotifyNow()
      .catch(() => {})
      .finally(() => { resyncNotifyScheduler().catch(() => {}); });
  }, delayMs);
  dailyTimer.unref?.();
  return dailyNextAt;
}
