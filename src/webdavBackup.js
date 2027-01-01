/**
 * WebDAV 备份 / 恢复 — 参考 FlClash 的备份方案（FlClash/lib/providers/actions/backup.dart）：
 * 数据目录的 accounts / settings / state 打包成加密信封上传到 WebDAV，多平台下载恢复。
 *
 * 信封复用 transfer.js 的 10router 迁移加密格式（scrypt + AES-256-GCM，口令必填）——
 * accounts 含 token，和文件导出一样绝不落明文到远端。恢复走 parseImport → importAccounts
 * 的既有合并逻辑（token/uid 去重，同账号续期不重复建行）。
 *
 * 配置存 settings.json 的 webdav 键 { url, user, password, fileName, lastBackupAt }。
 * settings.json 只在本机数据目录（0600），与 FlClash 把 DAVProps 存本地偏好同一信任边界。
 * 恢复时只回传可迁移设置的白名单——panelKey / clientInstallDirs / webdav 配置本身是
 * 本机属性，不随备份流动。
 */

import { DavTransport, DavError, assertDavUrlAllowed } from './webdav.js';
import { sealTransfer, openTransfer, parseImport, TransferError, buildExportPayload, EXPORT_FORMAT, MIN_PASSPHRASE_LEN } from './transfer.js';
import { importAccounts } from './accounts.js';
import { loadAccounts, loadSettings, saveSettings, withSettings, loadState, withState } from './store.js';
import { normalizeLocale } from './i18n.js';
import { normalizeAutoCheckinExcludedProducts } from './constants.js';
import { logger } from './logger.js';

export const BACKUP_FORMAT = 'creditdaddy-backup';
export const BACKUP_VERSION = 1;
export const DEFAULT_FILE_NAME = 'creditdaddy-backup.json';
export const BACKUP_DIR = 'creditdaddy';

/** 随备份迁移的设置白名单（本机属性如 panelKey / clientInstallDirs / webdav 配置不迁移） */
const TRANSFERABLE_SETTINGS = ['locale', 'autoCheckin', 'checkinIntervalMin', 'autoCheckinExcludedProducts', 'updateSilentDownload', 'autoclawInviteDefault'];
/** state.json 里按账号 ID 索引的顶层表；deviceClaim.accountId 与 doubaoRiskBlocked.accounts 另按各自形状重绑 */
const ACCOUNT_KEYED_STATE_MAPS = new Set(['qoderDailyDone', 'zcodeGatewayExhausted']);

function mapGet(root, dotted) {
  let cur = root;
  for (const key of dotted.split('.')) {
    if (!cur || typeof cur !== 'object') return null;
    cur = cur[key];
  }
  return cur && typeof cur === 'object' && !Array.isArray(cur) ? cur : null;
}

function mapSet(root, dotted, value) {
  const keys = dotted.split('.');
  let cur = root;
  for (const key of keys.slice(0, -1)) {
    if (!cur[key] || typeof cur[key] !== 'object') cur[key] = {};
    cur = cur[key];
  }
  cur[keys[keys.length - 1]] = value;
}


export class WebdavError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

export function normalizeFileName(name) {
  const s = String(name || '').trim().replace(/[/\\]/g, '').replace(/^\.+/, '');
  return s || DEFAULT_FILE_NAME;
}

export const AUTO_BACKUP_MODES = ['off', 'daily', 'weekly'];
const AUTO_BACKUP_INTERVAL_MS = {
  daily: 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
};

function normalizeWebdavConfig(w) {
  const src = w && typeof w === 'object' ? w : {};
  const autoBackup = AUTO_BACKUP_MODES.includes(src.autoBackup) ? src.autoBackup : 'off';
  return {
    url: typeof src.url === 'string' ? src.url.trim() : '',
    user: typeof src.user === 'string' ? src.user : '',
    password: typeof src.password === 'string' ? src.password : '',
    fileName: normalizeFileName(src.fileName),
    lastBackupAt: typeof src.lastBackupAt === 'string' ? src.lastBackupAt : null,
    autoBackup,
    autoBackupPassword: typeof src.autoBackupPassword === 'string' ? src.autoBackupPassword : '',
    autoBackupNextAt: typeof src.autoBackupNextAt === 'string' ? src.autoBackupNextAt : null,
    autoBackupLastError: typeof src.autoBackupLastError === 'string' ? src.autoBackupLastError : null,
  };
}

/** 读配置（不含 lastBackupAt 等运行时字段的校验） */
export async function loadWebdavConfig() {
  const s = await loadSettings();
  return normalizeWebdavConfig(s.webdav);
}

/**
 * 保存配置。patch.password 为 undefined = 不修改已有口令；null/空串 = 清除。
 * patch.autoBackup 为 'off' | 'daily' | 'weekly'；开启时须有 >=8 位加密口令（新传或已存），
 * 关闭时同步清空 autoBackupPassword 与调度时间。返回脱敏视图（绝不回显任何口令）。
 */
export async function saveWebdavConfig(patch = {}) {
  return withSettings((settings) => {
    const cur = normalizeWebdavConfig(settings.webdav);
    const next = {
      url: patch.url !== undefined ? String(patch.url).trim() : cur.url,
      user: patch.user !== undefined ? String(patch.user).trim() : cur.user,
      password: cur.password,
      fileName: patch.fileName !== undefined ? normalizeFileName(patch.fileName) : cur.fileName,
      lastBackupAt: cur.lastBackupAt,
      autoBackup: cur.autoBackup,
      autoBackupPassword: cur.autoBackupPassword,
      autoBackupNextAt: cur.autoBackupNextAt,
      autoBackupLastError: cur.autoBackupLastError,
    };
    if (patch.password !== undefined) {
      next.password = patch.password ? String(patch.password) : '';
    }
    if (patch.autoBackup !== undefined) {
      if (!AUTO_BACKUP_MODES.includes(patch.autoBackup)) {
        throw new WebdavError('BAD_AUTO_BACKUP', '自动备份周期无效（仅支持 off / daily / weekly）');
      }
      next.autoBackup = patch.autoBackup;
    }
    if (patch.autoBackupPassword !== undefined) {
      next.autoBackupPassword = patch.autoBackupPassword ? String(patch.autoBackupPassword) : '';
    }
    if (next.autoBackup === 'off') {
      next.autoBackupPassword = '';
      next.autoBackupNextAt = null;
      next.autoBackupLastError = null;
    } else {
      if (!next.url) {
        throw new WebdavError('NOT_CONFIGURED', '开启自动备份前请先配置 WebDAV 连接地址');
      }
      if (!next.autoBackupPassword || next.autoBackupPassword.length < MIN_PASSPHRASE_LEN) {
        throw new WebdavError('PASSWORD_REQUIRED', '开启自动备份必须设置加密口令（至少 8 位）');
      }
      if ((patch.autoBackup !== undefined && patch.autoBackup !== cur.autoBackup) || !next.autoBackupNextAt) {
        next.autoBackupNextAt = new Date(Date.now() + AUTO_BACKUP_INTERVAL_MS[next.autoBackup]).toISOString();
        next.autoBackupLastError = null;
      }
    }
    if (next.url) {
      let parsed;
      try { parsed = new URL(next.url); } catch { throw new WebdavError('BAD_URL', 'WebDAV 地址不是合法 URL'); }
      if (!/^https?:$/.test(parsed.protocol)) throw new WebdavError('BAD_URL', 'WebDAV 地址必须是 http(s) URL');
      // SSRF 闸与传输层同口径（webdav.js）：保存时就拒，别等测试连接 / 备份才报错
      try { assertDavUrlAllowed(parsed); } catch (e) { throw new WebdavError('BAD_URL', e.message); }
      // URL 里内嵌的 user:pass 会被 GET /api/webdav 原样回显，和「口令只回 hasPassword」冲突；
      // 统一折进独立的 user/password 字段，再以干净 URL 保存。
      if (parsed.username || parsed.password) {
        // 非法百分号编码（https://%zz@host/）会让 decodeURIComponent 抛 URIError，
        // 不在 WebdavError 口径里、路由只能回 500——按 BAD_URL 报 400。
        // 两项都解一遍：已有 user/password 时原本会跳过解码，畸形编码就被悄悄吞掉了。
        let embeddedUser;
        let embeddedPassword;
        try {
          embeddedUser = decodeURIComponent(parsed.username);
          embeddedPassword = decodeURIComponent(parsed.password);
        } catch {
          throw new WebdavError('BAD_URL', 'WebDAV 地址里的用户名或口令不是合法的百分号编码');
        }
        if (!next.user) next.user = embeddedUser;
        if (!next.password) next.password = embeddedPassword;
        parsed.username = '';
        parsed.password = '';
        next.url = parsed.toString();
      }
    }
    settings.webdav = next;
    return publicWebdavConfig(next);
  });
}

/** 对外（面板）脱敏视图：所有口令只回布尔 */
export function publicWebdavConfig(w) {
  return {
    url: w.url || '',
    user: w.user || '',
    hasPassword: Boolean(w.password),
    fileName: w.fileName,
    lastBackupAt: w.lastBackupAt || null,
    autoBackup: AUTO_BACKUP_MODES.includes(w.autoBackup) ? w.autoBackup : 'off',
    hasAutoPassword: Boolean(w.autoBackupPassword),
    autoBackupNextAt: w.autoBackupNextAt || null,
    autoBackupLastError: w.autoBackupLastError || null,
  };
}

function requireConfig(cfg) {
  if (!cfg.url) throw new WebdavError('NOT_CONFIGURED', '尚未配置 WebDAV 地址');
  return cfg;
}

function transportOf(cfg) {
  try {
    return new DavTransport(cfg);
  } catch (e) {
    throw new WebdavError('BAD_URL', e.message);
  }
}

/** 远端备份文件路径：/<creditdaddy>/<fileName>（与 FlClash root/backupFile 同构） */
function remotePath(cfg) {
  return `${BACKUP_DIR}/${cfg.fileName}`;
}

/**
 * 构造备份载荷：账号走与文件导出相同的净化，剥掉 Trae 本机私钥 / AutoClaw 轮换 RT 等
 * 不可跨机复制的凭据；token / 网页会话 / 设备号仍保留，恢复端 parseImport 能原样接住。
 */
export async function buildBackupPayload() {
  const [accounts, settings, state] = await Promise.all([loadAccounts(), loadSettings(), loadState()]);
  const transferable = {};
  for (const k of TRANSFERABLE_SETTINGS) {
    if (settings[k] !== undefined) transferable[k] = settings[k];
  }
  // 导出净化会剥掉 id，但 state 里签到/网关/风控标记都以账号 ID 为键；
  // 备份行补一个仅本格式识别的 id，恢复时才能把旧 ID 的标记重绑到本机新 ID。
  // 同时把 psd 里的设备号/网页会话还原成 meta——本机导出给 10R 用的 psd 字段，
  // CD 自己的 parseImport 只捡网页会话，Trae 设备号要手动回填，否则跨机恢复丢真机号。
  const clean = buildExportPayload(accounts).accounts;
  const rows = clean.map((row) => {
    const orig = accounts.find((a) => a.provider === row.provider && a.token === row.token);
    const meta = { ...(row.meta || {}) };
    const psd = row.providerSpecificData || {};
    if (!meta.traeDevice && psd.creditDaddyTraeDevice?.deviceId) {
      meta.traeDevice = { deviceId: psd.creditDaddyTraeDevice.deviceId, ...(psd.creditDaddyTraeDevice.machineId ? { machineId: psd.creditDaddyTraeDevice.machineId } : {}) };
    }
    return { ...row, id: orig?.id || null, ...(Object.keys(meta).length ? { meta } : {}) };
  });
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    accounts: rows,
    settings: transferable,
    state: state && typeof state === 'object' ? state : {},
  };
}

/** 与 PUT /api/settings 同口径校验白名单字段；全部通过后才允许写盘（避免半截状态）。 */
function validateTransferableSettings(s) {
  const out = {};
  if (s.locale !== undefined) out.locale = normalizeLocale(s.locale);
  if (typeof s.autoCheckin === 'boolean') out.autoCheckin = s.autoCheckin;
  else if (s.autoCheckin !== undefined) throw new WebdavError('BAD_SETTINGS', '备份里的 autoCheckin 格式不对');
  if (s.checkinIntervalMin !== undefined) {
    const n = Math.max(15, Math.min(1440, Number(s.checkinIntervalMin) || 120));
    out.checkinIntervalMin = n;
  }
  if (s.autoCheckinExcludedProducts !== undefined) {
    if (!Array.isArray(s.autoCheckinExcludedProducts)) throw new WebdavError('BAD_SETTINGS', '备份里的 autoCheckinExcludedProducts 格式不对');
    out.autoCheckinExcludedProducts = normalizeAutoCheckinExcludedProducts(s.autoCheckinExcludedProducts);
  }
  if (typeof s.updateSilentDownload === 'boolean') out.updateSilentDownload = s.updateSilentDownload;
  else if (s.updateSilentDownload !== undefined) throw new WebdavError('BAD_SETTINGS', '备份里的 updateSilentDownload 格式不对');
  if (s.autoclawInviteDefault !== undefined) {
    const v = String(s.autoclawInviteDefault ?? '').trim();
    if (v && !/^[A-Za-z0-9-]{2,32}$/.test(v)) throw new WebdavError('BAD_SETTINGS', '备份里的邀请码预填格式不对');
    out.autoclawInviteDefault = v;
  }
  return out;
}

/** 同一账号的匹配口径：先按备份行携带的原 ID（本机恢复），再按 provider + token / uid（跨机恢复）。 */
function findAccount(list, item) {
  if (!item || !item.provider) return null;
  const token = String(item.token || '').trim();
  const uid = item.uid || null;
  return list.find((a) => item.id && a.id === item.id)
    || list.find((a) => a.provider === item.provider && (a.token === token || (uid && a.uid && a.uid === uid)))
    || null;
}

/**
 * 应用备份载荷：账号走 parseImport → importAccounts（去重合并），设置按白名单校验后合并，
 * state 按账号 ID 重绑后写入（新机器导入会生成新 ID，旧 ID 的签到/网关/风控标记必须跟过去）。
 * 与导出备份互通：creditdaddy-accounts（含更名前的 qoderdaddy）迁移文件也能恢复——
 * 这类文件只带账号，设置 / 状态按不存在处理。
 */
const OWN_BACKUP_FORMATS = new Set([BACKUP_FORMAT, EXPORT_FORMAT, 'qoderdaddy-accounts']);

export async function applyBackup(payload) {
  if (!payload || !OWN_BACKUP_FORMATS.has(payload.format)) {
    throw new WebdavError('BAD_FORMAT', '不是 CreditDaddy 备份文件（format 不符）');
  }
  const full = payload.format === BACKUP_FORMAT;
  if (full && payload.version !== BACKUP_VERSION) {
    throw new WebdavError('BAD_VERSION', `不支持的备份版本 ${payload.version}`);
  }
  if (!Array.isArray(payload.accounts)) {
    throw new WebdavError('BAD_FORMAT', '备份文件缺少账号列表');
  }
  const s = full && payload.settings && typeof payload.settings === 'object' ? payload.settings : {};
  const patch = full ? validateTransferableSettings(s) : {};       // 先校验，失败时一个字节都不写
  const before = await loadAccounts();
  const parsed = parseImport(payload.accounts, {});
  // parseImport 会重建账号行并丢掉 id，所以旧 ID 必须从原始备份行取。
  // 它还会丢掉 provider 不认识 / token 为空的行（如已下架的 croli），返回的是过滤后的
  // 数组——按下标配对会在有行被跳过时整体错位（旧 ID 绑到后面账号的新 ID 上，签到日历 /
  // 风控计数张冠李戴且不报错），所以按 provider + token / uid 反查对应行。
  const idMap = new Map();
  const r = await importAccounts(parsed.accounts);
  const after = await loadAccounts();
  for (const raw of payload.accounts) {
    if (!raw?.id) continue;
    const item = findAccount(parsed.accounts, raw);
    if (!item) continue;
    const oldOne = findAccount(before, { ...raw, id: raw.id });
    const newOne = findAccount(after, item) || oldOne;
    if (newOne && raw.id !== newOne.id) idMap.set(raw.id, newOne.id);
  }

  if (Object.keys(patch).length) await saveSettings(patch);
  const stateRestored = full && payload.state && typeof payload.state === 'object' && Object.keys(payload.state).length > 0;
  if (stateRestored) {
    // 走队列合并：state.json 还有签到轮/网关等写入方，不能整份覆盖（store.js:390）。
    await withState((fresh) => {
      for (const key of Object.keys(payload.state)) {
        if (key === 'deviceClaim') {
          const claim = payload.state.deviceClaim;
          if (claim && typeof claim === 'object' && claim.accountId && idMap.has(claim.accountId)) {
            fresh.deviceClaim = { ...claim, accountId: idMap.get(claim.accountId) };
          } else if (fresh.deviceClaim === undefined) fresh.deviceClaim = claim;
          continue;
        }
        if (key === 'doubaoRiskBlocked') {
          const backup = payload.state.doubaoRiskBlocked;
          if (backup && typeof backup === 'object' && backup.accounts && typeof backup.accounts === 'object') {
            const accounts = { ...(mapGet(fresh, 'doubaoRiskBlocked.accounts') || {}) };
            for (const [oldId, value] of Object.entries(backup.accounts)) {
              const newId = idMap.get(oldId) || oldId;
              if (newId === oldId) {
                if (accounts[oldId] === undefined) accounts[oldId] = value;
              } else {
                if (accounts[newId] === undefined) accounts[newId] = value;
                delete accounts[oldId];
              }
            }
            mapSet(fresh, 'doubaoRiskBlocked.accounts', accounts);
            if (fresh.doubaoRiskBlocked?.day === undefined) mapSet(fresh, 'doubaoRiskBlocked.day', backup.day);
            if (fresh.doubaoRiskBlocked?.at === undefined) mapSet(fresh, 'doubaoRiskBlocked.at', backup.at);
          } else if (fresh.doubaoRiskBlocked === undefined) fresh.doubaoRiskBlocked = backup;
          continue;
        }
        if (!ACCOUNT_KEYED_STATE_MAPS.has(key) || typeof payload.state[key] !== 'object' || Array.isArray(payload.state[key])) {
          if (fresh[key] === undefined) fresh[key] = payload.state[key];
          continue;
        }
        const map = mapGet(payload.state, key) || {};
        const merged = { ...(mapGet(fresh, key) || {}) };
        for (const [oldId, value] of Object.entries(map)) {
          const newId = idMap.get(oldId) || oldId;
          if (newId === oldId) {
            if (merged[oldId] === undefined) merged[oldId] = value;
          } else {
            if (merged[newId] === undefined) merged[newId] = value;
            delete merged[oldId];
          }
        }
        mapSet(fresh, key, merged);
      }
    });
  }
  logger.info('DAEMON', 'WebDAV 恢复完成:新增 {added},续期 {updated},跳过 {skipped},设置 {settings},状态 {state}', {
    added: r.added, updated: r.updated, skipped: r.skipped,
    settings: Object.keys(patch).length, state: stateRestored ? 'yes' : 'no',
  });
  return {
    added: r.added, updated: r.updated, skipped: r.skipped,
    settingsRestored: Object.keys(patch).length,
    stateRestored: Boolean(stateRestored),
    ...(patch.locale ? { locale: patch.locale } : {}),
  };
}

/** 备份：构建载荷 → 加密信封 → MKCOL 建目录 → PUT 上传；成功后记 lastBackupAt */
export async function backupToWebdav({ password } = {}) {
  if (typeof password !== 'string' || password.length < MIN_PASSPHRASE_LEN) {
    throw new WebdavError('PASSWORD_REQUIRED', '备份必须设置加密口令（至少 8 位）');
  }
  const cfg = requireConfig(await loadWebdavConfig());
  const t = transportOf(cfg);
  const payload = await buildBackupPayload();
  if (!payload.accounts.length) {
    throw new WebdavError('EMPTY', '没有账号可备份');
  }
  const blob = sealTransfer(payload, password);
  const bytes = Buffer.from(JSON.stringify(blob), 'utf8');
  const path = remotePath(cfg);
  await t.mkcol(BACKUP_DIR);
  await t.put(path, bytes);
  const lastBackupAt = new Date().toISOString();
  // 上传可能耗时数分钟（最大 180s），绝不能用上传前的旧快照整对象回写 settings.webdav，
  // 否则上传期间用户关闭自动备份（清空口令）或修改地址/密码会被旧快照覆盖（「已删口令复活」）。
  await withSettings((settings) => {
    const cur = settings.webdav && typeof settings.webdav === 'object' ? settings.webdav : {};
    const sameTarget = (typeof cur.url === 'string' ? cur.url.trim() : '') === cfg.url
      && normalizeFileName(cur.fileName) === cfg.fileName;
    if (!sameTarget) return;
    settings.webdav = { ...cur, lastBackupAt };
  });
  logger.info('DAEMON', 'WebDAV 备份完成:{path}({n} 个账号,{size} 字节)', { path, n: payload.accounts.length, size: bytes.length });
  return { path, accounts: payload.accounts.length, bytes: bytes.length, lastBackupAt };
}

/** 恢复：GET 下载 → 解密信封 → 应用（账号合并导入 + 设置 + 状态） */
export async function restoreFromWebdav({ password } = {}) {
  if (!password) throw new WebdavError('NEED_PASSWORD', '备份文件已加密，请输入备份时设置的口令');
  const cfg = requireConfig(await loadWebdavConfig());
  const t = transportOf(cfg);
  const path = remotePath(cfg);
  let bytes;
  try {
    bytes = await t.get(path);
  } catch (e) {
    if (e instanceof DavError && e.statusCode === 404) {
      throw new WebdavError('NOT_FOUND', `远端不存在备份文件 ${path}`);
    }
    throw e;
  }
  let blob;
  try {
    blob = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new WebdavError('BAD_FILE', '远端文件不是合法的备份（JSON 解析失败）');
  }
  let payload;
  try {
    payload = openTransfer(blob, password);
  } catch (e) {
    if (e instanceof TransferError) throw new WebdavError(e.code, e.message);
    throw e;
  }
  return applyBackup(payload);
}

/** 测试连接：OPTIONS 探活（不改任何数据） */
export async function testWebdav() {
  const cfg = requireConfig(await loadWebdavConfig());
  const t = transportOf(cfg);
  await t.options('/');
  return true;
}

// ─── WebDAV 定时自动备份（仅在用户主动开启并本机保存加密口令时运行） ───
let autoBackupTimer = null;
let autoBackupRunning = false;

export function clearWebdavAutoBackupTimer() {
  if (autoBackupTimer) {
    clearTimeout(autoBackupTimer);
    autoBackupTimer = null;
  }
}

async function runScheduledWebdavBackup() {
  if (autoBackupRunning) return;
  autoBackupRunning = true;
  try {
    const cfg = await loadWebdavConfig();
    if (cfg.autoBackup === 'off' || !cfg.url || !cfg.autoBackupPassword) return;
    await backupToWebdav({ password: cfg.autoBackupPassword });
    await withSettings((settings) => {
      const cur = normalizeWebdavConfig(settings.webdav);
      if (cur.autoBackup === 'off' || !cur.url || !cur.autoBackupPassword) return;
      const interval = AUTO_BACKUP_INTERVAL_MS[cur.autoBackup] || AUTO_BACKUP_INTERVAL_MS.daily;
      const raw = settings.webdav && typeof settings.webdav === 'object' ? settings.webdav : {};
      settings.webdav = {
        ...raw,
        autoBackupNextAt: new Date(Date.now() + interval).toISOString(),
        autoBackupLastError: null,
      };
    });
  } catch (e) {
    const msg = String((e && e.message) || e || '自动备份失败');
    logger.warn('DAEMON', 'WebDAV 自动备份失败:{message}', { message: msg });
    try {
      await withSettings((settings) => {
        const cur = normalizeWebdavConfig(settings.webdav);
        if (cur.autoBackup === 'off') return;
        const raw = settings.webdav && typeof settings.webdav === 'object' ? settings.webdav : {};
        settings.webdav = {
          ...raw,
          autoBackupLastError: msg,
          autoBackupNextAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        };
      });
    } catch {}
  } finally {
    autoBackupRunning = false;
    resyncWebdavAutoBackupScheduler().catch(() => {});
  }
}

export async function resyncWebdavAutoBackupScheduler() {
  clearWebdavAutoBackupTimer();
  const cfg = await loadWebdavConfig();
  if (cfg.autoBackup === 'off' || !cfg.url || !cfg.autoBackupPassword) return null;
  const interval = AUTO_BACKUP_INTERVAL_MS[cfg.autoBackup] || AUTO_BACKUP_INTERVAL_MS.daily;
  let nextMs = cfg.autoBackupNextAt ? Date.parse(cfg.autoBackupNextAt) : NaN;
  if (!Number.isFinite(nextMs)) {
    nextMs = Date.now() + interval;
    const saved = await withSettings((settings) => {
      const cur = normalizeWebdavConfig(settings.webdav);
      if (cur.autoBackup === 'off' || !cur.url || !cur.autoBackupPassword) return null;
      const existing = cur.autoBackupNextAt ? Date.parse(cur.autoBackupNextAt) : NaN;
      if (Number.isFinite(existing)) return existing;
      const raw = settings.webdav && typeof settings.webdav === 'object' ? settings.webdav : {};
      settings.webdav = { ...raw, autoBackupNextAt: new Date(nextMs).toISOString() };
      return nextMs;
    });
    if (saved === null) return null;
    nextMs = saved;
  }
  const delay = Math.max(15_000, Math.min(nextMs - Date.now(), 2147483000));
  autoBackupTimer = setTimeout(() => { runScheduledWebdavBackup().catch(() => {}); }, delay);
  autoBackupTimer.unref?.();
  return new Date(nextMs).toISOString();
}
