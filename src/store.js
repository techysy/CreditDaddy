/**
 * 本地账号存储 — 数据全部留在本机（参考 WorkDaddy 的数据边界原则）。
 *
 * 目录：$CREDITDADDY_HOME（兼容旧的 $QODERDADDY_HOME；默认 ~/.creditdaddy）
 *   accounts.json  账号列表（含 token，0600 权限）
 *   state.json     运行状态（签到完成日历等）
 * 项目曾名 QoderDaddy：默认目录不存在而 ~/.qoderdaddy 存在时，首次访问自动复制过来（旧目录保留）。
 *
 * 写入采用 原子写（临时文件 + rename），避免进程中断损坏数据。
 */

import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { PROVIDERS, productOf } from './constants.js';

let migrated = false;

/** 从旧版 ~/.qoderdaddy 复制数据到新目录（只在新目录尚不存在时执行一次） */
function migrateLegacyDir(target) {
  migrated = true;
  const legacy = path.join(os.homedir(), '.qoderdaddy');
  try {
    if (fsSync.existsSync(target) || !fsSync.existsSync(legacy)) return;
    fsSync.cpSync(legacy, target, { recursive: true, errorOnExist: false });
    fsSync.writeFileSync(path.join(target, 'MIGRATED_FROM_QODERDADDY'), new Date().toISOString());
  } catch {}
}

export function dataDir() {
  const explicit = process.env.CREDITDADDY_HOME || process.env.QODERDADDY_HOME;
  if (explicit) return explicit;
  const target = path.join(os.homedir(), '.creditdaddy');
  if (!migrated) migrateLegacyDir(target);
  return target;
}

const ACCOUNTS_FILE = () => path.join(dataDir(), 'accounts.json');
const STATE_FILE = () => path.join(dataDir(), 'state.json');
const SETTINGS_FILE = () => path.join(dataDir(), 'settings.json');

// ─── 账号凭据静态加密（纵深防御，2026-11-19 用户立项）───
// 形态：桌面壳启动时生成/恢复 32B 随机密钥（safeStorage/DPAPI 加密存 userData/secret.key，
// 明文只活在内存），经 setAccountsCipher() 注入本模块——壳与同进程 daemon 共享同一份模块
// 实例，写入方与读取方天然一致。CLI / NAS 后台实例没有密钥来源：读到密文信封按损坏处理
// 并明示（不静默清空），写侧保持明文（现状零回归）。
// 文件形状：明文 = JSON 数组（历史兼容）；密文 = { v:1, enc:'aes-256-gcm', rows:[{iv,tag,data}] }。
// 临时文件 .tmp 与 .bak 随主文件同形态——密钥丢失 = 数据不可恢复，所以密钥文件不清理、
// 注入失败宁可拒绝写也不回退明文（回退 = 用户以为还加密着）。
const ENC_FORMAT = 1;
let accountsCipher = null;   // { encrypt(plain)→cipher, decrypt(cipher)→plain } | null
export function setAccountsCipher(c) { accountsCipher = (c && typeof c.keyBytes === 'function') ? c : null; }
export function hasAccountsCipher() { return accountsCipher !== null; }

function sealAccounts(list) {
  if (!accountsCipher) return JSON.stringify(list, null, 2);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', accountsCipher.keyBytes(), iv);
  const data = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(list), 'utf8')), cipher.final()]);
  return JSON.stringify({ v: ENC_FORMAT, enc: 'aes-256-gcm', rows: [{ iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }] });
}

function unsealAccounts(raw) {
  const parsed = JSON.parse(raw);
  if (Array.isArray(parsed)) return parsed;                      // 历史明文：直接用
  if (parsed && parsed.enc === 'aes-256-gcm' && Array.isArray(parsed.rows)) {
    if (!accountsCipher) throw new Error('accounts.json 是加密形态但本进程没有解密密钥（桌面壳未注入）——请用桌面版启动，或先备份 accounts.json 后联系支持');
    const row = parsed.rows[0];
    const decipher = crypto.createDecipheriv('aes-256-gcm', accountsCipher.keyBytes(), Buffer.from(row.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(row.tag, 'base64'));
    const plain = Buffer.concat([decipher.update(Buffer.from(row.data, 'base64')), decipher.final()]).toString('utf8');
    const list = JSON.parse(plain);
    return Array.isArray(list) ? list : [];
  }
  throw new Error('accounts.json 形态无法识别（既非明文数组也非加密信封）');
}

async function ensureDir() {
  await fs.mkdir(dataDir(), { recursive: true, mode: 0o700 });
}

// Windows 上 rename 覆盖已有文件时，外部程序（杀软扫描、同步盘、另一守护进程）瞬时占用
// 会直接抛 EPERM/EBUSY/EACCES：先按递增间隔重试，仍失败则兜底直写目标（牺牲原子性换可用性）。
const RENAME_TRANSIENT = new Set(['EPERM', 'EBUSY', 'EACCES']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let renameImpl = null;
export function _setRenameForTests(fn) { renameImpl = fn || null; }

/** 原子写：临时文件 + rename（带故障重试与直写兜底） */
export async function atomicWrite(file, content, { retries = 6 } = {}) {
  const tmp = path.join(
    path.dirname(file),
    `.tmp-${path.basename(file)}-${crypto.randomBytes(4).toString('hex')}`
  );
  try {
    await fs.writeFile(tmp, content, { mode: 0o600 });
  } catch (e) {
    // 首写就失败（ENOSPC/EPERM）：清掉半截临时文件再上抛，否则数据目录里
    // 每次失败都多一个 .tmp-* 残骸
    await fs.unlink(tmp).catch(() => {});
    throw e;
  }
  const doRename = renameImpl || ((a, b) => fs.rename(a, b));
  let transientRetries = 0;
  try {
    for (let i = 0; i <= retries; i++) {
      try { await doRename(tmp, file); return; } catch (e) {
        if (!RENAME_TRANSIENT.has(e?.code)) throw e;   // 非占用类错误立即走兜底（如 EXDEV）
        transientRetries++;
        if (i < retries) await sleep(120 * (i + 1));
      }
    }
  } catch { /* 落入兜底 */ }
  // 兜底：读回临时文件直接覆盖写目标，并清理临时文件（避免 .tmp-* 残留）
  try {
    const data = await fs.readFile(tmp, 'utf8');
    await fs.writeFile(file, data, { mode: 0o600 });
  } finally {
    await fs.unlink(tmp).catch(() => {});
  }
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    // 主文件损坏/截断（断电半写、杀软抖动）时,写侧维护了一份同目录 .bak——先试它,
    // 不至于直接让守护起不来；仍失败才抛出原（保留报错方向,不静默重置）。
    if (e instanceof SyntaxError || e.name === 'SyntaxError') {
      const bak = file + '.bak';
      try {
        const bakText = await fs.readFile(bak, 'utf8');
        const parsed = JSON.parse(bakText);
        console.error('readJson: 主文件损坏,已用备份恢复 ' + bak);
        return parsed;
      } catch { /* 没有备份或备份同坏——按原错误上抛 */ }
    }
    throw new Error(`读取 ${file} 失败: ${e.message}`);
  }
}

// ─── 账号 ───

export async function loadAccounts() {
  // 密文信封不能走 readJson（会 JSON.parse 两次语义混淆）：直接读原文，空/缺失回落 []
  let raw = null;
  try { raw = await fs.readFile(ACCOUNTS_FILE(), 'utf8'); } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`读取 accounts.json 失败: ${e.message}`);
    return [];
  }
  if (!raw || !raw.trim()) return [];
  try {
    const list = unsealAccounts(raw);
    return Array.isArray(list) ? list : [];
  } catch (e) {
    // 主文件损坏/解密失败 → 试 .bak（同形态），都失败才抛
    try {
      const bakText = await fs.readFile(ACCOUNTS_FILE() + '.bak', 'utf8');
      const list = unsealAccounts(bakText);
      console.error('loadAccounts: 主文件损坏/解密失败,已用备份恢复 ' + ACCOUNTS_FILE() + '.bak');
      return Array.isArray(list) ? list : [];
    } catch { throw new Error(`读取 accounts.json 失败: ${e.message}`); }
  }
}

export async function saveAccounts(accounts) {
  await ensureDir();
  const file = ACCOUNTS_FILE();
  const bak = file + '.bak';
  try {
    // 只有当已有账号文件存在且非空时才建立/更新 .bak 备份（形态随主文件——密文环境里
    // 备份同样是密文，不因备份产生第二份明文）
    const existing = await fs.readFile(file, 'utf8').catch(() => null);
    if (existing && existing.trim().length > 2) {
      await atomicWrite(bak, existing);
    }
  } catch {}
  await atomicWrite(file, sealAccounts(accounts));
}

// 进程内串行队列：所有「读-改-写」都经由 withAccounts，避免并发请求互相覆盖
let accountsQueue = Promise.resolve();

/**
 * 串行地读取 → 修改 → 保存账号列表。fn 可直接修改传入的数组（或返回新数组），
 * 返回 fn 的结果。fn 内不要做网络请求，以免长时间占住队列。
 */
export function withAccounts(fn) {
  const run = accountsQueue.then(async () => {
    const accounts = await loadAccounts();
    const result = await fn(accounts);
    await saveAccounts(accounts);
    return result;
  });
  accountsQueue = run.catch(() => {});
  return run;
}

export function newId() {
  return crypto.randomUUID();
}

const optStr = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** 过期时间统一成 ISO 字符串（接受 ISO / 秒 / 毫秒） */
export function normalizeExpiry(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : /^\d+$/.test(String(v)) ? Number(v) : NaN;
  const d = Number.isFinite(n) ? new Date(n < 1e12 ? n * 1000 : n) : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * 校验并构造账号记录（不含重复检查，由调用方负责）。
 * 可选元数据：uid / email / refreshToken / expiresAt / source / meta（产品相关的非通用字段，如 WorkBuddy 会话信息）
 */
export function normalizeAccountInput({ name, provider, token, uid, email, refreshToken, expiresAt, source, meta }) {
  if (!PROVIDERS.includes(provider)) {
    throw new Error(`provider 必须是 ${PROVIDERS.join(' 或 ')}`);
  }
  const trimmed = String(token || '').trim();
  if (!trimmed) throw new Error('token 不能为空');
  return {
    id: newId(),
    name: String(name || '').trim() || null,
    provider,
    token: trimmed,
    uid: optStr(uid),
    email: optStr(email),
    refreshToken: optStr(refreshToken),
    expiresAt: normalizeExpiry(expiresAt),
    source: optStr(source) || 'manual',
    meta: meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {},
    createdAt: new Date().toISOString(),
    lastCheckin: null,
    lastResult: null,
  };
}

/** 相同 provider 下 token 相同、或 uid 相同（同一用户换了新 token）视为同一账号 */
export function findDuplicate(accounts, provider, token, uid = null) {
  const t = String(token || '').trim();
  return accounts.find((a) => a.provider === provider && (a.token === t || (uid && a.uid && a.uid === uid)));
}

export function maskToken(token) {
  if (typeof token !== 'string' || token.length < 12) return '***';
  return `${token.slice(0, 6)}...${token.slice(-4)}`;
}

const maskPhone = (p) => (typeof p === 'string' && p.length >= 7 ? p.slice(0, 3) + '****' + p.slice(-4) : null);

export function zcodeFlavor(meta) {
  if (!meta) return null;
  const lp = meta.loginProvider;
  const c = meta.credentials || {};
  const keys = Object.keys(c);

  // 1. ZCode 4.0 官方国内版（zai_cn）
  const isZaiCn = lp === 'zai_cn' || lp === 'zcode-zai-cn' || lp === 'zcode-zai_cn'
    || c['oauth:active_provider'] === 'zai_cn'
    || Boolean(c['oauth:zai_cn:access_token'])
    || keys.some((k) => k.startsWith('oauth:zai_cn:'));

  if (isZaiCn) {
    const hasLinkedBigModel = Boolean(meta.linkedBigModel || c['oauth:linked_bigmodel']);
    return hasLinkedBigModel ? 'zai_cn_linked' : 'zai_cn';
  }

  // 2. 国际版 Z.ai vs 国内版 BigModel vs 双登录 (旧版)
  const hasZai = Boolean(c['oauth:zai:access_token'] || lp === 'zai' || lp === 'zcode-zai' || c['oauth:active_provider'] === 'zai' || keys.some((k) => k.startsWith('oauth:zai:')));
  const hasBig = Boolean(c['oauth:bigmodel:access_token'] || lp === 'bigmodel' || lp === 'zcode-bigmodel' || c['oauth:active_provider'] === 'bigmodel' || keys.some((k) => k.startsWith('oauth:bigmodel:')));

  return hasZai && hasBig ? 'both' : hasZai ? 'zai' : hasBig ? 'bigmodel' : null;
}

/**
 * ZCode 4.0 凭据指纹：4.0 客户端把凭据改成 OS Keyring 主密钥加密的 `enc:v2:os:<指纹>:…`
 * （3.x 及更早是 `enc:v1:`）。凭据里出现任何一枚 enc:v2:os 密文 → 这份快照来自 4.0 客户端。
 * 与 flavor 正交：4.0 上同样能登 Z.ai 国际 / BigModel 渠道，所以单独一个布尔，供面板打「4.0」标签。
 */
export function zcodeV4(meta) {
  const c = meta?.credentials;
  if (!c || typeof c !== 'object') return false;
  return Object.values(c).some((v) => typeof v === 'string' && v.startsWith('enc:v2:os:'));
}

/** 对外输出的脱敏账号视图 */
export function publicAccount(a) {
  const meta = a.meta || {};
  return {
    id: a.id,
    name: a.name,
    provider: a.provider,
    product: productOf(a.provider),
    tokenMasked: maskToken(a.token),
    isPat: typeof a.token === 'string' && a.token.startsWith('pt-'),
    uid: a.uid || null,
    email: a.email || null,
    expiresAt: a.expiresAt || null,
    // River AI 的 WorkOS 短期 accessToken 存在 expiresAt，真正续期凭据在 meta.workosSession / cookieSiteSession，
    // 未并入 hasRefreshToken 会让前端把几小时有效的 accessToken 当成死期，在「需要处理」里误报「过期」。
    hasRefreshToken: Boolean(
      a.refreshToken
      || (a.provider === 'river' && (meta.workosSession?.refreshToken || meta.workosSession?.cookie || meta.cookieSiteSession?.cookie))
    ),
    source: a.source || 'manual',
    phone: maskPhone(meta.phone),
    domain: meta.domain || null,
    flavor: a.provider === 'zcode' ? zcodeFlavor(meta) : null,
    // ZCode 4.0 凭据（enc:v2:os 加密）→ 面板在渠道徽章旁再打一枚「4.0」标签
    zcodeV4: a.provider === 'zcode' ? zcodeV4(meta) : false,
    // Qoder 网页会话新鲜度（10Router issue #44）：只回时间戳、绝不回 Cookie。
    // 10Router 的「套餐内 Credits」明细依赖导出的这份会话；面板据此在
    // 导出/同步缺会话或明显过期的 Qoder 账号时给出提示。
    qoderWebCapturedAt: String(a.provider).startsWith('qoder')
      ? (meta.qoderWebSession?.capturedAt || null)
      : null,
    // 网页会话失效标记（保活监视每日探测，probeWebSession 拒绝即判死）——
    // 只回布尔与时间、绝不回 Cookie。面板徽章据此从「过期」升级为「已失效」。
    qoderWebDead: String(a.provider).startsWith('qoder')
      ? (meta.qoderWebDead?.at || null)
      : null,
    codebuddyIdeFlavor: meta.codebuddyIdeFlavor || null,
    // Antigravity 计划档位（Pro / Ultra / Pro · Trial / Free 等，loadCodeAssist 解析后落 meta）：
    // agTier 为官方完整名（title 悬停 / 向后兼容），agPlanLabel 为徽标短文案，agIsTrial 标试用态。
    agTier: a.provider === 'antigravity' ? (meta.tier || null) : null,
    agPlanLabel: a.provider === 'antigravity' ? (meta.planLabel || null) : null,
    agTierId: a.provider === 'antigravity' ? (meta.tierId || null) : null,
    agIsTrial: a.provider === 'antigravity' ? Boolean(meta.isTrial) : false,
    // qwenwork 凭据是否已绑定本机客户端快照路径（本机导入的账号、被 daemon RT 轮换同步
    // 归化的浏览器账号都有）：面板据此区分「客户端 / 浏览器」来源徽章——浏览器添加但
    // 凭据已归化到客户端的，不再标「浏览器」（2026-11-23 用户反馈）。只回布尔不回路径。
    qwenworkAuthFile: String(a.provider).startsWith('qwenwork') ? Boolean(meta.qwenworkAuthFile) : null,
    // Loomy 2.0 网页会话标识（仅返回布尔，绝不下发 Cookie 明文）：用于面板判断能否切入 Loomy 2.0 客户端
    hasLoomyWebSession: a.provider === 'loomy' ? Boolean(meta.loomyWebSession?.cookie) : null,
    // 探活灯三态（后台配额推送 + 额度线探活轮共用 meta.lastProbe）：只回 ok/status/error/at，
    // 绝不回凭据。产品卡据此在面板关过之后一打开也能看到「凭据失效」红点，不再静默冻住。
    lastProbe: meta.lastProbe && typeof meta.lastProbe === 'object'
      ? { ok: Boolean(meta.lastProbe.ok), status: meta.lastProbe.status, error: meta.lastProbe.error || null, at: meta.lastProbe.at || null }
      : null,
    // 办公小浣熊上游「今日已领」权威状态（setting_info.daily_point_claim，额度轮顺带落库）：
    // 只回状态/业务日/积分数三个标量，绝不回凭据。面板徽章优先按它判定——本地签到记忆
    // 看不到用户在官网手动领的那次（2026-12-25 反馈「已登录状态没有识别、立即签到不说已签到」）。
    xhxClaim: a.provider === 'xiaohuanxiong' && meta.xhxClaim && typeof meta.xhxClaim === 'object'
      ? { status: meta.xhxClaim.status || null, businessDate: meta.xhxClaim.businessDate || null, points: Number.isFinite(Number(meta.xhxClaim.points)) ? Number(meta.xhxClaim.points) : null, at: meta.xhxClaim.at || null }
      : null,
    // Loomy 上游「今日已领」权威状态（auth/points-summary.dailyCheckIn，同 xhxClaim 口径）：
    // 手动在 Loomy 客户端过验领取后刷新积分即自动翻绿并清除「待人工验证」。
    loomyClaim: a.provider === 'loomy' && meta.loomyClaim && typeof meta.loomyClaim === 'object'
      ? { status: meta.loomyClaim.status || null, businessDate: meta.loomyClaim.businessDate || null, points: Number.isFinite(Number(meta.loomyClaim.points)) ? Number(meta.loomyClaim.points) : null, at: meta.loomyClaim.at || null }
      : null,
    canSwitch: Boolean(
      meta.session?.account ||
      meta.credentials ||
      meta.qoderAuth ||
      meta.qwenworkAuth ||
      meta.codebuddyIdeFlavor ||
      (a.provider.startsWith('workbuddy') && Boolean(a.token)) ||
      a.provider === 'catpaw' ||
      a.provider === 'trae' ||
      a.provider === 'trae-intl' ||
      a.provider === 'loomy' ||
      a.provider === 'dumate' ||
      String(a.provider).startsWith('qwenwork')
    ),
    canSwitchWorkbuddyClient: Boolean(meta.session?.account || (a.provider.startsWith('workbuddy') && Boolean(a.token))),
    canSwitchCodebuddyIde: Boolean(a.provider.startsWith('workbuddy') && Boolean(a.token)),
    verified: a.verified ?? null,
    createdAt: a.createdAt,
    lastCheckin: a.lastCheckin,
    lastResult: a.lastResult || null,
  };
}

// ─── 面板设置（访问密码等；密码只存数据目录 settings.json，永不通过接口回显） ───

export async function loadSettings() {
  const s = await readJson(SETTINGS_FILE(), {});
  return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
}

// 与 accountsQueue 同样的串行队列：saveSettings 内部是「读 → 合并 → 写」三步，
// 不串行的话两个并发写（面板改密码 + 网关切局域网）会各自基于旧快照落盘，互相覆盖。
let settingsQueue = Promise.resolve();

/** 合并写入设置并返回合并后的完整对象（原子写，串行执行） */
export function saveSettings(patch) {
  const run = settingsQueue.then(async () => {
    await ensureDir();
    const next = Object.assign(await loadSettings(), patch);
    await atomicWrite(SETTINGS_FILE(), JSON.stringify(next, null, 2));
    return next;
  });
  settingsQueue = run.catch(() => {});
  return run;
}

/**
 * 串行地读取 → 修改 settings.json。fn 直接改传入对象即可，返回 fn 的结果。
 * 只用于「读出来算一算再写回去」的调用方（单次 saveSettings 已经是原子的）。
 * 锁顺序：先 accountsQueue 再 settingsQueue，禁止反向嵌套，否则会死锁。
 */
export function withSettings(fn) {
  const run = settingsQueue.then(async () => {
    await ensureDir();
    const settings = await loadSettings();
    const result = await fn(settings);
    await atomicWrite(SETTINGS_FILE(), JSON.stringify(settings, null, 2));
    return result;
  });
  settingsQueue = run.catch(() => {});
  return run;
}

// ─── 运行状态（签到日历） ───

export async function loadState() {
  const s = await readJson(STATE_FILE(), {});
  return s && typeof s === 'object' ? s : {};
}

export async function saveState(state) {
  await ensureDir();
  await atomicWrite(STATE_FILE(), JSON.stringify(state, null, 2));
}

// state.json 有多个互不相干的写入方（签到轮写 qoderDailyDone / deviceClaim，
// 网关写 zcodeGatewayExhausted），各自「读 → 改几个键 → 写回」会丢更新：
// 签到轮拿旧快照落盘，就把网关刚写的耗尽打标抹掉了。与 settings 共用一个队列。
let stateQueue = Promise.resolve();

/** 串行地读取 → 修改 → 保存运行状态；fn 直接改传入对象即可，返回 fn 的结果。 */
export function withState(fn) {
  const run = stateQueue.then(async () => {
    await ensureDir();
    const state = await loadState();
    const result = await fn(state);
    await atomicWrite(STATE_FILE(), JSON.stringify(state, null, 2));
    return result;
  });
  stateQueue = run.catch(() => {});
  return run;
}

// 导入 / 导出（含 10router 互通）见 transfer.js
