/**
 * 本机 AI 工具用量 → 10Router 用量统计（与 10router-sync 插件 scripts/export-usage.mjs 同一口径）。
 *
 * 来源：
 *   zcode     ~/.zcode/cli/db/db.sqlite 的 model_usage（只导出官方渠道 builtin: / account:，
 *             自定义 / 网关渠道的流量已由 10Router 自身记账，导出会重复计数）
 *   opencode  ~/.local/share/opencode/opencode.db 的 session
 *   mirasim   ~/.mirasim/insights/usage-YYYY-MM.ndjson（跳过经 10Router 中转的调用）
 *   mimo      ~/.local/share/mimocode/mimocode.db 的 message（assistant 轮次）
 *   qwenwork  千问办公双线各一份逐轮账本 ~/.qwenwork{,cn}/.harness/flash-cli/qwenwork/qwenwork.db
 *             的 message（assistant 轮次，与 mimo 同构，故同吃 SETTLE_MS 结算窗）
 *   autoclaw  AutoClaw 2.x 本机用量日志 %APPDATA%/AutoClaw-official/logs/model-token-usage.log
 *   lobsterai LobsterAI（有道龙虾）桌面端本地库 %APPDATA%/LobsterAI/lobsterai.sqlite 的
 *             cowork_messages（type='user' 行的 metadata.turnUsage，仅同步已结算官方轮次；只读快照，不碰凭据）
 *   catpaw    妙手云端用量（catx 网关 /v1/usage/token/daily，按天 token 总量；
 *             无输入/输出拆分，整包记 prompt_tokens；当天桶隔天再入账）
 * 行结构与插件一致（provider 前缀 zcode- / opencode- / mirasim- / mimo- / qwenwork- / qwenwork-cn- / lobsterai-，
 * cost 记 0 或源值），
 * 10Router 按行内容签名去重——签名 = (时间戳, provider, model, connectionId, apiKeyHash,
 * 输入 token, 输出 token)，行内容一模一样才会被认作重复；行内容还在变（会话进行中、
 * 按天聚合桶增长）就会被当成新行。所以客户端要保证发出去的行已经定型：
 *   - 可能回填/累计的来源（opencode 会话、mimo / qwenwork 消息）在结算窗 SETTLE_MS 内暂不发送；
 *   - 妙手按天桶只发差量，桶增长不再整包重发；
 *   - 时间戳缺失的行直接跳过，绝不用 Date.now() 兜底（每次同步都会变成“新行”）。
 *
 * 增量：每个来源记住已同步到的最大时间戳，下一轮只发这之后（回退 2 天重叠兜底迟到行）的行；
 * 首次同步发送全部历史。SQLite 用 Node 内置 node:sqlite（Node 22.5+ / 桌面版 Electron 37 均可用），
 * 读取前先把数据库连同 -wal/-shm 复制到临时目录，绝不触碰客户端正在写的原文件。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadAccounts } from './store.js';
import { fetchCatpawTokenDaily } from './catpawClient.js';

export const SOURCES = ['zcode', 'opencode', 'mirasim', 'mimo', 'catpaw', '10r', 'qwenwork', 'autoclaw', 'lobsterai'];
export const SOURCE_LABEL = { zcode: 'ZCode', opencode: 'OpenCode', mirasim: 'Mira', mimo: '小米 MiMo', catpaw: '妙手', '10r': '10Router 本机', qwenwork: '千问办公', autoclaw: 'AutoClaw 2', lobsterai: 'LobsterAI' };
const OVERLAP_MS = 2 * 86400e3;
/** 结算窗：时间戳在此窗口内的行可能还在被来源更新（token 累计、时间字段回填），暂不发送 */
const SETTLE_MS = 60 * 60 * 1000;

let sqliteMod;
/** node:sqlite 是否可用（Node 22.5+）；不可用时 SQLite 来源跳过，mirasim（ndjson）仍可同步 */
export async function sqliteAvailable() {
  if (sqliteMod === undefined) {
    try {
      // 屏蔽 “SQLite is an experimental feature” 警告，避免刷进日志
      const emit = process.emitWarning;
      process.emitWarning = (w, ...rest) => (String(w).includes('SQLite') ? undefined : emit.call(process, w, ...rest));
      try { sqliteMod = await import('node:sqlite'); } finally { process.emitWarning = emit; }
    } catch { sqliteMod = null; }
  }
  return Boolean(sqliteMod);
}

// ── 路径 ──

export function sourcePaths(home = os.homedir(), env = process.env, platform = process.platform) {
  const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const zcode = [path.join(home, '.zcode', 'cli', 'db', 'db.sqlite')];
  try {
    const projects = path.join(home, '.zcode', 'projects');
    for (const name of fs.readdirSync(projects)) zcode.push(path.join(projects, name, 'db.sqlite'));
  } catch {}
  const opencode = [path.join(home, '.local', 'share', 'opencode', 'opencode.db')];
  if (platform === 'win32') opencode.push(path.join(local, 'opencode', 'opencode.db'));
  const mimo = [path.join(home, '.local', 'share', 'mimocode', 'mimocode.db')];
  if (platform === 'win32') {
    mimo.push(path.join(home, 'AppData', 'Roaming', 'Xiaomi MiMo', 'mimocode.db'));
    mimo.push(path.join(home, 'AppData', 'Roaming', 'Xiaomi MiMo', 'mimocode', 'mimocode.db'));
    mimo.push(path.join(local, 'mimocode', 'mimocode.db'));
  }
  // 本机 10Router/9Router 实例的记账库（同 10router-sync 插件 --source 10r 的发现逻辑）；
  // TENROUTER_DB 可显式指向另一个实例的库
  const roaming = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const routerDb = [];
  if (env.TENROUTER_DB) routerDb.push(env.TENROUTER_DB);
  if (platform === 'win32') {
    routerDb.push(path.join(roaming, '10router', 'db', 'data.sqlite'));
    routerDb.push(path.join(roaming, '9router', 'db', 'data.sqlite'));
  } else {
    routerDb.push(path.join(home, '.10router', 'db', 'data.sqlite'));
    routerDb.push(path.join(home, '.9router', 'db', 'data.sqlite'));
  }
  const exist = (list) => list.filter((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
  // 千问办公双线各一份逐轮账本（flash-cli 引擎的 qwenwork.db，表 message 的 assistant 轮次）：
  // 国内版 ~/.qwenworkcn、国际版 ~/.qwenwork，目录名就是双线归属的唯一依据（见 qwenworkLine）。
  // QWENWORK_DB 可显式指向另一个库（同 TENROUTER_DB 口径）
  const qwenwork = [];
  if (env.QWENWORK_DB) qwenwork.push(env.QWENWORK_DB);
  for (const dir of ['.qwenwork', '.qwenworkcn']) qwenwork.push(path.join(home, dir, '.harness', 'flash-cli', 'qwenwork', 'qwenwork.db'));
  // AutoClaw 2.x 结构化模型用量日志；单独按 autoclaw 来源计入。AUTOCLAW_USAGE_LOG 可覆盖路径。
  const autoclaw = [];
  if (env.AUTOCLAW_USAGE_LOG) autoclaw.push(env.AUTOCLAW_USAGE_LOG);
  if (platform === 'win32') autoclaw.push(path.join(roaming, 'AutoClaw-official', 'logs', 'model-token-usage.log'));
  // LobsterAI（有道龙虾）桌面端本地库：cowork_messages 的 type='user' 行携带 metadata.turnUsage；
  // 只读快照解析消耗字段，绝不触碰任何登录凭据。LOBSTERAI_DB 可显式覆盖路径。
  const lobsterai = [];
  if (env.LOBSTERAI_DB) lobsterai.push(env.LOBSTERAI_DB);
  if (platform === 'win32') {
    lobsterai.push(path.join(roaming, 'LobsterAI', 'lobsterai.sqlite'));
  } else if (platform === 'darwin') {
    lobsterai.push(path.join(home, 'Library', 'Application Support', 'LobsterAI', 'lobsterai.sqlite'));
  } else {
    lobsterai.push(path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'LobsterAI', 'lobsterai.sqlite'));
  }
  let mirasim = [];
  const insights = path.join(home, '.mirasim', 'insights');
  try {
    mirasim = fs.readdirSync(insights).filter((f) => /^usage-\d{4}-\d{2}\.ndjson$/.test(f)).sort().map((f) => path.join(insights, f));
  } catch {}
  return { zcode: exist(zcode), opencode: exist(opencode), mirasim, mimo: exist(mimo), '10r': exist(routerDb), qwenwork: exist(qwenwork), autoclaw: exist(autoclaw), lobsterai: exist(lobsterai) };
}

/** 本机检测到哪些来源 */
export async function detectSources() {
  const p = sourcePaths();
  const sqlite = await sqliteAvailable();
  const catpawAccounts = (await loadAccounts()).filter((a) => a.provider === 'catpaw' && a.token).length;
  return SOURCES.map((id) => ({
    id, label: SOURCE_LABEL[id],
    found: id === 'catpaw' ? catpawAccounts > 0 : p[id].length > 0,
    files: id === 'catpaw' ? catpawAccounts : p[id].length,
    // 不依赖 node:sqlite 的来源（ndjson / 结构化日志 / 云端接口）与运行时无关，恒可用
    supported: id === 'mirasim' || id === 'catpaw' || id === 'autoclaw' || sqlite,
  }));
}

// ── 行转换（与插件一致） ──

const OFFICIAL_PREFIXES = ['builtin:', 'account:'];
const isOfficialProvider = (id) => OFFICIAL_PREFIXES.some((p) => String(id || '').startsWith(p));
const statusTo10r = (s) => (s === 'completed' ? 'ok' : 'error');   // cancelled 也消耗了 token，记 error

export function convertZcodeRow(row) {
  const ms = Number(row.started_at || row.completed_at);
  if (!Number.isFinite(ms) || ms <= 0) return null;   // 缺时间戳不能用 Date.now() 兜底：每次同步都是一条“新行”
  const tokens = {
    prompt_tokens: row.input_tokens || 0,
    completion_tokens: row.output_tokens || 0,
    ...(row.reasoning_tokens ? { reasoning_tokens: row.reasoning_tokens } : {}),
    ...(row.cache_creation_input_tokens ? { cache_creation_input_tokens: row.cache_creation_input_tokens } : {}),
    ...(row.cache_read_input_tokens ? { cache_read_input_tokens: row.cache_read_input_tokens } : {}),
  };
  return {
    timestamp: new Date(ms).toISOString(),
    provider: 'zcode-' + String(row.provider_id || 'unknown').replace(/^(builtin:|account:)/, ''),
    model: row.model_id || 'unknown',
    connectionId: null, apiKey: null,
    endpoint: 'zcode://' + (row.agent || 'session'),
    cost: 0,   // 官方渠道是订阅套餐，不是按量计费
    status: statusTo10r(row.status),
    tokens,
    meta: {
      source: 'zcode', zcodeProviderId: row.provider_id || null, agent: row.agent || null,
      sessionId: row.session_id || null, durationMs: row.duration_ms ?? null, planUsage: true,
    },
  };
}

export function convertOpencodeSession(s) {
  const ms = Number(s.time_created);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  let modelId = 'unknown', providerID = 'opencode';
  if (s.model) {
    try {
      const m = typeof s.model === 'string' ? JSON.parse(s.model) : s.model;
      modelId = m.id || 'unknown';
      providerID = m.providerID || 'opencode';
    } catch { modelId = String(s.model); }
  }
  const tokens = { prompt_tokens: s.tokens_input || 0, completion_tokens: s.tokens_output || 0 };
  if (s.tokens_cache_read) tokens.cache_read_input_tokens = s.tokens_cache_read;
  return {
    timestamp: new Date(ms).toISOString(),
    provider: 'opencode-' + providerID,
    model: modelId,
    connectionId: null, apiKey: null,
    endpoint: 'opencode://desktop',
    cost: s.cost || 0,
    status: 'ok',
    tokens,
    meta: {
      source: 'opencode', opencodeSessionId: s.id || null, title: s.title || null, agent: s.agent || null,
      reasoning_tokens: s.tokens_reasoning || 0, cache_write_tokens: s.tokens_cache_write || 0,
    },
  };
}

/**
 * 千问办公逐轮调用行（qwenwork.db 的 message，role=assistant）→ 导入行。
 * 与 mimo 的 message 同构：一条 assistant 消息 = 一次模型调用，tokens 在 data.tokens
 * （input/output/reasoning/cache.read/cache.write），model/provider 在 data.modelID/providerID。
 * 实测每会话各轮 token 加总与 session 汇总表逐位相等，故逐轮行不会改变总量，只把粒度
 * 从「会话级累计」细化到「逐次调用」，并让失败调用（data.error）如实记 error。
 * cost 有源值就照记（国际版按量计费，实测 qwen3.8-flash 0.00688707；国内版多为 0）。
 * @param {{id?:string, session_id?:string, time_created?:number}} row message 表平面列
 * @param {object} d message.data 解析后的 JSON
 * @param {'intl'|'cn'} line 双线归属：'intl' = ~/.qwenwork（QwenWork 国际版）、'cn' = ~/.qwenworkcn（国内版）
 */
export function convertQwenworkMessage(row, d, line = 'intl') {
  const t = d.tokens || {};
  const tokens = {
    prompt_tokens: t.input || 0,
    completion_tokens: t.output || 0,
    ...(t.reasoning ? { reasoning_tokens: t.reasoning } : {}),
    ...(t.cache?.read ? { cache_read_input_tokens: t.cache.read } : {}),
    ...(t.cache?.write ? { cache_creation_input_tokens: t.cache.write } : {}),
  };
  // 时间戳取本轮完成时刻；缺完成时间退回创建时刻，再缺则不发（绝不用 Date.now() 兜底）
  const ms = Number(d.time?.completed || d.time?.created || row.time_created);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  // provider 前缀带双线归属（与 CD 的 provider id qwenwork / qwenwork-cn 同口径）：
  // 两条线的模型池会重叠（实测都有 minimax-m3.1-flash），不带前缀在 10Router 里就分不开是谁家的量
  const prefix = line === 'cn' ? 'qwenwork-cn-' : 'qwenwork-';
  return {
    timestamp: new Date(ms).toISOString(),
    provider: prefix + (d.providerID || 'qwenwork'),
    model: d.modelID || 'unknown',
    connectionId: null, apiKey: null,
    endpoint: 'qwenwork://' + (line === 'cn' ? 'cn' : 'intl'),
    cost: d.cost || 0,
    status: d.error ? 'error' : 'ok',
    tokens,
    meta: {
      source: 'qwenwork', qwenworkMessageId: row.id || null, qwenworkSessionId: row.session_id || null,
      qwenworkLine: line, agent: d.agent || null, mode: d.mode || null, variant: d.variant || null,
    },
  };
}

export function convertMimoMessage(row, d) {
  const t = d.tokens || {};
  const tokens = {
    prompt_tokens: t.input || 0,
    completion_tokens: t.output || 0,
    ...(t.reasoning ? { reasoning_tokens: t.reasoning } : {}),
    ...(t.cache?.read ? { cache_read_input_tokens: t.cache.read } : {}),
    ...(t.cache?.write ? { cache_creation_input_tokens: t.cache.write } : {}),
  };
  const ms = Number(d.time?.completed || d.time?.created || row.time_created);
  if (!Number.isFinite(ms) || ms <= 0) return null;   // 缺时间戳宁可不发：Date.now() 兜底每次都会变成“新行”
  return {
    timestamp: new Date(ms).toISOString(),
    provider: 'mimo-' + (d.providerID || 'mimo'),
    model: d.modelID || 'unknown',
    connectionId: null, apiKey: null,
    endpoint: 'mimo://' + (d.agent || 'desktop'),
    cost: d.cost || 0,
    status: 'ok',
    tokens,
    meta: { source: 'mimo', mimoMessageId: row.id || null, sessionId: row.session_id || null, agent: d.agent || null, mode: d.mode || null, planUsage: true },
  };
}

/** mirasim 调用若经本机 / 局域网的 10Router 中转，10Router 自己已记过账，再导入会重复 */
export function isSelfHostedUpstream(upstreamHost, endpointUrl) {
  if (!upstreamHost) return false;
  let host = upstreamHost, port = null;
  try {
    const u = new URL(upstreamHost.includes('://') ? upstreamHost : `http://${upstreamHost}`);
    host = u.hostname;
    port = u.port ? Number(u.port) : 80;
  } catch {}
  const isPrivate = host === 'localhost' || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
  if (!isPrivate) return false;
  if (endpointUrl) {
    try { if (new URL(endpointUrl).hostname === host) return true; } catch {}
  }
  return port === 20127 || port === 20128 || port === 80 || port === 443;
}

export function convertMirasimRow(e) {
  // mirasim 的 input 只算净新增（缓存分列），真实输入 = input + cacheRead + cacheWrite
  const tokens = { prompt_tokens: (e.input || 0) + (e.cacheRead || 0) + (e.cacheWrite || 0), completion_tokens: e.output || 0 };
  if (e.cacheRead) tokens.cache_read_input_tokens = e.cacheRead;
  if (e.cacheWrite) tokens.cache_creation_input_tokens = e.cacheWrite;
  if (e.reasoning) tokens.reasoning_tokens = e.reasoning;
  const ok = (e.status || 0) >= 200 && (e.status || 0) < 400;
  return {
    timestamp: e.ts,
    provider: 'mirasim-' + String(e.provider || 'unknown'),
    model: e.model || 'unknown',
    connectionId: null, apiKey: null,
    endpoint: 'mirasim://' + (e.agent || e.leg || 'relay'),
    cost: 0,
    status: ok ? 'ok' : 'error',
    tokens,
    meta: {
      source: 'mirasim', mirasimCallId: e.id || null, relayCallId: e.relayCallId || null, agent: e.agent || null,
      leg: e.leg || null, viaRelay: e.viaRelay ?? null, upstreamHost: e.upstreamHost || null, effort: e.effort || null,
      httpStatus: e.status ?? null, durationMs: e.durationMs ?? null, repo: e.repo || null, workspace: e.workspace || null,
      planUsage: true,
    },
  };
}

/**
 * 妙手（CatPaw）云端按天用量 → 行。
 * 云端只有一个总数（无输入/输出/缓存拆分、无模型维度），整包记入 prompt_tokens
 * （LLM 负载输入占大头，这样拆分偏差最小）；成本记 0（套餐制，与 zcode 官方渠道同口径）。
 * connectionId 参与 10Router 行签名，用它区分多账号，避免同日同量互相去重。
 */
export function convertCatpawDaily(date, deltaTokens, account, modelLabel = 'unknown', seq = 0, totalTokens = deltaTokens) {
  const [y, m, d] = String(date).split('-').map(Number);
  // 本地正午锚点：任何时区都落在当天；seq 秒偏移让同日多段差量签名不同（否则等量差量会被去重误杀）
  const ts = new Date(y, (m || 1) - 1, d || 1, 12, 0, seq % 60);
  return {
    timestamp: ts.toISOString(),
    provider: 'catpaw-catx',
    model: modelLabel,
    connectionId: 'catpaw-' + account.id,
    apiKey: null,
    endpoint: 'catpaw://daily',
    cost: 0,
    status: 'ok',
    tokens: { prompt_tokens: deltaTokens, completion_tokens: 0 },
    meta: {
      source: 'catpaw', aggregate: 'daily', unsplitTokens: true, planUsage: true,
      catpawAccountId: account.id, accountName: account.name || null,
      date, deltaTokens, totalTokens, seq,
    },
  };
}

const localDateKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * 妙手云端用量：逐账号拉按天 token 总量（当天桶不完整，留到隔天再入账）。
 * 云端按天桶会随补录增长，整包重发会被 10Router 当成新行（token 数不同、签名不同）→ 同一天记多行。
 * 所以按 sentTotals 记账只发差量：桶没长就不发；桶长了只发增量，时间戳按发送次数错开秒。
 */
async function collectCatpaw(accounts, modelLabel, sentTotals = {}) {
  const out = [];
  const notes = [];
  const nextSent = {};
  const now = Date.now();
  const todayKey = localDateKey();
  let failed = 0, lastErr = null;
  for (const a of accounts) {
    try {
      const daily = await fetchCatpawTokenDaily(a.token, { startTime: now - 400 * 86400e3, endTime: now });
      for (const d of daily) {
        if (!d || !d.date || !(Number(d.totalTokens) > 0)) continue;
        if (d.date >= todayKey) continue;
        const key = a.id + '|' + d.date;
        const total = Number(d.totalTokens);
        const prev = sentTotals[key] || { total: 0, parts: 0 };
        const delta = total - (Number(prev.total) || 0);
        if (delta <= 0) { nextSent[key] = prev; continue; }   // 桶没长（或云端回撤）：不重发
        out.push(convertCatpawDaily(d.date, delta, a, modelLabel, prev.parts || 0, total));
        nextSent[key] = { total, parts: (prev.parts || 0) + 1 };
      }
    } catch (e) { failed++; lastErr = e; }
  }
  if (failed && !out.length) throw lastErr;
  if (failed) notes.push(`${failed} 个妙手账号用量拉取失败：${lastErr && lastErr.message}`);
  out.sort((x, y) => (x.timestamp < y.timestamp ? -1 : 1));
  // 水位只服务 400 天回溯窗的差量记账：窗口外的桶永远不会再被读到，
  // 留着只是让 tenrouter.json 每小时白白重写几千条死账（多留 10 天余量，
  // 不剪回溯窗边界附近的活水位——剪早了那桶会被当新差量整段重发）
  const minDate = localDateKey(new Date(now - 410 * 86400e3));
  const merged = {};
  for (const [key, v] of Object.entries({ ...sentTotals, ...nextSent })) {
    const date = String(key).split('|')[1];
    if (date && date < minDate) continue;
    merged[key] = v;
  }
  return { entries: out, notes, nextSentTotals: merged };
}

/** 本机 10Router/9Router 的 usageHistory 行 → 导入行（同 10router-sync 插件 --source 10r）。
 * 平面列 + tokens/meta JSON 原样保留：10R 原生行带真实计费与错误状态，不做任何归零；
 * meta.gatewaySync 只标「源实例原生产生的行」，源实例自己从别处导入的行保持 imported 标记，
 * 聚合端据此排除健康度统计、并按行签名去重。 */
export function convertRouterRow(row, dbPath, tag = 'creditdaddy') {
  const safeParse = (v) => {
    if (v && typeof v === 'object') return v;
    try { return v ? JSON.parse(v) : {}; } catch { return {}; }
  };
  const tokens = safeParse(row.tokens);
  const meta = safeParse(row.meta);
  if (!meta.source) meta.source = '10r';
  meta.syncedFrom = tag || dbPath;
  meta.sourceDbPath = dbPath;   // 机器可查的出处，同实例防护据此拒绝回灌
  if (meta.imported !== true) meta.gatewaySync = true;
  if (row.connectionId) meta.sourceConnectionId = row.connectionId;
  return {
    timestamp: row.timestamp,
    provider: row.provider || 'unknown',
    model: row.model || 'unknown',
    connectionId: null,   // 源实例的连接 uuid 对聚合端无意义，只留在 meta 里
    apiKey: row.apiKey || null,
    // 掩码 apiKey 必须带 hash——聚合端 apiKeyIdentity 对「掩码且无 hash」整批 400
    //（test.5 实测「Masked usage apiKey requires apiKeyHash」的根因）
    apiKeyHash: row.apiKeyHash || null,
    endpoint: row.endpoint || null,
    promptTokens: row.promptTokens ?? tokens.prompt_tokens ?? tokens.input_tokens ?? 0,
    completionTokens: row.completionTokens ?? tokens.completion_tokens ?? tokens.output_tokens ?? 0,
    cost: row.cost || 0,
    status: row.status || 'ok',
    tokens,
    meta,
  };
}

function isLoopbackEndpoint(url) {
  try {
    const u = new URL(String(url || '').includes('://') ? url : 'http://' + url);
    return u.hostname === 'localhost' || u.hostname === '::1' || u.hostname === '[::1]' || /^127\./.test(u.hostname);
  } catch { return false; }
}

function collectRouter(files, endpoint) {
  // 同实例防护（同插件的 exit 2 守卫）：地址是本机回环时，探测到的本机实例库就是它自己的账，
  // 导回去会让存量行被打上 meta.imported 且全部去重命中。聚合端应把地址指向 NAS / 远端实例。
  if (isLoopbackEndpoint(endpoint)) {
    return { entries: [], notes: ['配置的 10Router 地址是本机回环：本机实例库就是它自己的账，不同步（聚合请把地址指向 NAS / 远端实例）'], files: files.length };
  }
  const out = [];
  let noTs = 0;
  let maskedNoHash = 0;
  for (const f of files) {
    withSnapshot(f, (db) => {
      let rows;
      // apiKeyHash 列 10R issue #9 起才有：旧库回退 NULL（掩码行会被下方过滤跳过）
      let hashCol = 'NULL AS apiKeyHash';
      try {
        if (db.prepare('PRAGMA table_info(usageHistory)').all().some((c) => c.name === 'apiKeyHash')) hashCol = 'apiKeyHash';
      } catch { /* 探测失败按无列处理 */ }
      try {
        rows = db.prepare(`SELECT timestamp, provider, model, connectionId, apiKey, ${hashCol}, endpoint, promptTokens, completionTokens, cost, status, tokens, meta FROM usageHistory ORDER BY id ASC`).all();
      } catch {
        rows = db.prepare('SELECT timestamp, provider, model, promptTokens, completionTokens, tokens FROM usageHistory ORDER BY id ASC').all();
      }
      for (const r of rows) {
        // NULL 时间戳的行会让服务端按「当下」回填，每次签名都不同，去重失效——绝不发
        if (!r.timestamp) { noTs++; continue; }
        // 掩码 apiKey 且无 hash：聚合端 apiKeyIdentity 必拒且是整批 400——无法验身份的行不发
        if (r.apiKey && !r.apiKeyHash && String(r.apiKey).includes('***')) { maskedNoHash++; continue; }
        out.push(convertRouterRow(r, f));
      }
    });
  }
  const notes = [];
  if (noTs) notes.push(`跳过 ${noTs} 行无时间戳（会导致去重失效）`);
  if (maskedNoHash) notes.push(`跳过 ${maskedNoHash} 行掩码 apiKey 无 apiKeyHash（聚合端无法验证身份）`);
  out.sort((x, y) => (x.timestamp < y.timestamp ? -1 : 1));
  return { entries: out, notes, files: files.length };
}

// ── 读取 ──

function withSnapshot(dbPath, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'creditdaddy-usage-'));
  try {
    const dst = path.join(tmp, 'db.sqlite');
    fs.copyFileSync(dbPath, dst);
    for (const sfx of ['-wal', '-shm']) if (fs.existsSync(dbPath + sfx)) fs.copyFileSync(dbPath + sfx, dst + sfx);
    const db = new sqliteMod.DatabaseSync(dst, { readOnly: true });
    try { return fn(db); } finally { db.close(); }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function collectZcode(files, now = Date.now()) {
  const out = [];
  const seen = new Set();
  let skippedCustom = 0, skippedNoTs = 0;
  let lastSeenMs = null;
  for (const f of files) {
    withSnapshot(f, (db) => {
      let rows;
      try {
        rows = db.prepare('SELECT logical_request_id, provider_id, model_id, agent, status, started_at, completed_at, duration_ms, input_tokens, output_tokens, reasoning_tokens, cache_creation_input_tokens, cache_read_input_tokens FROM model_usage ORDER BY started_at ASC').all();
      } catch {
        rows = db.prepare('SELECT logical_request_id, provider_id, model_id, agent, status, started_at, completed_at, duration_ms, input_tokens, output_tokens FROM model_usage ORDER BY started_at ASC').all();
      }
      for (const r of rows) {
        if (!isOfficialProvider(r.provider_id)) { skippedCustom++; continue; }
        if (r.provider_id && r.logical_request_id) {
          const k = `${r.provider_id}|${r.logical_request_id}`;
          if (seen.has(k)) continue;
          seen.add(k);
        }
        const ms = Number(r.started_at || r.completed_at);
        if (Number.isFinite(ms) && ms > 0 && (!lastSeenMs || ms > lastSeenMs)) lastSeenMs = ms;
        const e = convertZcodeRow(r);
        if (!e) { skippedNoTs++; continue; }
        out.push(e);
      }
    });
  }
  // 死表检测：ZCode 0.16.9 起 model_usage 零落库（会话放内存事件流），这张表永远
  // 停在升级时刻——没提示的话来源会「静默为空」，看起来像没出问题（2026-10-23 实测）
  const DEAD_TABLE_MS = 7 * 86400e3;
  const notes = (skippedCustom ? [`跳过 ${skippedCustom} 行自定义 / 网关渠道（已在别处记账）`] : []).concat(skippedNoTs ? [`跳过 ${skippedNoTs} 行缺时间戳的记录（无稳定签名，避免每次同步都当成新行）`] : []);
  if (files.length && out.length && Number.isFinite(lastSeenMs) && now - lastSeenMs > DEAD_TABLE_MS) {
    const days = Math.floor((now - lastSeenMs) / 86400e3);
    notes.push(`ZCode 的 model_usage 最后记录已是 ${new Date(lastSeenMs).toISOString().slice(0, 10)}（${days} 天前）——ZCode 0.16.9 起不再向该表落库，此来源将一直为空`);
  }
  return { entries: out, notes };
}

// OpenCode 一个会话一行（会话级累计），会话还在继续时 token 会变 → 签名变 → 10Router 去重拦不住，
// 同一会话会被记成两行。所以最近 SETTLE_MS 内仍在更新的会话（或更新时间不可信的）先不同步，等它停下来再同步。
function collectOpencode(files, now = Date.now()) {
  const out = [];
  let active = 0, skippedNoTs = 0;
  for (const f of files) {
    withSnapshot(f, (db) => {
      for (const r of db.prepare('SELECT id, title, model, agent, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, time_created, time_updated FROM session ORDER BY time_created ASC').all()) {
        if (!Number.isFinite(r.time_updated) || now - r.time_updated < SETTLE_MS) { active++; continue; }
        const e = convertOpencodeSession(r);
        if (!e) { skippedNoTs++; continue; }
        out.push(e);
      }
    });
  }
  return { entries: out, notes: (active ? [`暂不同步 ${active} 个进行中的会话（1 小时内仍有更新，结束后再同步，避免同一会话记两行）`] : []).concat(skippedNoTs ? [`跳过 ${skippedNoTs} 行缺时间戳的会话`] : []) };
}

/**
 * 账本路径属于哪条线：按目录段精确匹配——'.qwenwork' 是 '.qwenworkcn' 的前缀，
 * 用 startsWith / includes(整串) 会把国际版目录误判进国内版（同 qwenworkApp.js 的注册表归属坑）。
 * QWENWORK_DB 指向别处的副本时无从判归属，按国际版记（只是归属标注保守，量与模型不受影响）。
 */
export function qwenworkLineOfPath(p) {
  const segs = String(p || '').split(/[\\/]+/);
  if (segs.includes('.qwenworkcn')) return 'cn';
  return 'intl';
}

/**
 * 千问办公双线账本（qwenwork.db 的 message，assistant 轮次）：与 MiMo 同款风险——
 * 消息落库后 token / 完成时间还可能回填，行内容一变签名就变，10Router 去重拦不住，
 * 同一轮调用会被记两行。故同样吃 SETTLE_MS 结算窗：没有 time.completed 或刚完成的先不发。
 * 行时间戳取本轮完成时刻（time.completed），跨结算窗定型的迟到行靠 selectSince 的
 * 2 天重叠窗兜回。0-token 的轮次（如余额不足 402 直接失败）没有可记的量，跳过。
 */
function collectQwenwork(files, now = Date.now()) {
  const out = [];
  const seen = new Set();
  let unsettled = 0, skippedNoTs = 0, unreadable = 0;
  for (const f of files) {
    const line = qwenworkLineOfPath(f);
    // 库被占用/不是合法 SQLite（正在切换账号、写坏、云盘占位文件）：只跳过这一份并提示，
    // 不让一个坏文件把双线整源打成同步失败
    try {
      withSnapshot(f, (db) => {
        let cols;
        try {
          cols = new Set(db.prepare('PRAGMA table_info(message)').all().map((c) => c.name));
        } catch { cols = new Set(); }
        // 没有 message 表或缺 id/data 列：这库不是预期形状（客户端换版了？），整库跳过并提示，
        // 不做静默为空——空来源看起来像没出问题，只会让人干等（zcode 死表同款教训）
        if (!cols.has('id') || !cols.has('data')) { unreadable++; return; }
        const want = ['id', 'session_id', 'time_created', 'data'].filter((c) => cols.has(c));
        for (const r of db.prepare(`SELECT ${want.join(', ')} FROM message ORDER BY time_created ASC`).all()) {
          let d;
          try { d = JSON.parse(r.data); } catch { continue; }
          if (d.role !== 'assistant') continue;
          if (r.id) { if (seen.has(r.id)) continue; seen.add(r.id); }
          const t = d.tokens || {};
          if (!((t.input || 0) + (t.output || 0) + (t.reasoning || 0) + (t.cache?.read || 0) + (t.cache?.write || 0))) continue;
          // 消息落库后 token / 完成时间还可能回填：没有 time.completed 或刚完成的先不同步，等它定型
          const doneMs = Number(d.time?.completed);
          if (!Number.isFinite(doneMs) || doneMs <= 0 || now - doneMs < SETTLE_MS) {
            const anyMs = Number(d.time?.created || r.time_created);
            if (Number.isFinite(anyMs) && anyMs > 0) unsettled++; else skippedNoTs++;
            continue;
          }
          const e = convertQwenworkMessage(r, d, line);
          if (!e) { skippedNoTs++; continue; }
          out.push(e);
        }
      });
    } catch { unreadable++; }
  }
  return {
    entries: out,
    notes: (unreadable ? [`跳过 ${unreadable} 个千问办公账本（读不了，或没有 message 表 / 字段不符——客户端版本可能变了）`] : [])
      .concat(unsettled ? [`暂不同步 ${unsettled} 行未定型的调用（1 小时内完成或完成时间缺失，结束后再同步，避免同一调用记两行）`] : [])
      .concat(skippedNoTs ? [`跳过 ${skippedNoTs} 行缺时间戳的调用`] : []),
  };
}

function collectMimo(files, now = Date.now()) {
  const out = [];
  const seen = new Set();
  let unsettled = 0, skippedNoTs = 0;
  for (const f of files) {
    withSnapshot(f, (db) => {
      for (const r of db.prepare('SELECT id, session_id, time_created, data FROM message ORDER BY time_created ASC').all()) {
        let d;
        try { d = JSON.parse(r.data); } catch { continue; }
        if (d.role !== 'assistant') continue;
        if (r.id) { if (seen.has(r.id)) continue; seen.add(r.id); }
        const t = d.tokens || {};
        if (!((t.input || 0) + (t.output || 0) + (t.reasoning || 0) + (t.cache?.read || 0) + (t.cache?.write || 0))) continue;
        // 消息落库后 token / 完成时间还可能回填：没有 time.completed 或刚完成的先不同步，等它定型
        const doneMs = Number(d.time?.completed);
        if (!Number.isFinite(doneMs) || doneMs <= 0 || now - doneMs < SETTLE_MS) {
          const anyMs = Number(d.time?.created || r.time_created);
          if (Number.isFinite(anyMs) && anyMs > 0) unsettled++; else skippedNoTs++;
          continue;
        }
        const e = convertMimoMessage(r, d);
        if (!e) { skippedNoTs++; continue; }
        out.push(e);
      }
    });
  }
  return { entries: out, notes: (unsettled ? [`暂不同步 ${unsettled} 行未定型的消息（1 小时内完成或完成时间缺失，结束后再同步，避免同一消息记两行）`] : []).concat(skippedNoTs ? [`跳过 ${skippedNoTs} 行缺时间戳的消息`] : []) };
}

/** AutoClaw 2.x 用量日志：仅取定型的 record 事件；summary 事件是聚合项，不能重复计数。 */
export function collectAutoclaw(files, now = Date.now()) {
  const out = [];
  let malformed = 0, unreadable = 0, unsettled = 0;
  for (const file of files) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { unreadable++; continue; }
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let event;
      try { event = JSON.parse(line); } catch { malformed++; continue; }
      if (event?.event !== 'zwork.model.token_usage.record') continue;
      const c = event.context || {};
      const ms = Date.parse(event.timestamp);
      if (!Number.isFinite(ms) || ms <= 0 || !c.model || !Number.isFinite(Number(c.input)) || !Number.isFinite(Number(c.output))) { malformed++; continue; }
      if (now - ms < SETTLE_MS) { unsettled++; continue; }
      const tokens = { prompt_tokens: Number(c.input) || 0, completion_tokens: Number(c.output) || 0 };
      if (Number(c.cacheRead)) tokens.cache_read_input_tokens = Number(c.cacheRead);
      if (Number(c.cacheWrite)) tokens.cache_creation_input_tokens = Number(c.cacheWrite);
      if (Number(c.reasoning)) tokens.reasoning_tokens = Number(c.reasoning);
      out.push({
        timestamp: new Date(ms).toISOString(),
        provider: 'autoclaw-' + String(c.provider || 'unknown'),
        model: String(c.model), connectionId: null, apiKey: null,
        endpoint: 'autoclaw://desktop', cost: 0,
        status: c.outcome === 'succeeded' ? 'ok' : 'error', tokens,
        meta: { source: 'autoclaw', logicalRequestId: c.logicalRequestId || null, physicalRequestId: c.physicalRequestId || null, sessionId: c.sessionId || null, runId: c.runId || null, durationMs: Number(c.durationMs) || null },
      });
    }
  }
  return { entries: out, notes: (unreadable ? [`跳过 ${unreadable} 个 AutoClaw 用量日志（无法读取）`] : [])
    .concat(malformed ? [`跳过 ${malformed} 行格式不符或缺少用量字段的 AutoClaw 日志`] : [])
    .concat(unsettled ? [`暂不同步 ${unsettled} 行 1 小时内的 AutoClaw 用量记录（等待定型）`] : []) };
}

/**
 * LobsterAI 官方渠道判据：turnUsage 本身来自官方 /api/usage/llm-traces 接口；
 * 若记录带有 usageContext.serverBaseUrl，则显式确认指向 lobsterai-server.youdao.com，
 * 避免将来支持自定义服务地址时把非官方/自建网关流量误收入账。
 */
function isOfficialLobsteraiTurn(meta) {
  const base = meta?.llmTrace?.usageContext?.serverBaseUrl;
  if (typeof base === 'string' && base.trim()) {
    try { return /^lobsterai-server\.youdao\.com$/i.test(new URL(base).hostname); } catch { return false; }
  }
  return true;
}

/**
 * LobsterAI 逐轮用量转换（cowork_messages 中 type='user' 的 metadata.turnUsage）→ 导入行数组。
 *   - 只收 status === 'settled' 的官方记录（pending / partial / failed 留待定型，避免行签名变化重复计数）；
 *   - timestamp 固定取 llmTrace.startedAt（缺失退回 created_at，不用会漂移的 updatedAt 或 Date.now()）；
 *   - 按 modelUsage[] 拆分（第一期只收带 token 的 text 行，image/video 媒体计费行跳过）；
 *     无 modelUsage 时退回顶层汇总字段；
 *   - cost 恒置 0（10Router 对 cost=0 自动按美元定价表估算；绝不把 creditsUsed 积分当美元写入）。
 */
export function convertLobsteraiTurn(row, meta, sessionModelOverride = null) {
  const tu = meta?.turnUsage;
  if (!tu || typeof tu !== 'object') return { entries: [], skippedReason: 'no-usage' };
  if (tu.status !== 'settled') return { entries: [], skippedReason: 'unsettled' };
  if (!isOfficialLobsteraiTurn(meta)) return { entries: [], skippedReason: 'non-official' };
  const baseMs = Number(meta?.llmTrace?.startedAt || row?.created_at);
  if (!Number.isFinite(baseMs) || baseMs <= 0) return { entries: [], skippedReason: 'no-ts' };

  const billingScope = tu.billingScope === 'enterprise' ? 'enterprise' : 'personal';
  const provider = 'lobsterai-' + billingScope;
  const fallbackModel = (typeof meta?.resolvedModelId === 'string' && meta.resolvedModelId.trim())
    || (Array.isArray(tu.models) && typeof tu.models[0] === 'string' && tu.models[0].trim())
    || (typeof sessionModelOverride === 'string' && sessionModelOverride.startsWith('lobsterai-server/') ? sessionModelOverride.slice('lobsterai-server/'.length).trim() : '')
    || 'unknown';
  const reqCount = Number(tu.requestCount) || 0;
  const failedCount = Number(tu.failedRequestCount) || 0;
  const status = (meta?.turnOutcome === 'failed' || (failedCount > 0 && failedCount >= reqCount)) ? 'error' : 'ok';
  const traceId = tu.traceId || meta?.llmTrace?.traceId || null;

  const rawItems = Array.isArray(tu.modelUsage) && tu.modelUsage.length
    ? tu.modelUsage
    : [{
      type: 'text',
      model: fallbackModel,
      count: reqCount || 1,
      creditsUsed: tu.creditsUsed,
      displayCreditsUsed: tu.displayCreditsUsed,
      uncachedInputTokens: tu.uncachedInputTokens,
      cacheReadTokens: tu.cacheReadTokens,
      cacheWriteTokens: tu.cacheWriteTokens,
      outputTokens: tu.outputTokens,
      _topInputTokens: tu.inputTokens,
    }];

  const entries = [];
  let skippedMedia = 0;
  const seenModels = new Map();
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const usageType = item.type || 'text';
    if (usageType !== 'text') { skippedMedia++; continue; }
    const uncached = Number(item.uncachedInputTokens) || 0;
    const cacheRead = Number(item.cacheReadTokens) || 0;
    const cacheWrite = Number(item.cacheWriteTokens) || 0;
    const promptTokens = Number.isFinite(Number(item._topInputTokens)) && Number(item._topInputTokens) > 0
      ? Number(item._topInputTokens)
      : (uncached + cacheRead + cacheWrite);
    const completionTokens = Number(item.outputTokens) || 0;
    if (promptTokens + completionTokens <= 0) continue;

    const model = (typeof item.model === 'string' && item.model.trim()) ? item.model.trim() : fallbackModel;
    const seq = seenModels.get(model) || 0;
    seenModels.set(model, seq + 1);
    const tokens = {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      ...(cacheRead ? { cache_read_input_tokens: cacheRead } : {}),
      ...(cacheWrite ? { cache_creation_input_tokens: cacheWrite } : {}),
    };
    const creditsUsed = Number(item.creditsUsed ?? tu.creditsUsed);
    const displayCreditsUsed = Number(item.displayCreditsUsed ?? tu.displayCreditsUsed);
    entries.push({
      timestamp: new Date(baseMs + seq).toISOString(),
      provider,
      model,
      connectionId: null,
      apiKey: null,
      endpoint: 'lobsterai://desktop',
      cost: 0,
      status,
      tokens,
      meta: {
        source: 'lobsterai',
        traceId,
        billingScope,
        requestCount: Number(item.count ?? tu.requestCount) || 1,
        failedRequestCount: failedCount,
        ...(Number.isFinite(creditsUsed) ? { creditsUsed } : {}),
        ...(Number.isFinite(displayCreditsUsed) ? { displayCreditsUsed } : {}),
        ...(item.tokenCreditEstimate ? { tokenCreditEstimate: item.tokenCreditEstimate } : {}),
        usageType,
        sessionId: row?.session_id || null,
        messageId: row?.id || null,
        ...(meta?.turnOutcome ? { turnOutcome: meta.turnOutcome } : {}),
        planUsage: true,
      },
    });
  }
  return { entries, skippedMedia };
}

/**
 * 读取 LobsterAI 本地 SQLite（lobsterai.sqlite）：只取已结算（status='settled'）且超过结算窗 SETTLE_MS
 * 的官方轮次记录；按 traceId 去重；缺表/缺列/损坏文件单库跳过并提示，绝不静默为空。
 */
export function collectLobsterai(files, now = Date.now()) {
  const out = [];
  const seenTrace = new Set();
  let unreadable = 0, unsettled = 0, skippedMedia = 0, skippedNonOfficial = 0, skippedNoTs = 0;
  for (const f of files) {
    try {
      withSnapshot(f, (db) => {
        let cols;
        try {
          cols = new Set(db.prepare('PRAGMA table_info(cowork_messages)').all().map((c) => c.name));
        } catch { cols = new Set(); }
        if (!cols.has('id') || !cols.has('type') || !cols.has('metadata') || !cols.has('created_at')) {
          unreadable++;
          return;
        }
        let hasSessions = false;
        try {
          const sCols = new Set(db.prepare('PRAGMA table_info(cowork_sessions)').all().map((c) => c.name));
          hasSessions = sCols.has('id') && sCols.has('model_override');
        } catch {}
        const sql = hasSessions
          ? "SELECT m.id, m.session_id, m.metadata, m.created_at, s.model_override FROM cowork_messages m LEFT JOIN cowork_sessions s ON s.id = m.session_id WHERE m.type = 'user' ORDER BY m.created_at ASC"
          : "SELECT id, session_id, metadata, created_at, NULL AS model_override FROM cowork_messages WHERE type = 'user' ORDER BY created_at ASC";
        for (const r of db.prepare(sql).all()) {
          if (!r.metadata) continue;
          let meta;
          try { meta = JSON.parse(r.metadata); } catch { continue; }
          const tu = meta?.turnUsage;
          if (!tu || typeof tu !== 'object') continue;
          if (tu.status !== 'settled') { unsettled++; continue; }
          const startMs = Number(meta?.llmTrace?.startedAt || r.created_at);
          const settledMs = Number(tu.updatedAt || startMs);
          if (!Number.isFinite(startMs) || startMs <= 0) { skippedNoTs++; continue; }
          if (now - startMs < SETTLE_MS || (Number.isFinite(settledMs) && now - settledMs < SETTLE_MS)) {
            unsettled++;
            continue;
          }
          const traceId = tu.traceId || meta?.llmTrace?.traceId || null;
          if (traceId) {
            if (seenTrace.has(traceId)) continue;
            seenTrace.add(traceId);
          }
          const res = convertLobsteraiTurn(r, meta, r.model_override || null);
          if (res.skippedReason === 'non-official') { skippedNonOfficial++; continue; }
          if (res.skippedReason === 'no-ts') { skippedNoTs++; continue; }
          if (res.skippedReason === 'unsettled') { unsettled++; continue; }
          if (res.skippedMedia) skippedMedia += res.skippedMedia;
          out.push(...res.entries);
        }
      });
    } catch { unreadable++; }
  }
  return {
    entries: out,
    notes: (unreadable ? [`跳过 ${unreadable} 个 LobsterAI 本地库（读不了，或缺少 cowork_messages 表 / 字段不符——客户端版本可能变了）`] : [])
      .concat(unsettled ? [`暂不同步 ${unsettled} 轮未定型的 LobsterAI 调用（未结算或 1 小时内刚完成，等待定型）`] : [])
      .concat(skippedMedia ? [`跳过 ${skippedMedia} 条 LobsterAI 媒体计费项（image/video 无 token 明细，第一期暂不入账）`] : [])
      .concat(skippedNonOfficial ? [`跳过 ${skippedNonOfficial} 轮非官方服务地址的 LobsterAI 记录`] : [])
      .concat(skippedNoTs ? [`跳过 ${skippedNoTs} 轮缺时间戳的 LobsterAI 记录`] : []),
  };
}

/**
 * Anthropic 官方模型型号（Mira 里「自有账号」的 Claude 模型走的就是这些）：
 * claude-haiku-5-5 / claude-opus-4-6-thinking / claude-sonnet-5-6 / claude-fable-5-1 /
 * claude-sonnet-4-5-20250929 / claude-3-5-sonnet 等。
 * 不命中 10R 的模型/组合名：glm-* / hy4-* / group/auto-* / 带前缀（anthropic/…、cbai/…）
 * 或带点号（claude-haiku-5.5）的别名。
 */
const ANTHROPIC_OFFICIAL_MODEL_RE = /^claude-(?:[a-z]+-)?\d+(?:-\d+)*(?:-[a-z]+)*$/;

/**
 * 直连行（viaRelay=false）的上游判定：直连 ≠ 10R 已记账，按「上游是谁」分两类。
 * 实测对账（2027-01-01）：Mira 的 Claude 智能体选「自有账号」的官方模型（claude-haiku-5-5 等）
 * 直连 Anthropic 官方（或第三方 Anthropic 兼容源），不经 Mira 中继也不经 10R，10R 用量表里
 * 一行都没有——和 antigravity 一样是盲区，必须补发；而挂 10R 组合/模型跑的直连行（模型是
 * 10R 的 glm-* / hy4-* / group/auto-* 等）10R 已原生记账，再导就双记。
 * 两类在账本里都是 viaRelay=false + provider='anthropic'，账本不记直连上游主机，
 * 只能按「模型是不是 Anthropic 官方型号」区分。
 */
export function isMirasimOwnAccountDirect(e) {
  if (!e) return false;
  // antigravity：Mira 内置 agent，直连 Google 官方（cloudcode-pa / generativelanguage.googleapis.com）
  if (e.provider === 'antigravity') return true;
  // Claude 自有账号直连 Anthropic 官方：provider 是 anthropic 线协议，模型是官方 claude-* 型号
  return e.provider === 'anthropic' && ANTHROPIC_OFFICIAL_MODEL_RE.test(String(e.model || ''));
}

/** mirasim 一行的 token 总量（0-token 就是「占位行」的判据） */
function mirasimTokenTotal(e) {
  return (e.input || 0) + (e.output || 0) + (e.cacheRead || 0) + (e.cacheWrite || 0);
}

export function collectMirasim(files, endpoint, now = Date.now()) {
  const rows = [];
  for (const f of files) {
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (!e || typeof e !== 'object') continue;
      rows.push(e);
    }
  }
  // mirasim 自 2026-11-18 起对每次中继调用（viaRelay=true）先写一行 0-token 占位行、
  // 随后写同 id 的定型行（带 token 与 payer/relayMetered）。原先「先到先得」的 id 去重
  // 让占位行占坑（紧接着被下面的 0-token 过滤拦下不发）、定型行反被当重复丢弃 →
  // 11-18 之后 mirasim 来源一行都发不出去（实测 usage-2026-11.ndjson：relay 181 行、可发 0 行）。
  // 改为「同一 id 先合并成一行、再走过滤」：取 token 总量最大的一行（并列取先到的一行），
  // 于是代表行就是定型行，时间戳与 10R 行签名都以它为准。
  // 合并后再走下面的上游过滤：中继行全发，直连行只发「自有账号直连厂商官方」的（见 isMirasimOwnAccountDirect）。
  const best = new Map();   // id → rows 中代表行（定型行）的下标
  for (let i = 0; i < rows.length; i++) {
    const id = rows[i].id;
    if (!id) continue;
    const prev = best.get(id);
    if (prev === undefined || mirasimTokenTotal(rows[i]) > mirasimTokenTotal(rows[prev])) best.set(id, i);
  }
  const out = [];
  let selfHosted = 0, relayed = 0, unsettled = 0;
  for (let i = 0; i < rows.length; i++) {
    const e = rows[i];
    if (e.id && best.get(e.id) !== i) continue;   // 同 id 只处理代表行，其余（占位行）丢弃
    if (isSelfHostedUpstream(e.upstreamHost, endpoint)) { selfHosted++; continue; }
    // 同步口径（2026-10-21 定，2027-01-01 细化为按上游分类）：
    //   - viaRelay=true：走 Mira 官方云中继（relay.mirasim.ai），10R 没见过 → 发
    //   - 直连行（viaRelay=false）只有 isMirasimOwnAccountDirect 判为「自有账号直连厂商官方」的才发：
    //       · antigravity（2026-11-25 用户拍板纳入）：直连 Google 官方，两侧零留痕
    //       · provider='anthropic' 且模型是 Anthropic 官方型号（claude-haiku-5-5 等，2027-01-01 纳入）：
    //         自有账号直连 Anthropic 官方，10R 没记过账（实测 10R 今日零行 claude-haiku-5-5）
    //   - 其余直连行：Mira 的智能体挂的是本机/局域网 10Router（模型是 10R 的 glm-* / hy4-* 等），
    //     10R 已原生记账（落在 codebuddy-cn 等连接名下），CD 再导一遍就是同一批调用记两笔
    //     （10R 用量表里 glm-5.3-flashx 出现 codebuddy-cn 3,800 + mirasim-anthropic 2,917 两行重复）。
    // 将来若 10R 上了 gemini / anthropic 官方通道，那条调用会带上 10R 的 upstreamHost，被上面的
    // isSelfHostedUpstream 先拦下，不会双记。
    if (!e.viaRelay && !isMirasimOwnAccountDirect(e)) { relayed++; continue; }
    if (!mirasimTokenTotal(e)) continue;   // 只有占位行（无定型行）的调用：没有可记的量，不发
    // 刚发生的调用可能还在补字段（durationMs / token 等），定型前先不发
    const tsMs = Date.parse(e.ts);
    if (!Number.isFinite(tsMs) || now - tsMs < SETTLE_MS) { unsettled++; continue; }
    out.push(convertMirasimRow(e));
  }
  return { entries: out, notes: (selfHosted ? [`跳过 ${selfHosted} 行经 10Router 中转的调用（已在 10Router 记账）`] : []).concat(relayed ? [`跳过 ${relayed} 行直连 10Router 的调用（10Router 已原生记账）`] : []).concat(unsettled ? [`暂不同步 ${unsettled} 行 1 小时内的新调用（等记录定型）`] : []) };
}

/** 读取某来源的全部行：{ entries, notes, files, sentTotals? }；来源不存在返回 entries=[] */
export async function collectSource(id, { endpoint, paths = sourcePaths(), catpawModel, sentTotals } = {}) {
  if (id === 'catpaw') {
    const accounts = (await loadAccounts()).filter((a) => a.provider === 'catpaw' && a.token);
    if (!accounts.length) return { entries: [], notes: [], files: 0 };
    // catx 网关当前只出 GLM-5.3-FlashX——未配置时用真实模型名，避免 10r 里显示「未知」
    const r = await collectCatpaw(accounts, catpawModel || 'GLM-5.3-FlashX', sentTotals || {});
    return { ...r, files: accounts.length };
  }
  const files = paths[id] || [];
  if (!files.length) return { entries: [], notes: [], files: 0 };
  if (id !== 'mirasim' && id !== 'autoclaw' && !(await sqliteAvailable())) throw new Error('需要 Node 22.5+（node:sqlite）才能读取 ' + SOURCE_LABEL[id] + ' 的数据库');
  const r = id === 'zcode' ? collectZcode(files)
    : id === 'opencode' ? collectOpencode(files)
      : id === 'mimo' ? collectMimo(files)
        : id === '10r' ? collectRouter(files, endpoint)
          : id === 'qwenwork' ? collectQwenwork(files)
              : id === 'autoclaw' ? collectAutoclaw(files)
                : id === 'lobsterai' ? collectLobsterai(files)
                  : collectMirasim(files, endpoint);
  return { ...r, files: files.length };
}

/** 增量筛选：只保留 watermark - 重叠 之后的行；返回 { selected, maxTs } */
export function selectSince(entries, watermarkIso) {
  const since = watermarkIso ? new Date(watermarkIso).getTime() - OVERLAP_MS : -Infinity;
  let maxTs = watermarkIso || null;
  const selected = [];
  for (const e of entries) {
    const t = new Date(e.timestamp).getTime();
    if (!Number.isFinite(t)) continue;
    if (t >= since) selected.push(e);
    if (!maxTs || t > new Date(maxTs).getTime()) maxTs = new Date(t).toISOString();
  }
  return { selected, maxTs };
}
