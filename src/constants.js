/**
 * CreditDaddy 常量 — 支持的产品线与 Qoder 官方 OpenAPI 端点（WorkBuddy 端点见 workbuddyClient.js）。
 *
 * 端点与请求头结构来自社区逆向成果（10router 项目实测可用）：
 *   openapi.qoder.sh      国际版：活动/签到、userinfo、配额、PAT 兑换
 *   openapi.qoder.com.cn  国内版：同上
 *
 * 千问办公（Qwen Work / 内部名 qoderwork）与 Qoder 同一套客户端代码，登录走同款
 * PKCE 设备码流，端点与 client_id 来自 10router open-sse + 本机真机日志交叉验证：
 *   gateway.qwenwork.cn / gateway.qwenwork.ai   设备码登录、account-context、余额
 *
 * ⚠️ 非官方接口，Qoder / 千问办公调整服务端时可能失效。
 */

import { readFileSync } from 'node:fs';

export const OPENAPI_BASE = 'https://openapi.qoder.sh';
export const CN_OPENAPI_BASE = 'https://openapi.qoder.com.cn';

// ── 千问办公（双线同构，参照 10router open-sse/shared/qwenwork/constants.js）──
export const QWENWORK_GATEWAY_BASE = 'https://gateway.qwenwork.ai';
export const QWENWORK_CLIENT_ID = 'cc65e5fc-05bd-4f5d-a4e8-0df19aa3d75a';
export const QWENWORK_REDIRECT_URI = 'qwenwork://';
export const CN_QWENWORK_GATEWAY_BASE = 'https://gateway.qwenwork.cn';
export const CN_QWENWORK_CLIENT_ID = 'e883ade2-e6e3-4d6d-adf7-f92ceff5fdcb';
export const CN_QWENWORK_REDIRECT_URI = 'qwenwork-cn://';
// 资料与配额都从 account-context 一次取全（data.user / data.plan / data.quota）
export const QWENWORK_ACCOUNT_CONTEXT_PATH = '/api/v1/adapter/user/account-context?include=user,plan,quota,page,data_sharing';
export const QWENWORK_DEVICE_TOKEN_POLL_PATH = '/api/v1/deviceToken/poll';
// 刷新端点存在但 CD 不调：refresh_token 单次轮换（ory_rt_），官方客户端独占刷新，
// CD 若抢刷必与客户端互杀（meoo test.12 同款事故）。

// ── QuWork（quwork.cn，人人租 QurWork 桌面端同账号体系，单线无国际/国内分）──
// 协议整段照搬 10router open-sse/providers/registry/quwork.js + shared/quwork/client.js
// （源自开源 quwork-auth@0.1.0，MIT；10R 已实测上线）。CD 只做收割/签到/邀请码，
// 不做短信登录与网关转发，故只保留账号网关常量与公共头。
export const QUWORK_AUTH_API = 'https://llm.rrzu.com';
// 推理网关（llm.quwork.cn/v1）CD 不消费——llmToken 只随收割入库备查。
export const QUWORK_CLIENT_VERSION = '1.7.5';   // /api/user/activate 拒绝 < 1.6.5
export const QUWORK_HEADERS = { 'X-QurWork-Env': 'prod', 'X-QurWork-Version': QUWORK_CLIENT_VERSION };

// 网页端（账号设置 → 用量明细）同源 API：逐资源包明细只在这里提供，且只认浏览器登录后的会话 Cookie。
export const WEB_BASE = 'https://qoder.com';
export const CN_WEB_BASE = 'https://qoder.cn';

export const LOGIN_URL = 'https://qoder.com/device/selectAccounts';
export const CN_LOGIN_URL = 'https://qoder.cn/device/selectAccounts';

// 活动（签到）列表与领取
export const CAMPAIGNS_PATH = '/sash/api/v1/me/campaigns?clientType=10';
export const CAMPAIGN_CLAIM_PATH = (id) => `/sash/api/v1/me/campaigns/${encodeURIComponent(id)}/claim`;

// 账号信息与配额
export const USERINFO_PATH = '/api/v1/userinfo';
export const QUOTA_USAGE_PATH = '/api/v2/quota/usage';
// 网页端逐资源包用量明细（plan / 个人资源包 / 组织资源包，含每包到期时间）。
// 仅接受浏览器登录的会话 Cookie（dt- / jt- token 一律 401），见 qoderClient.fetchUsageDetail。
export const WEB_USAGE_PATH = '/api/v2/me/usages/big_model_credits';

// PAT (pt-...) → 短期 job token (jt-...) 兑换（普通 JSON POST，无需 COSY 签名）
export const JOB_TOKEN_EXCHANGE_PATH = '/api/v1/jobToken/exchange';

// 账号的 provider = 产品 + 区域。新增产品时在此登记，并在 providers.js 挂上对应实现。
export const PROVIDERS = ['qoder', 'qoder-cn', 'qwenwork', 'qwenwork-cn', 'workbuddy', 'workbuddy-intl', 'zcode', 'mirasim', 'catpaw', 'trae', 'trae-intl', 'minimax', 'minimax-global', 'tokenharbor', 'xiaomi-mimo', 'deepseek', 'river', 'modelscope', 'longcat', 'doubao', 'loomy', 'lingxi', 'meoo', 'dumate', 'crowllm', 'quwork', 'autoclaw', 'autoclaw-cn', 'antigravity', 'lobsterai', 'xiaohuanxiong'];
export const PROVIDER_LABEL = {
  qoder: 'Qoder 国际版',
  'qoder-cn': 'Qoder 国内版',
  qwenwork: 'QwenWork 国际版',
  'qwenwork-cn': 'QwenWork 国内版',
  workbuddy: 'WorkBuddy 国内版',
  'workbuddy-intl': 'WorkBuddy 国际版',
  zcode: 'ZCode',
  mirasim: 'mirasim',
  catpaw: '妙手',
  trae: 'Trae 国内版',
  'trae-intl': 'Trae 国际版',
  minimax: 'MiniMax 国内版',
  'minimax-global': 'MiniMax 国际版',
  tokenharbor: 'Token Harbor',
  'xiaomi-mimo': '小米 MiMo',
  deepseek: 'DeepSeek',
  river: 'River AI',
  modelscope: 'ModelScope 魔搭',
  longcat: 'LongCat',
  doubao: '豆包',
  loomy: '讯飞 Loomy',
  lingxi: 'WPS 灵犀',
  meoo: 'Meoo 秒悟',
  dumate: 'DuMate',
  crowllm: 'CrowLLM',
  quwork: 'QuWork',
  autoclaw: 'AutoClaw 国际版',
  'autoclaw-cn': 'AutoClaw 国内版',
  antigravity: 'Antigravity',
  lobsterai: 'LobsterAI 有道龙虾',
  xiaohuanxiong: '办公小浣熊',
};
/** provider → 产品线（qoder / qwenwork / workbuddy / zcode / mirasim / catpaw / trae / minimax / tokenharbor / xiaomi-mimo / river） */
export const productOf = (provider) => {
  const p = String(provider);
  if (p.startsWith('qwenwork')) return 'qwenwork';
  if (p.startsWith('workbuddy')) return 'workbuddy';
  if (p.startsWith('zcode')) return 'zcode';
  if (p === 'mirasim') return 'mirasim';
  if (p === 'catpaw') return 'catpaw';
  if (p.startsWith('trae')) return 'trae';
  if (p === 'minimax' || p === 'minimax-global') return 'minimax';
  if (p === 'tokenharbor') return 'tokenharbor';
  if (p === 'xiaomi-mimo') return 'xiaomi-mimo';
  if (p === 'deepseek') return 'deepseek';
  if (p === 'river') return 'river';
  if (p === 'modelscope') return 'modelscope';
  if (p === 'longcat') return 'longcat';
  if (p === 'doubao') return 'doubao';
  if (p === 'loomy') return 'loomy';
  if (p === 'lingxi') return 'lingxi';
  if (p === 'meoo') return 'meoo';
  if (p === 'dumate') return 'dumate';
  // 已下架产品保留映射：老账号库可能存留 croli 记录，避免落入兜底 'qoder'
  if (p === 'croli') return 'croli';
  if (p === 'crowllm') return 'crowllm';
  if (p === 'quwork') return 'quwork';
  // AutoClaw 双线（国际版 OAuth / 国内版短信号）共用一个产品页
  if (p.startsWith('autoclaw')) return 'autoclaw';
  // Antigravity（反重力）独立线：只在 CD 登录查额度，凭据绝不推 10Router
  if (p === 'antigravity') return 'antigravity';
  if (p === 'lobsterai') return 'lobsterai';
  if (p === 'xiaohuanxiong') return 'xiaohuanxiong';
  return 'qoder';
};
/** provider 是否国内版 */
export const isCnProvider = (provider) => provider === 'qoder-cn' || provider === 'workbuddy';

/** 参与「全局自动签到轮」的产品线清单（按实际会被 checkin.js 定时轮调度的产品线；
 *  不含 zcode / xiaohuanxiong（各自独立排程）、trae-intl（无签到接口）、已下架产品及纯额度线）。 */
export const GLOBAL_AUTO_CHECKIN_PRODUCTS = [
  'qoder', 'workbuddy', 'trae', 'minimax', 'loomy', 'dumate', 'quwork', 'autoclaw', 'lobsterai',
  'doubao', 'lingxi', 'meoo',
];

/** 规范化全局自动签到排除列表：只保留合法且仍在全局自动签到清单内的产品线 ID，去重并保序。 */
export function normalizeAutoCheckinExcludedProducts(input) {
  if (!Array.isArray(input)) return [];
  const allowed = new Set(GLOBAL_AUTO_CHECKIN_PRODUCTS);
  const seen = new Set();
  const out = [];
  for (const raw of input) {
    if (typeof raw !== 'string') continue;
    const id = raw.trim();
    if (!allowed.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** Qoder 网页端同源 API 的 host（用量明细逐资源包接口在这里，只认浏览器会话 Cookie） */
export function webBase(provider) {
  return provider === 'qoder-cn' ? CN_WEB_BASE : WEB_BASE;
}

/** 签到请求头（源自 10router qoderCheckin.js，clientType=10 与官方客户端一致） */
export function buildQoderHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    'Cosy-ClientType': '10',
    'Cosy-Version': '0.3.3',
    'Cosy-MachineOS':
      process.platform === 'win32' ? 'windows'
        : process.platform === 'darwin' ? 'macos' : 'linux',
    'User-Agent': 'Qoder',
    Accept: 'application/json',
  };
}

/** PAT 兑换请求头（源自 10router qoderModels.js，模拟官方 qodercli） */
export function buildExchangeHeaders() {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': 'qodercli/1.0.0',
    'Cosy-Version': '1.0.0',
    'Cosy-ClientType': '5',
  };
}

/**
 * 千问办公客户端身份头（X-QwenWork-*，源自真机抓包）。
 * account-context / 余额接口不带这些头也能通（鉴权只看 Bearer），带上保持与官方客户端一致，
 * 服务端策略收紧时不至于被一刀切。
 */
export function buildQwenworkHeaders(token) {
  const h = {
    Accept: 'application/json',
    'User-Agent': 'qoderwork/2.1.0',
    'X-QwenWork-Version': '2.1.0',
    'X-QwenWork-Release-Version': '2.1.0-26111906',
    'X-QwenWork-Build': '26111906',
    'X-QwenWork-Platform': process.platform === 'win32' ? 'win32'
      : process.platform === 'darwin' ? 'darwin' : 'linux',
    'X-QwenWork-Arch': process.arch,
    'X-QwenWork-Channel': 'stable',
  };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

export const FETCH_TIMEOUT_MS = 15000;

// 版本号 / 项目主页以 package.json 为唯一来源（桌面版 / fpk 打包时都会一并拷入 package.json）
const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
export const APP_VERSION = PKG.version;
export const PROJECT_URL = PKG.homepage || 'https://github.com/techysy/CreditDaddy';
