/**
 * 本机 WorkBuddy 客户端凭据 — 读取已登录账号、切换当前账号。
 *
 * WorkBuddy（5.13+）把会话迁移到用户主目录：
 *   国内版：~/.workbuddy/auth/workbuddy-desktop.info（Windows：%USERPROFILE%\.workbuddy\auth\）
 *   国际版：~/.workbuddy-ai/auth/workbuddy-desktop-ai.info
 * 5.13 之前（以及 CodeBuddy CLI / 插件）把会话存在旧目录：
 *   Windows: %LOCALAPPDATA%\CodeBuddyExtension\Data\Public\auth\<认证ID>.info
 *   macOS:   ~/Library/Application Support/CodeBuddyExtension/Data/Public/auth/
 *   Linux:   ~/.local/share/CodeBuddyExtension/Data/Public/auth/
 * 5.13+ 首次启动会把旧目录凭据迁移过去并留下 .migrated 标记，此后旧目录文件被冻结不再读取。
 * 当前会话是 workbuddy-desktop.info（国际版客户端用 workbuddy-desktop-ai.info），带时间戳的同名文件是客户端留下的历史会话。
 * 文件结构：{ account: { uid, nickname, phoneNumber, enterpriseId… }, auth: { accessToken, refreshToken, expiresAt, domain… }, accounts: [...] }
 *
 * 切换账号：原子写入活动凭据目录（已迁移时同步镜像已存在的旧目录，兼顾回退与 CLI 共用）+ 删除同目录的 "<文件>.logged-out" 登出标记；
 * WorkBuddy 监听该文件，外部改动会被直接应用（客户端日志 "External change applied to session"）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import cp from 'node:child_process';
import { inspectToken } from './workbuddyClient.js';
import { customExeCandidates, customInstallDir } from './clientDirs.js';

// ===================== WorkBuddy 5.6+ $wbEncrypted 信封加解密 =====================

export function isWbEncrypted(val) {
  return !!val && typeof val === 'object' && !Array.isArray(val) && val.$wbEncrypted === 1 && typeof val.envelope === 'string';
}

export function buildEnvelopeAAD(env) {
  const FRAMING_FIELD = 2, FMT_FIELD = 'WBEV1', AAD_DOMAIN = Buffer.from('WB-AAD\0', 'ascii');
  const lp = (s) => { const b = Buffer.from(s, 'utf8'); const l = Buffer.alloc(4); l.writeUInt32BE(b.length); return Buffer.concat([l, b]); };
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  return Buffer.concat([
    AAD_DOMAIN, Buffer.from([1]), lp(FMT_FIELD), lp('sym-v1'), u32(env.suite || 1),
    lp(env.keyId || ''), Buffer.from([FRAMING_FIELD]), Buffer.from([0]), Buffer.from([0]),
  ]);
}

export function openEnvelope(encObj, key) {
  const env = JSON.parse(Buffer.from(encObj.envelope, 'base64').toString('utf8'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(env.nonce, 'base64'), { authTagLength: 16 });
  decipher.setAAD(buildEnvelopeAAD(env));
  decipher.setAuthTag(Buffer.from(env.authTag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(env.ciphertext, 'base64')), decipher.final()]).toString('utf8');
}

export function sealEnvelope(plaintext, key, template = {}) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
  const env = {
    suite: template.suite || 1,
    keyId: template.keyId || '',
    nonce: nonce.toString('base64'),
  };
  cipher.setAAD(buildEnvelopeAAD(env));
  const ciphertext = Buffer.concat([cipher.update(String(plaintext || ''), 'utf8'), cipher.final()]);
  env.authTag = cipher.getAuthTag().toString('base64');
  env.ciphertext = ciphertext.toString('base64');
  return {
    $wbEncrypted: 1,
    envelope: Buffer.from(JSON.stringify(env)).toString('base64'),
  };
}

let cachedMasterKey = null;
let masterKeyFailAt = 0;
let masterKeyInflight = null;
const KEY_RETRY_MS = 60000;

/**
 * 经 WorkBuddy 官方 Electron（ELECTRON_RUN_AS_NODE=1）子进程调用原生存储绑定提取密钥。
 * 内存缓存 + 在途去重，失败 60s 内退避；绝不写盘，绝不写日志。
 * 必须 async：spawnSync 会同步卡死事件循环——桌面壳把 daemon 跑在 Electron 主进程里，
 */
export async function getWorkbuddyMasterKey(clientPath) {
  if (cachedMasterKey) return cachedMasterKey;
  if (masterKeyFailAt && Date.now() - masterKeyFailAt < KEY_RETRY_MS) return null;
  if (masterKeyInflight) return masterKeyInflight;
  const rawExe = clientPath || detectWorkbuddy().clientPath;
  if (!rawExe) return null;
  // 5.12.1+/5.13+ 顶层 WorkBuddy.exe 仅是原生启动器，真正的 Electron 主程序在 versions/<版本>/WorkBuddy-app.exe
  const exe = resolveWorkbuddyElectronExe(rawExe);
  // #52 防线：被污染的缓存值（如 workbuddy-switch 的 exe）绝不能拉起——非 Electron
  // 程序不消费 -e 参数，会弹出自己的 GUI 窗口 2 秒后被 kill（报告者实测复现现象）。
  if (!exe || !looksLikeWbElectronClient(exe)) {
    masterKeyFailAt = Date.now();
    return null;
  }

  const code = [
    "let b;",
    "try { b = process._linkedBinding('electron_browser_workbuddy_storage'); } catch {}",
    "if (!b) { try { b = require('electron').workbuddyStorage; } catch {} }",
    "const p = b && typeof b.loggerGet === 'function' ? JSON.parse(b.loggerGet()) : null;",
    "if (p && typeof p.atRestSecretKey === 'string') process.stdout.write(p.atRestSecretKey);",
  ].join('\n');
  masterKeyInflight = new Promise((resolve) => {
    let child = null;
    const settle = (key) => {
      try { child?.kill(); } catch {}
      masterKeyInflight = null;
      if (key) {
        cachedMasterKey = crypto.createHash('sha256').update(key, 'utf8').digest();
        masterKeyFailAt = 0;
        resolve(cachedMasterKey);
      } else {
        masterKeyFailAt = Date.now();
        resolve(null);
      }
    };
    const timer = setTimeout(() => settle(null), 5000);
    try {
      child = cp.spawn(exe, ['-e', code], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
      let out = '';
      child.stdout.on('data', (c) => { out += c; });
      child.on('error', () => { clearTimeout(timer); settle(null); });
      child.on('close', (statusCode) => {
        clearTimeout(timer);
        const keyRaw = out.trim();
        settle(statusCode === 0 && keyRaw.length >= 16 ? keyRaw : null);
      });
    } catch {
      clearTimeout(timer);
      settle(null);
    }
  });
  return masterKeyInflight;
}

export function resetMasterKeyCacheForTest(key = null) {
  cachedMasterKey = key;
  masterKeyFailAt = 0;
}

/** 深度解密 JSON 中的 $wbEncrypted 信封，返回包含明文的深拷贝（异步：取钥需起子进程） */
export async function decryptSessionJson(session, clientPath) {
  if (!session || typeof session !== 'object') return session;
  let key = null;
  const clone = JSON.parse(JSON.stringify(session));

  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      if (isWbEncrypted(v)) {
        if (!key) key = getWorkbuddyMasterKey(clientPath);
        if (key) {
          try {
            node[k] = openEnvelope(v, key);
          } catch {
            /* 解密失败保留原信封 */
          }
        }
      } else if (v && typeof v === 'object') {
        walk(v);
      }
    }
  };

  walk(clone);
  // walk 内取到的 key 是 Promise（getWorkbuddyMasterKey 首次异步），等待后再逐信封解密
  const resolvedKey = await key;
  if (resolvedKey) {
    const walkDecrypt = (node) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(walkDecrypt); return; }
      for (const [k, v] of Object.entries(node)) {
        if (isWbEncrypted(v)) {
          try { node[k] = openEnvelope(v, resolvedKey); } catch { /* 保留原信封 */ }
        } else if (v && typeof v === 'object') walkDecrypt(v);
      }
    };
    walkDecrypt(clone);
  }
  return clone;
}

// ===================== 凭据与会话管理 =====================

function userHomeDir() {
  if (process.platform === 'win32') return process.env.USERPROFILE || os.homedir();
  return process.env.HOME || os.homedir();
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

/** 5.13 之前（以及 CodeBuddy CLI / 插件共用）的旧凭据目录 */
export function legacyWorkbuddyAuthDir() {
  const home = userHomeDir();
  const tail = ['CodeBuddyExtension', 'Data', 'Public', 'auth'];
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), ...tail);
  }
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', ...tail);
  return path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), ...tail);
}

/** WorkBuddy 5.13+ 迁移后的新凭据目录（国内 ~/.workbuddy/auth，国际 ~/.workbuddy-ai/auth） */
export function workbuddyV513AuthDir(flavor = 'cn') {
  return path.join(userHomeDir(), flavor === 'intl' ? '.workbuddy-ai' : '.workbuddy', 'auth');
}

function hasMigratedAuthDir(flavor = 'cn', legacyDir = legacyWorkbuddyAuthDir()) {
  const newDir = workbuddyV513AuthDir(flavor);
  if (isDir(newDir)) return true;
  if (flavor === 'intl') {
    return fs.existsSync(path.join(legacyDir, 'workbuddy-desktop-ai.info.migrated'));
  }
  return fs.existsSync(path.join(legacyDir, 'workbuddy-desktop.info.migrated'))
    || fs.existsSync(path.join(legacyDir, '.migrated'));
}

/**
 * 当前生效的 WorkBuddy 凭据目录（issue #84：5.13+ 优先返回 ~/.workbuddy/auth，
 * 未迁移的旧版回落 CodeBuddyExtension/Data/Public/auth）。
 */
export function workbuddyAuthDir(flavor = 'cn') {
  const legacyDir = legacyWorkbuddyAuthDir();
  if (flavor === 'intl') {
    if (hasMigratedAuthDir('intl', legacyDir)) return workbuddyV513AuthDir('intl');
    const cnNew = workbuddyV513AuthDir('cn');
    if (isDir(cnNew) && fs.existsSync(path.join(cnNew, 'workbuddy-desktop-ai.info'))) return cnNew;
    return legacyDir;
  }
  return hasMigratedAuthDir('cn', legacyDir) ? workbuddyV513AuthDir('cn') : legacyDir;
}

const CURRENT_RE = /^[a-z0-9-]+\.info$/i;           // workbuddy-desktop.info
const HISTORY_RE = /^[a-z0-9-]+\.\d{4}-.*\.info$/i;  // workbuddy-desktop.<时间戳>.<pid>.<uuid>.info

/** 会话 JSON → 账号记录（供 addAccount），不含网络请求。
 * 异步：含 $wbEncrypted 信封时需起 WorkBuddy 子进程取钥解密——
 * 绝不用 spawnSync（会同步卡死 Electron 主进程事件循环 → 客户端「未响应」）。 */
export async function sessionToAccount(rawSession, source, clientPath) {
  // 如果会话包含 $wbEncrypted 信封，先进行安全解密
  const session = await decryptSessionJson(rawSession, clientPath);
  const token = session?.auth?.accessToken;
  if (typeof token !== 'string' || !token) return null;
  const info = inspectToken(token);
  if (!info.provider) return null;
  const acc = session.account || {};
  const auth = session.auth || {};
  const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

  // 手机号：优先未脱敏的 phoneNumber；若被客户端脱敏（含 *）或为空，回退到从 JWT 解析的大陆手机号
  const rawPhone = typeof acc.phoneNumber === 'string' ? acc.phoneNumber.trim() : '';
  const isRedacted = rawPhone.includes('*');
  const phone = (!rawPhone || isRedacted) ? (info.phone || rawPhone || null) : rawPhone;

  // 原 rawSession 结构原样保留在 meta.session，便于切换账号时原汁原味还原
  const rawAuth = rawSession?.auth || auth;
  const { accessToken: _a, refreshToken: _r, ...authRest } = rawAuth;
  return {
    provider: info.provider,
    token,
    refreshToken: auth.refreshToken || null,
    expiresAt: iso(auth.expiresAt) || info.expiresAt,
    uid: acc.uid || info.uid,
    name: acc.nickname || acc.name || null,
    email: acc.email || null,
    source,
    meta: {
      domain: auth.domain || info.host,
      enterpriseId: acc.enterpriseId || null,
      phone,
      refreshExpiresAt: iso(auth.refreshExpiresAt),
      session: {
        account: rawSession?.account || acc,
        auth: authRest,
        accounts: Array.isArray(rawSession?.accounts) ? rawSession.accounts : (session.accounts || []),
        ...(Array.isArray(rawSession?.allAccounts || session.allAccounts) ? { allAccounts: rawSession?.allAccounts || session.allAccounts } : {}),
      },
    },
  };
}

/**
 * 读取本机 WorkBuddy 会话：当前会话 + 历史会话（按 uid 去重，保留最新）。
 * 5.13+ 已迁移到 ~/.workbuddy/auth（国际 ~/.workbuddy-ai/auth）时，同时扫描新旧目录以保留历史会话，
 * 但只认新目录里的活动会话为 current——防止旧目录冻结文件（或升级前误写的旧文件）抢占「客户端当前登录」。
 * @returns {{ dir, accounts: Array<{...账号记录, current: boolean, file, fileTime}>, errors }}
 */
export async function readWorkbuddySessions(options = {}) {
  const dir = options.dir || workbuddyAuthDir();
  const clientPath = options.clientPath !== undefined ? options.clientPath : detectWorkbuddy().clientPath;
  const out = { dir, accounts: [], errors: [] };

  const legacyDir = legacyWorkbuddyAuthDir();
  const cnNewDir = workbuddyV513AuthDir('cn');
  const intlNewDir = workbuddyV513AuthDir('intl');
  const cnMigrated = !options.dir && hasMigratedAuthDir('cn', legacyDir);
  const intlMigrated = !options.dir && (
    hasMigratedAuthDir('intl', legacyDir)
    || (cnMigrated && fs.existsSync(path.join(cnNewDir, 'workbuddy-desktop-ai.info')))
  );

  const scanEntries = options.dir
    ? [{ dir: options.dir, legacy: false }]
    : (() => {
        const seen = new Set();
        const list = [];
        for (const entry of [
          { dir: cnNewDir, legacy: false },
          { dir: intlNewDir, legacy: false },
          { dir: legacyDir, legacy: true },
        ]) {
          const norm = path.resolve(entry.dir);
          if (seen.has(norm) || !isDir(entry.dir)) continue;
          seen.add(norm);
          list.push(entry);
        }
        return list;
      })();

  const byUid = new Map();
  // 密钥只取一次给整个目录用：缓存未命中时首个加密文件触发一次子进程（异步不阻塞），
  // 之后的文件全部走内存缓存；明文文件在密钥不可用时仍可正常收割
  let keyPromise = null;
  for (const { dir: scanDir, legacy } of scanEntries) {
    let names = [];
    try { names = fs.readdirSync(scanDir); } catch { continue; }
    for (const name of names) {
      if (!CURRENT_RE.test(name) && !HISTORY_RE.test(name)) continue;
      const file = path.join(scanDir, name);
      try {
        const isCurrentFile = !HISTORY_RE.test(name);
        if (isCurrentFile && fs.existsSync(`${file}.logged-out`)) continue;   // 已登出
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        const rec = await sessionToAccount(parsed, isCurrentFile ? 'WorkBuddy 当前登录' : 'WorkBuddy 历史会话', clientPath);
        if (!rec) continue;
        // 5.13+ 迁移后旧目录文件已被客户端冻结：仍作为历史会话收录防丢号，但不算「当前登录」
        const superseded = legacy && (rec.provider === 'workbuddy-intl' ? intlMigrated : cnMigrated);
        const current = isCurrentFile && !superseded;
        if (superseded) rec.source = 'WorkBuddy 历史会话';
        const fileTime = fs.statSync(file).mtimeMs;
        const item = { ...rec, current, file, fileTime };
        const prev = byUid.get(rec.uid);
        if (!prev || (current && !prev.current) || (current === prev.current && fileTime > prev.fileTime)) byUid.set(rec.uid, item);
      } catch (e) {
        out.errors.push({ file, error: e.message });
      }
    }
  }
  void keyPromise;
  out.accounts = [...byUid.values()].sort((a, b) => b.current - a.current || b.fileTime - a.fileTime);
  return out;
}

/**
 * 国内/国际两个桌面端各自的当前登录 uid（未登录的档位为 null）。
 * 两者是独立会话文件（workbuddy-desktop.info / workbuddy-desktop-ai.info），可同时各有一个 current；
 * 会话归属按 provider 区分（workbuddy=国内 realm 签发 / workbuddy-intl=国际 realm）。
 */
export async function currentWorkbuddyUids() {
  const accounts = (await readWorkbuddySessions()).accounts;
  return {
    cn: accounts.find((a) => a.current && a.provider !== 'workbuddy-intl')?.uid || null,
    intl: accounts.find((a) => a.current && a.provider === 'workbuddy-intl')?.uid || null,
  };
}

/** 当前国内版 WorkBuddy 客户端登录的 uid（国际版用 currentWorkbuddyUids().intl）。异步：见 readWorkbuddySessions。 */
export async function currentWorkbuddyUid() {
  return (await currentWorkbuddyUids()).cn;
}

// 客户端可执行文件候选（VS Code 系安装惯例：%LOCALAPPDATA%\Programs\<名>\<名>.exe）。
// 「已安装」只认 exe：凭据目录不能当依据——CreditDaddy 自己切换时 mkdir 也会把目录建出来
// （无客户端时静默切换留下的空壳目录），拿目录判断会把没装客户端的机器误报成已安装。
const CLIENT_CANDIDATES = process.platform === 'win32'
  ? [
      ['Programs', 'WorkBuddy', 'WorkBuddy.exe'],
      ['Programs', 'WorkBuddyAI', 'WorkBuddyAI.exe'],
      ['Programs', 'CodeBuddy CN', 'CodeBuddy CN.exe'],
      ['Programs', 'CodeBuddy', 'CodeBuddy.exe'],
      ['WorkBuddy', 'WorkBuddy.exe'],
      ['WorkBuddyAI', 'WorkBuddyAI.exe'],
      ['CodeBuddy CN', 'CodeBuddy CN.exe'],
      ['CodeBuddy', 'CodeBuddy.exe'],
    ]
  : process.platform === 'darwin'
    ? [
        '/Applications/WorkBuddy.app',
        '/Applications/WorkBuddy AI.app',
        '/Applications/CodeBuddy CN.app',
        '/Applications/CodeBuddy.app',
      ]
    : [];

// ── 自定义安装路径发现（issue #46） ──
// 客户端装在 D:/E: 盘或自定义目录时，CLIENT_CANDIDATES 的固定路径全部落空，面板误判「未安装」
// 并硬拦切换。这里按「注册表 Uninstall 键 → 进程路径」两路兜底。
//
// ⚠️ 性能铁律（1.6.6 白屏事故）：detectWorkbuddy 是**同步函数**且被 /api/status 每轮调用，
// 绝不能在里面 spawn 子进程（spawnSync 起 PowerShell/reg 会卡住 Electron 主进程消息泵）。
// 因此这里只做**零子进程**的注册表文件级读取：直接解析 NTUSER.DAT / SOFTWARE hive 不可行，
// 所以改走「持久缓存 + 异步预热」——异步发现结果写进模块级缓存，detectWorkbuddy 只读缓存。
let discoveredClientPath = null;   // 异步发现到的自定义安装路径（进程内缓存）
let discoverPromise = null;        // 在途去重

const CLIENT_BLACKLIST_RE = /switch|launcher|uninstall|setup|crashpad|updater|squirrel/i;

function compareVersionDesc(a, b) {
  const split = (s) => {
    const [ver, ...rest] = String(s).split('-');
    return [ver.split('.').map((n) => Number(n) || 0), rest.join('-')];
  };
  const [av, ar] = split(a);
  const [bv, br] = split(b);
  for (let i = 0; i < Math.max(av.length, bv.length); i++) {
    if ((av[i] || 0) !== (bv[i] || 0)) return (bv[i] || 0) - (av[i] || 0);
  }
  const an = Number(ar), bn = Number(br);
  if (Number.isFinite(an) && Number.isFinite(bn) && an !== bn) return bn - an;
  return br.localeCompare(ar);
}

/** 候选 exe 是否像「真 WorkBuddy/CodeBuddy Electron 客户端」（issue #52 防误判闸）：
 *  - 文件名排除：同厂工具（workbuddy-switch 等）名字里带产品词但不是客户端；
 *  - Electron 二进制校验：真客户端内嵌 electron.exe 图标资源，Rust/原生 GUI 程序没有——
 *    零子进程（读文件字节，不起进程），误判的代价是 getWorkbuddyMasterKey 把
 *    非 Electron exe 当 Electron 拉起来（弹自己的 GUI 窗口 2 秒后被 kill，#52 现象）。 */
function looksLikeWbElectronClient(exePath) {
  const p = String(exePath || '');
  const base = path.basename(p).replace(/\.exe$/i, '');
  // 文件名黑名单：第三方/衍生工具（不区分大小写，workbuddy-switch / wb-switch-rust 等全拦）
  if (CLIENT_BLACKLIST_RE.test(base)) return false;
  // Electron 指纹：官方客户端由 electron-builder 打包，exe 内嵌 'Electron' 的 PE 资源段。
  // 读文件头 2MB 扫 ASCII 'Electron'——Electron exe 必中，Rust/Go/原生 GUI 基本不会误含。
  try {
    const fd = fs.openSync(p, 'r');
    try {
      const buf = Buffer.alloc(2 * 1024 * 1024);
      const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
      return buf.slice(0, bytes).includes('Electron');
    } finally { fs.closeSync(fd); }
  } catch { return false; }
}

/**
 * 扫描 <installDir>/versions/<版本号>/ 下的真实客户端主程序（WorkBuddy 5.12.1+/5.13+）：
 * 按语义版本号降序选取最新版本目录下的 WorkBuddy-app.exe / WorkBuddyAI-app.exe。
 */
function resolveVersionedExe(installDir, hintName = '', { requireElectron = false } = {}) {
  const versionsDir = path.join(installDir, 'versions');
  if (!isDir(versionsDir)) return null;
  let versions = [];
  try {
    versions = fs.readdirSync(versionsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && /^\d+(\.\d+)*/.test(e.name))
      .map((e) => e.name)
      .sort(compareVersionDesc);
  } catch { return null; }

  const hint = String(hintName || '').replace(/\.exe$/i, '').replace(/-app$/i, '');
  const names = /^workbuddyai$/i.test(hint)
    ? ['WorkBuddyAI-app.exe', 'WorkBuddy-app.exe', 'WorkBuddyAI.exe']
    : /^workbuddy$/i.test(hint)
      ? ['WorkBuddy-app.exe', 'WorkBuddy.exe']
      : hint
        ? [`${hint}-app.exe`, `${hint}.exe`, 'WorkBuddy-app.exe', 'WorkBuddyAI-app.exe']
        : ['WorkBuddy-app.exe', 'WorkBuddyAI-app.exe', 'WorkBuddy.exe', 'WorkBuddyAI.exe'];

  for (const ver of versions) {
    for (const name of names) {
      const cand = path.join(versionsDir, ver, name);
      try {
        if (!fs.existsSync(cand)) continue;
        if (!requireElectron || looksLikeWbElectronClient(cand)) return cand;
      } catch {}
    }
  }
  return null;
}

/**
 * 把客户端安装目录或顶层启动器（WorkBuddy.exe / WorkBuddy.app）解析到真正可运行
 * ELECTRON_RUN_AS_NODE 的 Electron 主程序（5.12.1+/5.13+ 为 versions/<ver>/WorkBuddy-app.exe）。
 */
export function resolveWorkbuddyElectronExe(exeOrDir) {
  const p = String(exeOrDir || '').trim();
  if (!p) return null;

  if (p.toLowerCase().endsWith('.app') && isDir(p)) {
    const bundleName = path.basename(p, '.app');
    for (const name of [bundleName, 'WorkBuddy', 'WorkBuddy AI', 'WorkBuddyAI']) {
      const bin = path.join(p, 'Contents', 'MacOS', name);
      try { if (fs.existsSync(bin)) return bin; } catch {}
    }
    return null;
  }

  if (isDir(p)) {
    const versioned = resolveVersionedExe(p, '', { requireElectron: true });
    if (versioned) return versioned;
    for (const name of ['WorkBuddy.exe', 'WorkBuddyAI.exe', 'CodeBuddy CN.exe', 'CodeBuddy.exe']) {
      const cand = path.join(p, name);
      try { if (fs.existsSync(cand) && looksLikeWbElectronClient(cand)) return cand; } catch {}
    }
    return null;
  }

  const base = path.basename(p).replace(/\.exe$/i, '');
  if (CLIENT_BLACKLIST_RE.test(base)) return null;

  // 顶层 WorkBuddy.exe / WorkBuddyAI.exe 可能是轻量启动器：优先解析同目录 versions/<ver>/*-app.exe
  if (!/-app$/i.test(base)) {
    const versioned = resolveVersionedExe(path.dirname(p), base, { requireElectron: true });
    if (versioned) return versioned;
  }
  try { return fs.existsSync(p) ? p : null; } catch { return null; }
}

/** 异步预热：注册表 / 进程探测（唯一允许起子进程的地方，且绝不阻塞调用方）。
 * 契约：**永远返回 Promise**（已发现 / 非 win32 时 resolve 现状）——调用方都挂 .catch，
 * 返回 null/undefined 会在 NAS 与已预热的 Windows 机器上直接 TypeError（1.7.0 审计发现）。 */
export function warmWorkbuddyClientPath() {
  if (process.platform !== 'win32' || discoveredClientPath) return Promise.resolve(discoveredClientPath);
  if (discoverPromise) return discoverPromise;
  discoverPromise = (async () => {
    try {
      // ① 注册表 Uninstall 键：DisplayIcon / InstallLocation 指向真实安装目录。
      //    /f 模糊搜索会误命中名字含产品词的第三方工具（#52：workbuddy-switch 的
      //    DisplayIcon 指 wb-switch-rust.exe，曾被当客户端缓存 → 反复弹窗），
      //    所以命中后必须经 resolveWorkbuddyElectronExe + looksLikeWbElectronClient 双闸才入缓存。
      const out = await new Promise((resolve) => {
        cp.execFile('reg', ['query', 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall', '/s', '/f', 'WorkBuddy', '/d'],
          { encoding: 'utf8', windowsHide: true, timeout: 4000, maxBuffer: 2 * 1024 * 1024 },
          (err, stdout) => resolve(err ? '' : String(stdout)));
      });
      let hits = String(out).match(/(?:DisplayIcon|InstallLocation)\s+REG_SZ\s+([^\r\n]+)/gi) || [];
      // CodeBuddy 是另一个产品名，再查一次
      const out2 = await new Promise((resolve) => {
        cp.execFile('reg', ['query', 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall', '/s', '/f', 'CodeBuddy', '/d'],
          { encoding: 'utf8', windowsHide: true, timeout: 4000, maxBuffer: 2 * 1024 * 1024 },
          (err, stdout) => resolve(err ? '' : String(stdout)));
      });
      hits = hits.concat(String(out2).match(/(?:DisplayIcon|InstallLocation)\s+REG_SZ\s+([^\r\n]+)/gi) || []);
      for (const line of hits) {
        // DisplayIcon 常见值：D:\Apps\WorkBuddy\WorkBuddy.exe / "...\WorkBuddy.exe",0
        const raw = line.replace(/^(?:DisplayIcon|InstallLocation)\s+REG_SZ\s+/i, '').trim().replace(/^"(.*)"(?:,\d+)?$/, '$1').replace(/,\d+$/, '');
        const resolved = resolveWorkbuddyElectronExe(raw);
        if (resolved && looksLikeWbElectronClient(resolved)) { discoveredClientPath = resolved; return; }
      }
      // ② 运行中的进程路径（客户端已启动但注册表没写 DisplayIcon 的情况，兼容 5.12+/5.13+ WorkBuddy-app.exe）——同闸
      const ps = await new Promise((resolve) => {
        cp.execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command',
          "Get-Process -Name 'WorkBuddy*','CodeBuddy*' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Path -Unique"],
          { encoding: 'utf8', windowsHide: true, timeout: 4000 },
          (err, stdout) => resolve(err ? '' : String(stdout)));
      });
      for (const line of String(ps).split(/\r?\n/)) {
        const p = line.trim();
        const resolved = resolveWorkbuddyElectronExe(p);
        if (resolved && looksLikeWbElectronClient(resolved)) { discoveredClientPath = resolved; return; }
      }
    } catch { /* 探测失败只是保持「未发现」，不影响既有候选路径判定 */ }
  })().finally(() => { discoverPromise = null; });
  return discoverPromise;
}

/** 测试用：注入/清除自定义安装路径缓存 */
export function _setDiscoveredClientPathForTest(p) { discoveredClientPath = p || null; }

function winClientCandidates() {
  const local = process.env.LOCALAPPDATA || path.join(userHomeDir(), 'AppData', 'Local');
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  return [
    ...CLIENT_CANDIDATES.map((cand) => path.join(local, ...cand)),
    path.join(pf, 'WorkBuddy', 'WorkBuddy.exe'),
    path.join(pf, 'WorkBuddyAI', 'WorkBuddyAI.exe'),
    path.join(pf, 'CodeBuddy CN', 'CodeBuddy CN.exe'),
    path.join(pf, 'CodeBuddy', 'CodeBuddy.exe'),
    path.join(pf86, 'WorkBuddy', 'WorkBuddy.exe'),
    path.join(pf86, 'WorkBuddyAI', 'WorkBuddyAI.exe'),
  ];
}

/**
 * 本机 WorkBuddy / CodeBuddy 客户端探测（面板「客户端：未安装」提示与切换拦截用）。
 * Linux / NAS 没有已知安装路径，退而用「凭据目录里有会话文件」判定——
 * 会话文件只有客户端登录后才写，纯 Token 导入的机器不会产生。
 * 同步、零子进程：自定义路径由 warmWorkbuddyClientPath() 异步预热进缓存（issue #46）。
 */
export function detectWorkbuddy() {
  const dir = workbuddyAuthDir();
  let dirExists = false;
  try { dirExists = fs.statSync(dir).isDirectory(); } catch { /* 未安装 / 从未登录 */ }
  let clientPath = null;
  const candidates = process.platform === 'win32' ? winClientCandidates() : CLIENT_CANDIDATES;
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) { clientPath = p; break; }
      if (process.platform === 'win32') {
        const versioned = resolveVersionedExe(path.dirname(p), path.basename(p, '.exe'));
        if (versioned) { clientPath = versioned; break; }
      }
    } catch { /* 下一个候选 */ }
  }
  // 自定义安装目录（面板设置手填，2026-11-30 通用机制）优先于自动发现
  if (!clientPath) {
    const custom = customExeCandidates('workbuddy').find((p) => { try { return fs.existsSync(p); } catch { return false; } });
    if (custom) {
      clientPath = custom;
    } else {
      const cdir = customInstallDir('workbuddy');
      if (cdir) clientPath = resolveVersionedExe(cdir);
    }
  }
  // 固定候选全落空时用异步发现的路径（自定义盘符 / 目录，issue #46）
  if (!clientPath && discoveredClientPath) {
    try { if (fs.existsSync(discoveredClientPath)) clientPath = discoveredClientPath; } catch { /* ignore */ }
  }
  // signedIn 只做轻量文件判定（当前会话文件存在且无 logged-out 标记）：
  // 绝不在此调 readWorkbuddySessions——那会对加密会话起子进程解密（异步），
  // 而 detectWorkbuddy 是同步函数且被 /api/status 每轮调用，解密等待会拖慢状态轮
  const hasSignedInIn = (authDir) => {
    if (!isDir(authDir)) return false;
    const curFile = path.join(authDir, 'workbuddy-desktop.info');
    try { if (fs.existsSync(curFile) && !fs.existsSync(`${curFile}.logged-out`)) return true; } catch {}
    // 多认证 ID 形态（workbuddy-desktop-ai.info / Tencent-Cloud.*.info 等）：目录里任一无登出标记的 .info 即视为登录态
    try {
      for (const name of fs.readdirSync(authDir)) {
        if (!CURRENT_RE.test(name) || name === 'workbuddy-desktop.info') continue;
        if (HISTORY_RE.test(name)) continue;
        if (!fs.existsSync(path.join(authDir, `${name}.logged-out`))) return true;
      }
    } catch {}
    return false;
  };
  const signedIn = (dirExists && hasSignedInIn(dir)) || hasSignedInIn(workbuddyV513AuthDir('intl'));
  return {
    dir,
    dirExists,
    clientPath,
    // 保留作者原有的安装判定（Linux 上凭据目录有会话文件时报 installed），
    // 这样面板的 WorkBuddy 切换按钮照常显示；真正的拦截放在 daemon 的切换入口。
    installed: Boolean(clientPath) || (CLIENT_CANDIDATES.length === 0 && signedIn),
    signedIn,
  };
}

/**
 * 构造 WorkBuddy 会话对象（当账号缺少 native session 时动态合成完整会话）
 */
export function buildWorkbuddySession(account) {
  const isIntl = account.provider === 'workbuddy-intl';
  const domain = account.meta?.domain || (isIntl ? 'www.codebuddy.ai' : 'www.codebuddy.cn');
  const uid = String(account.uid || '');
  const nickname = account.name || account.meta?.phone || 'User';
  const phone = account.meta?.phone ? String(account.meta.phone) : '';
  const phoneMasked = phone ? phone.slice(0, 3) + '****' + phone.slice(-4) : '';
  const accessToken = String(account.token || '');
  const refreshToken = String(account.refreshToken || '');
  const expiresAt = account.expiresAt ? new Date(account.expiresAt).getTime() : Date.now() + 30 * 86400e3;
  const now = Date.now();

  const origAccount = account.meta?.session?.account || {};
  const accountObj = {
    uid,
    nickname,
    uin: origAccount.uin || '',
    type: origAccount.type || 'personal',
    lastLogin: true,
    isCreator: false,
    isAdmin: false,
    pluginEnabled: true,
    deployStatus: { statusCode: 0, statusMsg: '', detailMsg: '' },
    accountType: '',
    sso: { domain: '', domainModifiedTimes: 0 },
    idp: '',
    areaInfoComplete: false,
    oneidAccountId: '',
    isCurrentOneIdEnterprise: false,
    isCurrentOneIdPersonal: true,
    isFirstLogin: false,
    phoneNumber: origAccount.phoneNumber || phoneMasked || phone,
    wechatOpenId: origAccount.wechatOpenId || '',
    mpOpenId: origAccount.mpOpenId || '',
    logOutEnable: false,
  };

  const authObj = {
    accessToken,
    refreshToken,
    tokenType: 'Bearer',
    sessionState: account.meta?.session?.auth?.sessionState || '',
    scope: 'acr offline_access profile basic roles email web-origins',
    domain,
    lastRefreshTime: now,
    expiresAt,
    expiresIn: Math.round((expiresAt - now) / 1000),
    refreshExpiresIn: 5183999,
    refreshExpiresAt: expiresAt + 30 * 86400e3,
  };

  return {
    account: accountObj,
    auth: authObj,
    accounts: [accountObj],
    allAccounts: [accountObj],
  };
}

/**
 * 把账号写成 WorkBuddy 当前会话（切换账号）。需要账号带有导入时保存的会话信息。
 * 如果原模板是 $wbEncrypted 信封格式，写回时将自动封包为合法信封。
 * 若无保存过的会话信息，则用账号凭据动态合成完整会话。
 * 5.13+ 优先写入迁移后的 ~/.workbuddy/auth（国际 ~/.workbuddy-ai/auth），并在旧目录已存在时同步镜像，
 * 兼顾 5.13.2 新路径、回退 5.13.1/5.12 以及 CodeBuddy CLI 共用场景。
 * @returns {{ file, previousUid }}
 */
export async function writeWorkbuddySession(account, { clientPath } = {}) {
  const s = account.meta?.session?.account ? account.meta.session : buildWorkbuddySession(account);
  if (!s?.account) throw new Error('该账号缺少 WorkBuddy 会话信息，请从本机重新导入后再切换');

  const isIntlAccount = account.provider === 'workbuddy-intl' || s.auth?.domain?.includes('.ai');
  const flavor = isIntlAccount ? 'intl' : 'cn';
  const legacyDir = legacyWorkbuddyAuthDir();
  const primaryDir = workbuddyAuthDir(flavor);
  fs.mkdirSync(primaryDir, { recursive: true });

  const primaryFileName = isIntlAccount ? 'workbuddy-desktop-ai.info' : 'workbuddy-desktop.info';
  const primaryFile = path.join(primaryDir, primaryFileName);
  let previousUid = null;
  try { previousUid = JSON.parse(fs.readFileSync(primaryFile, 'utf8'))?.account?.uid || null; } catch {}

  const ms = (iso) => (iso ? new Date(iso).getTime() : undefined);
  const rawAuth = s.auth || {};

  // 获取加密主密钥（若目标环境或模板需要加密）
  let masterKey = await getWorkbuddyMasterKey(clientPath);

  // 待写入路径（主路径最先，去重）：
  //   - 国内版：活动目录 workbuddy-desktop.info；若已迁移且旧目录已存在，同步镜像旧目录
  //   - 国际版：活动目录 workbuddy-desktop-ai.info（旧目录模式下保持兼写 workbuddy-desktop.info）；
  //             若已迁移且旧目录已存在，同步镜像旧目录 workbuddy-desktop-ai.info
  const targetPaths = [];
  const addTarget = (p) => {
    const norm = path.resolve(p);
    if (!targetPaths.some((x) => path.resolve(x) === norm)) targetPaths.push(p);
  };
  addTarget(primaryFile);
  if (isIntlAccount) {
    if (path.resolve(primaryDir) === path.resolve(legacyDir)) {
      addTarget(path.join(legacyDir, 'workbuddy-desktop.info'));
    } else if (isDir(legacyDir)) {
      addTarget(path.join(legacyDir, 'workbuddy-desktop-ai.info'));
    }
  } else if (path.resolve(primaryDir) !== path.resolve(legacyDir) && isDir(legacyDir)) {
    addTarget(path.join(legacyDir, 'workbuddy-desktop.info'));
  }

  let primaryEncrypted = false;
  let primaryNickEncrypted = false;
  let primaryTemplateEnv = null;

  for (const file of targetPaths) {
    const fileName = path.basename(file);
    let templateEnv = primaryTemplateEnv ? { ...primaryTemplateEnv } : {};
    let existing = null;

    // 检查目标文件现有模板是否加密
    try {
      existing = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (isWbEncrypted(existing.auth?.accessToken)) {
        templateEnv = JSON.parse(Buffer.from(existing.auth.accessToken.envelope, 'base64').toString('utf8'));
      } else if (isWbEncrypted(existing.auth?.refreshToken)) {
        templateEnv = JSON.parse(Buffer.from(existing.auth.refreshToken.envelope, 'base64').toString('utf8'));
      }
    } catch {}

    const existingHasPlainAccess = typeof existing?.auth?.accessToken === 'string';
    const existingHasEncAccess = isWbEncrypted(existing?.auth?.accessToken);
    const existingHasEncRefresh = isWbEncrypted(existing?.auth?.refreshToken);
    const isEncryptedTemplate = existingHasEncAccess || existingHasEncRefresh
      || (!existingHasPlainAccess && (
        primaryEncrypted
        || isWbEncrypted(rawAuth.accessToken)
        || isWbEncrypted(rawAuth.refreshToken)
        || isWbEncrypted(s.account?.nickname)
        || isWbEncrypted(s.account?.phoneNumber)
      ));

    const existingHasPlainNick = typeof existing?.account?.nickname === 'string';
    const existingHasEncNick = isWbEncrypted(existing?.account?.nickname);
    if (file === primaryFile) {
      primaryEncrypted = isEncryptedTemplate;
      primaryNickEncrypted = existingHasEncNick;
      primaryTemplateEnv = templateEnv.keyId ? { ...templateEnv } : null;
    }

    const keyId = templateEnv.keyId || (masterKey ? crypto.createHash('sha256').update(masterKey).digest('hex').slice(0, 16) : '9127dea1b44020a7');
    const sealOpts = { suite: templateEnv.suite || 1, keyId };

    const accessPayload = isEncryptedTemplate && masterKey
      ? sealEnvelope(account.token, masterKey, sealOpts)
      : account.token;

    const refreshVal = account.refreshToken || rawAuth.refreshToken;
    const refreshPayload = isEncryptedTemplate && masterKey && refreshVal && !isWbEncrypted(refreshVal)
      ? sealEnvelope(refreshVal, masterKey, sealOpts)
      : refreshVal;

    // nickname：国际端或目标模板使用 $wbEncrypted 时同步封包，已是信封则不二次封包
    const nickShouldEncrypt = Boolean(masterKey) && (
      fileName.includes('-ai')
      || existingHasEncNick
      || (!existingHasPlainNick && (primaryNickEncrypted || isWbEncrypted(s.account?.nickname)))
    );
    const nickVal = account.name || s.account.nickname || 'User';
    const nickPayload = isWbEncrypted(nickVal)
      ? nickVal
      : (nickShouldEncrypt ? sealEnvelope(nickVal, masterKey, sealOpts) : nickVal);

    const session = {
      account: {
        ...s.account,
        type: s.account.type || 'personal',
        nickname: nickPayload,
      },
      auth: {
        ...s.auth,
        accessToken: accessPayload,
        refreshToken: refreshPayload,
        expiresAt: ms(account.expiresAt) ?? s.auth?.expiresAt,
        lastRefreshTime: Date.now(),
      },
      accounts: s.accounts || [],
      ...(Array.isArray(s.allAccounts) ? { allAccounts: s.allAccounts } : {}),
    };

    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(session, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
    try { fs.unlinkSync(`${file}.logged-out`); } catch {}
  }

  return { file: primaryFile, previousUid };
}
