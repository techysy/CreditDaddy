/**
 * WebDAV 传输层 — 零依赖（Node 20+ 原生 http/https），移植自 FlClash 的 DAVTransport
 * （FlClash/lib/common/webdav.dart）：
 *   - OPTIONS 探活（ping）/ MKCOL 建目录（目录已存在返回 405 视为成功）/ PUT 上传 / GET 下载
 *   - 认证：默认 Basic；服务端 401 回 Digest challenge 时自动换 Digest MD5 重试一次
 *   - 重定向手动跟随（PUT 跟随重定向时保持 PUT），跨源重定向绝不转发凭据
 * 备份与恢复的业务封装见 webdavBackup.js。
 */

import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import crypto from 'node:crypto';
import { URL } from 'node:url';

const MAX_REDIRECTS = 5;
/** req.setTimeout 是 socket 分配后的空闲超时，不是建连超时；8s 只掐「有连接但不回包」，整体兜底 60s */
const CONNECT_TIMEOUT_MS = 8_000;
/** 元数据操作（OPTIONS / MKCOL）的整体墙钟 */
const IO_TIMEOUT_MS = 60_000;
/**
 * 备份 / 恢复的整体墙钟：加密信封（多账号全库）动辄几十 MB 到数 MB，慢链路上 PUT/GET
 * 收发轻松超过 60s，硬 60s 会在半途误杀一次本来正常的备份。req.setTimeout 是空闲超时
 * 管不住「一直在流式收发但没停」，所以这里按操作类型放宽，另留 120s 兜底断线。
 */
const LARGE_IO_TIMEOUT_MS = 180_000;

export class DavError extends Error {
  constructor(method, path, statusCode, reasonPhrase, cause) {
    const reason = String(reasonPhrase || '').trim();
    const detail = [statusCode != null ? String(statusCode) : '', reason].filter(Boolean).join(' ');
    super(`WebDAV ${method} ${path} 失败: ${detail || '无响应'}`);
    this.name = 'DavError';
    this.method = method;
    this.path = path;
    this.statusCode = statusCode ?? null;
    if (cause) this.cause = cause;
  }
}

function md5(s) { return crypto.createHash('md5').update(s).digest('hex'); }

function parseC16(s) { return parseInt(s, 16).toString(16).padStart(8, '0'); }

/** Digest challenge（仅 MD5；其它算法产出错误 response，不如回落 Basic 有机会成功） */
class DigestChallenge {
  constructor({ realm, nonce, qop, opaque, algorithm }) {
    this.realm = realm; this.nonce = nonce; this.qop = qop; this.opaque = opaque; this.algorithm = algorithm;
  }

  static parse(header) {
    if (typeof header !== 'string') return null;
    const start = header.toLowerCase().indexOf('digest');
    if (start === -1) return null;
    const values = {};
    const pattern = /(\w+)\s*=\s*(?:"([^"]*)"|([^\s,]+))/g;
    for (const m of header.slice(start + 6).matchAll(pattern)) {
      values[m[1].toLowerCase()] = m[2] ?? m[3];
    }
    const nonce = values.nonce;
    if (!nonce) return null;
    if (values.algorithm && values.algorithm.toUpperCase() !== 'MD5') return null;
    const qopRaw = values.qop;
    const qop = qopRaw && qopRaw.split(',').map((s) => s.trim().toLowerCase()).includes('auth') ? 'auth' : null;
    return new DigestChallenge({ realm: values.realm || '', nonce, qop, opaque: values.opaque, algorithm: values.algorithm });
  }

  authorize({ user, password, method, path, nonceCount, cnonce }) {
    const ha1 = md5(`${user}:${this.realm}:${password}`);
    const ha2 = md5(`${method}:${path}`);
    const nc = parseC16(String(nonceCount));
    const response = this.qop
      ? md5(`${ha1}:${this.nonce}:${nc}:${cnonce}:${this.qop}:${ha2}`)
      : md5(`${ha1}:${this.nonce}:${ha2}`);
    const parts = [
      `username="${user}"`,
      `realm="${this.realm}"`,
      `nonce="${this.nonce}"`,
      `uri="${path}"`,
      `response="${response}"`,
    ];
    if (this.algorithm) parts.push(`algorithm=${this.algorithm}`);
    if (this.opaque) parts.push(`opaque="${this.opaque}"`);
    if (this.qop) { parts.push(`qop=${this.qop}`); parts.push(`nc=${nc}`); parts.push(`cnonce="${cnonce}"`); }
    return `Digest ${parts.join(', ')}`;
  }
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** 服务器返回整对象的 206（少见但存在）视为完整响应 */
function coversWhole(contentRange, length) {
  const m = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(String(contentRange || '').trim());
  if (!m) return false;
  return Number(m[1]) === 0 && Number(m[2]) === Number(m[3]) - 1 && Number(m[3]) === length;
}

/**
 * SSRF 收敛：WebDAV 目标不能是本机回环 / 链路本地 / 未指定地址。
 * 地址是用户自己在面板里填的，但远端服务器能用 30x 把请求指回本机（CD 自己的面板端口、
 * 云主机元数据 169.254.169.254），所以每一跳都要过这道闸。私网网段不在此列——
 * NAS 自建 WebDAV 是最常见的用法。
 * URL 解析器已把十进制 / 八进制 / 十六进制 IPv4 归一成点分十进制、IPv6 归一成压缩写法，
 * 这里只判归一化后的字面量；域名走 lookup 钩子，解析成地址后再判一次。
 */
const isBlockedV4 = (a, b) => a === 127 || a === 0 || (a === 169 && b === 254);
export function isBlockedDavHost(hostname) {
  let host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  const zone = host.indexOf('%');
  if (zone !== -1) host = host.slice(0, zone);                 // IPv6 zone id（lookup 结果里会有）
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '::1' || host === '::' || host === '0.0.0.0') return true;
  if (/^fe[89ab][0-9a-f]:/.test(host)) return true;            // IPv6 链路本地 fe80::/10
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) return isBlockedV4(Number(v4[1]), Number(v4[2]));
  // IPv4 映射 / 兼容写法：::ffff:127.0.0.1、::ffff:7f00:1、::7f00:1
  const tail = /^::(?:ffff:)?(?:([0-9a-f]{1,4}):([0-9a-f]{1,4})|(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}))$/.exec(host);
  if (tail) {
    const hi = tail[1] !== undefined ? parseInt(tail[1], 16) : (Number(tail[3]) << 8) | Number(tail[4]);
    return isBlockedV4(hi >> 8, hi & 0xff);
  }
  return false;
}

/**
 * 测试钩子：单测里的 WebDAV 服务器就在 127.0.0.1 上跑（生产代码不调用）。
 * true = 放行全部；数组 = 只放行这些 origin（用来测「重定向到另一个回环端口被拒」）；其余 = 生产口径。
 */
let testAllowOrigins = null;
export function _setAllowLocalForTests(v) {
  if (v === true) testAllowOrigins = 'all';
  else if (Array.isArray(v)) testAllowOrigins = new Set(v.map((o) => new URL(o).origin));
  else testAllowOrigins = null;
}
const allowedForTests = (url) => {
  if (!testAllowOrigins) return false;
  if (testAllowOrigins === 'all') return true;
  try { return testAllowOrigins.has(new URL(url).origin); } catch { return false; }
};

/** 配置保存 / 传输层构造共用：地址被 SSRF 闸拦下时抛错 */
export function assertDavUrlAllowed(url) {
  if (allowedForTests(url)) return;
  if (isBlockedDavHost(new URL(url).hostname)) {
    throw new Error('WebDAV 地址不能指向本机回环或链路本地地址');
  }
}

function guardedLookup(hostname, options, callback) {
  dns.lookup(hostname, options, (err, address, family) => {
    if (err) return callback(err);
    const list = Array.isArray(address) ? address : [{ address, family }];
    const hit = list.find((a) => isBlockedDavHost(a.address));
    if (hit) return callback(new Error(`WebDAV 目标 ${hostname} 解析到本机回环或链路本地地址 ${hit.address}，已拒绝`));
    callback(null, address, family);
  });
}

export class DavTransport {
  /**
   * @param {{url: string, user?: string, password?: string}} opts
   */
  constructor({ url, user = '', password = '' }) {
    const base = new URL(String(url || '').trim());
    if (!/^https?:$/.test(base.protocol)) throw new Error('WebDAV 地址必须是 http(s) URL');
    assertDavUrlAllowed(base);
    this.base = base;
    this.user = String(user || '');
    this.password = String(password || '');
    this.digest = null;
    this.digestNonceCount = 0;
  }

  /** base 路径与相对 path 拼接（与 FlClash resolve 同语义：忽略空段） */
  resolve(path, { collection = false } = {}) {
    const segments = [
      ...this.base.pathname.split('/').filter(Boolean),
      ...String(path).split('/').filter(Boolean),
    ];
    const u = new URL(this.base);
    u.search = '';
    u.hash = '';
    u.pathname = '/' + segments.join('/') + (collection ? '/' : '');
    return u;
  }

  async options(path) { return this.send('OPTIONS', path, { collection: true, accept: new Set([200, 204]) }); }

  /** 405 = 目录已存在（备份目录只需建一次），视为成功 */
  async mkcol(path) { return this.send('MKCOL', path, { collection: true, accept: new Set([200, 201, 204, 405]) }); }

  async put(path, body) {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
    return this.send('PUT', path, {
      body: buf,
      timeoutMs: LARGE_IO_TIMEOUT_MS,
      headers: { 'content-type': 'application/octet-stream', 'content-length': String(buf.length) },
      accept: new Set([200, 201, 204]),
    });
  }

  async get(path) {
    const { statusCode, headers, body } = await this.send('GET', path, { timeoutMs: LARGE_IO_TIMEOUT_MS, accept: new Set([200, 206]) });
    if (statusCode === 206 && !coversWhole(headers['content-range'], body.length)) {
      throw new DavError('GET', path, 206, headers.status || '');
    }
    return body;
  }

  async send(method, path, { collection = false, body = null, headers = {}, accept, timeoutMs } = {}) {
    const origin = this.resolve(path, { collection });
    let uri = origin;
    let retriedAuth = false;
    for (let redirects = 0; ; redirects++) {
      const response = await this.request(method, uri, origin, { body, headers, timeoutMs });
      if (accept.has(response.statusCode)) return response;
      if (response.statusCode === 401 && !retriedAuth && this.adoptChallenge(response)) {
        retriedAuth = true;
        continue;
      }
      const location = response.headers.location;
      if (location && REDIRECTS.has(response.statusCode) && redirects < MAX_REDIRECTS) {
        uri = new URL(location, uri);
        continue;
      }
      throw new DavError(method, path, response.statusCode, response.headers.status || '');
    }
  }

  request(method, uri, origin, { body, headers, timeoutMs = IO_TIMEOUT_MS }) {
    return new Promise((resolve, reject) => {
      // 每一跳（含 30x 落点）都过 SSRF 闸：远端服务器不能把请求指回本机
      if (!allowedForTests(uri) && isBlockedDavHost(uri.hostname)) {
        return reject(new DavError(method, uri.pathname, null, '目标地址是本机回环或链路本地地址，已拒绝'));
      }
      const mod = uri.protocol === 'https:' ? https : http;
      const req = mod.request(uri, {
        method,
        headers: { ...headers, ...this.authorization(method, uri, origin) },
        ...(testAllowOrigins ? {} : { lookup: guardedLookup }),
      });
      // 上传/下载整体兜底：服务器收下请求却不回包时不能挂死；落定后清掉，别让兜底定时器
      // 在重定向链上累积（每跳一个，60s 后各自去 destroy 一个早已完成的请求）
      const bail = setTimeout(() => req.destroy(new Error('WebDAV 响应超时')), IO_TIMEOUT_MS);
      if (bail.unref) bail.unref();
      const settle = (fn) => (v) => { clearTimeout(bail); fn(v); };
      req.setTimeout(CONNECT_TIMEOUT_MS, () => req.destroy(new Error('连接 WebDAV 超时')));
      req.on('error', settle((e) => reject(new DavError(method, uri.pathname, null, e.message, e))));
      req.on('response', (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > 64 * 1024 * 1024) { clearTimeout(bail); req.destroy(new Error('响应超过 64MB，疑似配置错误')); }
          else chunks.push(c);
        });
        res.on('end', settle(() => resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks),
        })));
        res.on('error', settle((e) => reject(new DavError(method, uri.pathname, null, e.message, e))));
      });
      if (body) req.write(body);
      req.end();
    });
  }

  adoptChallenge(response) {
    const values = response.headers['www-authenticate'];
    if (!values) return false;
    for (const header of Array.isArray(values) ? values : [values]) {
      const challenge = DigestChallenge.parse(header);
      if (challenge) {
        this.digest = challenge;
        this.digestNonceCount = 0;
        return true;
      }
    }
    return false;
  }

  sameOrigin(a, b) {
    return a.protocol === b.protocol && a.hostname === b.hostname && this.portOf(a) === this.portOf(b);
  }

  portOf(u) {
    if (u.port) return Number(u.port);
    return u.protocol === 'https:' ? 443 : 80;
  }

  authorization(method, uri, origin) {
    // 重定向到另一源（另一台服务器）时绝不转发凭据
    if (!this.sameOrigin(uri, origin)) return {};
    if (!this.user && !this.password) return {};
    if (!this.digest) {
      return { authorization: 'Basic ' + Buffer.from(`${this.user}:${this.password}`, 'utf8').toString('base64') };
    }
    const cnonce = crypto.randomBytes(8).toString('hex');
    return {
      authorization: this.digest.authorize({
        user: this.user,
        password: this.password,
        method,
        path: uri.search ? `${uri.pathname}?${uri.search}` : uri.pathname,
        nonceCount: ++this.digestNonceCount,
        cnonce,
      }),
    };
  }
}

/** 便捷封装：探活。返回 true/false（错误细节打给调用方的日志） */
export async function davPing(props) {
  try {
    await new DavTransport(props).options('/');
    return true;
  } catch { return false; }
}
