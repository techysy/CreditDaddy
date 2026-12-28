/**
 * 账号导入 / 导出 — 与 10router 的 OAuth 迁移文件互通。
 *
 * 加密信封与 10router src/lib/auth/secureTransfer.js 逐字节一致（10router-oauth-secure-v1）：
 *   scrypt(N=16384, r=8, p=1, 32B) 由口令派生密钥 → AES-256-GCM；salt/iv/tag/payload 均为标准 base64
 *
 * 解密后的载荷（两边通用）：
 *   { provider, exportedAt, accounts: [{ provider, name, email, uid, accessToken, refreshToken, expiresAt, providerSpecificData }] }
 * CreditDaddy 另写入 format/version，并保留旧字段 token 以兼容 v0.1.x 的导入。
 *
 * 能导入：CreditDaddy（含更名前的 QoderDaddy）明文/加密导出、10router 加密导出（取 qoder / qoder-cn / codebuddy-cn / codebuddy-intl 账号）、
 * [{name,provider,token}] 数组。10router 的 codebuddy-* 映射为 WorkBuddy。
 */

import crypto from 'node:crypto';
import { PROVIDERS, productOf } from './constants.js';
import { inspectToken } from './workbuddyClient.js';

export const TRANSFER_FORMAT = '10router-oauth-secure-v1';
export const EXPORT_FORMAT = 'creditdaddy-accounts';
const OWN_FORMATS = new Set([EXPORT_FORMAT, 'qoderdaddy-accounts', 'creditdaddy-backup']);   // 兼容更名前的 QoderDaddy 导出与完整备份文件
const KDF = { alg: 'scrypt', N: 16384, r: 8, p: 1, keyLen: 32 };
/** 导出 / 备份口令的长度下限。信封里是全部账号的 token / cookie / refresh token，scrypt(N=16384)
 *  单次推导只要几十毫秒——4 位口令离线穷举几小时就能跑完，备份还可能落在第三方 WebDAV 上。
 *  KDF 参数是 10router 互通格式的固定契约不能单方面加强，能抬的只有口令下限。
 *  只约束新导出 / 新备份；旧文件（短口令）照样能打开。 */
export const MIN_PASSPHRASE_LEN = 8;

// 10router 的提供商 ID → 本工具 provider
const PROVIDER_ALIASES = { 'codebuddy-cn': 'workbuddy', 'codebuddy-intl': 'workbuddy-intl', codebuddy: 'workbuddy' };
const toProvider = (p) => (PROVIDERS.includes(p) ? p : PROVIDER_ALIASES[p] || null);

const b64 = (buf) => Buffer.from(buf).toString('base64');
const unb64 = (s) => Buffer.from(String(s || ''), 'base64');

export class TransferError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function deriveKey(password, salt, kdf = KDF) {
  return crypto.scryptSync(String(password), salt, kdf.keyLen || 32, {
    N: kdf.N || KDF.N, r: kdf.r || KDF.r, p: kdf.p || KDF.p, maxmem: 64 * 1024 * 1024,
  });
}

/**
 * 导入文件里的 kdf 参数不可信：文件自报 {N:2,r:1,p:1} 会让 scrypt 瞬间算完（0ms vs 42ms），
 * 密钥强度被文件作者单方面降级，而且没有任何地方会提示。KDF 是本格式的固定契约（见文件头），
 * 不一致就拒收。注意 kdf 整个对象缺失时要报「参数不对」而不是「口令错误」——后者会把
 * 用户的排查方向带偏。
 */
function checkKdf(blob) {
  const k = blob?.kdf;
  if (!k || typeof k !== 'object') {
    throw new TransferError('BAD_KDF', '迁移文件缺少 KDF 参数，可能不是本工具导出的文件');
  }
  if (k.alg !== KDF.alg) {
    throw new TransferError('BAD_KDF', `不支持的 KDF 算法：${k.alg}`);
  }
  for (const f of ['N', 'r', 'p', 'keyLen']) {
    if (k[f] !== KDF[f]) {
      throw new TransferError('BAD_KDF', `KDF 参数 ${f} 与本工具不一致（文件 ${k[f]}，期望 ${KDF[f]}）：为避免密钥强度被文件单方面降级，已拒绝导入`);
    }
  }
  return k;
}

export function sealTransfer(payload, password) {
  if (typeof password !== 'string' || password.length < MIN_PASSPHRASE_LEN) {
    throw new TransferError('PASSPHRASE_TOO_SHORT', '加密口令至少 8 个字符');
  }
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(password, salt), iv);
  const ct = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(payload), 'utf8')), cipher.final()]);
  return {
    format: TRANSFER_FORMAT,
    kdf: { ...KDF, salt: b64(salt) },
    cipher: 'aes-256-gcm',
    iv: b64(iv),
    tag: b64(cipher.getAuthTag()),
    payload: b64(ct),
  };
}

export function openTransfer(blob, password) {
  if (blob?.format !== TRANSFER_FORMAT) throw new TransferError('UNSUPPORTED_FORMAT', '不是加密迁移文件');
  if (!password) throw new TransferError('NEED_PASSWORD', '该文件已加密，请输入导出时设置的口令');
  const kdf = checkKdf(blob);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(password, unb64(kdf.salt), kdf), unb64(blob.iv));
    decipher.setAuthTag(unb64(blob.tag));
    const plain = Buffer.concat([decipher.update(unb64(blob.payload)), decipher.final()]);
    return JSON.parse(plain.toString('utf8'));
  } catch {
    throw new TransferError('WRONG_PASSWORD', '口令错误或文件已损坏');
  }
}

/** 构造导出载荷（10router 兼容字段 + CreditDaddy 旧字段） */
/**
 * Trae 设备身份的出站整理（10Router 签到侧要用已注册设备号防 9074）：
 *  - psd 增补 creditDaddyTraeDevice（deviceId/machineId，无敏感件）——10R 导入端本来就
 *    持久化 psd，deviceId 零改动即达；隔壁曾计划「导入端把 meta.traeDevice 收进 psd」，
 *    现在不需要了。
 *  - meta.traeDevice 剥掉 privateKeyJwk：EC P-256 私钥只服务 CD 本机的 DeviceProof
 *    签名（refresh 链），签到接口用不到，不随载荷出本机。
 */
function stripDevicePrivateKey(provider, meta) {
  if (!String(provider).startsWith('trae') || !meta?.traeDevice?.privateKeyJwk) return meta;
  const { privateKeyJwk: _drop, ...rest } = meta.traeDevice;
  return { ...meta, traeDevice: rest };
}

export function buildExportPayload(accounts, { provider, product } = {}) {
  const list = accounts.filter((a) => (!provider || a.provider === provider) && (!product || productOf(a.provider) === product));
  const providers = [...new Set(list.map((a) => a.provider))];
  return {
    format: EXPORT_FORMAT,
    version: 2,
    provider: providers.length === 1 ? providers[0] : (provider || null),
    exportedAt: new Date().toISOString(),
    accounts: list.map((a) => ({
      provider: a.provider,
      name: a.name || a.email || null,
      email: a.email || null,
      uid: a.uid || null,
      accessToken: a.token,
      token: a.token,
      refreshToken: a.refreshToken || null,
      expiresAt: a.expiresAt || null,
      createdAt: a.createdAt,
      // 10Router 原生 Loomy 行是 authType:'apikey'（apiKey=session，sms-login 路由同款）；
      // 不带这个字段，10R 导入端按默认 oauth 落库、不写 apiKey 字段，loomy 运行时读不到凭据
      ...(a.provider === 'loomy' ? { authType: 'apikey' } : {}),
      // 灵犀 / DuMate：token 是网页会话 Cookie 罐（非 OAuth 对）。10R 导入端对
      // authType:'cookie' 的行把凭据落到 apiKey（webCookie executor 读取的字段），
      // 连接行的 authType 也与 10R 本地捕获创建的连接一致（#128 的 cookie 徽章口径）。
      ...(a.provider === 'lingxi' || a.provider === 'dumate' ? { authType: 'cookie' } : {}),
      // QuWork：10R 的 quwork 刷新器把「可续期材料」读 conn.refreshToken（GET /api/user/refresh，
      // Bearer 旧 access token——QuWork 没有独立 rt，旧 access 本身就是刷新凭据）。CD 行
      // refreshToken 恒 null，导出时把 accessToken 复制进 refreshToken 栏，10R 端 token 过期
      // 才能自续；两栏同值不增加泄漏面（本来就是同一个字符串）。
      ...(a.provider === 'quwork' && a.token ? { refreshToken: a.token } : {}),
      // AutoClaw 轮换 rt 只由 CD 持有；transfer 导出同样只能传 access，避免第三份副本互杀。
      ...(String(a.provider).startsWith('autoclaw') ? { refreshToken: null } : {}),
      // 千问办公的 rt（ory_rt_）是单次轮换：官方客户端每小时自己换新，任一副本拿去刷新都会
      // 顶掉另一侧（10Router 同步早已只推 access，见 ROTATING_RT_SYNC_PROVIDERS）。手动导出 /
      // WebDAV 备份同样不能带——文件导入 10Router 后那边会拿它续期，源机客户端被强制重登。
      ...(String(a.provider).startsWith('qwenwork') ? { refreshToken: null } : {}),
      providerSpecificData: {
        authMethod: a.token.startsWith('pt-') ? 'pat' : 'device',
        userId: a.uid || null,
        // CreditDaddy 同步来源标记：10R 连接行据此亮「CD Sync」徽章（CodeBuddy 等无网页会话的连接也可见）
        creditDaddySync: true,
        // Qoder 网页会话随账号一起同步：10Router 的逐资源包明细接口只认这个 Cookie
        // （openapi 只有聚合值）。userId 供接收方核对会话归属，防止张冠李戴。
        ...(a.meta?.qoderWebSession?.cookie && String(a.provider).startsWith('qoder')
          ? { creditDaddyWebSession: { cookie: a.meta.qoderWebSession.cookie, capturedAt: a.meta.qoderWebSession.capturedAt || null, userId: a.uid || null } }
          : {}),
        // Trae 设备号（CD 登录注册的那台）：10R 签到用同一设备号防 9074 设备风控；
        // meta.traeDevice 里的私钥已在 stripDevicePrivateKey 剥除，不随载荷出本机
        ...(String(a.provider).startsWith('trae') && a.meta?.traeDevice?.deviceId
          ? { creditDaddyTraeDevice: { deviceId: a.meta.traeDevice.deviceId, machineId: a.meta.traeDevice.machineId || null } }
          : {}),
      },
      ...(a.meta && Object.keys(a.meta).length ? { meta: stripDevicePrivateKey(a.provider, a.meta) } : {}),
    })),
  };
}

/**
 * 导出：只输出 10router 兼容的加密信封（scrypt + AES-256-GCM）。
 * 账号含 token，导出必须设置口令——不再提供明文导出路径；口令校验复用 sealTransfer。
 */
export function exportAccounts(accounts, { password, provider, product } = {}) {
  if (typeof password !== 'string' || !password) {
    throw new TransferError('PASSWORD_REQUIRED', '导出账号必须设置加密口令（至少 8 个字符）');
  }
  return sealTransfer(buildExportPayload(accounts, { provider, product }), password);
}

/**
 * 解析任意支持的导入文件，统一成 normalizeAccountInput 可接受的记录。
 * @returns {{ accounts: Array, skipped: number, source: string }}
 */
export function parseImport(data, { password } = {}) {
  let source = 'creditdaddy';
  let payload = data;
  if (data?.format === TRANSFER_FORMAT) {
    payload = openTransfer(data, password);
    source = OWN_FORMATS.has(payload?.format) ? 'creditdaddy' : '10router';
  }
  const list = Array.isArray(payload) ? payload : payload?.accounts;
  if (!Array.isArray(list)) {
    throw new TransferError('BAD_FORMAT', '无法识别的文件：应为 CreditDaddy 或 10router 导出的 JSON');
  }
  const fallbackProvider = toProvider(payload?.provider);

  const accounts = [];
  let skipped = 0;
  for (const item of list) {
    // 兼容 workbuddy-switch 导出的明文备份文件（没有 provider 字段，但有 domain / auth_raw / 顶层 access_token）
    const token = item?.accessToken || item?.access_token || item?.token || item?.apiKey || item?.auth_raw?.accessToken || item?.auth_raw?.auth?.accessToken;
    let provider = item?.provider ? toProvider(item.provider) : fallbackProvider;
    let isWbSwitch = false;
    if (!provider && typeof token === 'string' && token.trim()) {
      const inspected = inspectToken(token);
      if (inspected.provider) {
        provider = inspected.provider;
        isWbSwitch = true;
      }
    }
    if (!provider || typeof token !== 'string' || !token.trim()) { skipped++; continue; }
    const psd = item.providerSpecificData || {};
    const email = typeof item.email === 'string' && item.email.includes('@') && !/^qoder(-cn)?-user-/.test(item.email) ? item.email : null;
    // 10Router 侧保留的网页会话（psd.creditDaddyWebSession）回导入时捡回 meta，双向闭环
    const webSession = psd.creditDaddyWebSession && typeof psd.creditDaddyWebSession === 'object'
      && typeof psd.creditDaddyWebSession.cookie === 'string' && psd.creditDaddyWebSession.cookie
      ? { cookie: psd.creditDaddyWebSession.cookie, capturedAt: psd.creditDaddyWebSession.capturedAt || null } : null;
    const meta = { ...(item.meta && typeof item.meta === 'object' ? item.meta : {}) };
    if (webSession && !meta.qoderWebSession) meta.qoderWebSession = webSession;

    // 对 workbuddy-switch 导出还原 session 结构，使之支持在 CreditDaddy 面板一键切换
    if (isWbSwitch) {
      if (source === 'creditdaddy') source = 'wb-switch';
      if (item.domain && !meta.domain) meta.domain = item.domain;
      if (item.enterpriseId && !meta.enterpriseId) meta.enterpriseId = item.enterpriseId;
      if (item.refreshExpiresAt && !meta.refreshExpiresAt) {
        meta.refreshExpiresAt = Number.isFinite(item.refreshExpiresAt) ? new Date(item.refreshExpiresAt).toISOString() : String(item.refreshExpiresAt);
      }
      if (!meta.session) {
        const accountObj = item.auth_raw?.account || item.profile_raw || {
          uid: item.uid || null,
          nickname: item.nickname || item.name || null,
          phoneNumber: item.phoneNumber || item.phone || null,
          enterpriseId: item.enterpriseId || null,
          type: 'personal',
        };
        const authObj = item.auth_raw?.auth || (item.auth_raw && item.auth_raw.accessToken ? item.auth_raw : { domain: item.domain });
        meta.session = {
          account: accountObj,
          auth: authObj,
          accounts: Array.isArray(item.auth_raw?.accounts) ? item.auth_raw.accounts : [],
          ...(Array.isArray(item.auth_raw?.allAccounts) ? { allAccounts: item.auth_raw.allAccounts } : {}),
        };
      }
    }

    const expiresAt = item.expiresAt ?? (item.expiresIn ? Date.now() + Number(item.expiresIn) * 1000 : null);

    accounts.push({
      provider,
      token,
      name: item.name || item.nickname || email || null,
      email,
      uid: item.uid || psd.userId || null,
      refreshToken: item.refreshToken || item.refresh_token || item.auth_raw?.refreshToken || item.auth_raw?.auth?.refreshToken || null,
      expiresAt,
      source: isWbSwitch ? 'wb-switch' : (source === '10router' ? '10router' : 'import'),
      ...(Object.keys(meta).length ? { meta } : {}),
    });
  }
  return { accounts, skipped, source };
}
