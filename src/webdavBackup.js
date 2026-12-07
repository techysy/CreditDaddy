/**
 * WebDAV 备份 / 恢复：
 * 数据目录的 accounts / settings / state 打包成加密信封上传到 WebDAV，多平台下载恢复。
 *
 * 信封复用 transfer.js 的 10router 迁移加密格式（scrypt + AES-256-GCM，口令必填）——
 * accounts 含 token，和文件导出一样绝不落明文到远端。恢复走 parseImport → importAccounts
 * 的既有合并逻辑（token/uid 去重，同账号续期不重复建行）。
 *
 * 配置存 settings.json 的 webdav 键 { url, user, password, fileName, lastBackupAt }。
 * settings.json 只在本机数据目录（0600），与 WebDAV 连接配置同一信任边界。
 * 恢复时只回传可迁移设置的白名单——panelKey / clientInstallDirs / webdav 配置本身是
 * 本机属性，不随备份流动。
 */

import { DavTransport, DavError } from './webdav.js';
import { sealTransfer, openTransfer, parseImport, TransferError, EXPORT_FORMAT } from './transfer.js';
import { importAccounts } from './accounts.js';
import { loadAccounts, loadSettings, saveSettings, loadState, saveState } from './store.js';
import { logger } from './logger.js';

export const BACKUP_FORMAT = 'creditdaddy-backup';
export const BACKUP_VERSION = 1;
export const DEFAULT_FILE_NAME = 'creditdaddy-backup.json';
export const BACKUP_DIR = 'creditdaddy';

/** 随备份迁移的设置白名单（本机属性如 panelKey / clientInstallDirs / webdav 配置不迁移） */
const TRANSFERABLE_SETTINGS = ['locale', 'autoCheckin', 'checkinIntervalMin', 'updateSilentDownload', 'autoclawInviteDefault'];

export class WebdavError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

export function normalizeFileName(name) {
  const s = String(name || '').trim().replace(/[/\\]/g, '').replace(/^\.+/, '');
  return s || DEFAULT_FILE_NAME;
}

/** 读配置（不含 lastBackupAt 等运行时字段的校验） */
export async function loadWebdavConfig() {
  const s = await loadSettings();
  const w = s.webdav && typeof s.webdav === 'object' ? s.webdav : {};
  return {
    url: typeof w.url === 'string' ? w.url.trim() : '',
    user: typeof w.user === 'string' ? w.user : '',
    password: typeof w.password === 'string' ? w.password : '',
    fileName: normalizeFileName(w.fileName),
    lastBackupAt: typeof w.lastBackupAt === 'string' ? w.lastBackupAt : null,
  };
}

/**
 * 保存配置。patch.password 为 undefined = 不修改已有口令；null/空串 = 清除。
 * 校验 url 形态（new URL），fileName 规范化。返回脱敏视图（不含 password）。
 */
export async function saveWebdavConfig(patch = {}) {
  const cur = await loadWebdavConfig();
  const next = {
    url: patch.url !== undefined ? String(patch.url).trim() : cur.url,
    user: patch.user !== undefined ? String(patch.user).trim() : cur.user,
    password: cur.password,
    fileName: patch.fileName !== undefined ? normalizeFileName(patch.fileName) : cur.fileName,
    lastBackupAt: cur.lastBackupAt,
  };
  if (patch.password !== undefined) {
    next.password = patch.password ? String(patch.password) : '';
  }
  if (next.url) {
    let parsed;
    try { parsed = new URL(next.url); } catch { throw new WebdavError('BAD_URL', 'WebDAV 地址不是合法 URL'); }
    if (!/^https?:$/.test(parsed.protocol)) throw new WebdavError('BAD_URL', 'WebDAV 地址必须是 http(s) URL');
  }
  await saveSettings({ webdav: next });
  return publicWebdavConfig(next);
}

/** 对外（面板）脱敏视图：口令只回布尔 */
export function publicWebdavConfig(w) {
  return {
    url: w.url || '',
    user: w.user || '',
    hasPassword: Boolean(w.password),
    fileName: w.fileName,
    lastBackupAt: w.lastBackupAt || null,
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

/** 远端备份文件路径：/<creditdaddy>/<fileName> */
function remotePath(cfg) {
  return `${BACKUP_DIR}/${cfg.fileName}`;
}

/** 构造备份载荷（内部账号全量 + 可迁移设置 + 运行状态） */
export async function buildBackupPayload() {
  const [accounts, settings, state] = await Promise.all([loadAccounts(), loadSettings(), loadState()]);
  const transferable = {};
  for (const k of TRANSFERABLE_SETTINGS) {
    if (settings[k] !== undefined) transferable[k] = settings[k];
  }
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    accounts,
    settings: transferable,
    state: state && typeof state === 'object' ? state : {},
  };
}

/**
 * 应用备份载荷：账号走 parseImport → importAccounts（去重合并），设置按白名单合并，
 * state 整体恢复。返回 { added, updated, skipped, settingsRestored, stateRestored }。
 * 与导出备份互通：creditdaddy-accounts（含更名前的 qoderdaddy）迁移文件也能恢复——
 * 这类文件只带账号，设置 / 状态按不存在处理。
 */
const OWN_BACKUP_FORMATS = new Set([BACKUP_FORMAT, EXPORT_FORMAT, 'qoderdaddy-accounts']);

export async function applyBackup(payload) {
  if (!payload || !OWN_BACKUP_FORMATS.has(payload.format)) {
    throw new WebdavError('BAD_FORMAT', '不是 CreditDaddy 备份文件（format 不符）');
  }
  if (!Array.isArray(payload.accounts)) {
    throw new WebdavError('BAD_FORMAT', '备份文件缺少账号列表');
  }
  const parsed = parseImport(payload.accounts, {});
  const r = await importAccounts(parsed.accounts);
  const full = payload.format === BACKUP_FORMAT;
  const s = full && payload.settings && typeof payload.settings === 'object' ? payload.settings : {};
  const patch = {};
  for (const k of TRANSFERABLE_SETTINGS) {
    if (s[k] !== undefined) patch[k] = s[k];
  }
  if (Object.keys(patch).length) await saveSettings(patch);
  const stateRestored = full && payload.state && typeof payload.state === 'object' && Object.keys(payload.state).length > 0;
  if (stateRestored) await saveState(payload.state);
  logger.info('DAEMON', 'WebDAV 恢复完成:新增 {added},续期 {updated},跳过 {skipped},设置 {settings},状态 {state}', {
    added: r.added, updated: r.updated, skipped: r.skipped,
    settings: Object.keys(patch).length, state: stateRestored ? 'yes' : 'no',
  });
  return {
    added: r.added, updated: r.updated, skipped: r.skipped,
    settingsRestored: Object.keys(patch).length,
    stateRestored: Boolean(stateRestored),
  };
}

/** 备份：构建载荷 → 加密信封 → MKCOL 建目录 → PUT 上传；成功后记 lastBackupAt */
export async function backupToWebdav({ password } = {}) {
  if (typeof password !== 'string' || password.length < 4) {
    throw new WebdavError('PASSWORD_REQUIRED', '备份必须设置加密口令（至少 4 位）');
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
  await saveSettings({ webdav: { ...cfg, lastBackupAt } });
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
