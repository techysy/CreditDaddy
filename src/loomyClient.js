/**
 * 讯飞 Loomy API 客户端 — 模型接口探活、账号信息校验、积分查询与每日手动签到（适配 Loomy 2.0）。
 *
 * Loomy 2.0 Workspace 端点（https://loomy.xunfei.cn/api/workspace，Header: token + X-Loomy-Client）：
 *   GET  /api/workspace/auth/points-summary      积分汇总 + 每日签到状态 { permanent, daily, dailyCheckIn }
 *   POST /api/workspace/points/daily-check-in    每日手动签到 { businessDate: 'YYYY-MM-DD' } → +5000 每日积分
 *   POST /api/workspace/points/first-login       积分档案初始化（幂等）
 *   GET  /api/workspace/invitation-codes         我的邀请码列表
 *   GET/POST /api/workspace/points/activation    邀请码激活状态 / 绑定
 *
 * Loomy Core 模型端点（https://loomyad.xunfei.cn/api/v1）：
 *   GET  /api/v1/desktop/models                  Loomy 2.0 模型目录（Bearer token）
 *   GET  /api/v1/models                          兼容旧版模型目录（Header: token）
 *   GET  /api/v1/points/records                  兼容旧版积分流水（可由 meta.pointsBaseUrl 覆盖）
 *
 * 认证服务（https://account.xfinfr.com）：
 *   POST /userinfo/query/baseInfo                会话校验 / 昵称（HMAC 签名，见 loomyAuth.js）
 */

import { fetchLoomyIdentity } from './loomyAuth.js';

export const LOOMY_BASE_URL = 'https://loomyad.xunfei.cn/api/v1';
export const LOOMY_WORKSPACE_BASE = 'https://loomy.xunfei.cn/api/workspace';
export const LOOMY_CLIENT_IDENTITY = 'loomy-desktop/2.0.0';
/** 积分服务 base（生产域，与 models/auth 同域；可通过账号 meta.pointsBaseUrl 覆盖） */
export const LOOMY_POINTS_BASE = 'https://loomyad.xunfei.cn';
/** 客户端 points-config 的测试环境默认值——会话表独立，别用（留作显式覆盖的参考） */
export const LOOMY_POINTS_BASE_TEST = 'https://ossptest.voicecloud.cn/loomy/integration';

function pointsBaseOf(account) {
  const v = String(account?.meta?.pointsBaseUrl || '').trim();
  return v || LOOMY_POINTS_BASE;
}

function sessionOf(account) {
  const token = account?.token || account?.apiKey || account?.session;
  return String(token || '').trim();
}

function workspaceHeaders(token, hasBody = false) {
  return {
    token,
    Accept: 'application/json',
    'X-Loomy-Client': LOOMY_CLIENT_IDENTITY,
    ...(hasBody ? { 'Content-Type': 'application/json', Origin: 'https://loomy.xunfei.cn' } : {}),
  };
}

async function workspaceCall(path, token, { method, body } = {}) {
  const hasBody = body !== undefined;
  let res;
  try {
    res = await fetch(`${LOOMY_WORKSPACE_BASE}/${path}`, {
      method: method || (hasBody ? 'POST' : 'GET'),
      headers: workspaceHeaders(token, hasBody),
      ...(hasBody ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(12000),
    });
  } catch (e) {
    const err = new Error(`Loomy 接口网络失败: ${e.message}`);
    err.transient = true;
    throw err;
  }
  const text = await res.text().catch(() => '');
  let payload = null;
  if (text) { try { payload = JSON.parse(text); } catch { payload = null; } }
  const code = typeof payload?.code === 'string' ? payload.code : '';
  if (res.status === 401 || code === 'UNAUTHENTICATED') {
    const err = new Error('Loomy session 已失效，请重新登录');
    err.auth = true;
    err.status = res.status;
    err.serverCode = code || 'UNAUTHENTICATED';
    throw err;
  }
  if (!res.ok || payload?.success !== true) {
    const err = new Error(payload?.error || payload?.desc || payload?.message || `Loomy Workspace 接口 HTTP ${res.status}`);
    err.status = res.status;
    if (code) err.serverCode = code;
    throw err;
  }
  return payload.data;
}

/** 验证 Loomy 凭据有效性并获取可用模型列表（优先 Loomy 2.0 /desktop/models，404 时回退 /models） */
export async function fetchLoomyModels(token) {
  if (!token) throw new Error('缺少 Loomy session token');
  const clean = String(token).trim();
  let res = await fetch(`${LOOMY_BASE_URL}/desktop/models`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${clean}`,
      'X-Loomy-Client': LOOMY_CLIENT_IDENTITY,
    },
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 404) {
    res = await fetch(`${LOOMY_BASE_URL}/models`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        token: clean,
      },
      signal: AbortSignal.timeout(10000),
    });
  }

  if (res.status === 401 || res.status === 403) {
    const err = new Error('Loomy session 已过期或无效，请在 Loomy 客户端重新登录');
    err.auth = true;
    throw err;
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Loomy /models 接口返回失败: HTTP ${res.status} ${text}`);
  }

  const data = await res.json().catch(() => ({}));
  if (data?.code === '100002') {
    const err = new Error('Loomy 提示缺少 token 或鉴权失败');
    err.auth = true;
    throw err;
  }

  const models = data?.data || data?.models || [];
  return models;
}

/** verify 接口：添加账号时的基本资料校验（优先认证层 baseInfo 拿昵称，/models 只做能力面确认） */
export async function verifyLoomyAccount(account) {
  const token = sessionOf(account);
  if (!token) throw new Error('账号缺少 session token');

  // 会话真伪以认证层为准（models 网关与认证服务口径可能不一致）
  let identity = null;
  try {
    identity = await fetchLoomyIdentity(token);
  } catch (e) {
    if (e.auth) {
      const err = new Error('Loomy session 已失效，请重新登录（短信验证码或客户端本机导入）');
      err.auth = true;
      throw err;
    }
    // 认证层抖动：退回 models 探活，别让一次网络抖动挡导入
    await fetchLoomyModels(token);
  }

  const phone = identity?.phone || account?.phone || '';
  const uid = identity?.userid || account?.uid || account?.userid || null;
  const nickname = identity?.nickname || null;

  const displayName = nickname
    ? `Loomy (${nickname})`
    : phone
      ? `Loomy (${String(phone).slice(0, 3)}****${String(phone).slice(-4)})`
      : uid
        ? `Loomy (${String(uid).slice(-6)})`
        : 'Loomy 账号';

  return { name: displayName, uid, email: null };
}

/**
 * 统一 quota 归一化（兼容 Loomy 2.0 auth/points-summary 与 1.x points/records）：
 *   - 2.0 points-summary：{ permanent, daily, dailyCheckIn: { status, amount, businessDate, resetsAt } }
 *   - 1.x points/records：{ balance, dailyBalance, dailyLimitPoints, dailyConsumedPoints }
 */
export function normalizePointsBalance(data) {
  const d = data?.data || data || {};
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const permanent = num(d.permanent ?? d.balance ?? d.permanentPoints ?? d.currentBalance ?? d.longTermPoints);
  const daily = num(d.daily ?? d.dailyBalance ?? d.dailyPoints ?? d.dailyGiftPoints);
  const ci = d.dailyCheckIn && typeof d.dailyCheckIn === 'object' ? d.dailyCheckIn : null;
  const ciAmount = ci && Number.isFinite(Number(ci.amount)) ? Number(ci.amount) : 5000;
  // Loomy 2.0 手动签到未领前（status==='available' && daily===0）不倒推「已用 5000」，避免进度条全红误导
  const waitingCheckin = Boolean(ci && ci.status === 'available' && daily === 0);
  const limitRaw = d.dailyLimitPoints ?? d.dailyLimit ?? d.daily_limit;
  const hasLimit = limitRaw !== undefined && limitRaw !== null && limitRaw !== '';
  const dailyLimit = hasLimit
    ? num(limitRaw)
    : waitingCheckin
      ? 0
      : (ci && (ci.status === 'claimed' || daily > 0)
        ? Math.max(daily, ciAmount)
        : ((permanent > 0 || daily > 0) ? 5000 : 0));
  const total = permanent + dailyLimit;
  const remaining = permanent + daily;
  const parts = [];
  if (permanent > 0) parts.push({ name: '永久积分', total: permanent, used: 0, remaining: permanent, expiresAt: null, recurring: false, unit: '积分' });
  const hasConsumed = d.dailyConsumedPoints !== undefined && d.dailyConsumedPoints !== null;
  const dailyUsed = waitingCheckin ? 0 : (hasConsumed ? num(d.dailyConsumedPoints) : Math.max(0, dailyLimit - daily));
  if (!waitingCheckin && (daily > 0 || dailyLimit > 0)) {
    // 每日赠送是「每日刷新」的口径，行上再写一个具体重置时刻只会误导（看着像额度到期）；
    // 面板对 recurring 部分会渲染「重置时间」，所以这里不带 expiresAt。签到调度仍读
    // 下方 checkin.resetsAt，不受影响。
    parts.push({ name: '每日赠送积分', total: dailyLimit, used: dailyUsed, remaining: daily, expiresAt: null, recurring: true, unit: '积分' });
  }
  const checkin = ci ? {
    done: ci.status === 'claimed',
    status: ci.status || null,
    reward: ciAmount,
    businessDate: ci.businessDate || null,
    resetsAt: ci.resetsAt || null,
  } : null;
  return {
    total,
    used: dailyUsed,
    remaining,
    unit: '积分',
    plan: null,
    parts,
    ...(checkin ? { checkin } : {}),
    empty: total === 0 && parts.length === 0 && !checkin,
    exceeded: false,
  };
}

const LOOMY_POINTS_OK_CODES = new Set(['000000', 0, '0']);

async function pointsRecordsCall(base, token) {
  let res;
  try {
    res = await fetch(`${base}/api/v1/points/records?pageNo=1&pageSize=1&recordType=all`, {
      method: 'GET',
      headers: { token },
      signal: AbortSignal.timeout(12000),
    });
  } catch (e) {
    const err = new Error(`Loomy 积分接口网络失败: ${e.message}`);
    err.transient = true;
    throw err;
  }
  const text = await res.text().catch(() => '');
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch { data = null; } }
  // 会话失效的业务码放行给上层（first-login 重试 / 如实报错），其余 HTTP/解析失败都要显性报错，
  // 绝不让 5xx/HTML 错误页被吞成「空余额」
  if (data?.code === '100002' || data?.code === '020002') return data;
  if (!res.ok) {
    throw new Error(`Loomy 积分接口 HTTP ${res.status}: ${(data?.desc || data?.message || text.slice(0, 120) || '').trim()}`);
  }
  if (!data) throw new Error(`Loomy 积分接口返回了非 JSON 数据 (HTTP ${res.status})`);
  return data;
}

/** 积分档案初始化（客户端登录后必调的 first-login，幂等）。尽力而为，失败交给余额重试暴露。 */
export async function fetchLoomyFirstLogin(account) {
  const token = sessionOf(account);
  if (!token) throw new Error('账号缺少 session token');
  if (account?.meta?.pointsBaseUrl) {
    await pointsFirstLogin(pointsBaseOf(account), token);
    return;
  }
  try {
    await workspaceCall('points/first-login', token, { method: 'POST', body: {} });
  } catch {
    await pointsFirstLogin(pointsBaseOf(account), token);
  }
}

async function pointsFirstLogin(base, token) {
  try {
    await fetch(`${base}/api/v1/points/first-login`, {
      method: 'POST',
      headers: { token, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(12000),
    });
  } catch { /* 初始化失败不阻断流程 */ }
}

async function fetchLegacyLoomyPoints(account, token) {
  const base = pointsBaseOf(account);

  let data = await pointsRecordsCall(base, token);

  if (data?.code === '100002' || data?.code === '020002') {
    await pointsFirstLogin(base, token);
    data = await pointsRecordsCall(base, token);
  }

  if (data?.code === '100002' || data?.code === '020002') {
    // 仍不认此会话——回认证层确认会话真伪，把责任说清楚
    let identity = null;
    try {
      identity = await fetchLoomyIdentity(token);
    } catch (e) {
      if (e.auth) {
        const err = new Error('Loomy session 已失效，请重新登录');
        err.auth = true;
        throw err;
      }
      throw new Error('Loomy 积分接口与认证服务均不可达，请稍后重试');
    }
    const err = new Error(`会话有效（${identity.nickname || identity.phone}），但积分服务始终不认该会话（已按客户端协议补做 first-login 初始化）——请在 Loomy 客户端重新登录一次`);
    err.pointsUnavailable = true;
    throw err;
  }
  if (data?.code && !LOOMY_POINTS_OK_CODES.has(data.code)) {
    throw new Error(data.desc || data.message || `Loomy 积分接口错误 (${data.code})`);
  }
  return normalizePointsBalance(data);
}

/** 积分余额查询：优先 Loomy 2.0 Workspace auth/points-summary，显式覆盖 pointsBaseUrl 或 404 时走 V1 records。 */
export async function fetchLoomyPoints(account) {
  const token = sessionOf(account);
  if (!token) throw new Error('账号缺少 session token');
  if (account?.meta?.pointsBaseUrl) {
    return fetchLegacyLoomyPoints(account, token);
  }
  try {
    let summary = await workspaceCall('auth/points-summary', token);
    if (summary && summary.permanent == null && summary.daily == null) {
      await workspaceCall('points/first-login', token, { method: 'POST', body: {} }).catch(() => {});
      summary = await workspaceCall('auth/points-summary', token);
    }
    if (summary && (summary.permanent != null || summary.daily != null || summary.dailyCheckIn)) {
      return normalizePointsBalance(summary);
    }
  } catch (e) {
    if (e.auth) throw e;
    if (e.status !== 404) throw e;
  }
  return fetchLegacyLoomyPoints(account, token);
}

function todayUtc8() {
  return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
}

const LOOMY_VERIFY_CODE_RE = /^(FREE_REWARD_VERIFICATION_REQUIRED|.*(CAPTCHA|GEETEST|VERIFICATION_REQUIRED|VERIFY_REQUIRED).*)$/i;
const LOOMY_VERIFY_MSG_RE = /(安全验证|人机验证|风险验证|完成验证|拖动滑块|滑块验证|极验|geetest|captcha|verification\s*required)/i;

/** 识别 Loomy 签到响应中「需人工完成人机/安全验证」错误（仅用于停止无效重试并引导用户手动验证）。 */
export function isLoomyVerifyRequiredError(err) {
  if (!err) return false;
  const code = String(err.serverCode || err.code || '').trim();
  if (code && LOOMY_VERIFY_CODE_RE.test(code)) return true;
  const msg = String(err.message || '').trim();
  return Boolean(msg && LOOMY_VERIFY_MSG_RE.test(msg));
}

function loomyVerifyRequiredResult(businessDate, amount) {
  return {
    status: 'limited',
    needVerify: true,
    riskBlocked: false,
    claimState: {
      status: 'available',
      businessDate: businessDate || null,
      points: Number.isFinite(Number(amount)) ? Number(amount) : null,
    },
    message: '今日签到需要安全验证，需在 Loomy 窗口完成安全验证后刷新同步',
  };
}

/**
 * Loomy 2.0 每日手动积分签到（status 门控：never blind-fire）：
 *   1. GET /api/workspace/auth/points-summary → 检查 dailyCheckIn.status
 *   2. available → POST /api/workspace/points/daily-check-in { businessDate }
 *   3. 上游要求安全/人机验证（如 FREE_REWARD_VERIFICATION_REQUIRED）→ 返回 limited + needVerify，
 *      由上层停止自动重试并引导用户前往 Loomy 客户端手动完成后刷新同步。
 */
export async function checkinLoomy(account) {
  const token = sessionOf(account);
  if (!token) return { status: 'failed', authExpired: true, message: '缺少 Loomy session token' };

  const bizToday = todayUtc8();
  const cached = account?.meta?.loomyClaim;
  if (cached && cached.status === 'claimed' && (!cached.businessDate || cached.businessDate === bizToday)) {
    return { status: 'already', message: '今日已签到', claimedAmount: 0, claimDate: cached.businessDate || bizToday };
  }

  let summary;
  try {
    summary = await workspaceCall('auth/points-summary', token);
    if (summary && summary.permanent == null && summary.daily == null && !summary.dailyCheckIn) {
      await workspaceCall('points/first-login', token, { method: 'POST', body: {} }).catch(() => {});
      summary = await workspaceCall('auth/points-summary', token);
    }
  } catch (e) {
    if (isLoomyVerifyRequiredError(e)) {
      return loomyVerifyRequiredResult(bizToday, null);
    }
    return { status: 'failed', ...(e.auth ? { authExpired: true } : {}), message: e.message };
  }

  const permanent = Number.isFinite(Number(summary?.permanent)) ? Number(summary.permanent) : 0;
  const daily = Number.isFinite(Number(summary?.daily)) ? Number(summary.daily) : 0;
  const ci = summary?.dailyCheckIn;
  if (!ci || typeof ci !== 'object') {
    return { status: 'no-activity', message: '未返回每日签到状态' };
  }
  const ciAmount = Number.isFinite(Number(ci.amount)) ? Number(ci.amount) : null;
  if (ci.status === 'claimed') {
    return {
      status: 'already',
      message: '今日已签到',
      claimedAmount: 0,
      balanceAfter: permanent + daily,
      claimState: { status: 'claimed', businessDate: ci.businessDate || bizToday, points: ciAmount },
    };
  }
  if (ci.status === 'inactive') {
    return { status: 'no-activity', message: '今日签到活动未开启' };
  }
  if (ci.status !== 'available') {
    return { status: 'no-activity', message: `当前签到状态不可领取 (${ci.status})` };
  }

  let businessDate = typeof ci.businessDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(ci.businessDate)
    ? ci.businessDate
    : bizToday;

  const submit = (date) => workspaceCall('points/daily-check-in', token, { method: 'POST', body: { businessDate: date } });

  let result;
  try {
    result = await submit(businessDate);
  } catch (e) {
    if (e.serverCode === 'DAILY_CHECK_IN_DATE_CHANGED') {
      try {
        const refreshed = await workspaceCall('auth/points-summary', token);
        const rci = refreshed?.dailyCheckIn;
        if (rci?.status === 'claimed') {
          const p2 = Number(refreshed?.permanent) || 0;
          const d2 = Number(refreshed?.daily) || 0;
          return {
            status: 'already',
            message: '今日已签到',
            claimedAmount: 0,
            balanceAfter: p2 + d2,
            claimState: {
              status: 'claimed',
              businessDate: rci.businessDate || bizToday,
              points: Number.isFinite(Number(rci.amount)) ? Number(rci.amount) : ciAmount,
            },
          };
        }
        if (rci?.status === 'available' && typeof rci.businessDate === 'string') {
          businessDate = rci.businessDate;
          result = await submit(businessDate);
        } else {
          return { status: 'failed', message: e.message };
        }
      } catch (e2) {
        if (isLoomyVerifyRequiredError(e2)) {
          return loomyVerifyRequiredResult(businessDate, ciAmount);
        }
        return { status: 'failed', ...(e2.auth ? { authExpired: true } : {}), message: e2.message };
      }
    } else if (isLoomyVerifyRequiredError(e)) {
      return loomyVerifyRequiredResult(businessDate, ciAmount);
    } else if (e.serverCode === 'FREE_REWARD_REJECTED') {
      return { status: 'failed', riskBlocked: true, riskBrief: '风控限制', message: e.message || '当前账号暂不满足领取条件' };
    } else {
      return { status: 'failed', ...(e.auth ? { authExpired: true } : {}), message: e.message };
    }
  }

  const afterCi = result?.dailyCheckIn;
  if (afterCi?.status === 'claimed') {
    const amount = Number.isFinite(Number(afterCi.amount)) ? Number(afterCi.amount) : (Number(ci.amount) || 5000);
    let balanceAfter = permanent + Math.max(daily, amount);
    try {
      const afterSum = await workspaceCall('auth/points-summary', token);
      if (afterSum && afterSum.permanent != null && afterSum.daily != null) {
        balanceAfter = Number(afterSum.permanent) + Number(afterSum.daily);
      }
    } catch { /* 查询最新余额失败不影响签到结果 */ }
    return {
      status: 'checked-in',
      claimedAmount: amount,
      amount,
      balanceAfter,
      claimState: { status: 'claimed', businessDate: afterCi.businessDate || businessDate, points: amount },
      message: `签到成功 +${amount} 积分`,
    };
  }
  return { status: 'failed', message: '签到结果暂未确认，请刷新积分' };
}

/** quota 接口：CreditDaddy 配额总览 —— 真实积分口径，失败如实上抛 */
export async function fetchLoomyQuota(account) {
  return fetchLoomyPoints(account);
}

/** 邀请码激活状态：GET /api/v1/points/activation → {activated, appliedInvitationCode?}（实测响应形状） */
export async function fetchLoomyActivation(account) {
  const token = sessionOf(account);
  if (!token) throw new Error('账号缺少 session token');
  let res;
  try {
    res = await fetch(`${pointsBaseOf(account)}/api/v1/points/activation`, {
      method: 'GET',
      headers: { token },
      signal: AbortSignal.timeout(12000),
    });
  } catch (e) {
    const err = new Error(`Loomy 激活状态查询网络失败: ${e.message}`);
    err.transient = true;
    throw err;
  }
  const text = await res.text().catch(() => '');
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch { data = null; } }
  if (data?.code === '100002' || data?.code === '020002') {
    const err = new Error('Loomy session 已失效，请重新登录');
    err.auth = true;
    throw err;
  }
  if (!res.ok) {
    throw new Error(`Loomy 激活状态查询 HTTP ${res.status}: ${(data?.desc || data?.message || text.slice(0, 120) || '').trim()}`);
  }
  if (!data) throw new Error(`Loomy 激活状态查询返回了非 JSON 数据 (HTTP ${res.status})`);
  if (data?.code && !LOOMY_POINTS_OK_CODES.has(data.code)) {
    throw new Error(data.desc || data.message || `Loomy 激活状态查询错误 (${data.code})`);
  }
  const d = data?.data || {};
  return { activated: Boolean(d.activated), appliedInvitationCode: d.appliedInvitationCode || null };
}

/**
 * 我的邀请码列表：GET /api/v1/invitation-codes → data.data.list[]（协议逆向自客户端
 * points-service.queryInvitationCodes + 设置页「邀请有礼」，2026-11-06 从 app.asar 实证）。
 * 客户端 bundle 里按 {code, usedCount, limit} 解析，但生产端实测（2026-11-06）字段是
 * {inviteCode, usedCount, maxUses, status}——两种形状都归一化，以实测 wire 为准。
 * 客户端在列表为空时会先调 first-login 初始化积分档案再重查（新号可能还没建档）。
 */
export async function fetchLoomyMyInviteCodes(account) {
  const token = sessionOf(account);
  if (!token) throw new Error('账号缺少 session token');
  let res;
  try {
    res = await fetch(`${pointsBaseOf(account)}/api/v1/invitation-codes`, {
      method: 'GET',
      headers: { token },
      signal: AbortSignal.timeout(12000),
    });
  } catch (e) {
    const err = new Error(`Loomy 邀请码查询网络失败: ${e.message}`);
    err.transient = true;
    throw err;
  }
  const text = await res.text().catch(() => '');
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch { data = null; } }
  if (data?.code === '100002' || data?.code === '020002') {
    const err = new Error('Loomy session 已失效，请重新登录');
    err.auth = true;
    throw err;
  }
  if (!res.ok) {
    throw new Error(`Loomy 邀请码查询 HTTP ${res.status}: ${(data?.desc || data?.message || text.slice(0, 120) || '').trim()}`);
  }
  if (!data) throw new Error(`Loomy 邀请码查询返回了非 JSON 数据 (HTTP ${res.status})`);
  if (data?.code && !LOOMY_POINTS_OK_CODES.has(data.code)) {
    throw new Error(data.desc || data.message || `Loomy 邀请码查询错误 (${data.code})`);
  }
  const list = Array.isArray(data?.data?.list) ? data.data.list : [];
  return list
    .map((x) => {
      const limit = Number(x?.maxUses ?? x?.limit) || 0;
      return {
        id: String(x?.id ?? x?.inviteCode ?? x?.code ?? ''),
        code: String(x?.inviteCode || x?.code || '').trim(),
        usedCount: Number(x?.usedCount) || 0,
        limit,
        status: String(x?.status || '').trim(),
      };
    })
    .filter((x) => x.code);
}

/** 绑定邀请码：POST /api/v1/points/activation {inviteCode} → 服务端 +5000 永久积分（每号一次） */
export async function bindLoomyInviteCode(account, code) {
  const token = sessionOf(account);
  if (!token) throw new Error('账号缺少 session token');
  const clean = String(code || '').trim();
  if (!clean) throw new Error('缺少邀请码');
  let res;
  try {
    res = await fetch(`${pointsBaseOf(account)}/api/v1/points/activation`, {
      method: 'POST',
      headers: { token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ inviteCode: clean }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    const err = new Error(`Loomy 邀请码绑定网络失败: ${e.message}`);
    err.transient = true;
    throw err;
  }
  const text = await res.text().catch(() => '');
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch { data = null; } }
  if (data?.code === '100002' || data?.code === '020002') {
    const err = new Error('Loomy session 已失效，请重新登录');
    err.auth = true;
    throw err;
  }
  if (!res.ok) {
    throw new Error(`Loomy 邀请码绑定 HTTP ${res.status}: ${(data?.desc || data?.message || text.slice(0, 120) || '').trim()}`);
  }
  if (!data) throw new Error(`Loomy 邀请码绑定返回了非 JSON 数据 (HTTP ${res.status})`);
  if (data?.code && !LOOMY_POINTS_OK_CODES.has(data.code)) {
    const err = new Error(data.desc || data.message || `邀请码绑定失败 (${data.code})`);
    err.serverCode = data.code;
    throw err;
  }
  return { bound: true, desc: data.desc || null, data: data.data || {} };
}
