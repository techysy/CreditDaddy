/**
 * 科大讯飞 Loomy 桌面客户端本机凭据读取与多账号切换。
 *
 * 凭据存储（Windows）：
 *   1) Loomy 2.0（loomy-desktop-v2，authProtocol=workspace）：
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
 *   - 新版 2.0：改用 Workspace 网页会话（loomy_web_session），启动时从服务端重新换发 session.enc，
 *     不再支持通过写入 auth-session.json 换号。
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

let codecOverride = null;
let detectOverride = null;

/** 测试钩子：注入 safeStorage 编解码器（传 null 恢复） */
export function _setCodecForTests(codec) { codecOverride = codec || null; }
/** 测试钩子：注入本机探测实现（传 null 恢复） */
export function _setDetectForTests(fn) { detectOverride = fn || null; }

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
      capturedAt: new Date().toISOString(),
    },
  };
}

const napAsync = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 硬切换（仅旧版 Loomy 1.x）：
 *   Loomy 2.0 改用 Workspace 网页会话（loomy_web_session），启动时自动重新换发 session.enc，
 *   不支持写凭据文件换号。
 */
export async function hardSwitchLoomy(account, { requireClient = true } = {}) {
  if (!account?.token) throw new Error('目标账号缺少 session token');
  // 非 Windows / 未安装客户端：写凭据是死路（凭据文件路径是虚构的、客户端不存在），
  // 不能报「切换成功」——与 WorkBuddy 的 WORKBUDDY_NOT_INSTALLED 同款边界。
  // requireClient=false 仅供测试注入（非 Windows 环境验证写入/复核逻辑）
  if (requireClient && !candidateClientPath()) {
    const err = new Error(process.platform === 'win32'
      ? '本机未安装 Loomy 客户端，无法切换（切换是把登录写入客户端凭据，由客户端应用）'
      : 'Loomy 客户端仅支持 Windows，本平台无法切换');
    err.loomyNotInstalled = true;
    throw err;
  }
  if (requireClient && !process.env.LOOMY_CREDENTIAL_FILE && isV2ClientInstalled(candidateClientPath())) {
    const err = new Error('Loomy 2.0 已改用 Workspace 登录态，不支持通过写入本地文件切换账号；多账号可直接在 CreditDaddy 签领与同步至 10Router');
    err.loomyV2Unsupported = true;
    throw err;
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
