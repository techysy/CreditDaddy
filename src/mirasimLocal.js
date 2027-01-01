/**
 * mirasim（原生 AI 编程开发环境）本机凭据与切号引擎。
 *
 * 凭据存储：
 *   ~/.mirasim/setting.json        auth: { token, refreshToken, userId, name, exp }（mrs1: 加密）
 *   ~/.mirasim/secret.key          DPAPI 加密的 master key（Windows 上是 hex 字符串；旧版）
 *   %APPDATA%\@mirasim\desktop\secret-key.enc
 *                                  新版桌面端：Electron safeStorage 密文（v10 + AES-256-GCM，
 *                                  密钥 = 同目录 Local State 的 os_crypt.encrypted_key 经 DPAPI 解开），
 *                                  明文即 64 字符 hex master key
 *   MIRASIM_SECRET_KEY / MIRASIM_APP_SECRET_KEY  环境变量（64 字符 hex，客户端也会注入给子进程）
 *
 * 加密格式：
 *   mrs1:<base64(12B IV + 16B tag + ciphertext)>，AES-256-GCM，
 *   key = DPAPI Unprotect(secret.key) → utf16le 字符串（64 字符 hex）→ Buffer
 *
 * 账号切换：
 *   - mirasim 正在运行时可提示或强制退出
 *   - 切换前先把当前登录同步进 CreditDaddy 账号库（防丢号）
 *   - 将目标账号的 auth 替换写回 setting.json（保留其他所有配置，如 models、workspaces 等）
 *   - 桌面端切号成功后可一键拉起 Mira.exe（旧装 Mirasim.exe）
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, execFileSync, execSync } from 'node:child_process';
import { anyProcRunning, procRunningCached } from './winProc.js';
import { customExeCandidates } from './clientDirs.js';

const ENC_PREFIX = 'mrs1:';

/** 客户端进程名：Mira 客户端 2026-12 末改名，可执行文件从 Mirasim.exe 换成 Mira.exe；
 *  旧装仍是 Mirasim.exe，两个都认（新的优先）。数据目录 ~/.mirasim 与安装目录 @mirasimdesktop 未变。 */
export const MIRASIM_PROCESS_NAMES = ['Mira.exe', 'Mirasim.exe'];
/** macOS 应用束名（同上，新旧都认） */
const MIRASIM_MAC_APPS = ['Mira.app', 'Mirasim.app'];

export function mirasimHome() {
  return process.env.MIRASIM_HOME || path.join(os.homedir(), '.mirasim');
}

/** 新版桌面端（Electron）userData 目录 */
export function mirasimDesktopDataDir() {
  if (process.env.MIRASIM_DESKTOP_DATA_DIR) return process.env.MIRASIM_DESKTOP_DATA_DIR;
  const roaming = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(roaming, '@mirasim', 'desktop');
}

export function mirasimPaths() {
  const h = mirasimHome();
  const desktop = mirasimDesktopDataDir();
  return {
    home: h,
    setting: path.join(h, 'setting.json'),
    secretKey: path.join(h, 'secret.key'),
    secretKeyEnc: path.join(desktop, 'secret-key.enc'),
    localState: path.join(desktop, 'Local State'),
    insights: path.join(h, 'insights'),
    personAgentRoutes: path.join(h, 'collab', 'person-agent-routes.json'),
  };
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function atomicWriteJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${crypto.randomUUID()}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// ── DPAPI 解密 master key ──

let masterKeyCache = null;
let masterKeyFromSecretFile = false; // 只有取自 ~/.mirasim/secret.key 的密钥才回写该文件

function persistMasterKey(paths, key) {
  try {
    fs.mkdirSync(paths.home, { recursive: true, mode: 0o700 });
    if (process.platform === 'win32') {
      const script = 'Add-Type -AssemblyName System.Security;'
        + '$b=[Convert]::FromBase64String([Console]::In.ReadToEnd());'
        + "[Convert]::ToBase64String([System.Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser'))";
      const encoded = Buffer.from(script, 'utf16le').toString('base64');
      const encrypted = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
        input: Buffer.from(key.toString('hex'), 'utf16le').toString('base64'), windowsHide: true, timeout: 15_000, encoding: 'utf8',
      }).trim();
      fs.writeFileSync(paths.secretKey, Buffer.from(encrypted, 'base64').toString('hex'), { mode: 0o600 });
    } else {
      fs.writeFileSync(paths.secretKey, key.toString('hex'), { mode: 0o600 });
    }
    return true;
  } catch { return false; }
}

function readEnvironmentMasterKey() {
  const value = process.env.MIRASIM_SECRET_KEY || process.env.MIRASIM_APP_SECRET_KEY;
  if (!value) return null;
  const hex = value.trim();
  if (!/^[0-9a-f]{64}$/i.test(hex)) return null;
  return Buffer.from(hex, 'hex');
}

function dpapiUnprotect(buf) {
  const script = 'Add-Type -AssemblyName System.Security;'
    + '$b=[Convert]::FromBase64String([Console]::In.ReadToEnd());'
    + "[Convert]::ToBase64String([System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser'))";
  // 使用 -EncodedCommand 传入 UTF-16LE Base64，避免命令行参数中包含敏感 API 关键字被杀毒软件误报
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 15_000 }, (err, stdout) => {
        if (err) return reject(new Error('DPAPI 解密失败：' + err.message));
        resolve(Buffer.from(String(stdout).trim(), 'base64'));
      });
    child.stdin.end(buf.toString('base64'));
  });
}

/** 新版桌面端 secret-key.enc（Electron safeStorage，仅 Windows）→ master key；读不到返回 null */
async function readSafeStorageMasterKey(p) {
  if (process.platform !== 'win32' || !fs.existsSync(p.secretKeyEnc)) return null;
  try {
    const enc = fs.readFileSync(p.secretKeyEnc);
    const ek = Buffer.from(readJson(p.localState)?.os_crypt?.encrypted_key || '', 'base64');
    if (enc.length < 3 + 12 + 16 || enc.subarray(0, 3).toString('latin1') !== 'v10') return null;
    if (ek.subarray(0, 5).toString('latin1') !== 'DPAPI') return null;
    const aesKey = await dpapiUnprotect(ek.subarray(5));
    const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, enc.subarray(3, 15));
    decipher.setAuthTag(enc.subarray(enc.length - 16));
    const hex = Buffer.concat([decipher.update(enc.subarray(15, enc.length - 16)), decipher.final()]).toString('utf8').trim();
    return /^[0-9a-f]{64}$/i.test(hex) ? Buffer.from(hex, 'hex') : null;
  } catch { return null; }
}

/**
 * 取得解开后的 32 字节 master key Buffer（未配置或解密失败返回 null）。
 * 依次尝试：~/.mirasim/secret.key（旧版）→ 桌面端 secret-key.enc（新版）→ 环境变量。
 */
export async function getMasterKey() {
  const p = mirasimPaths();
  // 旧版 secret.key 读过后被删：用缓存解密，并原样写回修复
  if (masterKeyCache) {
    if (masterKeyFromSecretFile && !fs.existsSync(p.secretKey)) persistMasterKey(p, masterKeyCache);
    return masterKeyCache;
  }
  const fromFile = await readSecretKeyFile(p);
  if (fromFile) { masterKeyFromSecretFile = true; return (masterKeyCache = fromFile); }
  const fromDesktop = await readSafeStorageMasterKey(p);
  if (fromDesktop) return (masterKeyCache = fromDesktop);
  const fromEnv = readEnvironmentMasterKey();
  if (fromEnv) return (masterKeyCache = fromEnv);
  return null;
}

/** 旧版 ~/.mirasim/secret.key → master key；没有或解不开返回 null */
async function readSecretKeyFile(p) {
  if (!fs.existsSync(p.secretKey)) return null;
  try {
    const raw = fs.readFileSync(p.secretKey, 'utf8').trim();
    if (process.platform === 'win32') {
      const bin = /^[0-9a-f]+$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
      const unprotected = await dpapiUnprotect(bin);
      // Windows 存放的是 utf16le 编码的 64 字符 hex 密钥
      const hex = unprotected.toString('utf16le').trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) return Buffer.from(hex, 'hex');
      const utf8 = unprotected.toString('utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(utf8)) return Buffer.from(utf8, 'hex');
    } else {
      // macOS / Linux 下如果有直接存 hex 或钥匙串导出
      if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
    }
  } catch {}
  return null;
}

export function isEncrypted(v) {
  return typeof v === 'string' && v.startsWith(ENC_PREFIX);
}

/** 解密 mrs1: 字符串 */
export function decryptWithKey(value, key) {
  if (!isEncrypted(value)) return value;
  if (!key) throw new Error('缺少 Mira master key，无法解密');
  const raw = Buffer.from(value.slice(ENC_PREFIX.length), 'base64');
  if (raw.length < 28) throw new Error('mrs1 格式长度不正确');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const ct = raw.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

/** 加密成 mrs1: 字符串（切号写回时保证与客户端格式一致） */
export function encryptWithKey(plain, key) {
  if (!key) return plain;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ENC_PREFIX + Buffer.concat([iv, tag, ct]).toString('base64');
}

// ── 本机探测 ──

export function detectMirasim() {
  const p = mirasimPaths();
  const exists = fs.existsSync(p.setting);
  let signedIn = false;
  if (exists) {
    const s = readJson(p.setting);
    signedIn = Boolean(s && s.auth && (s.auth.token || s.auth.userId));
  }
  const clientPath = candidateClientPath();
  return {
    dataDir: p.home,
    exists,
    signedIn,
    clientInstalled: Boolean(clientPath),
    clientPath,
    running: mirasimRunningCached(),
  };
}

export function candidateClientPath() {
  // 自定义安装目录优先（2026-11-30 通用机制）
  const custom = customExeCandidates('mirasim').find((p) => { try { return fs.existsSync(p); } catch { return false; } });
  if (custom) return custom;
  const home = os.homedir();
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const dirs = [path.join(local, 'Programs', '@mirasimdesktop'), path.join(process.env.ProgramFiles || 'C:\\Program Files', '@mirasimdesktop')];
    for (const dir of dirs) {
      for (const name of MIRASIM_PROCESS_NAMES) {
        const p = path.join(dir, name);
        if (fs.existsSync(p)) return p;
      }
    }
  } else if (process.platform === 'darwin') {
    for (const app of MIRASIM_MAC_APPS) {
      const p = `/Applications/${app}/Contents/MacOS/${app.slice(0, -4)}`;
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

export function mirasimRunning() {
  if (process.platform !== 'win32') return false;
  return anyProcRunning(MIRASIM_PROCESS_NAMES);
}

/** 轮询口径（/api/status 用）：读 winProc 全量快照，不 spawn；switchTo/terminate 仍走 mirasimRunning()。 */
export function mirasimRunningCached() {
  return procRunningCached(MIRASIM_PROCESS_NAMES);
}

const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function terminateMirasim({ timeoutMs = 8000 } = {}) {
  if (process.platform !== 'win32') return { closed: false, supported: false };
  if (!mirasimRunning()) return { closed: false, running: false };
  for (const name of MIRASIM_PROCESS_NAMES) {
    try { execSync(`taskkill /IM ${name} /T`, { windowsHide: true, stdio: 'ignore' }); } catch {}
  }
  let deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && mirasimRunning()) nap(250);
  if (mirasimRunning()) {
    for (const name of MIRASIM_PROCESS_NAMES) {
      try { execSync(`taskkill /IM ${name} /T /F`, { windowsHide: true, stdio: 'ignore' }); } catch {}
    }
    deadline = Date.now() + 3000;
    while (Date.now() < deadline && mirasimRunning()) nap(250);
  }
  return { closed: !mirasimRunning(), running: mirasimRunning() };
}

// ── 当前会话读取与切换 ──

/** 读取当前登录的 mirasim 账号，返回标准化账号对象（供 addAccount / scan） */
export async function liveToAccount() {
  const p = mirasimPaths();
  const s = readJson(p.setting);
  if (!s || !s.auth || !s.auth.token) return null;

  const key = await getMasterKey();
  let token = s.auth.token;
  let refreshToken = s.auth.refreshToken;
  if (isEncrypted(token)) {
    if (!key) {
      // 明确区分「已登录但缺密钥」「解密失败」「未登录（返回 null）」
      const where = process.platform === 'win32' ? `${p.secretKey} / ${p.secretKeyEnc}` : p.secretKey;
      const err = new Error(`已登录但读不到 Mira 密钥（已检查 ${where} 与环境变量 MIRASIM_SECRET_KEY / MIRASIM_APP_SECRET_KEY）。请完全退出全部 Mira 进程后重启并登录，再重新扫描`);
      err.code = 'MISSING_SECRET_KEY';
      throw err;
    }
    try {
      token = decryptWithKey(token, key);
      refreshToken = refreshToken ? decryptWithKey(refreshToken, key) : null;
    } catch (e) {
      const err = new Error(`解密凭据失败：${e.message}`);
      err.code = 'DECRYPT_FAILED';
      throw err;
    }
  }

  const userId = s.auth.userId || (token.includes('.') ? (() => {
    try { return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).sub; } catch { return null; }
  })() : null);

  const expiresAt = s.auth.exp ? new Date(s.auth.exp * 1000).toISOString() : null;

  return {
    provider: 'mirasim',
    token,
    refreshToken,
    uid: userId,
    name: s.auth.name || null,
    expiresAt,
    source: 'local-app',
    meta: {
      encryptedAuth: s.auth, // 原始密文备份，切换时可原样写回
      capturedAt: new Date().toISOString(),
    },
  };
}

export function currentMirasimUid() {
  const p = mirasimPaths();
  const s = readJson(p.setting);
  return s?.auth?.userId || null;
}

/**
 * 本机 mirasim 客户端所连空间（云端主机）的 nodeId —— 现行「空间额度」口径的查询入口
 * （GET relay /v2/machines/:nodeId/credit）。客户端登录后写在 setting.json 的
 * cloudAttachState.nodeId；未连接云端 / 老版本客户端没有该字段时返回 null。
 */
export function currentSpaceNodeId() {
  const s = readJson(mirasimPaths().setting);
  const nodeId = s?.cloudAttachState?.nodeId;
  return typeof nodeId === 'string' && nodeId ? nodeId : null;
}

/** 智能体 id → mirasim 界面显示名（与客户端「设置 › 额度」同一张表，取自安装版宿主） */
export const MIRASIM_AGENT_LABELS = {
  claude: 'Claude Code', 'claude-science': 'Claude Science', codex: 'Codex',
  antigravity: 'Antigravity', kimi: 'Kimi Code', gemini: 'Gemini CLI', qwen: 'Qwen Code',
  grok: 'Grok Build', opencode: 'OpenCode', zcode: 'ZCode CLI', pi: 'Pi', dsh: 'DSH',
};

/**
 * 各智能体单独设定的额度来源 —— mirasim 客户端「设置 › 额度」里那句「Antigravity、Claude Code
 * 等 5 个单独设了来源，不跟这里走」用的就是这份数据：宿主按人存在
 * ~/.mirasim/collab/person-agent-routes.json 的 routes[uid]，取值只有 'local'（用本机账号）
 * 与 'cloud'（用 Mira 额度），与宿主自己的校验口径一致。没有对外 HTTP 接口，只能读本机文件；
 * 文件缺失 / 该 uid 没有条目时返回空数组（= 全部跟随全局默认）。
 */
export function agentCreditSources(uid) {
  if (!uid) return [];
  const data = readJson(mirasimPaths().personAgentRoutes);
  const routes = data?.routes?.[uid];
  if (!routes || typeof routes !== 'object' || Array.isArray(routes)) return [];
  return Object.entries(routes)
    .filter(([, v]) => v === 'local' || v === 'cloud')
    .map(([id, v]) => ({ id, label: MIRASIM_AGENT_LABELS[id] || id, source: v }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * 把刷新后的凭据写回 ~/.mirasim/setting.json（仅当该账号正是客户端当前登录时调用，
 * 避免 mirasim 客户端拿着被轮换掉的旧 token 掉线）。保留 setting.json 其余字段原样。
 * @returns {boolean} 是否发生了写回
 */
export async function writeMirasimAuth(account) {
  const p = mirasimPaths();
  const s = readJson(p.setting);
  if (!s || !s.auth) return false;
  if (!account?.uid || s.auth.userId !== account.uid) return false;
  const key = await getMasterKey();
  const enc = (v) => (key ? encryptWithKey(String(v), key) : String(v));
  s.auth = {
    ...s.auth,
    token: enc(account.token),
    refreshToken: account.refreshToken ? enc(account.refreshToken) : s.auth.refreshToken,
    exp: account.expiresAt ? Math.floor(new Date(account.expiresAt).getTime() / 1000) : s.auth.exp,
  };
  atomicWriteJson(p.setting, s);
  return true;
}

/**
 * 切换 Mira 当前登录账号
 * @param {object} account 目标账号
 * @param {{ force?: boolean }} opts
 */
export async function switchTo(account, { force = false } = {}) {
  const p = mirasimPaths();
  const s = readJson(p.setting) || {};
  const currentUid = s.auth?.userId || null;
  if (account.uid && currentUid && account.uid === currentUid) {
    return { switched: false, alreadyActive: true };
  }

  if (!force && mirasimRunning()) {
    const err = new Error('Mira 客户端正在运行，请先退出后再切换（或强制切换，切换后将自动重新拉起客户端）');
    err.mirasimRunning = true;
    throw err;
  }

  const key = await getMasterKey();
  let authToWrite = null;

  if (account.meta?.encryptedAuth) {
    // 优先原样使用抓取到的加密密文
    authToWrite = account.meta.encryptedAuth;
  } else if (key) {
    // 新增或从外部导入的账号：使用当前 master key 加密写回
    authToWrite = {
      token: encryptWithKey(account.token, key),
      refreshToken: account.refreshToken ? encryptWithKey(account.refreshToken, key) : null,
      userId: account.uid,
      name: account.name || null,
      exp: account.expiresAt ? Math.floor(new Date(account.expiresAt).getTime() / 1000) : null,
    };
  } else {
    // 没有 master key 时明文写入（mirasim 支持 unencrypted fallback）
    authToWrite = {
      token: account.token,
      refreshToken: account.refreshToken || null,
      userId: account.uid,
      name: account.name || null,
      exp: account.expiresAt ? Math.floor(new Date(account.expiresAt).getTime() / 1000) : null,
    };
  }

  s.auth = authToWrite;
  atomicWriteJson(p.setting, s);
  return { switched: true, alreadyActive: false };
}
