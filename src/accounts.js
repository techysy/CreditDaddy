/**
 * 账号新增 / 导入的统一入口 — daemon、CLI、设备码登录、本机导入、文件导入共用。
 *
 * 网络校验（userinfo）在锁外完成；去重 + 入库在 withAccounts 串行队列内完成，
 * 并发请求（如签到轮与添加账号同时发生）不会互相覆盖。
 * 同一 provider 下 uid 相同但 token 不同 → 视为 token 续期，原地更新而不是新增。
 */

import { normalizeAccountInput, findDuplicate, loadAccounts, withAccounts, withSettings } from './store.js';
import { productImpl, displayNameFrom } from './providers.js';

export { displayNameFrom };

/**
 * 若该 Qoder 账号有 uid 但还没有网页会话（逐资源包明细用），从 settings 的暂存区取货挂上。
 * 暂存区由桌面版登录窗口写入（会话可能先于账号入库出现）。返回是否有变化。
 */
async function attachPendingWebSession(target) {
  if (!String(target.provider || '').startsWith('qoder') || !target.uid) return false;
  // 与 daemon 写入暂存会话（/api/auth/qoder-web-session）共用 withSettings 队列，
  // 否则两边同时「读 pending → 改 → 写回」会把对方的暂存项冲掉
  const item = await withSettings((settings) => {
    const pending = settings.pendingQoderWebSessions || {};
    const found = pending[target.uid];
    if (!found || found.kind !== target.provider || !found.cookie) return null;
    delete pending[target.uid];
    return found;
  });
  if (!item) return false;
  // 新收割的会话**无条件替换**旧会话（刷新语义）：旧守卫「已有会话就 return false」让
  // 重新登录永远挂不上新 cookie（会话过期的账号走「浏览器登录」更新 = 死路——10R 卡上
  // 「网页会话已失效」的账号因此无法在 CD 侧自愈）。与 cookie-site 捕获的原位更新对齐。
  target.meta = { ...(target.meta || {}), qoderWebSession: { cookie: item.cookie, capturedAt: item.capturedAt || new Date().toISOString() } };
  return true;
}

/**
 * 用新记录刷新已存在账号（保留 id / 名字 / 签到记录）：
 *   token 不同 → 续期（换 token + 凭据元数据）；token 相同 → 只补全缺失的 uid / 邮箱 / 有效期 / refreshToken
 * 返回是否有变化。
 */
function refreshExisting(existing, incoming) {
  let changed = false;
  const set = (k, v) => { if (v && existing[k] !== v) { existing[k] = v; changed = true; } };
  const tokenChanged = existing.token !== incoming.token;
  if (tokenChanged) {
    set('token', incoming.token);
    // 换了 token 就必须连 refreshToken 一起换：新会话没带 refreshToken（WorkBuddy 会轮换它）时，
    // 用 set 的真值判断会留下服务端已作废的旧 refreshToken，之后每次刷新都失败，而「重新导入」
    // 同样清不掉它——死循环。token 变了就以新记录为准，没有就是没有。
    if (existing.refreshToken !== (incoming.refreshToken || null)) {
      existing.refreshToken = incoming.refreshToken || null;
      changed = true;
    }
    set('expiresAt', incoming.expiresAt);
    if (incoming.verified !== undefined) existing.verified = incoming.verified;
    // 换上了新凭据：旧 token 留下的失败结果（如「登录已失效，请重新登录」）不再成立，
    // 否则卡片会一直显示旧错误，直到下一次签到才被覆盖
    if (existing.lastResult?.status === 'failed') { existing.lastResult = null; changed = true; }
    if (existing.verifyError) { delete existing.verifyError; changed = true; }
  } else {
    if (!existing.refreshToken) set('refreshToken', incoming.refreshToken);
    if (!existing.expiresAt) set('expiresAt', incoming.expiresAt);
  }
  if (!existing.uid) set('uid', incoming.uid);
  if (!existing.email) set('email', incoming.email);
  // 产品元数据（如 WorkBuddy 会话 / 域名）以最新导入为准
  const incomingMeta = incoming.meta && Object.keys(incoming.meta).length ? incoming.meta : null;
  if (incomingMeta && JSON.stringify({ ...existing.meta, ...incomingMeta }) !== JSON.stringify(existing.meta || {})) {
    existing.meta = { ...(existing.meta || {}), ...incomingMeta };
    changed = true;
  }
  // MiniMax：meta.authRecordKey 是「绑定本机客户端凭据链」的开关（刷新前对齐 + 刷新后回写
  // auth.json）。它只该待在「这条链真正的主人」身上。若同一个 uid 先被本机导入（带 key）、
  // 又被浏览器登录（不带 key）刷新，浅合并会把链留在账号上；反过来则会给设备登录账号凭空
  // 挂上客户端的链——两种都会让两条链共用一次性 refreshToken 互相作废。
  // 这里按来源回收：只有本机导入（source: 'local-app'）才保留，其余来源清掉。
  if (existing.provider === 'minimax' && existing.meta?.authRecordKey && incoming.source !== 'local-app') {
    delete existing.meta.authRecordKey;
    if (!Object.keys(existing.meta).length) delete existing.meta;
    changed = true;
  }
  // WorkBuddy / CodeBuddy IDE 归属边界：
  // 1) 重登/重导 WorkBuddy（无 codebuddyIdeFlavor）时清掉旧 IDE 归属与原生快照，
  //    避免已切回 WorkBuddy 的账号继续被面板/daemon 误导去切换 CodeBuddy IDE；
  // 2) token 已变更且新记录未带 cbIdeSession 时清掉旧 IDE 快照，防止切换时写回过期凭据
  //   （daemon 缺 cbIdeSession 时会按新 token 动态合成）。
  if (existing.provider?.startsWith('workbuddy') && existing.meta) {
    if ((incoming.source === 'browser' || incoming.source === 'local-app') && !incoming.meta?.codebuddyIdeFlavor) {
      if (existing.meta.codebuddyIdeFlavor) { delete existing.meta.codebuddyIdeFlavor; changed = true; }
      if (existing.meta.cbIdeSession) { delete existing.meta.cbIdeSession; changed = true; }
    } else if (tokenChanged && existing.meta.cbIdeSession && !incoming.meta?.cbIdeSession) {
      delete existing.meta.cbIdeSession;
      changed = true;
    }
    if (!Object.keys(existing.meta).length) delete existing.meta;
  }
  if (changed) existing.updatedAt = new Date().toISOString();
  return changed;
}

/**
 * ZCode 账号的「同一登录」查重（身份级）。
 * token/uid 判不出来时兜底：ZCode 4.0 换登录体系后同一账号的 userId 从数字变 UUID
 * （或旧记录 uid 为 null），token `zcode-creds:<userId>` 跟着对不上——只按 token/uid
 * 查重就会把同一登录再插一条（用户实测 4 个变 6 个）。这里用 zcodeLocal 的身份判定：
 * 同渠道 + userId 或 email 相同即同一登录。
 * 需要解密凭据（enc:v2:os 要 OS 主密钥在缓存里），所以只对 ZCode 账号、且只在
 * token/uid 查重落空时跑一次；解不开就返回 null，宁可多一条也不误并。
 */
async function findZcodeSameLogin(accounts, incoming) {
  if (incoming.provider !== 'zcode') return null;
  try {
    const { zcodeLoginIdentity } = await import('./zcodeLocal.js');
    const { prefetchOsKey, defaultSecret } = await import('./zcrypto.js');
    const os = await import('node:os');
    await prefetchOsKey({}).catch(() => {});
    const secret = defaultSecret(process.env.ZCODE_HOME || os.homedir());
    const live = zcodeLoginIdentity(incoming, secret);
    if (!live) return null;
    for (const a of accounts) {
      if (a.provider !== 'zcode' || !a.meta?.credentials) continue;
      const cid = zcodeLoginIdentity(a, secret);
      if (!cid || cid.channel !== live.channel) continue;
      if ((live.userId && cid.userId && live.userId === cid.userId)
        || (live.email && cid.email && live.email === cid.email)
        || (live.username && cid.username && live.username === cid.username)) return a;
    }
  } catch { /* 解密/模块不可用：不做身份级查重 */ }
  return null;
}

/** 在锁内合并一条记录：新增 / 续期 / 重复；顺带挂上暂存的 Qoder 网页会话 */
async function mergeInto(accounts, account) {
  const dup = findDuplicate(accounts, account.provider, account.token, account.uid)
    || (await findZcodeSameLogin(accounts, account));
  if (!dup) {
    await attachPendingWebSession(account);
    accounts.push(account);
    return { account, duplicate: false, updated: false };
  }
  const refreshed = refreshExisting(dup, account);
  const attached = await attachPendingWebSession(dup);
  return { account: dup, duplicate: true, updated: refreshed || attached };
}

/**
 * 存量去重（ZCode 身份级）：账号库里已经躺着的「同一登录」多条记录（4.0 升级/切换前后各导入过
 * 一次）合并成一条——保留最早那条（id / 备注名 / 签到领取记录 / 置顶顺序都不丢），
 * 把新记录的凭据与元数据并进去（token/uid 取新值，meta 浅合并新覆盖旧），删掉重复行。
 * 返回被合并掉的条数（0 = 无事可做）。幂等，可在启动时安全重复跑。
 */
export async function dedupeZcodeAccounts() {
  const { zcodeLoginIdentity } = await import('./zcodeLocal.js');
  const { prefetchOsKey, defaultSecret } = await import('./zcrypto.js');
  const os = await import('node:os');
  await prefetchOsKey({}).catch(() => {});
  const secret = defaultSecret(process.env.ZCODE_HOME || os.homedir());
  return withAccounts((accounts) => {
    const zs = accounts.filter((a) => a.provider === 'zcode' && a.meta?.credentials);
    const drop = new Set();
    for (const a of zs) {
      if (drop.has(a)) continue;
      const x = zcodeLoginIdentity(a, secret);
      if (!x) continue;
      for (const b of zs) {
        if (b === a || drop.has(b) || drop.has(a)) continue;
        const y = zcodeLoginIdentity(b, secret);
        if (!y || y.channel !== x.channel) continue;
        const same = (x.userId && y.userId && x.userId === y.userId)
          || (x.email && y.email && x.email === y.email)
          || (x.username && y.username && x.username === y.username);
        if (!same) continue;
        // 保留创建更早的那条（通常是老账号，带备注名/领取记录），新记录并进去
        const keep = String(a.createdAt || '') <= String(b.createdAt || '') ? a : b;
        const lose = keep === a ? b : a;
        refreshExisting(keep, lose);
        if (lose.uid && !keep.uid) keep.uid = lose.uid;
        if (lose.email && !keep.email) keep.email = lose.email;
        drop.add(lose);
      }
    }
    if (!drop.size) return 0;
    const kept = accounts.filter((a) => !drop.has(a));
    accounts.length = 0;
    accounts.push(...kept);
    return drop.size;
  });
}

/**
 * 新增一个账号。
 * @param {{name?, provider, token, uid?, email?, refreshToken?, expiresAt?, source?}} input
 * @param {{verify?: boolean, trusted?: boolean}} opts
 *   verify  调用 userinfo 校验 token 并补全昵称 / uid / 邮箱（默认 true，失败仍会保存）
 *   trusted token 来源已可信（如设备码登录、本机客户端），直接标记 verified
 * @returns {Promise<{account, duplicate: boolean, updated: boolean}>}
 *   duplicate=true 时 account 为已存在的记录；updated=true 表示已用新 token 续期
 */
export async function addAccount(input, { verify = true, trusted = false } = {}) {
  const account = normalizeAccountInput(input);

  // 先快速查重：完全相同的 token 无需再发网络请求（只在锁内补全缺失的元数据）
  const existing = findDuplicate(await loadAccounts(), account.provider, account.token);
  if (existing && existing.token === account.token) return withAccounts((accounts) => mergeInto(accounts, account));

  if (trusted) {
    account.verified = true;
  } else if (verify) {
    try {
      const info = await productImpl(account.provider).verify(account);
      if (!account.name && info.name) account.name = info.name;
      if (!account.uid && info.uid) account.uid = info.uid;
      if (!account.email && info.email) account.email = info.email;
      account.verified = true;
    } catch (e) {
      account.verified = false;
      account.verifyError = e.message;
    }
  }

  return withAccounts((accounts) => mergeInto(accounts, account));
}

/**
 * 批量导入（已解析的记录数组，见 transfer.parseImport），不做网络校验。
 * @returns {Promise<{added, updated, skipped}>}
 */
export function importAccounts(list) {
  return withAccounts(async (accounts) => {
    let added = 0, updated = 0, skipped = 0;
    for (const item of list) {
      try {
        const r = await mergeInto(accounts, normalizeAccountInput(item));
        if (!r.duplicate) added++;
        else if (r.updated) updated++;
        else skipped++;
      } catch { skipped++; }
    }
    return { added, updated, skipped };
  });
}

/**
 * token 刷新后的回写上下文（传给 productImpl(...).checkin / quota 的 ctx）：
 * 新 token 立即写回账号库；若该账号正是 WorkBuddy 客户端当前登录的账号，同步写回客户端会话文件，
 * 避免客户端手里被轮换掉的旧 refreshToken 失效导致掉线。
 */
export function refreshContext(account, log) {
  return {
    onRefresh: async (creds) => {
      account.token = creds.token;
      account.refreshToken = creds.refreshToken;
      account.expiresAt = creds.expiresAt;
      await withAccounts((accounts) => {
        const cur = accounts.find((a) => a.id === account.id);
        if (!cur) return;
        cur.token = creds.token;
        cur.refreshToken = creds.refreshToken;
        cur.expiresAt = creds.expiresAt;
        if (creds.refreshExpiresAt) cur.meta = { ...(cur.meta || {}), refreshExpiresAt: creds.refreshExpiresAt };
        cur.updatedAt = new Date().toISOString();
      });
      log?.('token 已刷新');
      if (account.provider.startsWith('workbuddy')) {
        const { currentWorkbuddyUids, writeWorkbuddySession } = await import('./workbuddyLocal.js');
        try {
          // 国内/国际桌面端是两个独立会话文件，任一侧正在登录该账号都要同步新 token
          const uids = await currentWorkbuddyUids();
          if (account.uid && (uids.cn === account.uid || uids.intl === account.uid)) {
            await writeWorkbuddySession(account);
            log?.('已同步新 token 到 WorkBuddy 客户端');
          }
        } catch (e) { log?.('同步到 WorkBuddy 客户端失败：' + e.message); }
      }
    },
    // 产品元信息补写（Antigravity 首次查额度时解析出的 projectId/tier）：
    // 只合并增量、不覆盖已有键；下次查询直接用库里的 projectId，不用每次 loadCodeAssist
    onMeta: async (meta) => {
      if (!meta || typeof meta !== 'object') return;
      await withAccounts((accounts) => {
        const cur = accounts.find((a) => a.id === account.id);
        if (!cur) return;
        cur.meta = { ...(cur.meta || {}), ...meta };
        cur.updatedAt = new Date().toISOString();
      });
      Object.assign(account.meta || (account.meta = {}), meta);
    },
    // Cookie 罐补齐/heal 的回写（dumate 等网页会话线）：完整罐回写账号 token 与
    // cookieSiteSession——heal 出的新罐不落库的话，每次领取都得现补一轮
    persistCookieJar: async (cookieHeader) => {
      if (!cookieHeader) return;
      account.token = cookieHeader;
      if (account.meta?.cookieSiteSession) account.meta.cookieSiteSession.cookie = cookieHeader;
      await withAccounts((list) => {
        const cur = list.find((a) => a.id === account.id);
        if (!cur) return;
        cur.token = cookieHeader;
        if (cur.meta?.cookieSiteSession) cur.meta.cookieSiteSession.cookie = cookieHeader;
        cur.updatedAt = new Date().toISOString();
      });
      log?.('Cookie 罐已补齐回写');
    },
  };
}
