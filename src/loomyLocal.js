/**
 * 科大讯飞 Loomy 桌面客户端本机凭据读取与多账号切换。
 *
 * 凭据存储（Windows）：
 *   1) Loomy 2.0（loomy-desktop-v2，authProtocol=workspace）：
 *      ~/.loomy/Partitions/loomy-auth/Network/Cookies（Chromium safeStorage 加密的 loomy_web_session）
 *      ~/.loomy/Cache/official-models/session.enc（Electron safeStorage 密文：Local State DPAPI + AES-256-GCM）
 *        → { version: 2, account: { userId, serviceUrl }, value: { userId, session, baseUrl, expiresAt, deviceId? } }
 *      ~/.loomy/Cache/auth/profile.json（明文展示缓存：userId / maskedPhone / nickname）
 *      ~/.loomy/device-id（设备标识）
 *   2) 旧版 Loomy 1.x：
 *      C:\Users\Public\Loomy\<UserHash>\userData\auth-session.json
 *      UserHash = sha256(os.userInfo().username).slice(0, 12)
 *      结构：{ session, userid, phone, updatedAt }
 *
 * 账号切换：
 *   - 旧版 1.x：写入 auth-session.json 并重启客户端即完成换号。
 *   - 新版 2.0：关闭 Loomy 2.0 客户端后，将本机导入时捕获的 loomy_web_session 加密写回
 *     Partitions/loomy-auth/Network/Cookies，同步更新 profile.json / session.enc 并重开客户端。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { procRunningCached } from './winProc.js';
import { customExeCandidates } from './clientDirs.js';
import { safeStorageCodec } from './qoderApp.js';

const EXE_NAME = 'Loomy.exe';
const LOOMY_WEB_HOST = 'loomy.xunfei.cn';
const LOOMY_WEB_COOKIE_NAME = 'loomy_web_session';
const LOOMY_CORE_BASE_URL = 'https://loomyad.xunfei.cn/api/v1';

let codecOverride = null;
let detectOverride = null;
let masterKeyOverride = null;
let authCookiesCodecOverride = null;
let sqliteMod;

/** 测试钩子：注入 safeStorage 编解码器（传 null 恢复） */
export function _setCodecForTests(codec) { codecOverride = codec || null; }
/** 测试钩子：注入本机探测实现（传 null 恢复） */
export function _setDetectForTests(fn) { detectOverride = fn || null; }
/** 测试钩子：注入 Loomy 2.0 Local State 解密后的 32 字节 masterKey（传 null 恢复） */
export function _setMasterKeyForTests(key) { masterKeyOverride = key || null; }
/** 测试钩子：注入 Loomy 2.0 Auth Cookies 编解码器（传 null 恢复） */
export function _setAuthCookiesCodecForTests(codec) { authCookiesCodecOverride = codec || null; }

async function loadSqlite() {
  if (sqliteMod === undefined) {
    try {
      const emit = process.emitWarning;
      process.emitWarning = (w, ...rest) => (String(w).includes('SQLite') ? undefined : emit.call(process, w, ...rest));
      try { sqliteMod = await import('node:sqlite'); } finally { process.emitWarning = emit; }
    } catch { sqliteMod = null; }
  }
  return sqliteMod;
}

function userHash() {
  const username = os.userInfo().username;
  return crypto.createHash('sha256').update(username).digest('hex').slice(0, 12);
}

export function credentialFile() {
  if (process.env.LOOMY_CREDENTIAL_FILE) return process.env.LOOMY_CREDENTIAL_FILE;
  if (process.platform !== 'win32') {
    return path.join(os.homedir(), '.config', 'loomy', 'userData', 'auth-session.json');
  }
  return path.join('C:', 'Users', 'Public', 'Loomy', userHash(), 'userData', 'auth-session.json');
}

export function loomyV2DataDir() {
  if (process.env.LOOMY_V2_DATA_DIR) return process.env.LOOMY_V2_DATA_DIR;
  const primary = path.join(os.homedir(), '.loomy');
  if (fs.existsSync(primary)) return primary;
  if (process.platform === 'win32' && process.env.APPDATA) {
    const legacyV2 = path.join(process.env.APPDATA, 'LoomyDesktopV2');
    if (fs.existsSync(legacyV2)) return legacyV2;
  }
  return primary;
}

export function v2SessionFile() {
  return path.join(loomyV2DataDir(), 'Cache', 'official-models', 'session.enc');
}

export function v2ProfileFile() {
  return path.join(loomyV2DataDir(), 'Cache', 'auth', 'profile.json');
}

export function v2DeviceIdFile() {
  return path.join(loomyV2DataDir(), 'device-id');
}

export function v2LocalStateFile() {
  return path.join(loomyV2DataDir(), 'Local State');
}

export function v2AuthCookiesFile() {
  return path.join(loomyV2DataDir(), 'Partitions', 'loomy-auth', 'Network', 'Cookies');
}

function v2ModelsFile() {
  return path.join(loomyV2DataDir(), 'Cache', 'official-models', 'models.json');
}

function v2AvatarFile() {
  return path.join(loomyV2DataDir(), 'Cache', 'auth', 'avatar.json');
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8').trim() || null; } catch { return null; }
}

function isV2ClientInstalled(clientPath) {
  if (!clientPath) return false;
  try {
    const release = readJson(path.join(path.dirname(clientPath), 'resources', 'loomy-release.json'));
    if (release?.authProtocol === 'workspace' || Number(release?.schema) >= 5) return true;
    const pkg = readJson(path.join(path.dirname(clientPath), 'resources', 'app', 'package.json'));
    if (typeof pkg?.version === 'string' && /^2\./.test(pkg.version)) return true;
  } catch {}
  return false;
}

function useV2Detection() {
  if (process.env.LOOMY_CREDENTIAL_FILE) return false;
  return fs.existsSync(v2SessionFile()) || fs.existsSync(v2ProfileFile()) || fs.existsSync(loomyV2DataDir());
}

/** 读取本机旧版 Loomy 凭据 → { session, userid, phone, updatedAt }；未登录返回 null */
export function readCredential() {
  const file = credentialFile();
  const j = readJson(file);
  if (!j || !j.session || !j.userid) return null;
  return {
    session: String(j.session).trim(),
    userid: String(j.userid).trim(),
    phone: String(j.phone || '').trim(),
    updatedAt: j.updatedAt || null,
  };
}

/** 异步读取 Loomy 2.0 凭据（解密 session.enc + 合并 profile.json） */
export async function readV2Credential() {
  const sessFile = v2SessionFile();
  if (!fs.existsSync(sessFile)) return null;
  const dir = loomyV2DataDir();
  const codec = codecOverride || await safeStorageCodec(dir, ['Loomy']);
  const raw = fs.readFileSync(sessFile);
  let record;
  try {
    record = JSON.parse(codec.decrypt(raw));
  } catch (e) {
    throw new Error(`解密 Loomy 2.0 凭据失败：${e.message}`);
  }
  const val = record?.value;
  if (!val?.session || !val?.userId) return null;
  const profile = readJson(v2ProfileFile());
  const maskedPhone = typeof profile?.identity?.maskedPhone === 'string' ? profile.identity.maskedPhone.trim() : '';
  const nickname = typeof profile?.profile?.nickname === 'string' ? profile.profile.nickname.trim() : null;
  const deviceId = String(val.deviceId || readText(v2DeviceIdFile()) || '').trim() || null;
  return {
    version: 2,
    session: String(val.session).trim(),
    userid: String(val.userId).trim(),
    phone: maskedPhone,
    nickname: nickname || null,
    expiresAt: Number.isFinite(val.expiresAt) ? val.expiresAt : null,
    baseUrl: val.baseUrl || null,
    deviceId,
    updatedAt: Number.isFinite(record.checkedAt) ? record.checkedAt : null,
  };
}

/** 写回凭据文件（用于换号） */
export function writeCredential({ session, userid, phone = '' }) {
  const file = credentialFile();
  const existing = readJson(file) || {};
  const next = {
    ...existing,
    session: String(session).trim(),
    userid: String(userid).trim(),
    phone: String(phone || '').trim(),
    updatedAt: Date.now(),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${crypto.randomUUID()}`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

/** 探测 Loomy 是否在运行 */
export function loomyRunning() {
  if (process.platform !== 'win32') return false;
  try {
    const out = execFileSync('tasklist.exe',
      ['/FI', `IMAGENAME eq ${EXE_NAME}`, '/NH'],
      { windowsHide: true, encoding: 'utf8', timeout: 8000 });
    return out.toLowerCase().includes(EXE_NAME.toLowerCase()) && !/no tasks|没有找到|没有任务/i.test(out);
  } catch { return false; }
}

/** 轮询口径（/api/status 用）：读 winProc 全量快照，不 spawn；switchTo/terminate 仍走 loomyRunning()。 */
export function loomyRunningCached() {
  return procRunningCached([EXE_NAME]);
}

/** 获取本机 Loomy.exe 路径（自定义安装目录优先，2026-11-30 通用机制） */
export function candidateClientPath() {
  const custom = customExeCandidates('loomy').find((p) => { try { return fs.existsSync(p); } catch { return false; } });
  if (custom) return custom;
  if (process.platform !== 'win32') return null;
  const candidates = [
    'C:\\Program Files\\Loomy\\Loomy.exe',
    'C:\\Program Files (x86)\\Loomy\\Loomy.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Loomy', 'Loomy.exe'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

/** 本机 Loomy 综合探测（同步零子进程：2.0 读明文 profile.json + 判断 session.enc 存在；1.x 读 auth-session.json） */
export function detectLoomy() {
  if (detectOverride) return detectOverride();
  const clientPath = candidateClientPath();
  const isV2 = !process.env.LOOMY_CREDENTIAL_FILE && (isV2ClientInstalled(clientPath) || useV2Detection());
  if (isV2) {
    const sessExists = fs.existsSync(v2SessionFile());
    const prof = readJson(v2ProfileFile());
    const uid = prof?.account?.userId ? String(prof.account.userId).trim() : null;
    const maskedPhone = typeof prof?.identity?.maskedPhone === 'string' ? prof.identity.maskedPhone.trim() : null;
    const nickname = typeof prof?.profile?.nickname === 'string' ? prof.profile.nickname.trim() : null;
    return {
      isV2: true,
      dataDir: loomyV2DataDir(),
      exists: sessExists,
      signedIn: sessExists,
      clientInstalled: Boolean(clientPath),
      clientPath,
      running: loomyRunningCached(),
      credential: sessExists ? {
        userid: uid,
        phone: maskedPhone || null,
        nickname: nickname || null,
        updatedAt: null,
      } : null,
    };
  }
  const file = credentialFile();
  const cred = readCredential();
  return {
    isV2: false,
    dataDir: path.dirname(file),
    exists: fs.existsSync(file),
    signedIn: Boolean(cred),
    clientInstalled: Boolean(clientPath),
    clientPath,
    running: loomyRunningCached(),
    credential: cred ? {
      userid: cred.userid,
      phone: cred.phone ? `${cred.phone.slice(0, 3)}****${cred.phone.slice(-4)}` : null,
      updatedAt: cred.updatedAt,
    } : null,
  };
}

const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const napAsync = (ms) => new Promise((r) => setTimeout(r, ms));

let cachedMasterKey = null;
let cachedMasterKeyDir = null;

/** 读取并缓存 Loomy 2.0 Local State 中的 DPAPI 32 字节 AES-256-GCM 主密钥 */
export function getV2MasterKey() {
  if (masterKeyOverride !== null) return masterKeyOverride;
  const dir = loomyV2DataDir();
  if (cachedMasterKey && cachedMasterKeyDir === dir) return cachedMasterKey;
  if (process.platform !== 'win32') return null;

  const lsPath = v2LocalStateFile();
  if (!fs.existsSync(lsPath)) return null;
  try {
    const ls = JSON.parse(fs.readFileSync(lsPath, 'utf8'));
    const b64 = ls?.os_crypt?.encrypted_key;
    if (!b64) return null;
    const raw = Buffer.from(b64, 'base64');
    if (raw.subarray(0, 5).toString('latin1') !== 'DPAPI') return null;

    const cipher = raw.subarray(5);
    const script = "$ProgressPreference='SilentlyContinue';"
      + 'Add-Type -AssemblyName System.Security;'
      + '$b=[Convert]::FromBase64String([Console]::In.ReadToEnd());'
      + "[Convert]::ToBase64String([System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser'))";
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      input: cipher.toString('base64'),
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 10_000,
    }).trim();

    const key = Buffer.from(out, 'base64');
    if (key.length === 32) {
      cachedMasterKey = key;
      cachedMasterKeyDir = dir;
      return key;
    }
  } catch {}
  return null;
}

/** 解密 Chromium v10 Cookie（含 Chromium 130+ 的 32 字节 sha256(host_key) 绑定前缀） */
export function decryptV2CookieValue(rawVal, hostKey = LOOMY_WEB_HOST, key = getV2MasterKey()) {
  if (authCookiesCodecOverride?.decrypt) return authCookiesCodecOverride.decrypt(rawVal, hostKey, key);
  if (!rawVal) return '';
  const val = Buffer.isBuffer(rawVal) ? rawVal : Buffer.from(rawVal);
  if (val.length < 3) return '';
  const prefix = val.subarray(0, 3).toString('latin1');
  if (prefix === 'v10' || prefix === 'v11') {
    if (!key || val.length < 3 + 12 + 16) return '';
    const nonce = val.subarray(3, 15);
    const tag = val.subarray(val.length - 16);
    const ciphertext = val.subarray(15, val.length - 16);
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
      decipher.setAuthTag(tag);
      const dec = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      const hostHash = crypto.createHash('sha256').update(String(hostKey || LOOMY_WEB_HOST)).digest();
      if (dec.length >= 32 && dec.subarray(0, 32).equals(hostHash)) {
        return dec.subarray(32).toString('utf8');
      }
      return dec.toString('utf8');
    } catch {
      return '';
    }
  }
  return val.toString('utf8');
}

/** 按 Loomy 2.0（Chromium 130+）格式加密 Cookie：v10 + nonce(12) + AES-256-GCM(sha256(hostKey) + cookie) + tag(16) */
export function encryptV2CookieValue(cookieStr, hostKey = LOOMY_WEB_HOST, key = getV2MasterKey()) {
  if (authCookiesCodecOverride?.encrypt) return authCookiesCodecOverride.encrypt(cookieStr, hostKey, key);
  if (!key) throw new Error('无法读取 Loomy 2.0 加密主密钥（Local State）');
  const hostHash = crypto.createHash('sha256').update(String(hostKey || LOOMY_WEB_HOST)).digest();
  const plain = Buffer.concat([hostHash, Buffer.from(String(cookieStr), 'utf8')]);
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([Buffer.from('v10'), nonce, ct, cipher.getAuthTag()]);
}

function copyLockedLoomyCookiesViaHandle(targetSubPath, destPath) {
  const psScript = `
$source = @'
using System;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;
using System.Diagnostics;
public class LoomyCookieCopy {
    [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint a, bool b, int c);
    [DllImport("kernel32.dll")] public static extern bool DuplicateHandle(IntPtr a, IntPtr b, IntPtr c, out IntPtr d, uint e, bool f, uint g);
    [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr a);
    [DllImport("kernel32.dll", CharSet = CharSet.Auto)] public static extern uint GetFinalPathNameByHandle(IntPtr a, [Out] StringBuilder b, uint c, uint d);
    [DllImport("kernel32.dll")] public static extern uint GetFileType(IntPtr a);
    public static bool Copy(string targetPart, string dest) {
        IntPtr cur = Process.GetCurrentProcess().Handle;
        StringBuilder sb = new StringBuilder(1024);
        foreach (var p in Process.GetProcessesByName("Loomy")) {
            IntPtr hp = OpenProcess(0x0040, false, p.Id);
            if (hp == IntPtr.Zero) continue;
            try {
                for (int h = 4; h < 32768; h += 4) {
                    IntPtr dup;
                    if (DuplicateHandle(hp, new IntPtr(h), cur, out dup, 0, false, 2)) {
                        try {
                            if (GetFileType(dup) == 1) {
                                sb.Clear();
                                if (GetFinalPathNameByHandle(dup, sb, (uint)sb.Capacity, 0) > 0) {
                                    if (sb.ToString().IndexOf(targetPart, StringComparison.OrdinalIgnoreCase) >= 0) {
                                        using (var fs = new FileStream(new Microsoft.Win32.SafeHandles.SafeFileHandle(dup, false), FileAccess.Read))
                                        using (var ofs = new FileStream(dest, FileMode.Create, FileAccess.Write)) {
                                            fs.Seek(0, SeekOrigin.Begin);
                                            fs.CopyTo(ofs);
                                        }
                                        return true;
                                    }
                                }
                            }
                        } catch {} finally { CloseHandle(dup); }
                    }
                }
            } finally { CloseHandle(hp); }
        }
        return false;
    }
}
'@
Add-Type -TypeDefinition $source
[LoomyCookieCopy]::Copy('${targetSubPath.replace(/'/g, "''")}', '${destPath.replace(/'/g, "''")}')
`;
  try {
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10_000,
      encoding: 'utf8',
    }).trim();
    return out.toLowerCase().includes('true');
  } catch {
    return false;
  }
}

function safelyCopyLoomyCookiesDb(srcPath, destPath) {
  try {
    fs.copyFileSync(srcPath, destPath);
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(srcPath + suffix)) {
        try { fs.copyFileSync(srcPath + suffix, destPath + suffix); } catch {}
      }
    }
    return true;
  } catch (err) {
    if (err?.code === 'EBUSY' && process.platform === 'win32') {
      const matchPart = path.join('Partitions', 'loomy-auth', 'Network', 'Cookies');
      return copyLockedLoomyCookiesViaHandle(matchPart, destPath);
    }
    return false;
  }
}

/** 读取 Loomy 2.0 persist:loomy-auth 中的 loomy_web_session Cookie（支持运行中热读取） */
export async function readV2WebSession() {
  const cookiesPath = v2AuthCookiesFile();
  if (!fs.existsSync(cookiesPath)) return null;
  const mod = await loadSqlite();
  if (!mod?.DatabaseSync) return null;
  const key = authCookiesCodecOverride?.decrypt ? null : getV2MasterKey();
  if (!key && !authCookiesCodecOverride?.decrypt) return null;

  const tmp = path.join(os.tmpdir(), `cd_loomy_cookies_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.sqlite`);
  let db = null;
  try {
    if (!safelyCopyLoomyCookiesDb(cookiesPath, tmp)) return null;
    db = new mod.DatabaseSync(tmp, { readOnly: true });
    const row = db.prepare(`
      SELECT host_key, name, value, encrypted_value, path, CAST(expires_utc AS TEXT) AS expires_utc
      FROM cookies
      WHERE name = ? AND host_key IN (?, ?)
      ORDER BY last_update_utc DESC
      LIMIT 1
    `).get(LOOMY_WEB_COOKIE_NAME, LOOMY_WEB_HOST, `.${LOOMY_WEB_HOST}`);
    if (!row) return null;
    const dec = row.encrypted_value && row.encrypted_value.length
      ? decryptV2CookieValue(row.encrypted_value, row.host_key, key)
      : '';
    const cookie = (dec || row.value || '').trim();
    if (!cookie) return null;
    return {
      cookie,
      hostKey: row.host_key || LOOMY_WEB_HOST,
      path: row.path || '/',
      expiresUtc: row.expires_utc ? String(row.expires_utc) : null,
    };
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch {}
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      try { if (fs.existsSync(tmp + suffix)) fs.unlinkSync(tmp + suffix); } catch {}
    }
  }
}

async function writeV2WebSessionCookie({ cookie, hostKey = LOOMY_WEB_HOST, expiresUtc = null }) {
  const cookiesPath = v2AuthCookiesFile();
  if (!fs.existsSync(cookiesPath)) {
    throw new Error('未找到 Loomy 2.0 登录 Cookie 库，请先打开 Loomy 客户端登录一次后再试');
  }
  const mod = await loadSqlite();
  if (!mod?.DatabaseSync) {
    throw new Error('当前运行环境不支持 node:sqlite（需要 Node 22.5+ 或桌面版），无法写入 Loomy 2.0 登录会话');
  }
  const key = authCookiesCodecOverride?.encrypt ? null : getV2MasterKey();
  const targetHost = hostKey || LOOMY_WEB_HOST;
  const encBlob = encryptV2CookieValue(cookie, targetHost, key);
  const nowWin = BigInt(Date.now()) * 1000n + 11644473600000000n;
  let expiresWin = nowWin + 30n * 86400n * 1000000n;
  if (expiresUtc && /^\d+$/.test(String(expiresUtc))) {
    const parsed = BigInt(String(expiresUtc));
    if (parsed > nowWin) expiresWin = parsed;
  }

  let lastErr = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    let db = null;
    try {
      db = new mod.DatabaseSync(cookiesPath);
      db.exec('BEGIN IMMEDIATE');
      try {
        const altHost = targetHost.startsWith('.') ? targetHost.slice(1) : `.${targetHost}`;
        db.prepare('DELETE FROM cookies WHERE name = ? AND host_key = ?').run(LOOMY_WEB_COOKIE_NAME, altHost);
        const existing = db.prepare(
          'SELECT COUNT(*) AS cnt FROM cookies WHERE host_key = ? AND name = ? AND path = ?'
        ).get(targetHost, LOOMY_WEB_COOKIE_NAME, '/');
        if (Number(existing?.cnt || 0) > 0) {
          db.prepare(`
            UPDATE cookies
            SET value = '', encrypted_value = ?, expires_utc = ?, last_access_utc = ?, last_update_utc = ?
            WHERE host_key = ? AND name = ? AND path = ?
          `).run(encBlob, expiresWin, nowWin, nowWin, targetHost, LOOMY_WEB_COOKIE_NAME, '/');
        } else {
          db.prepare(`
            INSERT INTO cookies (
              creation_utc, host_key, top_frame_site_key, name, value, encrypted_value,
              path, expires_utc, is_secure, is_httponly, last_access_utc,
              has_expires, is_persistent, priority, samesite, source_scheme, source_port,
              last_update_utc, source_type, has_cross_site_ancestor
            ) VALUES (?, ?, '', ?, '', ?, '/', ?, 1, 1, ?, 1, 1, 1, 1, 2, 443, ?, 1, 1)
          `).run(nowWin, targetHost, LOOMY_WEB_COOKIE_NAME, encBlob, expiresWin, nowWin, nowWin);
        }
        db.exec('COMMIT');
        return;
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch {}
        throw e;
      }
    } catch (e) {
      lastErr = e;
      const msg = String(e?.message || '');
      if (e?.code === 'EBUSY' || /busy|locked/i.test(msg)) {
        await napAsync(250);
        continue;
      }
      throw e;
    } finally {
      try { db?.close(); } catch {}
    }
  }
  throw lastErr || new Error('写入 Loomy 2.0 Cookies 失败（文件被占用）');
}

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${crypto.randomUUID()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function writeV2Profile({ userId, maskedPhone = null, nickname = null }) {
  writeJsonAtomic(v2ProfileFile(), {
    version: 1,
    account: { userId: String(userId).trim() },
    identity: { maskedPhone: maskedPhone || null },
    profile: { nickname: nickname || null },
    updatedAt: Date.now(),
  });
}

async function writeV2Session({ userId, session, expiresAt = null, deviceId = null }) {
  const dir = loomyV2DataDir();
  const codec = codecOverride || await safeStorageCodec(dir, ['Loomy']);
  const expMs = expiresAt ? Date.parse(expiresAt) : NaN;
  const resolvedDeviceId = deviceId || readText(v2DeviceIdFile()) || null;
  const payload = {
    version: 2,
    account: { userId: String(userId).trim(), serviceUrl: null },
    value: {
      userId: String(userId).trim(),
      session: String(session).trim(),
      baseUrl: LOOMY_CORE_BASE_URL,
      expiresAt: Number.isFinite(expMs) ? expMs : Date.now() + 14 * 86400_000,
      ...(resolvedDeviceId ? { deviceId: resolvedDeviceId } : {}),
    },
    checkedAt: Date.now(),
  };
  const buf = codec.encrypt(JSON.stringify(payload));
  const sessFile = v2SessionFile();
  fs.mkdirSync(path.dirname(sessFile), { recursive: true });
  const tmp = `${sessFile}.tmp-${crypto.randomUUID()}`;
  fs.writeFileSync(tmp, buf, { mode: 0o600 });
  fs.renameSync(tmp, sessFile);
}

export function terminateLoomy({ timeoutMs = 8000 } = {}) {
  if (process.platform !== 'win32') return { closed: false, supported: false };
  if (!loomyRunning()) return { closed: false, running: false };
  try { execFileSync('taskkill.exe', ['/IM', EXE_NAME, '/T'], { windowsHide: true, stdio: 'ignore', timeout: 15_000 }); } catch {}
  let deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && loomyRunning()) nap(250);
  if (loomyRunning()) {
    try { execFileSync('taskkill.exe', ['/IM', EXE_NAME, '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 15_000 }); } catch {}
    deadline = Date.now() + 3000;
    while (Date.now() < deadline && loomyRunning()) nap(250);
  }
  return { closed: !loomyRunning(), running: loomyRunning() };
}

/** 当前客户端登录的用户 ID（面板「客户端当前」徽章按 uid 比对——publicAccount 不下发 token，面板侧只能比 uid） */
export function currentLoomyUid() {
  try {
    if (!process.env.LOOMY_CREDENTIAL_FILE && useV2Detection()) {
      if (!fs.existsSync(v2SessionFile())) return null;
      const prof = readJson(v2ProfileFile());
      return prof?.account?.userId ? String(prof.account.userId).trim() : null;
    }
    return readCredential()?.userid || null;
  } catch { return null; }
}

/**
 * 读取 Loomy 客户端当前登录，返回标准化账号对象（供 addAccount / 本机导入）。
 */
export async function liveToAccount() {
  let cred = null;
  if (!process.env.LOOMY_CREDENTIAL_FILE && fs.existsSync(v2SessionFile())) {
    cred = await readV2Credential();
  }
  if (!cred) cred = readCredential();
  if (!cred) return null;
  const webSession = cred.version === 2 ? await readV2WebSession().catch(() => null) : null;
  const rawPhone = cred.phone || '';
  const phoneMasked = rawPhone
    ? (rawPhone.includes('*') ? rawPhone : `${rawPhone.slice(0, 3)}****${rawPhone.slice(-4)}`)
    : null;
  const displayName = cred.nickname
    ? `Loomy (${cred.nickname})`
    : phoneMasked
      ? `Loomy (${phoneMasked})`
      : `Loomy (${cred.userid.slice(-6)})`;
  return {
    provider: 'loomy',
    token: cred.session,
    refreshToken: null,
    uid: cred.userid,
    name: displayName,
    expiresAt: Number.isFinite(cred.expiresAt) ? new Date(cred.expiresAt).toISOString() : null,
    source: 'local-app',
    meta: {
      ...(rawPhone && !rawPhone.includes('*') ? { phone: rawPhone } : {}),
      ...(phoneMasked ? { maskedPhone: phoneMasked } : {}),
      ...(cred.nickname ? { nickname: cred.nickname } : {}),
      ...(cred.deviceId ? { deviceId: cred.deviceId } : {}),
      ...(cred.version === 2 ? { loomyVersion: 2 } : {}),
      ...(webSession?.cookie ? {
        loomyWebSession: {
          cookie: webSession.cookie,
          hostKey: webSession.hostKey || LOOMY_WEB_HOST,
          ...(webSession.expiresUtc ? { expiresUtc: webSession.expiresUtc } : {}),
          capturedAt: new Date().toISOString(),
        },
      } : {}),
      capturedAt: new Date().toISOString(),
    },
  };
}

/**
 * 硬切换：
 *   - 旧版 1.x：写入 auth-session.json（先关客户端防覆盖，写完复核）
 *   - 新版 2.0：关闭客户端后写入 Partitions/loomy-auth/Network/Cookies (loomy_web_session)、
 *     Cache/auth/profile.json 与 Cache/official-models/session.enc，清除过期缓存并复核。
 */
export async function hardSwitchLoomy(account, { requireClient = true } = {}) {
  if (!account?.token) throw new Error('目标账号缺少 session token');
  const clientPath = candidateClientPath();
  // 非 Windows / 未安装客户端：写凭据是死路（凭据文件路径是虚构的、客户端不存在），
  // 不能报「切换成功」——与 WorkBuddy 的 WORKBUDDY_NOT_INSTALLED 同款边界。
  // requireClient=false 仅供测试注入（非 Windows 环境验证写入/复核逻辑）
  if (requireClient && !clientPath) {
    const err = new Error(process.platform === 'win32'
      ? '本机未安装 Loomy 客户端，无法切换（切换是把登录写入客户端凭据，由客户端应用）'
      : 'Loomy 客户端仅支持 Windows，本平台无法切换');
    err.loomyNotInstalled = true;
    throw err;
  }
  const isV2 = !process.env.LOOMY_CREDENTIAL_FILE && (isV2ClientInstalled(clientPath) || useV2Detection());
  if (isV2) {
    const userid = account.uid;
    if (!userid) throw new Error('目标账号缺少 userid，无法写入 Loomy 凭据（请重新登录该账号后再切换）');
    const targetWeb = account.meta?.loomyWebSession;
    if (!targetWeb?.cookie) {
      const err = new Error('该账号缺少 Loomy 2.0 客户端会话（短信直登或旧版导入账号暂不可直接切入），请在 Loomy 客户端登录该账号后点「本机导入」更新即可切换');
      err.loomyNeedWebSession = true;
      throw err;
    }
    if (!fs.existsSync(v2AuthCookiesFile())) {
      throw new Error('未找到 Loomy 2.0 登录 Cookie 库，请先打开 Loomy 客户端登录一次后再试');
    }

    const curWeb = await readV2WebSession().catch(() => null);
    const curCred = await readV2Credential().catch(() => null);
    if (curWeb?.cookie === targetWeb.cookie && (!curCred || curCred.userid === userid)) {
      return { switched: false, alreadyActive: true, closedClient: false, verified: true };
    }

    const wasRunning = loomyRunning();
    const t = terminateLoomy();
    const closedClient = wasRunning && t.running === false;
    if (wasRunning) await napAsync(400);

    const applyV2State = async () => {
      await writeV2WebSessionCookie(targetWeb);
      writeV2Profile({
        userId: userid,
        maskedPhone: account.meta?.maskedPhone || null,
        nickname: account.meta?.nickname || null,
      });
      await writeV2Session({
        userId: userid,
        session: account.token,
        expiresAt: account.expiresAt || null,
        deviceId: account.meta?.deviceId || null,
      });
      for (const cacheFile of [v2ModelsFile(), v2AvatarFile()]) {
        try { if (fs.existsSync(cacheFile)) fs.unlinkSync(cacheFile); } catch {}
      }
    };

    await applyV2State();
    await napAsync(400);
    let verified = (await readV2WebSession().catch(() => null))?.cookie === targetWeb.cookie;
    if (!verified) {
      await applyV2State();
      await napAsync(600);
      verified = (await readV2WebSession().catch(() => null))?.cookie === targetWeb.cookie;
    }
    return { switched: true, alreadyActive: false, closedClient, verified };
  }

  const cred = readCredential();
  // 凭据文件缺失（未装过客户端 / 用户在客户端里退出登录把它清空）不该挡切换——
  // 目标账号的 session/userid/phone 在账号库里齐全，直接写就是。
  // userid 只认目标账号自己的：回退到旧凭据的 userid 会把目标 session 配上别人的身份，
  // 徽章（按 uid 比对）会亮在刚切走的账号上
  const userid = account.uid;
  if (!userid) throw new Error('目标账号缺少 userid，无法写入 Loomy 凭据（请重新登录该账号后再切换）');
  if (cred && account.token === cred.session) {
    return { switched: false, alreadyActive: true, closedClient: false, verified: true };
  }

  const wasRunning = loomyRunning();
  const t = terminateLoomy();
  const closedClient = wasRunning && t.running === false;

  const next = { session: account.token, userid, phone: account.meta?.phone || '' };
  writeCredential(next);
  await napAsync(1200);
  let verified = readCredential()?.session === account.token;
  if (!verified) {
    writeCredential(next);
    await napAsync(1200);
    verified = readCredential()?.session === account.token;
  }
  return { switched: true, alreadyActive: false, closedClient, verified };
}
