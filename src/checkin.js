/**
 * 签到调度：普通账号按配置的间隔（默认每 2h，面板设置可调 1-8h、可全局关闭）扫描一次；
 * ZCode 自动活动领取使用独立的短周期调度。
 */

import { loadAccounts, loadSettings, loadState, withAccounts, withState } from './store.js';
import { productImpl } from './providers.js';
import { productOf, PROVIDER_LABEL, GLOBAL_AUTO_CHECKIN_PRODUCTS, normalizeAutoCheckinExcludedProducts } from './constants.js';
import { loadConfig as loadTenrouterConfig, startUsageSyncScheduler } from './tenrouter.js';
import { startAutoclawResyncWatch } from './tenrouterAccounts.js';
import { refreshContext, dedupeZcodeAccounts } from './accounts.js';
import { zcodeAutoClaim } from './zcodeAutoClaim.js';
import { traePrimaryIds } from './traeClient.js';
import {
  autoClaimEnabled, autoClaimUntil, enableAutoClaimFor, setAutoClaimEnabled,
  claimIntervalMin, claimWindowMin,
  dailyClaimPlan, markDailyClaimRan, weekSlotMinutes, nextWeeklyPlanRunAt,
  xhxDailyPlan, markXhxDailyRan,
  warmZcodeAppVersion,
} from './zcodeClient.js';
import { warmWorkbuddyClientPath } from './workbuddyLocal.js';
import { warmClientDirs } from './clientDirs.js';
import { logger } from './logger.js';
import { t as tr } from './i18n.js';
import { handleAnomalyFlips, checkinResultsToAnomalyEvents, notifyZcodeClaimResults } from './notifyReport.js';

const STATUS_LOG_KEY = {
  'checked-in': '已领取',
  already: '已领过',
  partial: '部分领取',
  limited: '本机已领',
  'no-activity': '无可领活动',
  skipped: '已跳过',
  expired: '已过期',
  ok: '正常',
};
/** 将签到/活动结果枚举映射为可读的 i18n 文案，避免日志里直出英文 status（如 failed / already）。 */
export function statusLogText(status, opts = {}) {
  if (!status) return '';
  if (status === 'failed') return tr(opts.forFail ? '未知原因' : '领取失败');
  return STATUS_LOG_KEY[status] ? tr(STATUS_LOG_KEY[status]) : String(status);
}

/** 全局自动签到配置：默认开启、每 120 分钟一轮；面板「设置 → 通用」可关 / 调频。 */
export async function autoCheckinEnabled() {
  return (await loadSettings()).autoCheckin !== false;
}
export async function checkinIntervalMin() {
  return Math.max(15, Number((await loadSettings()).checkinIntervalMin) || 120);
}
export async function autoCheckinExcludedProducts() {
  return normalizeAutoCheckinExcludedProducts((await loadSettings()).autoCheckinExcludedProducts);
}
const TICK_JITTER_MS = 10 * 60 * 1000;
const ZCODE_JITTER_MS = 15 * 1000;
const ZCODE_FIRST_DELAY_MS = 2 * 60 * 1000;

// 豆包多账号轮签防风控（T-457 / issue #89，参考 dsh-connect-doubao-plus）：
//   1) 同一轮内相邻豆包账号实际请求上游之间随机停顿 4–12s（单账号与 memo 跳过不停顿）；
//   2) 任一账号命中 710010702（riskBlocked）后立即停签本轮剩余豆包账号，并落盘 15 分钟冷却；
//   3) 自动轮单账号当天已累计风控 ≥3 次时不再重试（避免加重拦截）。
// 手动单账号领取（onlyAccountId）不受持久化冷却与日上限拦截（同 zcodeAutoClaim manual 语义）。
const DOUBAO_ACCOUNT_GAP_MIN_MS = 4000;
const DOUBAO_ACCOUNT_GAP_MAX_MS = 12000;
const DOUBAO_RISK_COOLDOWN_MS = 15 * 60 * 1000;
const DOUBAO_AUTO_DAILY_RISK_LIMIT = 3;
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));
let sleepFn = defaultSleep;
let randFn = () => Math.random();
/** 测试用：注入轮签停顿 sleep 与随机函数，避免单测等待真实秒数 */
export function _setCheckinSleepForTests(fn, rand) {
  sleepFn = typeof fn === 'function' ? fn : defaultSleep;
  randFn = typeof rand === 'function' ? rand : () => Math.random();
}

// 各产品「业务日」刷新时点（UTC+8）：Qoder 每日 10:00 放出/重置领取资格，其余产品按 00:00。
// 签到日 = 对应时点起的日历日：dayKey(now, provider) = (now + (8 - 刷新小时)h) 的 UTC 日期
const DAY_REFRESH_HOUR_UTC8 = { qoder: 10, 'qoder-cn': 10 };
// 领取日志的积分单位：默认 Credits（Qoder/WorkBuddy 系），账号会话线各自带单位
// （按 provider 取值，双线要各登记一次）
const CHECKIN_UNIT = { lingxi: '灵点', doubao: '额度', meoo: '秒悟积分', loomy: '积分', dumate: '积分', quwork: '积分', autoclaw: '积分', 'autoclaw-cn': '积分', lobsterai: '积分', xiaohuanxiong: '积分' };

let timerHandle = null;
let zcodeTimerHandle = null;
let zcodeExpiryTimerHandle = null;
let zcodeExpiryAt = null;
let zcodeNextTickAt = null;
let zcodeLastTick = null;
let zcodeTicking = false;
let zcodeQueue = Promise.resolve();
let tickQueue = Promise.resolve();
let nextTickAt = null;
let lastTick = null;
let ticking = false;

/** 调度器状态（面板展示用） */
export async function getSchedulerInfo() {
  const enabled = autoClaimEnabled();
  const autoCk = await autoCheckinEnabled();
  const excludedProducts = await autoCheckinExcludedProducts();
  return {
    enabled: autoCk,
    intervalMin: await checkinIntervalMin(),
    excludedProducts,
    availableProducts: [...GLOBAL_AUTO_CHECKIN_PRODUCTS],
    running: Boolean(timerHandle), nextTickAt: autoCk ? nextTickAt : null, lastTick, ticking,
    zcode: {
      enabled,
      intervalMin: claimIntervalMin(),
      windowMin: claimWindowMin(),
      autoOffAt: enabled ? autoClaimUntil() : null,
      nextTickAt: enabled ? zcodeNextTickAt : null,
      lastTick: zcodeLastTick,
      ticking: zcodeTicking,
      dailyPlan: zcodeDailyPlanInfo(),
    },
    xiaohuanxiong: {
      dailyPlan: xhxDailyPlanInfo(),
    },
  };
}

// ── ZCode 每日定时计划：按周几排 HH:MM，到点自动开启一轮「自动领取计划」窗口──
// 与手动「保存并启用」同一条链路（enableZcodeAutoClaimWindow），只是到点自动按下那个按钮。
// 时钟独立于自动领取开关：即使当前窗口正在运行（或已手动关闭），时钟照走，次日照常触发。
// 周计划口径（2026-11-22 用户）：ZCode 周末集成在 WEEKEND BUILD 活动里不用排；工作日
// 每天各一刻（周一~四 20:00、周五 22:00）。week[0..6] = 周一..周日，null = 该日不排。
let dailyPlanTimerHandle = null;
let dailyPlanNextAt = null;

/** 本地日历日 key（防同日重触发；与签到业务日无关——计划锚的是用户挂机的本地时钟） */
function localDayKey(nowMs = Date.now()) {
  const d = new Date(nowMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 距下一个排定槽位的毫秒数（只扫严格未来的槽位；七天全没排 → null） */
function msUntilDailyPlanTime(nowMs = Date.now()) {
  const at = nextWeeklyPlanRunAt(nowMs, dailyClaimPlan().week);
  return at === null ? null : at - nowMs;
}

/** 计划下一次实际触发时刻（展示用）：今天有槽未到点 → 今天到点；
 *  今天槽已过未跑 → 下一次唤醒（≤1h 内补跑）；今天已跑/今天没排 → 下一个排定日到点。
 *  必须与 setTimeout 的 1h 钳制解耦——2026-11-17 实测：把「下次唤醒」当 nextRunAt
 *  展示，用户设 20:00 面板却显示 13:03，误以为计划没保存、要「保存并启用」才行。 */
function nextDailyPlanRunAt(nowMs = Date.now()) {
  const plan = dailyClaimPlan();
  const d = new Date(nowMs);
  const todaySlot = weekSlotMinutes(plan.week[(d.getDay() + 6) % 7]);
  if (plan.lastRunDay !== localDayKey(nowMs) && todaySlot !== null) {
    const todayTarget = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() + todaySlot * 60_000;
    if (todayTarget > nowMs) return todayTarget;
    return nowMs + 60 * 60 * 1000;   // 已过点未跑：下一次（≤1h）唤醒补跑
  }
  const tomorrow = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
  return nextWeeklyPlanRunAt(tomorrow, plan.week);   // 今天已跑/没排：下一个排定日
}

export function zcodeDailyPlanInfo() {
  const plan = dailyClaimPlan();
  return { ...plan, nextRunAt: plan.enabled ? dailyPlanNextAt : null };
}

function clearDailyPlanTimers() {
  if (dailyPlanTimerHandle) clearTimeout(dailyPlanTimerHandle);
  dailyPlanTimerHandle = null;
  dailyPlanNextAt = null;
}

// ── 办公小浣熊每日定时签到时钟（1.9.0）──
// 与 ZCode 的每日计划各走各的：同一份 zcode-net.json 的 xhxPlan 段；到点跑一轮「只含
// xiaohuanxiong」的签到轮（scheduled: true，桌面壳有隐藏窗口验证码 provider 时静默/弹窗过
// 滑块）。按本地时钟排，槽位已过（例如电脑刚开机）1h 内唤醒补跑一次，一天只触发一次。
let xhxPlanTimerHandle = null;
let xhxPlanNextAt = null;

/** 小浣熊定时签到下一次触发时刻（展示用）：今天有槽未到点 → 今天到点；今天已过未跑 →
 *  下一次（≤1h）唤醒补跑；今天已跑 → 明天同一时刻。enabled=false 时返回 null。 */
export function xhxNextPlanRunAt(nowMs = Date.now()) {
  const plan = xhxDailyPlan();
  if (!plan.enabled) return null;
  const slotMin = weekSlotMinutes(plan.time);
  if (slotMin === null) return null;
  const d = new Date(nowMs);
  const today = localDayKey(nowMs);
  if (plan.lastRunDay !== today) {
    const todayTarget = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() + slotMin * 60_000;
    return todayTarget > nowMs ? todayTarget : nowMs + 60 * 60 * 1000;
  }
  const tomorrow = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
  return tomorrow + slotMin * 60_000;
}

export function xhxDailyPlanInfo() {
  const plan = xhxDailyPlan();
  return { ...plan, nextRunAt: plan.enabled ? xhxPlanNextAt : null };
}

function clearXhxPlanTimers() {
  if (xhxPlanTimerHandle) clearTimeout(xhxPlanTimerHandle);
  xhxPlanTimerHandle = null;
  xhxPlanNextAt = null;
}

/** 小浣熊每日定时签到到点动作（导出供回归测试直接驱动）：本业务日未跑过 → 记账并拉起
 *  一轮只含 xiaohuanxiong 的签到轮（scheduled: true）。 */
export async function runXhxScheduledCheckin(nowMs = Date.now()) {
  const p = xhxDailyPlan();
  const today = localDayKey(nowMs);
  const now = new Date(nowMs);
  const slotMin = weekSlotMinutes(p.time);
  const due = p.enabled && slotMin !== null && (now.getHours() * 60 + now.getMinutes()) >= slotMin;
  if (!due || p.lastRunDay === today) return null;
  markXhxDailyRan(today);
  logger.info('XHX-PLAN', '小浣熊每日定时签到 {t} 触发——开始一轮签到（需滑块时由桌面窗口完成）', { t: p.time });
  return runCheckinTick({ product: 'xiaohuanxiong', skipIfCheckedToday: true, includeZcode: false, scheduled: true });
}

/** 小浣熊每日定时签到时钟：enabled 才排；到点时若本业务日还没跑过 → 拉起一轮
 *  只含 xiaohuanxiong 的签到轮并记账。1h 钳制唤醒 + due 判定兜住槽位已过的补跑。 */
function syncXhxPlanScheduler() {
  clearXhxPlanTimers();
  const plan = xhxDailyPlan();
  if (!plan.enabled) return;
  const nextAt = xhxNextPlanRunAt();
  if (nextAt === null) return;
  const delay = Math.min(Math.max(nextAt - Date.now(), 1000), 60 * 60 * 1000);
  xhxPlanNextAt = new Date(nextAt).toISOString();
  xhxPlanTimerHandle = setTimeout(() => {
    xhxPlanTimerHandle = null;
    xhxPlanNextAt = null;
    try {
      runXhxScheduledCheckin()
        .catch((err) => logger.warn('XHX-PLAN', '小浣熊定时签到轮失败:{err}', { err: err?.message || err }));
    } catch (err) {
      logger.warn('XHX-PLAN', '小浣熊定时签到触发失败:{err}', { err: err?.message || err });
    }
    syncXhxPlanScheduler();
  }, delay);
  xhxPlanTimerHandle.unref?.();
}

/** 面板 / API 改了「小浣熊每日定时签到」后重排（与 refreshZcodeDailyPlan 同款对外入口）。 */
export function refreshXhxDailyPlan() {
  syncXhxPlanScheduler();
}

/** 每日计划时钟：enabled 才排；到点时若本业务日还没跑过 → 拉起一轮窗口并记账。
 *  时刻对不上（比如触发瞬间进程刚起）没关系——下一分钟重排永远兜得住；
 *  槽位已过的补跑同理：1h 钳制唤醒后 due 判定（今天有槽且已过点）照样放行。 */
function syncDailyPlanScheduler() {
  clearDailyPlanTimers();
  const plan = dailyClaimPlan();
  if (!plan.enabled) return;
  const ms = msUntilDailyPlanTime();
  if (ms === null) { dailyPlanNextAt = null; return; }   // enabled 但七天全没排：无可触发
  const delay = Math.min(Math.max(ms, 1000), 60 * 60 * 1000);
  const nextAt = nextDailyPlanRunAt();
  dailyPlanNextAt = nextAt === null ? null : new Date(nextAt).toISOString();
  dailyPlanTimerHandle = setTimeout(() => {
    dailyPlanTimerHandle = null;
    dailyPlanNextAt = null;
    try {
      const plan = dailyClaimPlan();
      const today = localDayKey();
      const now = new Date();
      const slotMin = weekSlotMinutes(plan.week[(now.getDay() + 6) % 7]);
      const due = slotMin !== null && (now.getHours() * 60 + now.getMinutes()) >= slotMin;
      if (due && plan.lastRunDay !== today) {
        markDailyClaimRan(today);
        enableZcodeAutoClaimWindow();
        logger.info('ZCODE-CLAIM', '每日定时计划 {hh}:{mm} 触发——自动领取窗口已开启（周期 {iv} 分钟，{win}）', { hh: String(Math.floor(slotMin / 60)).padStart(2, '0'), mm: String(slotMin % 60).padStart(2, '0'), iv: claimIntervalMin(), win: claimWindowMin() > 0 ? '运行 ' + claimWindowMin() + ' 分钟' : '一直运行' });
      }
    } catch (err) {
      logger.warn('ZCODE-CLAIM', '每日定时计划触发失败:{err}', { err: err?.message || err });
    }
    syncDailyPlanScheduler();
  }, delay);
  dailyPlanTimerHandle.unref?.();
}

/** 面板 / API 改了每日计划后重排（enableZcodeAutoClaimWindow 同款对外入口）。 */
export function refreshZcodeDailyPlan() {
  syncDailyPlanScheduler();
}

/** 签到业务日。Qoder 以 10:00 (UTC+8) 为界，其余产品以 00:00 (UTC+8) 为界；默认 Qoder 口径（/api/status 展示用）。 */
export function dayKey(nowMs = Date.now(), provider = 'qoder') {
  const h = DAY_REFRESH_HOUR_UTC8[provider] ?? 0;
  return new Date(nowMs + (8 - h) * 3600 * 1000).toISOString().slice(0, 10);
}

export async function msUntilNextTick(rand = Math.random) {
  return Math.max((await checkinIntervalMin()) * 60 * 1000 + Math.floor(rand() * TICK_JITTER_MS), 1000);
}

export function zcodeMsUntilNextTick(rand = Math.random) {
  const base = claimIntervalMin() * 60 * 1000;
  return Math.max(base + Math.floor(rand() * ZCODE_JITTER_MS), 1000);
}

/** 按用户配置的「自动领取计划」开启 ZCode 自动领取；首次资格检查两分钟后开始。
 *  运行时长在面板弹窗里配置（默认 60 分钟；0 = 一直运行直到手动关闭）。 */
export function enableZcodeAutoClaimWindow() {
  const w = claimWindowMin();
  if (w > 0) enableAutoClaimFor(w * 60 * 1000);
  else setAutoClaimEnabled(true);
  syncZcodeScheduler(true);
  return autoClaimUntil();
}

/** 更新 ZCode 定时器，autoClaimUntil 是持久化的到期时间，重启后仍会生效。 */
export function refreshZcodeScheduler() {
  syncZcodeScheduler();
}

function clearZcodeTimers() {
  if (zcodeTimerHandle) clearTimeout(zcodeTimerHandle);
  if (zcodeExpiryTimerHandle) clearTimeout(zcodeExpiryTimerHandle);
  zcodeTimerHandle = null;
  zcodeExpiryTimerHandle = null;
  zcodeExpiryAt = null;
  zcodeNextTickAt = null;
}

function scheduleZcodeNextTick(delay = zcodeMsUntilNextTick()) {
  if (!autoClaimEnabled()) {
    syncZcodeScheduler();
    return;
  }
  if (zcodeTimerHandle) clearTimeout(zcodeTimerHandle);
  zcodeNextTickAt = new Date(Date.now() + delay).toISOString();
  zcodeTimerHandle = setTimeout(() => {
    zcodeTimerHandle = null;
    zcodeNextTickAt = null;
    runZcodeTick().catch((err) => logger.error('ZCODE-CLAIM', '资格轮询失败:{err}', { err: err?.message || err }))
      .finally(() => scheduleZcodeNextTick());
  }, delay);
  zcodeTimerHandle.unref?.();
}

function syncZcodeScheduler(startFresh = false) {
  if (!autoClaimEnabled()) {
    clearZcodeTimers();
    return;
  }

  const expiresAt = autoClaimUntil();
  if (startFresh && zcodeTimerHandle) {
    clearTimeout(zcodeTimerHandle);
    zcodeTimerHandle = null;
    zcodeNextTickAt = null;
  }
  if (!zcodeTimerHandle && !zcodeTicking) scheduleZcodeNextTick(ZCODE_FIRST_DELAY_MS);

  if (expiresAt && zcodeExpiryAt !== expiresAt) {
    if (zcodeExpiryTimerHandle) clearTimeout(zcodeExpiryTimerHandle);
    zcodeExpiryAt = expiresAt;
    zcodeExpiryTimerHandle = setTimeout(() => {
      zcodeExpiryTimerHandle = null;
      setAutoClaimEnabled(false);
      clearZcodeTimers();
      logger.info('ZCODE-CLAIM', '自动领取时段已结束,自动领取已关闭', {});
    }, Math.max(0, expiresAt - Date.now()));
    zcodeExpiryTimerHandle.unref?.();
  } else if (!expiresAt && zcodeExpiryTimerHandle) {
    // 运行时长为 0（不自动关闭）：清掉可能残留的到期定时器
    clearTimeout(zcodeExpiryTimerHandle);
    zcodeExpiryTimerHandle = null;
    zcodeExpiryAt = null;
  }
}

function runZcodeTick(accountIds, { force = false, manual = false } = {}) {
  const run = zcodeQueue.then(async () => {
    if (!force && !autoClaimEnabled()) return { results: [], summary: 'ZCode 自动领取已关闭' };
    zcodeTicking = true;
    const results = [];
    const claimedIds = [];
    try {
      const accounts = (await loadAccounts()).filter((a) => a.provider === 'zcode'
        && (!accountIds || accountIds.has(a.id)));
      for (const account of accounts) {
        if (!force && !autoClaimEnabled()) break;
        const label = account.name || account.uid || account.id;
        try {
          const outcome = await zcodeAutoClaim(account, { source: manual ? 'manual' : 'auto' });
          if (!outcome) continue;
          if (outcome.status === 'checked-in' || outcome.status === 'partial') {
            claimedIds.push(account.id);
          }
          results.push({ accountId: account.id, account: label, provider: 'zcode', status: outcome.status, message: outcome.message });
          const lastResult = { status: outcome.status, message: outcome.message, amount: 0, at: new Date().toISOString() };
          await withAccounts((list) => {
            const current = list.find((a) => a.id === account.id);
            if (current) current.lastResult = lastResult;
          });
        } catch (err) {
          logger.warn('ZCODE-CLAIM', '{label} 自动领取异常:{err}', { label, err: err?.message || err });
        }
      }
      zcodeLastTick = {
        at: new Date().toISOString(),
        summary: `ZCode 资格轮询完成：${results.length} 个账号返回活动结果`,
        claimedIds, // 面板据此即时刷新这些账号的额度
      };
      if (!manual && results.length > 0 && dailyClaimPlan().notify) {
        notifyZcodeClaimResults(results).catch((err) => {
          logger.warn('NOTIFY', 'ZCode 自动领取通知发送失败：{err}', { err: err?.message || err });
        });
      }
      return { results, summary: zcodeLastTick.summary };
    } finally {
      zcodeTicking = false;
      // 手动轮（pollZcodeNow）结束时不会像定时轮那样 .finally 里补排下一个 tick；
      // 若手动轮进行中用户刚开启自动领取，syncZcodeScheduler 又因 zcodeTicking=true
      // 跳过了排程——这里兜底补排（内部先清旧句柄，重复调用无害），否则自动领取静默死掉
      if (autoClaimEnabled()) scheduleZcodeNextTick();
    }
  });
  zcodeQueue = run.catch(() => {});
  return run;
}

/** 手动触发一次 ZCode 资格轮询（面板单账号 / 全部领取走这里），与定时轮共用同一队列；手动轮不受开关限制。 */
/** 手动轮（用户点卡片「立即领取」/「领取全部 ZCode」）：source='manual' 绕过暂休窗口——
 *  1005 额满暂休与验证码退避只保护自动轮不空打，不该挡用户的手（手动被静默吞掉、
 *  连结果都不给，比多打一次 claim 更伤信任；2026-11-17 用户实测反馈）。 */
export function pollZcodeNow(accountIds) {
  return runZcodeTick(accountIds && accountIds.length ? new Set(accountIds) : null, { force: true, manual: true });
}

async function getDoneMap(state) {
  // 任一口径下仍属于「今天」的记录都保留（0–10 点间 Qoder 记录的业务日还是昨天，不能误删）
  const keepDays = new Set([dayKey(Date.now(), 'qoder'), dayKey(Date.now(), 'workbuddy')]);
  const raw = state?.qoderDailyDone;
  const map = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
  for (const key of Object.keys(map)) if (!keepDays.has(map[key])) delete map[key];
  return map;
}

/** 多次调用排队串行执行，避免并发签到和 state.json 覆盖。 */
export function runCheckinTick(opts = {}) {
  const run = tickQueue.then(() => runTickNow(opts));
  tickQueue = run.catch(() => {});
  return run;
}

async function runTickNow(opts) {
  ticking = true;
  try { return await runTickInner(opts); } finally { ticking = false; }
}

async function runTickInner(opts) {
  const allAccounts = await loadAccounts();
  // workbuddy-intl 与国内版共用 checkinWorkbuddy（WorkBuddy AI 5.12.5 实测同协议每日签到有效）；
  // trae-intl 的 ug 签到接口只在国内站注册，国际号连排程都不进（10R traeCheckin 同口径）。
  // 「活跃请求」全局开关随该机制一并删除（设置项不再读写）
  // 自动轮（定时 / 引导 / CLI 全量）不碰小浣熊：上游强制每次过人机滑块，无人值守只会
  // 反复弹窗且无法完成；手动单领（onlyAccountId）与手动「领取全部」（manual）继续可用。
  const autoOnly = opts.manual !== true && !opts.onlyAccountId;
  // scheduled:true = 用户自己排的「小浣熊每日定时签到」到点触发（checkin.js 的 xhxPlan 时钟），
  // 它本来就是小浣熊专用的一轮，所以放行 autoOnly 的小浣熊排除。
  const isGlobalAutoTick = autoOnly && !opts.scheduled;
  const excludedSet = isGlobalAutoTick ? new Set(await autoCheckinExcludedProducts()) : new Set();
  let excludedSkipped = 0;
  const excludedProductsHit = new Set();
  const accounts = allAccounts.filter((a) => {
    if (a.provider === 'trae-intl') return false;
    if (autoOnly && a.provider === 'xiaohuanxiong' && !opts.scheduled) return false;
    if (opts.provider && a.provider !== opts.provider) return false;
    const prod = productOf(a.provider);
    if (opts.product && prod !== opts.product) return false;
    if (opts.onlyAccountId && a.id !== opts.onlyAccountId) return false;
    if (typeof productImpl(a.provider)?.checkin !== 'function') return false;
    if (isGlobalAutoTick && excludedSet.has(prod)) {
      excludedSkipped++;
      excludedProductsHit.add(prod);
      return false;
    }
    return true;
  });
  const zAccounts = (opts.includeZcode !== false && autoClaimEnabled()
      && !opts.onlyAccountId
      && (!opts.provider || opts.provider === 'zcode')
      && (!opts.product || opts.product === 'zcode'))
    ? allAccounts.filter((a) => a.provider === 'zcode')
    : [];

  if (accounts.length === 0 && zAccounts.length === 0) {
    if (excludedSkipped > 0) {
      logger.info('CHECKIN', '全局自动签到已按配置跳过 {n} 个账号（产品线：{products}）', {
        n: excludedSkipped,
        products: [...excludedProductsHit].join('、'),
      });
    }
    return excludedSkipped > 0
      ? { results: [], skipped: excludedSkipped, summary: '没有匹配的账号' }
      : { results: [], summary: '没有匹配的账号' };
  }

  const state = await loadState();
  const memo = await getDoneMap(state);
  const today = dayKey();
  const results = [];
  let deviceClaim = state?.deviceClaim?.day === today ? state.deviceClaim : null;
  const doubaoToday = dayKey(Date.now(), 'doubao');
  const doubaoRiskCounts = state?.doubaoRiskBlocked?.day === doubaoToday && typeof state.doubaoRiskBlocked.accounts === 'object' && state.doubaoRiskBlocked.accounts
    ? state.doubaoRiskBlocked.accounts
    : {};
  const doubaoCoolActive = autoOnly && Number(state?.doubaoCooldownUntil) > Date.now();
  let doubaoHitUpstream = false;
  let doubaoStoppedByRisk = false;
  let doubaoCooldownUntilToSet = null;
  // Trae 同机多账号：真机 deviceId 只给每个设备的首账号（其余走派生号），按全量账号顺序定
  const traePrimary = traePrimaryIds(allAccounts);

  for (const account of accounts) {
    const pTag = `[${PROVIDER_LABEL[account.provider] || account.provider}]`;
    const label = `${pTag} ${account.name || account.id}`;
    // 「今日已领」按各产品自己的业务日界比对：Qoder 10 点翻日，其余 0 点翻日
    const todayFor = dayKey(Date.now(), account.provider);
    try {
      // LobsterAI 不按当天已签跳过：开屏登录礼（one_time_credit_reward）可能当天才挂出，
      // 跳过整个入口就永远探不到；每日签到自身有 claimedToday 门控，不会重复领取。
      // 小浣熊（2026-12-24 用户反馈「本日已领，点签到还是重复去签到」）：手动单领/领取全部
      // 原本会跳过 state.json 的已签判断，而上游 prepare 在已领当天照样返回 code 0（12-25 实测），
      // 于是每次都白弹一次滑块——改由 checkinXiaohuanxiong 的 setting_info 预检判已领（上游权威，
      // 且能看见用户在官网手动领的那次）。本地记忆对小浣熊反而有害：1.9.0-test 期间
      // 「滑块没过」也被记成已领（见下方 limited 分支），会把当天真实的可领状态挡死。
      if (memo[account.id] === todayFor && account.provider !== 'lobsterai' && account.provider !== 'xiaohuanxiong'
          && (opts.skipIfCheckedToday || opts.manual === true || opts.onlyAccountId)) {
        results.push({ accountId: account.id, account: label, provider: account.provider, status: 'already', memoized: true, message: tr('已领过') });
        continue;
      }

      if (account.provider === 'doubao') {
        if (doubaoStoppedByRisk) {
          results.push({ accountId: account.id, account: label, provider: account.provider, status: 'limited', riskBlocked: true, cooldownSkipped: true, message: tr('本轮豆包已触发官方风控，已暂停其余账号以避免连锁拦截') });
          logger.info('CHECKIN', '{label} 本轮风控暂停跳过', { label });
          continue;
        }
        if (doubaoCoolActive) {
          results.push({ accountId: account.id, account: label, provider: account.provider, status: 'limited', riskBlocked: true, cooldownSkipped: true, message: tr('豆包处于风控冷却中，本轮自动签到已跳过（可稍后重试或单账号手动签到）') });
          logger.info('CHECKIN', '{label} 本轮风控暂停跳过', { label });
          continue;
        }
        const riskCount = Number(doubaoRiskCounts[account.id]) || 0;
        if (autoOnly && riskCount >= DOUBAO_AUTO_DAILY_RISK_LIMIT) {
          results.push({ accountId: account.id, account: label, provider: account.provider, status: 'limited', riskBlocked: true, cooldownSkipped: true, message: tr('今日该账号已连续触发豆包风控 {n} 次，自动轮不再重试', { n: riskCount }) });
          logger.info('CHECKIN', '{label} 本轮风控暂停跳过', { label });
          continue;
        }
        if (doubaoHitUpstream && !opts.onlyAccountId) {
          const span = DOUBAO_ACCOUNT_GAP_MAX_MS - DOUBAO_ACCOUNT_GAP_MIN_MS + 1;
          const gapMs = DOUBAO_ACCOUNT_GAP_MIN_MS + Math.floor(Math.max(0, Math.min(0.999999, randFn())) * span);
          logger.debug('CHECKIN', '豆包轮签防风控停顿 {ms}ms', { ms: gapMs });
          await sleepFn(gapMs);
        }
        doubaoHitUpstream = true;
      }

      if (account.provider === 'loomy' && autoOnly
          && account.lastResult?.status === 'limited' && account.lastResult?.needVerify === true
          && account.meta?.loomyClaim?.status !== 'claimed') {
        const lastAtMs = account.lastResult.at ? Date.parse(account.lastResult.at) : NaN;
        if (Number.isFinite(lastAtMs) && dayKey(lastAtMs, 'loomy') === todayFor) {
          results.push({
            accountId: account.id,
            account: label,
            provider: account.provider,
            status: 'limited',
            needVerify: true,
            cooldownSkipped: true,
            message: tr('今日已提示需在 Loomy 窗口完成安全验证，自动轮不再重试'),
          });
          logger.info('CHECKIN', '{label} 今日需人工验证，本轮自动签到跳过', { label });
          continue;
        }
      }

      const ctx = { ...refreshContext(account, (message) => logger.info('CHECKIN', '{label}:{msg}', { label, msg: message })), traePrimaryIds: traePrimary, ...(opts.scheduled ? { scheduled: true } : {}) };
      let outcome = await productImpl(account.provider).checkin(account, ctx);
      outcome = { accountId: account.id, account: label, provider: account.provider, ...outcome };
      if (account.provider === 'doubao' && outcome.riskBlocked) {
        doubaoStoppedByRisk = true;
        doubaoCooldownUntilToSet = Date.now() + DOUBAO_RISK_COOLDOWN_MS;
        logger.warn('CHECKIN', '{label} 触发豆包风控，本轮停止后续豆包账号并冷却 15 分钟', { label });
      }
      if (account.provider === 'qoder' && outcome.risk) {
        if (outcome.status === 'checked-in') {
          deviceClaim = { day: today, accountId: account.id, name: label };
        } else if (outcome.status === 'no-activity' && deviceClaim && deviceClaim.accountId !== account.id) {
          outcome = { ...outcome, status: 'limited', message: `本机今日国际版额度已由「${deviceClaim.name}」领取（Qoder 每台设备每天限领一次）` };
        }
      }
      results.push(outcome);
      if (outcome.uid && !account.uid) account.uid = outcome.uid;
      // 领取后余额即时落库（2026-11-20 用户问「这种登录领取的实际完成了吗」）：
      // meoo 等返回 balanceAfter 的产品，领取成功后快照若停在领取前的捕获时点，
      // 「今日已领 +2000」与「积分余额 1,990」同框会让人怀疑没到账。随本轮保存一并落盘，
      // 徽章与余额数字同帧可信。
      if (Number.isFinite(outcome.balanceAfter) && account.meta && typeof account.meta === 'object') {
        account.meta = {
          ...(account.meta || {}),
          quotaSnapshot: { used: 0, total: outcome.balanceAfter, isCreditBalance: true, at: new Date().toISOString() },
        };
      }
      // 小浣熊 / Loomy 上游资格状态落 meta.{xhxClaim,loomyClaim}：面板徽章与下次签到的
      // 本地快路径都读它——「在官网/客户端领过」「需人工验证仍待领」两种情形由此区分。
      if (outcome.claimState && typeof outcome.claimState === 'object') {
        // 注意不能要求 account.meta 已存在：扫码/手动添加的账号 meta 为空，
        // 加了守卫就等于这份状态永远落不了库（回归用例实测）
        const claimKey = account.provider === 'loomy' ? 'loomyClaim' : 'xhxClaim';
        account.meta = {
          ...(account.meta || {}),
          [claimKey]: { ...outcome.claimState, at: new Date().toISOString() },
        };
      }
      account.lastResult = {
        status: outcome.status,
        message: outcome.error || outcome.message || null,
        amount: outcome.claimedAmount || 0,
        ...(outcome.streakDays !== undefined ? { streakDays: outcome.streakDays + (outcome.status === 'checked-in' ? 1 : 0) } : {}),
        // 豆包风控（710010702）要落盘：toast 四秒就没了，用户回头再看卡片时必须还能知道
        // 「是官方临时风控、手动点也点不动、别反复试」，否则会误判成 CD 坏了继续猛点
        // （2026-11-28 用户反馈）。面板据这两个字段改徽章措辞并把长文案摊在卡片上。
        ...(outcome.riskBlocked ? { riskBlocked: true, riskBrief: outcome.riskBrief || null } : {}),
        ...(outcome.needVerify ? { needVerify: true } : {}),
        at: new Date().toISOString(),
      };

      if (outcome.status === 'checked-in') {
        memo[account.id] = todayFor;
        account.lastCheckin = new Date().toISOString();
        const amount = Number.isFinite(outcome.claimedAmount) ? outcome.claimedAmount : null;
        if (amount === null) {
          logger.info('CHECKIN', '{label} 领取成功（接口未返回积分数量）', { label });
        } else {
          logger.info('CHECKIN', '{label} 领取成功 +{amount} {unit}', { label, amount, unit: CHECKIN_UNIT[account.provider] || 'Credits' });
        }
      } else if (outcome.status === 'already') {
        memo[account.id] = todayFor;
        account.lastCheckin = account.lastCheckin || new Date().toISOString();
        logger.info('CHECKIN', '{label}:{msg}', { label, msg: outcome.message || '今日已领' });
      } else if (outcome.status === 'limited') {
        // ⚠️ 「limited」在不同产品语义相反，绝不能一律记成「今天已办完」：
        //  - Qoder / 小浣熊以外的本机限领：额度已被同机别的号领走 → 今天确实无事可做，记账；
        //  - 办公小浣熊：limited = 阿里云滑块没过 / 需要人工，**积分根本没领到**。
        //    1.9.0-test 把这里也记了账，配上「小浣熊同一天直接吃本地记忆」的跳过分支，
        //    结果是滑块没过的那次点击之后，整天再点「立即签到」都直接回「今日已领」，
        //    用户既领不到也看不出为什么（2026-12-25 用户实测反馈）。
        if (account.provider !== 'xiaohuanxiong' && !(account.provider === 'loomy' && outcome.needVerify) && !outcome.cooldownSkipped) memo[account.id] = todayFor;
        logger.info('CHECKIN', '{label}:{msg}', { label, msg: outcome.message });
      } else if (outcome.status === 'no-activity') {
        logger.debug('CHECKIN', '{label}:{msg}', { label, msg: outcome.message || '当前无可领取的活动' });
      } else {
        logger.warn('CHECKIN', '{label} 领取失败:{err}', { label, err: outcome.error || outcome.message || statusLogText(outcome.status, { forFail: true }) });
      }
    } catch (err) {
      results.push({ accountId: account.id, account: label, provider: account.provider, status: 'failed', error: err?.message || String(err) });
      account.lastResult = { status: 'failed', message: err?.message || String(err), amount: 0, at: new Date().toISOString() };
      logger.error('CHECKIN', '{label} 异常:{err}', { label, err: err?.message || err });
    }
  }

  if (accounts.length) {
    await withAccounts((all) => {
      for (const updated of accounts) {
        const current = all.find((a) => a.id === updated.id);
        if (!current) continue;
        current.lastCheckin = updated.lastCheckin;
        if (updated.lastResult) current.lastResult = updated.lastResult;
        if (updated.uid && !current.uid) current.uid = updated.uid;
        // 领取后余额快照随轮落盘（见上方 balanceAfter 落库注释）——只拷贝本轮拥有的
        // 字段，不整份覆盖 meta（本轮开头读到的其余字段可能已被 withAccounts 改新）
        if (updated.meta?.quotaSnapshot) {
          current.meta = { ...(current.meta || {}), quotaSnapshot: updated.meta.quotaSnapshot };
        }
        if (updated.meta?.xhxClaim) {
          current.meta = { ...(current.meta || {}), xhxClaim: updated.meta.xhxClaim };
        }
        if (updated.meta?.loomyClaim) {
          current.meta = { ...(current.meta || {}), loomyClaim: updated.meta.loomyClaim };
        }
      }
    });
    await withState((fresh) => {
      // 只覆盖签到轮自己负责的两个键：state.json 里还有别处（如额度耗尽打标 zcodeGatewayExhausted）
      // 写的键，拿本轮开头读到的旧快照整份落盘会把别人刚写的东西抹掉
      fresh.qoderDailyDone = memo;
      fresh.deviceClaim = deviceClaim;
      if (doubaoCooldownUntilToSet !== null) fresh.doubaoCooldownUntil = doubaoCooldownUntilToSet;
    });
  }

  if (zAccounts.length) {
    const zResult = await runZcodeTick(new Set(zAccounts.map((a) => a.id)));
    results.push(...zResult.results);
  }

  const claimed = results.filter((r) => r.status === 'checked-in');
  const failed = results.filter((r) => r.status === 'failed');
  const none = results.filter((r) => r.status === 'no-activity');
  const paused = results.filter((r) => r.cooldownSkipped === true);
  const limited = results.filter((r) => r.status === 'limited' && !r.cooldownSkipped);
  const already = results.length - claimed.length - failed.length - none.length - limited.length - paused.length;
  const totalCredits = claimed.reduce((sum, r) => sum + (r.claimedAmount || 0), 0);
  const summaryKey = limited.length && paused.length
    ? '签到汇总：成功 {ok}（+{credits} Credits）、已领 {al}、本机限领 {limited}、风控暂停 {paused}、无活动 {none}、失败 {fail}'
    : limited.length
      ? '签到汇总：成功 {ok}（+{credits} Credits）、已领 {al}、本机限领 {limited}、无活动 {none}、失败 {fail}'
      : paused.length
        ? '签到汇总：成功 {ok}（+{credits} Credits）、已领 {al}、风控暂停 {paused}、无活动 {none}、失败 {fail}'
        : '签到汇总：成功 {ok}（+{credits} Credits）、已领 {al}、无活动 {none}、失败 {fail}';
  const summaryArgs = { ok: claimed.length, credits: totalCredits, al: already, limited: limited.length, paused: paused.length, none: none.length, fail: failed.length };
  // 摘要走 i18n 模板（key+args，面板按界面语言 T() 渲染，与日志同源同语）；
  // summary 保留简中拼接兜底旧面板/CLI 直读（不再被面板展示路径使用）
  const summary = `签到汇总：成功 ${claimed.length}（+${totalCredits} Credits）、已领 ${already}`
    + (limited.length ? `、本机限领 ${limited.length}` : '')
    + (paused.length ? `、风控暂停 ${paused.length}` : '')
    + `、无活动 ${none.length}、失败 ${failed.length}`;
  logger.info('CHECKIN', summaryKey, summaryArgs);
  if (excludedSkipped > 0) {
    logger.info('CHECKIN', '全局自动签到已按配置跳过 {n} 个账号（产品线：{products}）', {
      n: excludedSkipped,
      products: [...excludedProductsHit].join('、'),
    });
  }
  lastTick = { at: new Date().toISOString(), summary, summaryKey, summaryArgs, ...(excludedSkipped > 0 ? { skipped: excludedSkipped } : {}) };
  // 异常状态翻转即时提醒（异步，不阻塞签到轮返回；未启用/无翻转时零外网请求）
  handleAnomalyFlips(checkinResultsToAnomalyEvents(results)).catch(() => {});
  return { results, summary, summaryKey, summaryArgs, ...(excludedSkipped > 0 ? { skipped: excludedSkipped } : {}) };
}

async function scheduleTick() {
  const delay = await msUntilNextTick();
  nextTickAt = new Date(Date.now() + delay).toISOString();
  timerHandle = setTimeout(async () => {
    try {
      await runCheckinTick({ skipIfCheckedToday: true, includeZcode: false });
    } catch (err) {
      logger.error('CHECKIN', '定时轮失败:{err}', { err: err?.message || err });
    } finally {
      scheduleTick();
    }
  }, delay);
  timerHandle.unref?.();
  logger.info('CHECKIN', '定时签到已启动,下次执行约 {min} 分钟后', { min: Math.round(delay / 60000) });
}

/** 启动普通签到调度与 ZCode 独立轮询调度。 */
export async function startScheduler() {
  if (timerHandle) return;
  startUsageSyncScheduler();
  startWebSessionWatch();
  // AutoClaw 小号 access 自动重推（口径 (a)：rt 留 CD、10R 只拿 access，access 约 24h 过期
  // 不重推就断供）。只读账号库、绝不打上游，所以不会替桌面客户端那条链做刷新。
  startAutoclawResyncWatch(loadTenrouterConfig);
  warmZcodeAppVersion();
  // WorkBuddy 自定义安装路径发现（issue #46）：注册表 / 进程探测要起子进程，
  // 只能在这里异步预热一次；detectWorkbuddy 本身保持同步零子进程（1.6.6 白屏教训）。
  warmWorkbuddyClientPath().catch(() => {});
  // 自定义客户端安装目录（2026-11-30 通用机制）：settings.json 里的用户手填目录灌进
  // 进程内缓存——各线 detect*/candidateClientPath 是同步的（30s 状态轮询不能 await），
  // 只吃缓存；面板保存走 PUT 即时刷新，这里管重启后的恢复。
  warmClientDirs().catch(() => {});
  // ZCode 存量身份级去重（4.0 换登录体系后同一登录可能存成数字 uid 与 UUID 两条）——
  // 只跑一次、幂等，失败不挡调度器启动（下一轮重启还会再试）
  dedupeZcodeAccounts().then((n) => {
    if (n > 0) logger.info('CHECKIN', 'ZCode 重复登录已合并 {n} 条（同一登录仅保留一条）', { n });
  }).catch((e) => logger.warn('CHECKIN', 'ZCode 存量去重跳过:{err}', { err: e.message }));
  if (await autoCheckinEnabled()) {
    scheduleTick();
    setTimeout(() => {
      runCheckinTick({ skipIfCheckedToday: true, includeZcode: false }).catch((err) =>
        logger.error('CHECKIN', '引导轮失败:{err}', { err: err?.message || err }));
    }, 15000).unref?.();
  } else {
    logger.info('CHECKIN', '自动签到已关闭（面板设置可开启）');
  }
  syncZcodeScheduler();
  // 每日定时计划时钟：enabled 时到点自动拉起一轮领取窗口（重启后从 zcode-net.json 恢复）
  syncDailyPlanScheduler();
  // 办公小浣熊每日定时签到时钟（1.9.0）：enabled 时到点跑一轮小浣熊签到
  syncXhxPlanScheduler();
}

/** 面板修改全局自动签到开关 / 频率后重同步（daemon PUT /api/settings 调用）。 */
export async function resyncAutoCheckinScheduler() {
  if (timerHandle) { clearTimeout(timerHandle); timerHandle = null; nextTickAt = null; }
  if (await autoCheckinEnabled()) scheduleTick();
  else logger.info('CHECKIN', '自动签到已关闭');
}

export function stopScheduler() {
  if (timerHandle) clearTimeout(timerHandle);
  timerHandle = null;
  nextTickAt = null;
  clearZcodeTimers();
  clearDailyPlanTimers();
  clearXhxPlanTimers();
  stopQuotaWatch();
}


// ── Qoder 账号会话保活监视（10R 联调反馈：三账号 cookie 齐过期才在 10R 卡面发现）──
// 账号会话 cookie 无法离线续期（必须真浏览器登录），但可以**提前发现**：每日用已存
// cookie 真探测一次（probeWebSession），失效落 meta.qoderWebDead——面板徽章从
// 「7 天陈旧」升级成「已失效」红色态，导出提示同步点名，不再等 10R 卡面亮红。
let wsWatchTimer = null;
const WS_WATCH_INTERVAL_MS = 6 * 3600 * 1000;   // 每 6 小时一检（cookie 寿命以天计，足够密）

/**
 * 保活监视单轮（导出以便回归测试直测）：
 *  - probeWebSession 明确拒绝（返回 null）→ 判死，落 meta.qoderWebDead
 *  - 探测通过 → 清标记（复活）
 *  - 网络异常（抛错）→ 保守不动标记（下一轮再试，避免抖动误杀）
 */
export async function runWebSessionWatchTick() {
  const { probeWebSession } = await import('./qoderClient.js');
  const accounts = await loadAccounts();
  const qoders = accounts.filter((a) => String(a.provider || '').startsWith('qoder')
    && a.meta?.qoderWebSession?.cookie);
  for (const a of qoders) {
    const cookie = a.meta.qoderWebSession.cookie;
    let dead = false;
    try {
      const probe = await probeWebSession(a.provider, cookie);
      dead = !probe?.user_id;   // 探测接口不认这份 cookie = 失效
    } catch { continue; }       // 网络异常保守跳过（下一轮再试），只有明确被拒才判死
    if (dead !== Boolean(a.meta.qoderWebDead)) {
      await withAccounts((list) => {
        const hit = list.find((x) => x.id === a.id);
        if (!hit) return;
        hit.meta = { ...(hit.meta || {}) };
        if (dead) hit.meta.qoderWebDead = { at: new Date().toISOString() };
        else delete hit.meta.qoderWebDead;
        hit.updatedAt = new Date().toISOString();
      });
      if (dead) logger.warn('WEBSession', '{name} 账号会话已失效（探测接口拒绝）——请重新「浏览器登录」补 cookie', { name: a.name || a.id });
      handleAnomalyFlips([{
        accountId: a.id,
        provider: a.provider,
        name: a.name || a.id,
        kind: dead ? 'webDead' : 'ok',
        reason: dead ? '网页会话已失效，请重新登录补 Cookie' : null,
      }]).catch(() => {});
    }
  }
}

export function startWebSessionWatch() {
  if (wsWatchTimer) return;
  const tick = () => runWebSessionWatchTick().catch((e) =>
    logger.warn('WEBSession', '账号会话保活监视失败:{err}', { err: e?.message || e }));
  setTimeout(tick, 45 * 1000).unref?.();   // 启动 45 秒后先跑一轮首检
  wsWatchTimer = setInterval(tick, WS_WATCH_INTERVAL_MS);
  wsWatchTimer.unref?.();
  // 额度线探活与它同节奏启动（错开 75 秒，别和 Qoder 首检挤在同一时刻打上游）
  setTimeout(() => startQuotaWatch(), 75 * 1000).unref?.();
}

// ── 额度线探活（2026-12-20 盘点补的缺口）──
// 签到线每 2 小时被签到轮扫一遍，凭据失效当场就在卡片上现形；但**没有签到动作**的线
// （ZCode / 千问办公 / 反重力 / mirasim / catpaw …）只在面板打开时才读额度——面板关着
// 就没人看，凭据过期后状态一直冻在最后一次结果上（实测 7 个号冻了一个月，无一提醒）。
// 这里给它们补一个低频心跳：读一次额度，结果落 meta.lastProbe（与网页会话站点同一份
// 三态：ok / warn / dead），面板与日志据此报「凭据失效」而不是静默停住。
//   - 凭据失效（e.auth，401/403 一类）→ dead：卡片标红 + 写一条提醒日志
//   - 其他失败（网络抖动 / 上游 5xx）→ warn：不判死，下一轮再试，避免一次抖动误报
//   - 成功 → ok：清掉上次的红/黄（网站恢复、用户重新导入后自动复活）
// dead 之后降频到 QW_DEAD_RETRY_MS 再试（少打上游，又能自愈），由 shouldQuotaProbe 统一判定。
let qwWatchTimer = null;
export const QUOTA_WATCH_INTERVAL_MS = 6 * 3600 * 1000;   // 常规每 6 小时一检
export const QW_DEAD_RETRY_MS = 12 * 3600 * 1000;         // 已判死的号 12 小时才重试一次

/** 该账号是否需要探活：只管「没有签到动作」且注册了额度读取的线（下架线 productImpl 为 undefined，自然跳过） */
export function isQuotaWatchAccount(account) {
  const provider = String(account?.provider || '');
  if (!provider) return false;
  const impl = productImpl(provider);
  return Boolean(impl && typeof impl.quota === 'function' && typeof impl.checkin !== 'function');
}

/** 这轮要不要真打上游：没有记录或已到重试时间才打 */
export function shouldQuotaProbe(account, nowMs = Date.now()) {
  const lp = account?.meta?.lastProbe;
  if (!lp || lp.ok) return true;
  const at = Date.parse(lp.at || '');
  if (!Number.isFinite(at)) return true;
  const wait = lp.status === 'dead' ? QW_DEAD_RETRY_MS : QUOTA_WATCH_INTERVAL_MS;
  return (nowMs - at) >= wait;
}

/** 探活单轮（导出以便回归测试直测）。quotaImpl 可注入，缺省走 productImpl(provider).quota */
export async function runQuotaWatchTick({ quotaImpl = null, now = () => new Date() } = {}) {
  const accounts = (await loadAccounts()).filter(isQuotaWatchAccount);
  let okCount = 0, warnCount = 0, deadCount = 0, skipped = 0;
  // 「到没到重试时间」与「写进去的探测时间」必须用同一个时钟，否则注入时钟时永远对不上
  const nowMs = now().getTime();
  for (const account of accounts) {
    if (!shouldQuotaProbe(account, nowMs)) { skipped += 1; continue; }
    const label = `[${PROVIDER_LABEL[account.provider] || account.provider}] ${account.name || account.id}`;
    // 注入的桩是函数本身；生产路径取 providers 表的 quota 方法
    const readQuota = quotaImpl || ((a, ctx) => productImpl(a.provider).quota(a, ctx));
    const at = now().toISOString();
    let probe;
    try {
      await readQuota(account, refreshContext(account, () => {}));
      probe = { ok: true, status: 'ok', error: null, at };
      okCount += 1;
    } catch (err) {
      const dead = err?.auth === true || err?.status === 401 || err?.status === 403;
      probe = { ok: false, status: dead ? 'dead' : 'warn', error: String(err?.message || err).slice(0, 200), at };
      if (dead) deadCount += 1; else warnCount += 1;
    }
    const prev = account.meta?.lastProbe || null;
    // 只在状态翻转时落盘 + 写日志：每 6 小时重复记同一条「仍然失效」只会把运行日志刷满
    if (prev?.ok === probe.ok && prev?.status === probe.status && prev?.error === probe.error) continue;
    await withAccounts((list) => {
      const hit = list.find((x) => x.id === account.id);
      if (hit) {
        hit.meta = { ...(hit.meta || {}), lastProbe: probe };
        hit.updatedAt = at;
      }
    }).catch(() => {});
    if (probe.ok) {
      logger.info('QUOTA-WATCH', '{label} 额度探活通过', { label });
      handleAnomalyFlips([{ accountId: account.id, provider: account.provider, name: account.name || account.id, kind: 'ok' }]).catch(() => {});
    } else if (probe.status === 'dead') {
      logger.warn('QUOTA-WATCH', '{label} 凭据已失效（{err}）——请重新登录或重新导入该账号', { label, err: probe.error });
      handleAnomalyFlips([{ accountId: account.id, provider: account.provider, name: account.name || account.id, kind: 'dead', reason: probe.error }]).catch(() => {});
    } else {
      logger.warn('QUOTA-WATCH', '{label} 额度读取失败（{err}），稍后自动重试', { label, err: probe.error });
    }
  }
  return { total: accounts.length, ok: okCount, warn: warnCount, dead: deadCount, skipped };
}

export function startQuotaWatch() {
  if (qwWatchTimer) return;
  const tick = () => runQuotaWatchTick().catch((e) =>
    logger.warn('QUOTA-WATCH', '额度线探活失败:{err}', { err: e?.message || e }));
  qwWatchTimer = setInterval(tick, QUOTA_WATCH_INTERVAL_MS);
  qwWatchTimer.unref?.();
}

export function stopQuotaWatch() {
  if (qwWatchTimer) clearInterval(qwWatchTimer);
  qwWatchTimer = null;
}
