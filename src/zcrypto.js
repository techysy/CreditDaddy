/**
 * ZCode（智谱 GLM / Z.ai 桌面客户端）本机凭据加解密 — 移植自 zcode-switch（MIT）src-tauri/src/zcrypto.rs 与 ZCode 4.0。
 *
 * 凭据文件 ~/.zcode/v2/credentials.json 里每个值可能是：
 *   - 明文字符串
 *   - "enc:v1:<nonce>.<tag>.<密文>"（URL-safe base64 无 padding），AES-256-GCM，
 *     key = SHA256(secret)，secret 默认 "zcode-credential-fallback:<平台>:<home>:<用户名>"，
 *     可用环境变量 ZCODE_CREDENTIAL_SECRET 覆盖。
 *   - "enc:v2:os:<keyFingerprint>:<nonce>.<tag>.<密文>"（ZCode 4.0 全新格式），AES-256-GCM，
 *     key 保存在 OS Keyring（Windows Credential Manager / DPAPI / Linux Secret Service），
 *     Target: "<sha256(normalizedCredentialsPath)>.ZCode Credential Encryption"，
 *     keyFingerprint = SHA256(key).slice(0, 24)。
 *   - "enc:v2:env:<keyFingerprint>:<nonce>.<tag>.<密文>"
 * 纯函数 + OS Keyring 适配，供 zcodeLocal.js 与 zcodeClient.js 调用。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';

// resolveOsKey 理论上是同步纯函数（历史接口），但 PowerShell CredRead 回退绝不能同步跑在
// Electron 主进程里（daemon 在壳内，一跑窗口就「未响应」，2026-11-30 卡死事故根因）——
// 这里只用 execFile 的异步版本做「后台预取」（prefetchOsKey），resolveOsKey 只吃缓存/原生模块，
// 永不自己 spawn：未命中就本轮优雅降级（返回 null，调用方按「密钥不可用」处理），
// 顺手 kick 一发预取，下一轮自然命中。原生 @napi-rs/keyring 是同步的，但它是直接
// CredReadW 系统调用（微秒级、无子进程），不在此禁令之内。
const execFileP = promisify(execFile);

const require = createRequire(import.meta.url);

export const ENC_PREFIX = 'enc:v1:';
export const ENC_V1_PREFIX = 'enc:v1:';
export const ENC_V2_PREFIX = 'enc:v2:';
export const ENC_V2_OS_PREFIX = 'enc:v2:os:';
export const ENC_V2_ENV_PREFIX = 'enc:v2:env:';

/** node/rust 平台名 → zcode 使用的平台标识（win32 / darwin / linux） */
export function nodePlatformFor(platform) {
  if (platform === 'windows') return 'win32';
  if (platform === 'macos') return 'darwin';
  return platform;
}

/** 未设置 ZCODE_CREDENTIAL_SECRET 时的回退密钥来源 */
export function defaultSecret(home, { platform = process.platform, username } = {}) {
  const envSecret = process.env.ZCODE_CREDENTIAL_SECRET;
  if (envSecret) return envSecret;
  const user = username || process.env.USERNAME || process.env.USER || process.env.LOGNAME || 'unknown';
  return `zcode-credential-fallback:${platform}:${home}:${user}`;
}

function deriveKey(secret) {
  return crypto.createHash('sha256').update(secret, 'utf8').digest();
}

export function keyFingerprint(keyBuf) {
  return crypto.createHash('sha256').update(keyBuf).digest('hex').slice(0, 24);
}

export function isEncrypted(v) {
  return typeof v === 'string' && (v.startsWith(ENC_V1_PREFIX) || v.startsWith(ENC_V2_PREFIX));
}

function b64u(s) {
  return Buffer.from(s, 'base64url');
}

// ── OS Keyring 读写与缓存支持（适配 ZCode 4.0 enc:v2:os:） ──

const OS_KEY_CACHE = new Map();
const TEST_OS_KEYS = new Map();
/** account → in-flight prefetch Promise（同 key 并发只跑一次） */
const OS_KEY_PREFETCH = new Map();
/** account → 上次预取失败时刻（冷却，防 30s 轮询撞开 PowerShell 风暴） */
const OS_KEY_MISS_AT = new Map();
const PREFETCH_COOLDOWN_MS = 60_000;
const SERVICE = 'ZCode Credential Encryption';
/** 测试注入的凭据读取器（async (target) => string|null），替换 PowerShell 回退 */
let PS_READER_OVERRIDE = null;

export function _setPsReadForTest(fn) {
  PS_READER_OVERRIDE = typeof fn === 'function' ? fn : null;
}

/** 测试注入/复位原生 keyring 模块（undefined 恢复自动探测，null 视为缺失） */
export function _setNativeKeyringForTest(mod) {
  NATIVE_KEYRING_OVERRIDE = mod === undefined ? undefined : mod;
}

/** 测试清场：缓存 / 在途预取 / 失败冷却一起复位（否则上一用例的冷却会吞掉下一用例的注入读取器） */
export function _resetOsKeyStateForTest() {
  OS_KEY_CACHE.clear();
  OS_KEY_MISS_AT.clear();
  OS_KEY_PREFETCH.clear();
}

/** 测试观察点：当前是否有在途预取（断言「同步路径绝不自个儿 spawn」用） */
export function _osKeyPrefetchInFlight() {
  return OS_KEY_PREFETCH.size;
}

/** 测试注入或清除预设的 OS Key（抹平操作系统环境差异） */
export function _setOsKeyForTest(fingerprintOrAccount, keyBuf) {
  if (!keyBuf) {
    if (fingerprintOrAccount) {
      TEST_OS_KEYS.delete(fingerprintOrAccount);
      OS_KEY_CACHE.delete(fingerprintOrAccount);
    } else {
      TEST_OS_KEYS.clear();
      OS_KEY_CACHE.clear();
    }
    return;
  }
  const buf = Buffer.isBuffer(keyBuf) ? keyBuf : Buffer.from(keyBuf, 'base64url');
  TEST_OS_KEYS.set(fingerprintOrAccount, buf);
  OS_KEY_CACHE.set(fingerprintOrAccount, buf);
  const fp = keyFingerprint(buf);
  TEST_OS_KEYS.set(fp, buf);
  OS_KEY_CACHE.set(fp, buf);
}

export function _clearOsKeyCache() {
  OS_KEY_CACHE.clear();
}

function findZcodeKeyringNode() {
  if (process.platform !== 'win32') return null;
  const candidates = [
    path.join(process.env.LOCALAPPDATA || '', 'Programs/ZCode/resources/app.asar.unpacked/node_modules/@napi-rs/keyring-win32-x64-msvc/keyring.win32-x64-msvc.node'),
    path.join(process.env.ProgramFiles || '', 'ZCode/resources/app.asar.unpacked/node_modules/@napi-rs/keyring-win32-x64-msvc/keyring.win32-x64-msvc.node'),
    path.join(process.env['ProgramFiles(x86)'] || '', 'ZCode/resources/app.asar.unpacked/node_modules/@napi-rs/keyring-win32-x64-msvc/keyring.win32-x64-msvc.node'),
  ];
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch {}
  }
  return null;
}

let nativeKeyringModule = null;
let nativeKeyringTried = false;
// 测试开关：undefined=自动探测；null=强制视为缺失（钉死「同步路径不 spawn」回归用例用）
let NATIVE_KEYRING_OVERRIDE;

function getNativeKeyring() {
  if (NATIVE_KEYRING_OVERRIDE !== undefined) return NATIVE_KEYRING_OVERRIDE;
  if (nativeKeyringTried) return nativeKeyringModule;
  nativeKeyringTried = true;
  const p = findZcodeKeyringNode();
  if (p) {
    try {
      nativeKeyringModule = require(p);
    } catch {}
  }
  return nativeKeyringModule;
}

const PS_READ_CRED_SCRIPT = `
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class ZCodeCred {
    [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CredRead(string target, int type, int reservedFlag, out IntPtr credentialPtr);

    [DllImport("advapi32.dll", EntryPoint = "CredFree", SetLastError = true)]
    public static extern void CredFree(IntPtr buffer);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct CREDENTIAL {
        public int Flags;
        public int Type;
        public string TargetName;
        public string Comment;
        public long LastWritten;
        public int CredentialBlobSize;
        public IntPtr CredentialBlob;
        public int Persist;
        public int AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias;
        public string UserName;
    }

    public static string Read(string target) {
        IntPtr ptr;
        if (!CredRead(target, 1, 0, out ptr)) return null;
        try {
            var cred = (CREDENTIAL)Marshal.PtrToStructure(ptr, typeof(CREDENTIAL));
            byte[] bytes = new byte[cred.CredentialBlobSize];
            Marshal.Copy(cred.CredentialBlob, bytes, 0, cred.CredentialBlobSize);
            return System.Text.Encoding.Unicode.GetString(bytes);
        } finally {
            CredFree(ptr);
        }
    }
}
'@
$r = [ZCodeCred]::Read($args[0])
if ($r) { [Console]::Out.Write($r) }
`;

function readCredentialViaPowerShell(target) {
  // 已禁用同步回退（2026-11-30 卡死事故）：保留函数名与脚本仅备命令行/调试引用，
  // 运行时路径一律走 asyncReadCredentialViaPowerShell。开发者防线文案，非用户面（不进词典）。
  throw new Error('sync PowerShell fallback is banned; use prefetchOsKey() (2026-11-30 freeze incident)');
}

async function asyncReadCredentialViaPowerShell(target) {
  if (PS_READER_OVERRIDE) {
    try { return await PS_READER_OVERRIDE(target); } catch { return null; }
  }
  try {
    const { stdout } = await execFileP('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS_READ_CRED_SCRIPT, target], {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 15000,
    });
    return stdout && stdout.trim() ? stdout.trim() : null;
  } catch {
    return null;
  }
}

function normCredPath(credentialsPath) {
  return credentialsPath
    ? path.normalize(credentialsPath)
    : path.normalize(path.join(process.env.ZCODE_HOME || os.homedir(), '.zcode', 'v2', 'credentials.json'));
}

function accountFromCredPath(credPath) {
  return crypto.createHash('sha256').update(credPath).digest('hex');
}

function parseOsKeyBuf(rawPassword) {
  if (!rawPassword || typeof rawPassword !== 'string') return null;
  const keyBuf = Buffer.from(rawPassword.trim(), 'base64url');
  return keyBuf.length === 32 ? keyBuf : null;
}

/** 凭据文件里是否存在 enc:v2:os 值（预取的自我门控：纯 v1/无文件环境绝不白开 PowerShell） */
export function credentialsHasOsKeys(credsOrPath) {
  if (credsOrPath && typeof credsOrPath === 'object') {
    return Object.values(credsOrPath).some((v) => typeof v === 'string' && v.startsWith(ENC_V2_OS_PREFIX));
  }
  const credPath = typeof credsOrPath === 'string' ? credsOrPath : normCredPath();
  try { return fs.readFileSync(credPath, 'utf8').includes('"enc:v2:os:'); } catch { return false; }
}

function cacheOsKey(account, keyBuf) {
  OS_KEY_CACHE.set(account, keyBuf);
  OS_KEY_CACHE.set(keyFingerprint(keyBuf), keyBuf);
}

/**
 * 异步取 ZCode 4.0 的 OS Keyring 主密钥：原生模块 → PowerShell 异步回退 → 落缓存。
 * @returns {Promise<Buffer|null>} 32 字节 AES key；取不到为 null（不抛）
 */
export async function prefetchOsKey({ credentialsPath, fingerprint } = {}) {
  if (process.platform !== 'win32') return null;
  const credPath = normCredPath(credentialsPath);
  const account = accountFromCredPath(credPath);
  // 自我门控：凭据里没有 enc:v2:os 值就无事可做（纯 v1 老环境/测试临时目录不白开 PowerShell）
  if (!credentialsHasOsKeys(credPath)) return null;
  // 已有缓存（account 或指纹命中）直接回，不重复开
  const cached = OS_KEY_CACHE.get(account) || (fingerprint ? OS_KEY_CACHE.get(fingerprint) : null);
  if (cached) return cached;
  if (OS_KEY_PREFETCH.has(account)) return OS_KEY_PREFETCH.get(account);
  const missAt = OS_KEY_MISS_AT.get(account);
  if (missAt && Date.now() - missAt < PREFETCH_COOLDOWN_MS) return null;

  const run = (async () => {
    let keyBuf = null;
    // 1. 优先 ZCode 内置 @napi-rs/keyring 原生模块（同步但只是 CredReadW 系统调用，无子进程）
    const mod = getNativeKeyring();
    if (mod) {
      try {
        let rawPassword = null;
        if (mod.Entry) rawPassword = new mod.Entry(SERVICE, account).getPassword();
        else if (mod.getPassword) rawPassword = mod.getPassword(SERVICE, account);
        keyBuf = parseOsKeyBuf(rawPassword);
      } catch {}
    }
    // 2. 原生模块不可用 → PowerShell 异步回退（绝不阻塞事件循环）
    if (!keyBuf) {
      keyBuf = parseOsKeyBuf(await asyncReadCredentialViaPowerShell(`${account}.${SERVICE}`));
    }
    if (keyBuf) {
      cacheOsKey(account, keyBuf);
      OS_KEY_MISS_AT.delete(account);
    } else {
      OS_KEY_MISS_AT.set(account, Date.now());
    }
    return keyBuf;
  })().finally(() => OS_KEY_PREFETCH.delete(account));
  OS_KEY_PREFETCH.set(account, run);
  return run;
}

/** 后台补取（fire-and-forget，绝不 await、绝不打断调用方）——同步路径缓存未命中时 kick 一发 */
function kickOsKeyPrefetch({ credentialsPath, fingerprint } = {}) {
  if (process.platform !== 'win32') return;
  prefetchOsKey({ credentialsPath, fingerprint }).catch(() => {});
}

/**
 * 获取 ZCode 4.0 当前系统的凭据加密主密钥（32 字节 AES-256 Key Buffer）。
 * 同步接口，但**永不自己 spawn**（2026-11-30 卡死事故：PowerShell 同步跑在 Electron
 * 主进程里，一跑窗口就「未响应」）——只吃缓存/测试注入/原生模块；都拿不到返回 null，
 * 顺手 kick 一发后台预取，下一轮（自动签到轮询 /api/status 30s 一轮）自然命中。
 * 调用方拿到 enc:v2:os 密文应优先 await prefetchOsKey 再解密（见 zcodeLocal.js）。
 */
export function resolveOsKey({ credentialsPath, fingerprint } = {}) {
  if (fingerprint && TEST_OS_KEYS.has(fingerprint)) return TEST_OS_KEYS.get(fingerprint);
  if (fingerprint && OS_KEY_CACHE.has(fingerprint)) return OS_KEY_CACHE.get(fingerprint);

  const account = accountFromCredPath(normCredPath(credentialsPath));
  if (TEST_OS_KEYS.has(account)) return TEST_OS_KEYS.get(account);
  if (OS_KEY_CACHE.has(account)) {
    const cached = OS_KEY_CACHE.get(account);
    return !fingerprint || keyFingerprint(cached) === fingerprint ? cached : null;
  }

  // 原生模块（同步系统调用，非子进程）命中则直接落缓存返回
  if (process.platform === 'win32') {
    const mod = getNativeKeyring();
    if (mod) {
      try {
        let rawPassword = null;
        if (mod.Entry) rawPassword = new mod.Entry(SERVICE, account).getPassword();
        else if (mod.getPassword) rawPassword = mod.getPassword(SERVICE, account);
        const keyBuf = parseOsKeyBuf(rawPassword);
        if (keyBuf) {
          cacheOsKey(account, keyBuf);
          return !fingerprint || keyFingerprint(keyBuf) === fingerprint ? keyBuf : null;
        }
      } catch {}
    }
  }

  // 缓存与原生都未命中 → 绝不 execFileSync（卡死根因），后台预取 + 本轮 null 降级
  kickOsKeyPrefetch({ credentialsPath, fingerprint });
  return null;
}

/** 解密单个凭据值（支持 enc:v1、enc:v2:os 与 enc:v2:env） */
export function decryptWithSecret(value, secret, opts = {}) {
  if (typeof value !== 'string') throw new Error('密文必须是字符串');

  // enc:v1:
  if (value.startsWith(ENC_V1_PREFIX)) {
    const parts = value.slice(ENC_V1_PREFIX.length).split('.');
    if (parts.length !== 3) throw new Error('enc:v1 格式不正确');
    const [nonceB64, tagB64, ctB64] = parts;
    const nonce = b64u(nonceB64);
    if (nonce.length !== 12) throw new Error('nonce 长度异常');
    const tag = b64u(tagB64);
    const ct = b64u(ctB64);
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(secret), nonce);
    decipher.setAuthTag(tag);
    try {
      return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    } catch {
      throw new Error('解密失败（密钥不匹配或数据损坏）');
    }
  }

  // enc:v2:os:<keyFingerprint>:<nonce>.<tag>.<ct>
  if (value.startsWith(ENC_V2_OS_PREFIX)) {
    const rest = value.slice(ENC_V2_OS_PREFIX.length);
    const colonIdx = rest.indexOf(':');
    if (colonIdx === -1) throw new Error('enc:v2:os 格式不正确');
    const fingerprint = rest.slice(0, colonIdx);
    const payload = rest.slice(colonIdx + 1);
    const parts = payload.split('.');
    if (parts.length !== 3) throw new Error('enc:v2:os 格式不正确');
    const [nonceB64, tagB64, ctB64] = parts;
    const nonce = b64u(nonceB64);
    if (nonce.length !== 12) throw new Error('nonce 长度异常');
    const tag = b64u(tagB64);
    const ct = b64u(ctB64);

    const keyBuf = opts.osKey || resolveOsKey({ ...opts, fingerprint });
    if (!keyBuf) throw new Error('OS 凭据密钥未找到或系统密钥库不可用');
    if (fingerprint && keyFingerprint(keyBuf) !== fingerprint) {
      throw new Error('OS 凭据密钥指纹不匹配');
    }

    const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, nonce);
    decipher.setAuthTag(tag);
    try {
      return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    } catch {
      throw new Error('解密失败（OS 密钥不匹配或数据损坏）');
    }
  }

  // enc:v2:env:<keyFingerprint>:<nonce>.<tag>.<ct>
  if (value.startsWith(ENC_V2_ENV_PREFIX)) {
    const rest = value.slice(ENC_V2_ENV_PREFIX.length);
    const colonIdx = rest.indexOf(':');
    const payload = colonIdx === -1 ? rest : rest.slice(colonIdx + 1);
    const parts = payload.split('.');
    if (parts.length !== 3) throw new Error('enc:v2:env 格式不正确');
    const [nonceB64, tagB64, ctB64] = parts;
    const nonce = b64u(nonceB64);
    if (nonce.length !== 12) throw new Error('nonce 长度异常');
    const tag = b64u(tagB64);
    const ct = b64u(ctB64);
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(secret), nonce);
    decipher.setAuthTag(tag);
    try {
      return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    } catch {
      throw new Error('解密失败（环境变量密钥不匹配或数据损坏）');
    }
  }

  throw new Error('不是 enc: 格式');
}

/** 加密凭据值（默认 enc:v1，支持 opts.format === 'v2:os'） */
export function encryptWithSecret(plain, secret, opts = {}) {
  if (opts.format === 'v2:os' || opts.useOsKey) {
    const keyBuf = opts.osKey || resolveOsKey(opts);
    if (keyBuf) {
      const fp = keyFingerprint(keyBuf);
      const nonce = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, nonce);
      const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
      return ENC_V2_OS_PREFIX + fp + ':' + [nonce, cipher.getAuthTag(), ct].map((b) => b.toString('base64url')).join('.');
    }
  }
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(secret), nonce);
  const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return ENC_V1_PREFIX + [nonce, cipher.getAuthTag(), ct].map((b) => b.toString('base64url')).join('.');
}

/** 值可能加密也可能明文，统一转明文；失败返回 null（不抛错） */
export function safeDecrypt(value, secret, opts = {}) {
  if (typeof value !== 'string') return null;
  if (!isEncrypted(value)) return value;
  try { return decryptWithSecret(value, secret, opts); } catch { return null; }
}

/** 明文/加密的 JSON 字符串 → 解析后的对象；失败返回 null */
export function decryptJsonOpt(value, secret, opts = {}) {
  const plain = safeDecrypt(value, secret, opts);
  if (plain === null) return null;
  try { return JSON.parse(plain); } catch { return null; }
}

/** 解码 JWT payload（不校验签名，仅用于展示/识别用户，与 zcode 客户端自身用途一致） */
export function decodeJwt(jwt) {
  try {
    const seg = String(jwt).split('.')[1];
    if (!seg) return null;
    return JSON.parse(Buffer.from(seg, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

/**
 * 从凭据对象里提取账号身份：{ provider, username, displayName, email, userId, linkedBigModel }。
 * 适配 ZCode 4.0：
 *   - 支持 active_provider 为 zai_cn / zai / bigmodel
 *   - 支持 oauth:linked_bigmodel 关联账户提取
 *   - 支持从 account-provider:account:*:identity 兜底识别
 */
export function identityWithSecret(creds, secret, opts = {}) {
  const id = { provider: 'bigmodel', username: null, displayName: null, email: null, userId: null, linkedBigModel: null };
  if (!creds || typeof creds !== 'object') return id;

  const apRaw = creds['oauth:active_provider'];
  if (typeof apRaw === 'string') {
    const plain = isEncrypted(apRaw) ? safeDecrypt(apRaw, secret, opts) : apRaw;
    if (plain) id.provider = plain;
  } else {
    // 自动推断 provider
    if (creds['oauth:zai_cn:access_token'] || creds['oauth:zai_cn:user_info']) {
      id.provider = 'zai_cn';
    } else if (creds['oauth:zai:access_token'] || creds['oauth:zai:user_info']) {
      id.provider = 'zai';
    } else if (creds['account-provider:account:zai-start-plan:identity'] || creds['account-provider:account:zai-individual-coding-plan:identity']) {
      id.provider = 'zai_cn';
    } else if (creds['oauth:bigmodel:access_token'] || creds['oauth:bigmodel:user_info'] || creds['account-provider:account:bigmodel-individual-coding-plan:identity']) {
      id.provider = 'bigmodel';
    }
  }

  // 1. 读取当前 provider 的 user_info
  const ui = decryptJsonOpt(creds[`oauth:${id.provider}:user_info`], secret, opts);
  if (ui && typeof ui === 'object') {
    id.username = typeof ui.username === 'string' ? ui.username : null;
    id.displayName = typeof ui.displayName === 'string' ? ui.displayName : null;
    id.email = typeof ui.email === 'string' ? ui.email
      : typeof ui.rawProfile?.email === 'string' ? ui.rawProfile.email : null;
    if (ui.id !== undefined && ui.id !== null) {
      id.userId = typeof ui.id === 'string' ? ui.id : JSON.stringify(ui.id);
    } else if (ui.user_id !== undefined && ui.user_id !== null) {
      id.userId = typeof ui.user_id === 'string' ? ui.user_id : JSON.stringify(ui.user_id);
    }
  }

  // 2. 读取 linked_bigmodel
  const linkedRaw = creds['oauth:linked_bigmodel'];
  if (linkedRaw) {
    const linked = decryptJsonOpt(linkedRaw, secret, opts);
    if (linked && typeof linked === 'object') {
      const custId = linked.customerId ?? linked.customer_id ?? null;
      const at = linked.accessToken ?? linked.access_token ?? null;
      id.linkedBigModel = {
        customerId: custId ? String(custId) : null,
        accessToken: at ? String(at) : null,
      };
    }
  }

  // 3. 兜底提取 userId
  if (!id.userId) {
    const at = creds[`oauth:${id.provider}:access_token`];
    const plain = typeof at === 'string' ? (isEncrypted(at) ? safeDecrypt(at, secret, opts) : at) : null;
    const jwt = plain ? decodeJwt(plain) : null;
    if (jwt) id.userId = jwt.user_id ?? jwt.sub ?? null;
  }
  if (!id.userId && creds.zcodejwttoken) {
    const plain = typeof creds.zcodejwttoken === 'string' ? (isEncrypted(creds.zcodejwttoken) ? safeDecrypt(creds.zcodejwttoken, secret, opts) : creds.zcodejwttoken) : null;
    const jwt = plain ? decodeJwt(plain) : null;
    if (jwt) id.userId = jwt.user_id ?? jwt.sub ?? null;
  }
  if (!id.userId && id.linkedBigModel?.customerId) {
    id.userId = id.linkedBigModel.customerId;
  }
  if (!id.userId) {
    // 从 account-provider:account:*:identity 提取
    for (const [k, v] of Object.entries(creds)) {
      if (k.startsWith('account-provider:account:') && k.endsWith(':identity')) {
        const plain = typeof v === 'string' ? (isEncrypted(v) ? safeDecrypt(v, secret, opts) : v) : null;
        if (plain && plain.trim()) {
          id.userId = plain.trim();
          break;
        }
      }
    }
  }
  if (!id.userId) {
    // 从 project-key-location 中寻找 customerId/userId
    for (const k of Object.keys(creds)) {
      if (k.startsWith('project-key-location:')) {
        const m = k.match(/%22(\d{10,25})%22/);
        if (m) {
          id.userId = m[1];
          break;
        }
      }
    }
  }

  return id;
}

export function identityLabel(id) {
  if (!id) return null;
  if (id.displayName) return id.displayName;
  if (id.username) return id.username;
  if (id.email) return id.email;
  if (id.userId) {
    const s = String(id.userId);
    return s.length > 8 ? `UID ${s.slice(0, 4)}...${s.slice(-4)}` : `UID ${s}`;
  }
  return null;
}

/** 是否已登录：必须持有非空登录凭据（oauth:*:access_token 或 zcodejwttoken）。
 *  不能凭残留的 account-provider:account:*:identity / project-key-location / oauth:linked_bigmodel
 *  判为已登录——ZCode 注销或切号时这些键会残留在 credentials.json 里，误判会导致扫描/导入无 token 的空壳账号。 */
export function isLoggedIn(creds) {
  if (!creds || typeof creds !== 'object') return false;
  const hasOAuthToken = Object.entries(creds).some(
    ([k, v]) => k.startsWith('oauth:') && k.endsWith(':access_token') && typeof v === 'string' && v.trim().length > 0,
  );
  if (hasOAuthToken) return true;
  const jwt = creds.zcodejwttoken;
  return typeof jwt === 'string' && jwt.trim().length > 0;
}

const DEVICE_KEY_PREFIX = 'web-remote-control:';

/**
 * 账号去重用的规范化哈希：剔除设备相关键（web-remote-control:…）后对 JSON 取 SHA256。
 */
function stableStringify(v) {
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
  }
  return JSON.stringify(v);
}

export function canonicalHash(creds) {
  let obj = creds;
  if (creds && typeof creds === 'object' && !Array.isArray(creds)) {
    obj = Object.fromEntries(Object.entries(creds).filter(([k]) => !k.startsWith(DEVICE_KEY_PREFIX)));
  }
  return crypto.createHash('sha256').update(stableStringify(obj)).digest('hex');
}
