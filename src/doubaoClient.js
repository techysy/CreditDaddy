/**
 * 豆包（doubao.com）网页会话 — 每日签到领体验额度（issue #32）。
 *
 *   POST https://www.doubao.com/alice/ug/campaign/v3/detail/   任务面板数据（含签到状态）
 *   POST https://www.doubao.com/alice/ug/campaign/landing/checkin  领取（+400 额度/天）
 *
 * 鉴权：纯 doubao.com 会话 cookie（网页捕获线），无 a_bogus / msToken 请求签名；
 * device_id 空可过；服务端自带幂等（重复领取返回 idempotent:true 不重复发放）。
 * 接口形状 2026-10-19/20 带调试端口实测（CDP 挂监听抓已签 + 未签两个场景）。
 *
 * 参与门槛：仅个人账号（飞书企业号被排除，活动页会提示「请切换至个人账号」）。
 * 活动页 UI 有「仅支持豆包电脑版」前端墙，但接口不吃这套——cookie 直打即通。
 */

import crypto from 'node:crypto';
import { fetchJsonRace } from './zcodeClient.js';
import { FETCH_TIMEOUT_MS } from './constants.js';
import { extractDoubaoUid, parseCookieHeader, readDoubaoDeviceInfo } from './doubaoLocal.js';
import { t } from './i18n.js';

const DETAIL_URL = 'https://www.doubao.com/alice/ug/campaign/v3/detail/';
const CHECKIN_URL = 'https://www.doubao.com/alice/ug/campaign/landing/checkin';
/** 订阅与额度管理页的「可用额度」（活动赠送额度逐包余额，issue #90） */
const QUOTA_BALANCE_URL = 'https://www.doubao.com/alice/commerce/sale/subscription/quota_balance/detail/';
/** 任务面板所属活动组（pc 端激励任务 v3；签到是其中的 daily_signin 任务） */
const CAMPAIGN_GROUP = 'pc_incentive_task_mvp_v3';

/**
 * 客户端指纹（issue #32 / 桌面客户端实测对照）：
 * - 当凭据来自本机桌面端或携带设备信息（meta.doubaoDevice.deviceId）时，
 *   使用真实桌面端参数（aid=582478, client_platform=pc_client, device_id, fp=verify_<deviceId>），
 *   与豆包桌面客户端 DailyCheckIn 请求完全一致。
 * - 纯网页 cookie 无 deviceId 时，回退网页参数（aid=497858, device_id 空）。
 */
const WEB_CLIENT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) DoubaoDesktop/2.32.6 Chrome/147.0.7727.149 Safari/537.36';
const DEFAULT_PC_VERSION = '2.37.16';
const WEB_COMMON_PARAMS = {
  version_code: '20800',
  language: 'zh',
  device_platform: 'web',
  doubao_device_platform: 'web',
  aid: '497858',
  real_aid: '497858',
  pkg_type: 'release_version',
  pc_version: '2.32.6',
  doubao_pc_version: '5.72.66',
  samantha_web: '1',
  web_platform: 'desktop',
  'use-olympus-account': '1',
  web_tab_id: '0',
};

/** 解析账号关联的桌面设备上下文（纯内存或本地 Local State，无敏感信息） */
export function resolveDoubaoDevice(account) {
  const dev = account?.meta?.doubaoDevice;
  if (dev && (dev.deviceId || dev.pcVersion)) return dev;
  if (account?.source === 'local-app') return readDoubaoDeviceInfo();
  return null;
}

/** 按 uid 派生稳定设备标识（每号恒定，账号间互异；纯数字 web_id 风格） */
function deviceIdsFor(uid) {
  const seed = crypto.createHash('sha256').update(`doubao-dev:${uid || 'anonymous'}`).digest();
  const webId = '76' + [...seed.subarray(0, 8)].map((b) => b % 10).join('');          // 18 位数字
  const teaUuid = [...seed.subarray(8, 16)].map((b) => (b % 10)).join('').padEnd(16, '7');
  return { web_id: webId, tea_uuid: teaUuid };
}

/** 组装带客户端指纹的接口 URL */
function apiUrl(base, uid, device = null) {
  const derived = deviceIdsFor(uid);
  if (device?.deviceId) {
    const pcVer = device.pcVersion || DEFAULT_PC_VERSION;
    const params = new URLSearchParams({
      version_code: '20800',
      language: 'zh',
      device_platform: 'web',
      doubao_device_platform: 'desktop',
      aid: '582478',
      os: 'windows',
      real_aid: '582478',
      pkg_type: 'release_version',
      device_id: device.deviceId,
      pc_version: pcVer,
      doubao_pc_version: pcVer,
      web_id: derived.web_id,
      tea_uuid: device.deviceId,
      region: 'CN',
      sys_region: 'CN',
      samantha_web: '1',
      web_platform: 'desktop',
      'use-olympus-account': '1',
      runtime: 'web',
      runtime_version: '3.47.0',
      client_platform: 'pc_client',
      channel: 'win',
      fp: `verify_${device.deviceId}`,
      ...(device.installId ? { iid: device.installId } : {}),
    });
    return base + '?' + params.toString();
  }
  const params = new URLSearchParams({ ...WEB_COMMON_PARAMS, ...derived, device_id: '', region: '', sys_region: '' });
  return base + '?' + params.toString();
}

const postJson = (url, cookie, body, device = null) => {
  const cookieMap = parseCookieHeader(cookie);
  const csrfToken = cookieMap.passport_csrf_token || cookieMap.passport_csrf_token_default || '';
  const ua = device?.deviceId
    ? `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36 SamanthaDoubao/${device.pcVersion || DEFAULT_PC_VERSION}`
    : WEB_CLIENT_UA;
  return fetchJsonRace(url, {
    method: 'POST',
    headers: {
      Cookie: String(cookie || ''),
      'Content-Type': 'application/json',
      Accept: 'application/json, text/plain, */*',
      Referer: 'https://www.doubao.com/pc/agent-explore',
      Origin: 'https://www.doubao.com',
      'User-Agent': ua,
      'Agw-Js-Conv': 'str',
      ...(csrfToken ? { 'x-tt-passport-csrf-token': csrfToken } : {}),
    },
    body: JSON.stringify(body),
    timeoutMs: FETCH_TIMEOUT_MS,
  });
};

/** 会话失效的业务码（实测：匿名 / 过期 cookie 返 code 710012001「登录已过期」） */
const LOGIN_INVALID = 710012001;

/** detail 响应里挖签到任务（tasks[].task_kind === 'daily_signin'） */
function findCheckinTask(body) {
  const tasks = body?.data?.tasks;
  if (!Array.isArray(tasks)) return null;
  return tasks.find((t) => t && t.task_kind === 'daily_signin') || null;
}

const RISK_BLOCKED_CODE = 710010702;

/**
 * 风控提示话术（2026-11-28 用户反馈：「豆包 cdp 好像有时候也不能签到，自己手动点也不能签到」）。
 *
 * 旧文案「请打开豆包客户端完成今日签到」「请在豆包窗口中点击「立即签到」」把用户推向
 * 手动这条路，而 710010702 是豆包官方对**该账号**的临时拦截 —— CD 的 CDP 代点和用户
 * 自己在豆包窗口里手点**会被一起拦掉**。用户照着提示点了没反应，只能判定「CD 的签到坏了」，
 * 于是不停重试，而频繁重试正是加重风控的行为。所以新话术必须一次讲清三件事：
 *   ① 谁在拦（豆包官方风控，不是 CD 出错、不是账号失效）；
 *   ② 为什么让你手动点这条路也不可靠（同一道墙），别再猛点；
 *   ③ 现在真正能做的（隔几小时/明天再试；要 CD 代点就先完全退出豆包；多日不行去找官方）。
 * 服务端把这三段拼成完整 message（徽章 tooltip、卡片行、日志都靠它留痕），
 * 另出 riskBlocked / riskAttemptsToday / riskBrief 三个结构化字段，
 * 面板 toast 用 riskBrief（短，别催促），不再自己编数字。
 *
 * 全部走函数、不做模块级常量：daemon 的 setLocale() 在这些模块 import 之后才执行，
 * 顶层求值会把语言冻在 zh-CN，切了英/日/韩的用户仍会读到中文。
 */
const RISK_HEAD = () => t('豆包官方对这个账号做了临时风控（code 710010702）：不是 CreditDaddy 出错，也不是账号失效');
const RISK_ADVICE = () => t('建议过几个小时或明天再签一次；反复点不会更快通过，反而可能让风控更严');
const RISK_MANUAL_NOTE = () => t('这段时间你自己在豆包里手动点「立即签到」也多半点不动，这是同一道墙，不用反复试');
const RISK_BRIEF = (n) => t('豆包官方临时风控，今天已试 {n} 次；过几个小时或明天再试，别反复点', { n });
const RISK_BRIEF_UNKNOWN = () => t('豆包官方临时风控，过几个小时或明天再试，别反复点（完整说明见豆包卡片）');
const RISK_ESCALATE = (n) => t('今天已经试了 {n} 次都没签上，就先别再点了；连续几天都这样，请拿这个账号找豆包官方渠道反馈', { n });
const RISK_RESTART_HINT = () => t('想让 CreditDaddy 代点：先完全退出豆包客户端（系统托盘也退干净）再点「立即签到」，CreditDaddy 会自己带调试端口拉起、签完自动还原');

/**
 * 今日风控次数计数（state.json，按账号分别记）：面板 toast 与话术都靠它说「今天已试 N 次」，
 * 免得每次都把同一句催促重复甩给用户。按账号而非全局——用户关心的是这个号签没签上，
 * 多个豆包号同时被拦时全局计数会把 A 号的次数算到 B 号头上（更误导）。
 */
async function bumpRiskAttempts(accountId) {
  const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);   // 豆包按 UTC+8 0 点翻日
  const { withState } = await import('./store.js');
  const key = String(accountId || 'default');
  try {
    return await withState((state) => {
      const prev = state && state.doubaoRiskBlocked;
      const sameDay = prev && prev.day === today && typeof prev.accounts === 'object' && prev.accounts;
      const accounts = sameDay ? prev.accounts : {};
      const count = (Number(accounts[key]) || 0) + 1;
      accounts[key] = count;
      state.doubaoRiskBlocked = { day: today, accounts, at: new Date().toISOString() };
      return count;
    });
  } catch {
    return 0;   // 计数失败不影响主流程：话术退回到不带次数的版本
  }
}

/**
 * 组装风控失败的完整提示（含今日尝试次数与可行动建议）。
 * @param detail 「这一步卡在哪」的具体一句（CDP 兜底的分支文案），没有就只讲风控本身
 *
 * 分句一律经 t('；') 取当前语言的连接符：词典值里没有全角标点（en 用 "; "），
 * 直接拼 '；' 会让英文界面冒出中文分号。
 */
async function buildRiskMessage(detail, accountId) {
  const attempts = await bumpRiskAttempts(accountId);
  const parts = [RISK_HEAD(), RISK_MANUAL_NOTE()];
  if (detail) parts.push(detail);
  parts.push(RISK_ADVICE());
  if (attempts >= 3) parts.push(RISK_ESCALATE(attempts));
  const brief = attempts > 0 ? RISK_BRIEF(attempts) : RISK_BRIEF_UNKNOWN();
  return { message: parts.join(t('；')), brief, attempts };
}

/**
 * 解析豆包接口里的金额字段（支持数字及带千分位逗号/空白的字符串，如 "1,366"）。
 * 无法解析时返回 null（绝不把 NaN 当 0，也不静默截断）。
 */
function parseDoubaoAmount(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[,\s\u00a0\uff0c]/g, '').trim();
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

/** 将资源包 end_time 归一化为毫秒时间戳（兼容 10 位秒与 13 位毫秒；0/缺失视为无过期时间） */
function itemExpiryMs(item) {
  const raw = Number(item?.end_time);
  if (!Number.isFinite(raw) || raw <= 0) return null;
  return raw < 1e12 ? raw * 1000 : raw;
}

/**
 * 体验额度余额（官方「设置 → 订阅与额度管理」页的「可用额度」口径，issue #90）。
 *
 * 活动 v3 detail 的 progress.total_amount 是「累计领取点数」，已消耗的部分不会扣减；
 * 真实剩余额度来自 /alice/commerce/sale/subscription/quota_balance/detail/ 的
 * data.total_remaining_amount（各资源包 remaining_amount 之和，单位与签到发放均为「点」）。
 * 注意：余额 ≥ 1,000 时上游会返回带千分位逗号的字符串（如 "1,366"），直接 Number() 会变 NaN。
 * 实测：累计领取 2600 点、已用 2200 点时，该接口返回 400，与官方界面一致；
 *       混合「活动赠送额度」(566) + 「每日签到赠送」(800) 时返回 "1,366"。
 *
 * @returns {Promise<number|null>} 余额读数；接口失败/非 JSON 返回 null（不拿累计点数冒充余额）
 */
export async function fetchDoubaoQuotaBalance(cookie, uid = '', device = null, options = {}) {
  const res = await postJson(apiUrl(QUOTA_BALANCE_URL, uid, device), cookie, { product_line: 'membership' }, device);
  let body = null;
  try { body = JSON.parse(await res.text()); } catch { return null; }
  if (!body || typeof body !== 'object' || Number(body.code) !== 0) return null;
  const data = body.data || {};
  const now = Number.isFinite(options?.now) ? options.now : Date.now();
  const totalRem = parseDoubaoAmount(data.total_remaining_amount);

  const items = Array.isArray(data.groups)
    ? data.groups.flatMap((g) => (Array.isArray(g?.items) ? g.items : []))
    : [];
  let allParsed = items.length > 0;
  let hasExpired = false;
  let allItemsSum = 0;
  let unexpiredSum = 0;
  for (const it of items) {
    const total = parseDoubaoAmount(it?.total_amount);
    if (total === null) {
      allParsed = false;
      break;
    }
    const used = parseDoubaoAmount(it?.used_amount) ?? 0;
    const rem = Math.max(0, total - used);
    allItemsSum += rem;
    const expMs = itemExpiryMs(it);
    if (expMs !== null && expMs <= now) {
      hasExpired = true;
    } else {
      unexpiredSum += rem;
    }
  }

  // 首选官方汇总字段；若汇总字段包含已过期的本地明细包，则改用未过期明细之和，避免虚高也不重复扣减
  if (totalRem !== null) {
    if (hasExpired && allParsed && allItemsSum === totalRem) {
      return Math.max(0, unexpiredSum);
    }
    return Math.max(0, totalRem);
  }
  // 汇总字段缺失或无法解析时，退化为逐包未过期剩余（total - used）之和
  if (!allParsed) return null;
  return Math.max(0, unexpiredSum);
}

/**
 * 签到状态 + 体验额度读数（detail 查签到状态，quota_balance/detail 查真实余额）。
 * uid 用于派生稳定设备指纹。
 * @returns {{ auth: boolean, code: number|string|null, checkin: { checkedIn: boolean, continuousDays: number, lastDate: string, rewardAmount: number }|null, totalAmount: number|null, totalEarned: number|null }}
 */
export async function fetchDoubaoStatus(cookie, uid = '', device = null) {
  const res = await postJson(apiUrl(DETAIL_URL, uid, device), cookie, { campaign_group_code: CAMPAIGN_GROUP }, device);
  let body = null;
  try { body = JSON.parse(await res.text()); } catch { /* 非 JSON */ }
  if (!body || typeof body !== 'object') return { auth: false, code: `HTTP ${res.status}`, checkin: null, totalAmount: null, totalEarned: null };
  const code = Number(body.code);
  if (code === LOGIN_INVALID) return { auth: false, code, checkin: null, totalAmount: null, totalEarned: null };
  const task = findCheckinTask(body);
  const c = task?.daily_checkin || {};
  const totalEarned = Number(body.data?.progress?.total_amount) || 0;
  // 余额接口失败不冒充成功，也不把累计领取点数当余额展示
  const balance = await fetchDoubaoQuotaBalance(cookie, uid, device).catch(() => null);
  return {
    auth: true,
    code,
    checkin: task ? {
      checkedIn: c.checked_in_today === true,
      continuousDays: Number(c.continuous_days) || 0,
      lastDate: typeof c.last_checkin_date === 'string' ? c.last_checkin_date : null,
      rewardAmount: Number(c.reward?.reward_amount) || 0,
    } : null,
    totalAmount: balance,
    totalEarned,
  };
}

/**
 * 每日签到：先查状态，未签才调用 landing/checkin（官方桌面端 & 网页端唯一签到入口）。
 * 注意：item/reward/claim/ 在 daily_signin 场景会持续返回 biz_error.code 3「领取结果确认中」。
 * 服务端幂等：重复领取返回 code 0 + idempotent:true——归 already 不算错误。
 */
export async function checkinDoubao(account, options = {}) {
  const base = { accountId: account.id, account: account.name || account.id, provider: 'doubao' };
  const cookie = account.meta?.cookieSiteSession?.cookie || account.token || account.cookie;
  if (!cookie) return { ...base, status: 'failed', message: '缺少豆包会话 cookie（请重新登录捕获）' };

  const uid = extractDoubaoUid(cookie) || account.uid || '';
  const device = resolveDoubaoDevice(account);
  let st;
  try {
    st = await fetchDoubaoStatus(cookie, uid, device);
  } catch (e) {
    return { ...base, status: 'failed', message: e?.message || '网络错误' };
  }
  if (!st.auth) {
    const e = new Error('豆包会话已失效，请重新登录捕获');
    e.auth = true;
    throw e;
  }
  if (st.checkin?.checkedIn) {
    return { ...base, status: 'already', message: '今天已签到', uid: null };
  }
  if (!st.checkin) {
    // 活动下线 / 飞书企业号被排除等场景：detail 里没有签到任务
    return { ...base, status: 'no-activity', message: '当前账号无签到任务（活动可能未开放，或飞书企业账号不支持参与）' };
  }

  let body = null;
  try {
    const res = await postJson(apiUrl(CHECKIN_URL, uid, device), cookie, { scene: CAMPAIGN_GROUP }, device);
    const text = await res.text();
    body = JSON.parse(text);
  } catch (e) {
    return { ...base, status: 'failed', message: e?.message || '网络错误' };
  }
  if (!body || typeof body !== 'object') return { ...base, status: 'failed', message: '签到接口返回无法解析' };
  const code = Number(body.code);
  if (code === LOGIN_INVALID) {
    const e = new Error('豆包会话已失效，请重新登录捕获');
    e.auth = true;
    throw e;
  }
  if (code === RISK_BLOCKED_CODE) {
    // 先让本机客户端代点一次；「这一步卡在哪」的具体一句取自它的失败分支文案。
    // 不再用 process.platform / detectDoubao 预筛：checkinDoubaoViaLocalClient 自己会回
    // platform_not_supported / client_not_installed，预筛与它重复，还会让非 Windows 与
    // 未装客户端的场景丢掉那句可行动说明（话术分支也因此能在任何平台上被测到）。
    let detail = '';
    if (options?.localFallback !== false) {
      try {
        const { checkinDoubaoViaLocalClient, doubaoCdpFailHint } = await import('./doubaoLocal.js');
        const localRes = await checkinDoubaoViaLocalClient({ ...options, rewardAmount: st.checkin.rewardAmount || 400 });
        if (localRes?.status === 'checked-in' || localRes?.status === 'already') {
          return { ...base, ...localRes };
        }
        detail = doubaoCdpFailHint(localRes?.reason || 'result_unconfirmed');
        if (localRes?.reason === 'running_without_cdp') {
          detail += t('，') + RISK_RESTART_HINT();
        }
      } catch {}
    }
    const risk = await buildRiskMessage(detail, account.id);
    return {
      ...base,
      status: 'failed',
      riskBlocked: true,
      riskAttemptsToday: risk.attempts,
      riskBrief: risk.brief,
      message: risk.message,
    };
  }
  if (code !== 0) return { ...base, status: 'failed', message: `${body.msg || body.message || '签到失败'}（code ${code}）` };
  const d = body.data || {};
  const bizError = d.biz_error;
  if (bizError) {
    const bizCode = String(bizError.code ?? '');
    if (bizCode === '4' || d.idempotent === true) {
      return { ...base, status: 'already', message: '今天已签到（服务端已发放）' };
    }
    if (!['0', '6'].includes(bizCode)) {
      return {
        ...base,
        status: 'failed',
        message: bizError.message ? `豆包：${bizError.message}` : `领取未成功（code ${bizCode}）`,
      };
    }
  }

  if (d.idempotent === true) return { ...base, status: 'already', message: '今天已签到（服务端幂等去重）' };
  if (d.checked_in === false) {
    return { ...base, status: 'failed', message: body.msg || '豆包未确认签到完成，请稍后重试' };
  }
  const amount = Number(d.reward_amount) || st.checkin.rewardAmount || 400;
  const days = Number(d.continuous_days) || st.checkin.continuousDays + 1;
  return { ...base, status: 'checked-in', claimedAmount: amount, message: `签到成功，+${amount} 额度（连续 ${days} 天）` };
}
