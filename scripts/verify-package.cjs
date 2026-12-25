/**
 * 正式包包内验收（通用版，源自 1.8.5 的 verify-185fin.cjs）——只跑包内
 * resources/creditdaddy/ 的真实模块，独立临时 HOME + 系统分配的空闲端口
 * （startDaemon(0)，端口遮蔽修复后可安全用），绝不触碰用户实例（47860 /
 * ~/.creditdaddy），绝不真打上游（fetch 全桩）。
 *
 * 用法：
 *   node scripts/verify-package.cjs [--pkg <resources目录>] [--version <期望版本>]
 *     --pkg     包内 resources 目录（默认 desktop/dist/win-unpacked/resources）
 *     --version 期望版本号（默认取树内 package.json 的 version，即「包 == 树」口径）
 *
 * A) 包内容物 == 已验代码：逐字节比对 git 树（防止「测试绿了但包是旧的」）
 * B) ZCode 4.2.1 指纹：固定三段 UA + 双段 system 前缀；桩上游验「200 空信封 = 软拒换号、
 *    不误转发假成功、真 Message 正常转发、3012 不误判验证码」
 * C) 邀请/活动页仅查看窗：包内 autoclawInviteActivityUrl 只带三个非敏感参数（intl 回 null）、
 *    normalizeAutoclawInvite 认 data.status 包裹层、包内面板四线入口齐、桌面壳 browse 钉标题 + scheme 白名单
 * D) 豆包风控话术：包内命中 710010702 回新话术（三要素齐）+ 旧误导句反向断言 + 计数落临时 HOME
 * E) 千问办公 / AutoClaw 用量来源在场，croli 来源已摘
 * F) 起包内服务端实测：残留 croli 账号仍列出且 product=croli、额度路由 410 不崩、status 版本对
 * G) 公告三层（源 / 暂存 / 包内）逐字节一致，3 条、无「Croli 已下架」
 * H) 四语词典在场且含全部新词条、无 croli 残留
 */
'use strict';
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const argv = process.argv.slice(2);
const argOf = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };

const TREE = path.resolve(__dirname, '..');
const PKGROOT = path.resolve(argOf('--pkg') || path.join(TREE, 'desktop', 'dist', 'win-unpacked', 'resources'));
const INSIDE = path.join(PKGROOT, 'creditdaddy');
// 期望版本默认取树内 package.json——「包 == 已验树」口径，换版本不用改脚本
const EXPECT_VERSION = argOf('--version') || JSON.parse(fs.readFileSync(path.join(TREE, 'package.json'), 'utf8')).version;
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-verify-package-'));
process.env.CREDITDADDY_HOME = HOME;

const realFetchGlobal = globalThis.fetch;
const fail = [];
const ok = (m) => console.log('  ✓ ' + m);
const bad = (m) => { console.log('  ✗ ' + m); fail.push(m); };
const info = (m) => console.log('    · ' + m);
const imp = (f) => import(pathToFileURL(f).href);
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').slice(0, 16);

(async () => {
  if (!fs.existsSync(INSIDE)) { console.log('包内目录不存在：' + INSIDE); process.exit(2); }

  console.log('[A] 包内容物 == 已验代码（逐字节）');
  const cmp = [
    ['src/zcodeClient.js'], ['src/zcodeGateway.js'], ['src/autoclawClient.js'], ['src/autoclawLocal.js'],
    ['src/doubaoClient.js'], ['src/doubaoLocal.js'], ['src/usageSync.js'], ['src/tenrouter.js'],
    ['src/tenrouterAccounts.js'], ['src/panel.html'], ['src/daemon.js'], ['src/constants.js'],
    ['announcements.json'], ['src/i18n/en.json'], ['src/i18n/ja.json'], ['src/i18n/ko.json'], ['src/i18n/zh-TW.json'],
  ];
  const diff = cmp.filter(([f]) => sha(path.join(TREE, f)) !== sha(path.join(INSIDE, f)));
  diff.length ? bad('包内与树不一致（stage 没重跑？）: ' + diff.map((d) => d[0]).join(', ')) : ok(cmp.length + ' 个关键文件与已验树逐字节一致');
  // 包内绝不能有 croli 实现文件
  const croliLeft = ['src/croliAuth.js', 'src/croliClient.js', 'src/croliLocal.js', 'src/assets/providers/croli.png']
    .filter((f) => fs.existsSync(path.join(INSIDE, f)));
  croliLeft.length ? bad('包内仍残留 croli 文件: ' + croliLeft.join(', ')) : ok('包内无 croli 实现文件（下架确实进包）');
  const shellSrc = path.join(PKGROOT, 'app', 'main.js');
  const shellA = fs.existsSync(shellSrc) ? fs.readFileSync(shellSrc, 'utf8') : '';
  if (!shellA) { bad('包内桌面壳 main.js 未找到（路径需核对）'); }
  else {
    const tree = fs.readFileSync(path.join(TREE, 'desktop', 'main.js'), 'utf8');
    shellA === tree ? ok('包内桌面壳 main.js 与树一致') : bad('包内桌面壳与树不一致');
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(INSIDE, 'package.json'), 'utf8'));
  pkg.version === EXPECT_VERSION ? ok('包内服务端版本 = ' + EXPECT_VERSION) : bad('包内版本异常: ' + pkg.version + '（期望 ' + EXPECT_VERSION + '）');
  const biPath = path.join(INSIDE, 'build.json');
  const bi = JSON.parse(fs.readFileSync(biPath, 'utf8'));
  info('build.json: commit=' + bi.commit + ' branch=' + bi.branch + ' dirty=' + bi.dirty);
  let treeBranch = null;
  try { treeBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: TREE }).toString().trim(); } catch { /* 无 git 时跳过比对 */ }
  treeBranch === null || bi.branch === treeBranch ? ok('构建身份 branch=' + bi.branch + (treeBranch ? '（与树一致）' : '')) : bad('branch 与树不一致: 包内 ' + bi.branch + ' / 树 ' + treeBranch);

  console.log('[B] ZCode 反代指纹（包内模块 + 桩上游）');
  const zc = await imp(path.join(INSIDE, 'src', 'zcodeClient.js'));
  typeof zc.zcodePlanVersion === 'function' ? ok('包内 zcodePlanVersion 已导出') : bad('包内缺 zcodePlanVersion');
  const realVer = await zc.zcodePlanVersion().catch(() => 'THROW');
  info('本机真实探测: ' + JSON.stringify(realVer));
  if (realVer === 'THROW') bad('zcodePlanVersion 抛异常（必须归 null）');
  else if (realVer === null) ok('探不到 → 返回 null（随后整体不发版本头）');
  else if (/^\d+\.\d+\.\d+\.\d+$/.test(realVer)) ok('探测结果是四段 PE 版本 ' + realVer);
  else bad('探测结果不是四段: ' + realVer);
  const cached = await zc.zcodePlanVersion();
  cached === realVer ? ok('二次调用同值（走缓存）') : bad('缓存不稳定 ' + realVer + '→' + cached);

  // ── 桩上游跑包内网关：空信封换号 / 真 Message 转发 / 不发版本头
  const gw = await imp(path.join(INSIDE, 'src', 'zcodeGateway.js'));
  const store = await imp(path.join(INSIDE, 'src', 'store.js'));
  const zcCrypto = await imp(path.join(INSIDE, 'src', 'zcrypto.js'));
  const zauto = await imp(path.join(INSIDE, 'src', 'zcodeAutoClaim.js'));
  const { EventEmitter } = require('node:events');
  const { ReadableStream } = require('node:stream/web');
  zauto.setZcodeCaptchaProvider(null);
  zc._setPlanVersionProbeForTests(async () => '');   // 探不到 → 不发版本头（与既有测试同口径）
  zc._resetPlanVersionCache(null);

  const secret = zcCrypto.defaultSecret(os.homedir());
  const encForStore = (plain) => zcCrypto.encryptWithSecret(plain, secret);
  let currentAccounts = [];
  let fetchCalls = [];
  let upstreamQueue = [];
  const seedAccount = async (id, name) => {
    currentAccounts.push({ id, name, provider: 'zcode', uid: id, meta: { credentials: { zcodejwttoken: encForStore('jwt-' + id + '-' + 'x'.repeat(200)) } } });
    await store.saveAccounts(currentAccounts);
  };
  const fakeReq = (method, body) => {
    const req = new EventEmitter();
    req.method = method; req.socket = { remoteAddress: '127.0.0.1' }; req.headers = {};
    let started = false;
    req.on('newListener', (ev) => {
      if (ev === 'data' && !started) { started = true; process.nextTick(() => { if (body) req.emit('data', Buffer.from(body)); req.emit('end'); }); }
    });
    return req;
  };
  const captureRes = () => ({
    status: 0, body: '', headers: null,
    writeHead(c, h) { this.status = c; this.headers = h; return this; },
    end(x) { if (x) this.body += x.toString(); return this; },
    write(x) { this.body += x.toString(); return true; },
    once() {}, on() {},
  });
  globalThis.fetch = async (url, init = {}) => {
    fetchCalls.push({ url: String(url), headers: init.headers || {}, body: init.body });
    const next = upstreamQueue.shift();
    if (!next) throw new Error('no queued upstream response');
    return {
      ok: (next.status || 200) < 400, status: next.status || 200,
      headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? (next.sse ? 'text/event-stream' : 'application/json') : null) },
      text: async () => next.body || '',
      body: new ReadableStream({ start(c) { if (next.body) c.enqueue(Buffer.from(next.body)); c.close(); } }),
    };
  };
  const planCalls = () => fetchCalls.filter((c) => c.url.includes('zcode-plan/anthropic'));

  // 1) 4.2.1 指纹：UA 固定三段，不发版本头，双段 system 前缀幂等保留调用方 system
  const prefix = JSON.parse(fs.readFileSync(path.join(INSIDE, 'src', 'zcodeSystemPrefix.json'), 'utf8'));
  await store.saveSettings({ zcodeGateway: true });
  await seedAccount('v-a', '账号甲');
  upstreamQueue.push({ status: 200, sse: true, body: 'event: message_start\ndata: {"type":"message_start"}\n\n' });
  let res = captureRes();
  await gw.handleGateway(fakeReq('POST', JSON.stringify({ model: 'glm-5.4', system: 'Keep me', messages: [] })), res);
  const p1 = planCalls()[0];
  res.status === 200 && /message_start/.test(res.body) ? ok('包内网关出真流（message_start 透传）') : bad('网关未出真流: status=' + res.status + ' body=' + res.body.slice(0, 80));
  p1 && !('X-ZCode-App-Version' in p1.headers) ? ok('不发 X-ZCode-App-Version（4.2.1 口径）') : bad('发明了版本头: ' + (p1 && JSON.stringify(p1.headers['X-ZCode-App-Version'])));
  p1 && p1.headers['User-Agent'] === 'ZCode/4.2.1'
    ? ok('UA = ZCode/4.2.1（三段固定指纹）') : bad('UA 异常: ' + (p1 && p1.headers['User-Agent']));
  const p1Body = p1 && JSON.parse(p1.body);
  p1Body && p1Body.system.length === 3 && p1Body.system[0].text === prefix.system[0].text && p1Body.system[1].text === prefix.system[1].text && p1Body.system[2].text === 'Keep me'
    ? ok('system[0..1] 为 4.2.1 双段前缀，原 system 追加在后') : bad('system 前缀异常: ' + JSON.stringify(p1Body && p1Body.system.map((b) => b.text.slice(0, 40))));

  // 2) 200 空信封 → 不转发假成功，短冷却换号后拿到真流
  currentAccounts = []; fetchCalls = []; gw.__resetForTests();
  await seedAccount('v-b', '账号乙'); await seedAccount('v-c', '账号丙');
  upstreamQueue.push({ status: 200, body: '{"code":0,"msg":"","logid":"202611280641225a347fa82ad1f1d01b3a"}' });
  upstreamQueue.push({ status: 200, sse: true, body: 'event: message_start\ndata: {"type":"message_start"}\n\n' });
  res = captureRes();
  await gw.handleGateway(fakeReq('POST', '{}'), res);
  res.status === 200 && /message_start/.test(res.body)
    ? ok('空信封被识别为软拒：不转发 64 字节空壳，换号后拿到真流')
    : bad('空信封处理失败：status=' + res.status + ' body=' + res.body.slice(0, 90));
  planCalls().length >= 2 ? ok('软拒触发换号重试（plan 调用 ' + planCalls().length + ' 次）') : bad('未换号，只打了一次');
  const gst = await gw.gatewayStatus();
  gst.coolingDetail.some((c) => c.name === '账号乙') ? ok('软拒号进短冷却（不是拉黑，版本换对还能用）') : bad('未短冷却: ' + JSON.stringify(gst.coolingDetail));
  (gst.dead || []).length === 0 ? ok('空信封未被误判为 JWT 失效拉黑') : bad('误拉黑了账号: ' + JSON.stringify(gst.dead));

  // 3) 非流式真 Message 不误伤
  currentAccounts = []; fetchCalls = []; gw.__resetForTests();
  await seedAccount('v-d', '账号丁');
  upstreamQueue.push({ status: 200, body: JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'PONG' }], stop_reason: 'end_turn' }) });
  res = captureRes();
  await gw.handleGateway(fakeReq('POST', '{}'), res);
  res.status === 200 && /PONG/.test(res.body) ? ok('非流式真 Message 原样转发（未误进软拒分支）') : bad('真 Message 被误伤: ' + res.status + ' ' + res.body.slice(0, 80));
  const gst2 = await gw.gatewayStatus();
  (gst2.coolingDetail || []).length === 0 ? ok('真 Message 不计冷却') : bad('真 Message 被记冷却');

  // 4) 即使本机探到四段 PE 版本，网关仍发固定 4.2.1 指纹；3012 不误判验证码、原样透传
  gw.__resetForTests();
  zc._setPlanVersionProbeForTests(async () => 'stub');
  zc._resetPlanVersionCache('4.2.1.11467');
  currentAccounts = []; fetchCalls = [];
  await seedAccount('v-e', '账号戊');
  upstreamQueue.push({ status: 200, sse: true, body: 'event: message_start\ndata: {}\n\n' });
  res = captureRes();
  await gw.handleGateway(fakeReq('POST', '{}'), res);
  const p4 = planCalls().slice(-1)[0];
  p4 && p4.headers['User-Agent'] === 'ZCode/4.2.1' && !('X-ZCode-App-Version' in p4.headers)
    ? ok('四段 PE 版本不外发，UA 恒为 ZCode/4.2.1') : bad('四段版本漏进头: ' + JSON.stringify(p4 && p4.headers));
  currentAccounts = []; fetchCalls = [];
  await seedAccount('v-f', '账号己');
  const err3012 = '{"code":3012,"msg":"不支持此客户端，请使用官方 ZCode 客户端。"}';
  upstreamQueue.push({ status: 405, body: err3012 });
  res = captureRes();
  await gw.handleGateway(fakeReq('POST', '{}'), res);
  res.status === 405 && res.body === err3012 && planCalls().length === 1
    ? ok('3012 原样透传、不误判验证码、不空跑重试') : bad('3012 分类异常: ' + res.status + ' ' + res.body.slice(0, 80));
  const gst3012 = await gw.gatewayStatus();
  (gst3012.suspended || []).length === 0 ? ok('旧 3012「不支持此客户端」未误标账号停用') : bad('旧 3012 误标停用: ' + JSON.stringify(gst3012.suspended));
  // 5) 新 3012「Start Plan 违规代理被停用」：原文留日志、单独打标退出轮换、凭据更新后复活
  currentAccounts = []; fetchCalls = [];
  await seedAccount('v-g', '停用号');
  await seedAccount('v-h', '健康号');
  const errSuspended = '{"code":3012,"msg":"你的 Start Plan 因违规使用（例如将其代理到非 ZCode 客户端）已被停用。如认为有误，请联系支持。"}';
  upstreamQueue.push({ status: 405, body: errSuspended });
  res = captureRes();
  await gw.handleGateway(fakeReq('POST', '{}'), res);
  res.status === 405 && res.body === errSuspended
    ? ok('账号级 3012 原样透传（含中文原因）') : bad('账号级 3012 透传异常: ' + res.status + ' ' + res.body.slice(0, 80));
  const gstS = await gw.gatewayStatus();
  (gstS.suspended || []).length === 1 && /违规使用/.test(gstS.suspended[0].reason || '')
    ? ok('停用号带原文单独打标（不与指纹/拉黑混用）') : bad('停用打标异常: ' + JSON.stringify(gstS.suspended));
  currentAccounts = []; fetchCalls = [];
  upstreamQueue.push({ status: 200, sse: true, body: 'event: message_start\ndata: {}\n\n' });
  await gw.handleGateway(fakeReq('POST', '{}'), captureRes());
  planCalls().length === 1
    ? ok('停用号不再参与轮换，剩余号直接服役') : bad('停用号仍被白打或继续轮换');
  // 凭据更新（模拟重新登录导入，换新 JWT）：停用号自动复活回到轮换
  await seedAccount('v-g2', '停用号复活着');
  const gstRevived = await gw.gatewayStatus();
  (gstRevived.suspended || []).length === 0
    ? ok('凭据更新后停用标记自动解除') : bad('凭据更新后仍被停用标记挡住: ' + JSON.stringify(gstRevived.suspended));
  zc._setPlanVersionProbeForTests(async () => '');
  globalThis.fetch = realFetchGlobal;   // 还原真 fetch，否则后面起服务端打不了接口

  console.log('[C] 邀请 / 活动页仅查看窗');
  const ac = await imp(path.join(INSIDE, 'src', 'autoclawClient.js'));
  const uCn = ac.autoclawInviteActivityUrl('cn');
  const uIntl = ac.autoclawInviteActivityUrl('intl');
  uIntl === null ? ok('intl 无实锤配置 → 回 null（不猜 URL、不渲染入口）') : bad('intl 竟然回出了 URL: ' + uIntl);
  if (typeof uCn !== 'string') bad('cn 活动页 URL 为空');
  else {
    !/autoglm_token/i.test(uCn) ? ok('URL 不含 autoglm_token（模板红线守住）') : bad('URL 泄漏 autoglm_token: ' + uCn);
    !/userId|user_id/i.test(uCn) ? ok('URL 不含 userId') : bad('URL 含 userId: ' + uCn);
    const keys = decodeURIComponent(uCn).split('?')[1].split('&').map((kv) => kv.split('=')[0]).sort();
    JSON.stringify(keys) === JSON.stringify(['activity_id', 'channel', 'source_location'])
      ? ok('只拼三个非敏感参数: ' + keys.join(',')) : bad('URL 参数越界: ' + keys.join(','));
    info('cn URL: ' + uCn);
  }
  const wrapped = { status: { activity: { enabled: true, status: 'active', ends_at: 1796000000 }, share: { invite_code: 'CODE123', can_share: true }, bind: { status: 'unbound' }, stats: { bind_reward_limit: 15 } } };
  const flat = { activity: { enabled: true, status: 'active', ends_at: 1796000000 }, share: { invite_code: 'CODE456', can_share: true }, bind: { status: 'unbound' }, stats: { bind_reward_limit: 15 } };
  const nw = ac.normalizeAutoclawInvite(wrapped, { region: 'cn' });
  const nf = ac.normalizeAutoclawInvite(flat, { region: 'cn' });
  nw.activityStatus === 'active' ? ok('data.status 包裹层被正确识别（不再误报 unknown）') : bad('包裹层识别失败: ' + JSON.stringify(nw).slice(0, 160));
  nw.myCode === 'CODE123' ? ok('包裹层下自己的码读得到') : bad('包裹层下码丢失: ' + nw.myCode);
  nf.activityStatus === 'active' && nf.myCode === 'CODE456' ? ok('扁平形状仍识别（两种都认）') : bad('扁平形状失败');
  nw.activityUrl === uCn ? ok('归一结果带出 activityUrl（面板入口有依据）') : bad('activityUrl 缺失');
  const bogus = ac.normalizeAutoclawInvite({ status: null }, { region: 'cn' });
  bogus && bogus.activityStatus === null ? ok('读不到时 activityStatus 归 null（不误判 active）') : bad('空数据归一异常: ' + JSON.stringify(bogus).slice(0, 120));

  const panelHtml = fs.readFileSync(path.join(INSIDE, 'src', 'panel.html'), 'utf8');
  const opens = (panelHtml.match(/打开活动页/g) || []).length;
  opens >= 4 ? ok('包内面板「打开活动页」入口 ' + opens + ' 处（四线齐）') : bad('活动页入口只有 ' + opens + ' 处');
  /仅查看，在里面登录不会保存/.test(panelHtml) ? ok('入口行内写明「仅查看不保存」') : bad('缺仅查看声明');
  const views = (panelHtml.match(/const VIEWS\s*=\s*\[([^\]]*)\]/) || [])[1] || '';
  !/'croli'/.test(views) ? ok('包内面板 VIEWS 无 croli') : bad('包内面板 VIEWS 仍含 croli');
  /RETIRED_PRODUCTS\s*=\s*new Set\(\['croli'\]\)/.test(panelHtml) ? ok('包内面板 RETIRED_PRODUCTS 含 croli') : bad('包内面板缺 RETIRED 兜底');
  if (shellA) {
    /Page（仅查看）|页面（仅查看）/.test(shellA) || /仅查看/.test(shellA) ? ok('桌面壳 browse 形态钉「仅查看」标题') : bad('桌面壳未钉仅查看标题');
    /shell\.openExternal/.test(shellA) ? ok('深链走 shell.openExternal + 白名单') : bad('桌面壳缺 openExternal 白名单路径');
    /search-ms|ms-msdt/.test(shellA) ? ok('白名单外 scheme 有拦截（含滥用先例注释）') : bad('未见 scheme 拦截');
    /loadServerModule/.test(shellA) ? ok('桌面壳模块级 loadServerModule 在场（修 load is not defined）') : bad('桌面壳仍是局部 load');
  }

  console.log('[D] 豆包风控话术（包内真实代码路径 + 桩）');
  const dl = await imp(path.join(INSIDE, 'src', 'doubaoLocal.js'));
  const reasons = ['platform_not_supported', 'client_not_installed', 'running_without_cdp', 'cdp_start_timeout',
    'chat_page_not_found', 'cdp_connect_failed', 'button_not_found', 'result_unconfirmed', 'page_risk_blocked'];
  const missHint = reasons.filter((r) => !dl.doubaoCdpFailHint(r));
  missHint.length ? bad('CDP 分支缺可动作文案: ' + missHint.join(',')) : ok('CDP 九条失败分支都有可动作文案');
  const dc = await imp(path.join(INSIDE, 'src', 'doubaoClient.js'));
  const RISKRES = { data: null, code: 710010702, msg: '系统错误' };
  const UNSIGNED = { code: 0, msg: '', data: { tasks: [{ task_kind: 'daily_signin', daily_checkin: { checked_in_today: false, continuous_days: 2, reward: { reward_amount: 200 } } }] } };
  const mkRes = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => mkRes(String(url).includes('/detail/') ? UNSIGNED : RISKRES);
  try {
    dl._setCdpForTests(async () => ({ status: 'failed', reason: 'page_risk_blocked' }));
    const r = await dc.checkinDoubao({ id: 'verify-doubao-1', provider: 'doubao', token: 'tt=1' }, { localFallback: true });
    r.status === 'failed' ? ok('风控场景如实 failed') : bad('状态异常: ' + r.status);
    r.riskBlocked === true ? ok('riskBlocked 字段在场') : bad('缺 riskBlocked');
    r.riskBrief && /别反复点/.test(r.riskBrief) ? ok('riskBrief 短口径（不催促）: ' + r.riskBrief) : bad('riskBrief 异常: ' + r.riskBrief);
    /官方.*临时风控/.test(r.message) ? ok('message 说清「是官方临时风控」') : bad('message 缺归因: ' + r.message);
    /同一道墙|手点|手动点/.test(r.message) ? ok('message 说清手动也同一堵墙') : bad('message 缺手动说明');
    /几个小时|明天/.test(r.message) ? ok('message 给可行动建议') : bad('message 缺建议');
    const OLD = [/请打开豆包客户端完成今日签到/, /请在豆包窗口中点击「立即签到」/];
    const hit = OLD.filter((re) => re.test(r.message));
    hit.length ? bad('旧误导话术复发: ' + hit.join(' / ')) : ok('旧误导句不在包内输出（反向断言）');
    const st = JSON.parse(fs.readFileSync(path.join(HOME, 'state.json'), 'utf8'));
    st.doubaoRiskBlocked && st.doubaoRiskBlocked.accounts['verify-doubao-1'] >= 1
      ? ok('按账号计数落临时 HOME 的 state.json（未污染用户数据）')
      : bad('state.doubaoRiskBlocked 未落盘');
    for (const l of ['en', 'ja', 'ko']) {
      const j = JSON.parse(fs.readFileSync(path.join(INSIDE, 'src', 'i18n', l + '.json'), 'utf8'));
      const k = '豆包官方对这个账号做了临时风控（code 710010702）：不是 CreditDaddy 出错，也不是账号失效';
      j[k] && !/[一-鿿]{8,}/.test(j[k]) ? ok('豆包话术在 ' + l + ' 已翻译: ' + JSON.stringify(j[k]).slice(0, 60)) : bad(l + ' 豆包话术缺失或仍是中文: ' + j[k]);
    }
  } catch (e) { bad('豆包风控路径异常: ' + e.message); }
  finally { globalThis.fetch = realFetch; }

  console.log('[E] 用量来源与同步挂点');
  const us = await imp(path.join(INSIDE, 'src', 'usageSync.js'));
  us.SOURCES.includes('qwenwork') ? ok('qwenwork 来源在场（合一没吞）') : bad('qwenwork 来源被吞了');
  us.SOURCES.includes('autoclaw') ? ok('autoclaw 来源在场') : bad('autoclaw 来源缺失');
  !us.SOURCES.includes('croli') ? ok('croli 已从 SOURCES 摘除') : bad('SOURCES 仍含 croli');
  us.qwenworkLineOfPath('/u/.qwenworkcn/.harness/flash-cli/qwenwork/qwenwork.db') === 'cn' ? ok('归属：.qwenworkcn → cn') : bad('.qwenworkcn 归属判错');
  us.qwenworkLineOfPath('/u/.qwenwork/.harness/flash-cli/qwenwork/qwenwork.db') === 'intl' ? ok('归属：.qwenwork → intl（前缀不误判）') : bad('前缀坑复发');
  const rowCn = us.convertQwenworkMessage({ id: 'm1', session_id: 's1', time_created: Date.now() }, { role: 'assistant', modelID: 'minimax-m3.1-flash', providerID: 'openai-compatible', cost: 0.00688707, tokens: { input: 10, output: 5 }, time: { completed: Date.now() } }, 'cn');
  rowCn && /^qwenwork-cn-/.test(rowCn.provider) ? ok('cn 行带双线前缀 provider=' + rowCn.provider) : bad('cn 前缀缺失: ' + JSON.stringify(rowCn).slice(0, 140));
  rowCn && rowCn.cost === 0.00688707 ? ok('cost 照记源值不归零') : bad('cost 被归零: ' + (rowCn && rowCn.cost));
  rowCn && rowCn.meta.qwenworkMessageId === 'm1' ? ok('逐轮行带 messageId（粒度=逐次调用）') : bad('逐轮行缺 messageId: ' + JSON.stringify(rowCn && rowCn.meta).slice(0, 140));
  const ta = await imp(path.join(INSIDE, 'src', 'tenrouterAccounts.js'));
  ta.mapProviderId('croli') === null ? ok('croli 同步映射已摘除') : bad('croli 映射仍在职: ' + ta.mapProviderId('croli'));
  ['qwenwork', 'qwenwork-cn', 'autoclaw', 'autoclaw-cn', 'quwork', 'dumate', 'loomy', 'lingxi'].forEach((p) => {
    ta.mapProviderId(p) === null ? bad('映射被吞：' + p + '（面板若标 syncable 会静默跳过整条线）') : ok('映射在场 ' + p + ' → ' + ta.mapProviderId(p));
  });
  ta.ROTATING_RT_SYNC_PROVIDERS ? info('ROTATING_RT 集合: ' + JSON.stringify([...ta.ROTATING_RT_SYNC_PROVIDERS])) : null;
  const trSrc = fs.readFileSync(path.join(INSIDE, 'src', 'tenrouter.js'), 'utf8');
  const sv = (trSrc.match(/SOURCES_VERSION\s*=\s*(\d+)/) || [])[1];
  const av = (trSrc.match(/ACCOUNT_SYNC_CURRENT_VERSION\s*=\s*(\d+)/) || [])[1];
  info('SOURCES_VERSION = ' + sv + ' / ACCOUNT_SYNC_CURRENT_VERSION = ' + av + '（只展示，具体值随版本走）');
  const migRows = ((trSrc.match(/ACCOUNT_SYNC_MIGRATIONS\s*=\s*\[([\s\S]*?)\n\];/) || [])[1] || '').match(/\{ version: \d+, providers: \[[^\]]*\] \}/g) || [];
  !migRows.some((r) => /'croli'/.test(r)) ? ok('迁移行 providers 数组已无 croli（共 ' + migRows.length + ' 行；注释里的说明文字不算）') : bad('迁移行仍并入 croli: ' + migRows.filter((r) => /'croli'/.test(r)).join(' ; '));
  const cn2 = await imp(path.join(INSIDE, 'src', 'constants.js'));
  const pv = await imp(path.join(INSIDE, 'src', 'providers.js'));
  cn2.productOf('croli') === 'croli' ? ok('productOf 保留 croli→croli（legacy 不落入 qoder 兜底）') : bad('productOf 兜底了: ' + cn2.productOf('croli'));
  pv.productImpl('croli') === undefined ? ok('productImpl(croli) = undefined（下架生效）') : bad('仍有实现');
  !cn2.PROVIDERS.includes('croli') ? ok('PROVIDERS 已摘 croli') : bad('PROVIDERS 仍含 croli');
  cn2.productOf('quwork') === 'quwork' && cn2.productOf('qwenwork-cn') === 'qwenwork' ? ok('其它线归属未被误伤') : bad('归属异常: quwork=' + cn2.productOf('quwork') + ' qwenwork-cn=' + cn2.productOf('qwenwork-cn'));

  console.log('[F] 起包内服务端实测（独立临时 HOME + 系统分配端口）');
  const daemon = await imp(path.join(INSIDE, 'src', 'daemon.js'));
  await store.withAccounts((list) => {
    list.push({ id: 'legacy-croli-v', provider: 'croli', token: 'legacy-jwt', label: 'V-Croli', createdAt: new Date().toISOString(), meta: {} });
    return list;
  });
  const { server, port } = await daemon.startDaemon(0, '127.0.0.1');
  info('监听 127.0.0.1:' + port);
  try {
    const base = `http://127.0.0.1:${port}`;
    const sj = await (await fetch(base + '/api/status')).json();
    sj.version === EXPECT_VERSION ? ok('/api/status version = ' + EXPECT_VERSION) : bad('version 异常: ' + sj.version);
    const aj = await (await fetch(base + '/api/accounts')).json();
    const list = aj.accounts || [];
    const cr = list.find((x) => x.id === 'legacy-croli-v');
    cr ? ok('残留 croli 账号仍能列出（不删数据）') : bad('残留 croli 账号丢失');
    cr && cr.product === 'croli' ? ok('面板口径 product = croli（未落兜底）') : bad('product 异常: ' + (cr && cr.product));
    const rq = await fetch(base + '/api/accounts/legacy-croli-v/quota');
    rq.status === 410 ? ok('额度路由如实回 410（不崩、不装成功）') : bad('额度状态异常: ' + rq.status);
    const rb = await rq.json().catch(() => ({}));
    rb.error ? info('410 文案: ' + rb.error) : null;
    // 签到轮不得把 croli 当在职产品线打
    const ck = fs.readFileSync(path.join(INSIDE, 'src', 'checkin.js'), 'utf8');
    !/'croli'/.test((ck.match(/CHECKIN_PRODUCTS\s*=\s*\[[^\]]*\]/) || [])[0] || '') ? ok('签到轮清单已无 croli') : bad('签到轮仍含 croli');
    const ann = await (await fetch(base + '/api/announcements')).json();
    info('/api/announcements 返回 ' + ((ann.items || []).length) + ' 条（在线源优先属正常，兜底以 [G] 的文件层为准）');
  } finally {
    await new Promise((r) => server.close(r));
    const logger = await imp(path.join(INSIDE, 'src', 'logger.js'));
    logger.closeArchiveStream && logger.closeArchiveStream();
  }

  console.log('[G] 公告三层一致');
  const layers = { '源树': path.join(TREE, 'announcements.json'), '暂存': path.join(TREE, 'desktop', 'server', 'announcements.json'), '包内': path.join(INSIDE, 'announcements.json') };
  const bs = {};
  for (const [n, p] of Object.entries(layers)) {
    if (!fs.existsSync(p)) { bad('缺层: ' + n); continue; }
    bs[n] = fs.readFileSync(p);
  }
  if (Object.keys(bs).length === 3) {
    const ns = Object.keys(bs);
    ns.slice(1).every((n) => Buffer.compare(bs[ns[0]], bs[n]) === 0) ? ok('三层公告逐字节一致（stage 重跑到位）') : bad('三层公告不一致');
    const items = JSON.parse(bs[ns[0]].toString('utf8')).items;
    info('公告 ' + items.length + ' 条（条数与口径随版本核对）');
    const all = items.map((x) => x.title + x.body).join('\n');
    !/Croli.*(下架|退休)/.test(all) ? ok('随包公告不挂「Croli 已下架」') : bad('随包公告仍挂 Croli 下架条');
    /妙手|CatPaw/.test(all) && !/Croli/.test(all) ? ok('10R 用量清单不再提 Croli') : bad('10R 联动条仍列 Croli（下架后属误导）');
  }

  console.log('[H] 四语词典在场');
  const KEYS = ['豆包官方对这个账号做了临时风控（code 710010702）：不是 CreditDaddy 出错，也不是账号失效',
    '今日被风控', '打开活动页', '{label} 上游 200 空信封（版本指纹被软拒），短冷却:{snippet}',
    '用我的 AutoClaw 邀请码 {code} 注册，一起领积分：{link}'];
  for (const l of ['en', 'ja', 'ko', 'zh-TW']) {
    const j = JSON.parse(fs.readFileSync(path.join(INSIDE, 'src', 'i18n', l + '.json'), 'utf8'));
    const miss = KEYS.filter((k) => !(k in j));
    miss.length ? bad(l + ' 缺词条: ' + miss.map((k) => k.slice(0, 24)).join(' | ')) : ok(l + ' 五条关键新词条齐（共 ' + Object.keys(j).length + ' keys）');
    !Object.keys(j).some((k) => /croli/i.test(k)) ? ok(l + ' 无 croli 残留词条') : bad(l + ' croli 词条没删净');
    if (l !== 'en') {
      const en = Object.keys(JSON.parse(fs.readFileSync(path.join(INSIDE, 'src', 'i18n', 'en.json'), 'utf8')));
      const k2 = Object.keys(j);
      (en.length === k2.length && en.every((k, i) => k2[i] === k)) ? ok(l + ' 与 en 键序完全对齐') : bad(l + ' 与 en 键序不一致');
    }
  }

  // 门禁复跑（包内文件层）
  info('再跑一次 check-i18n（树口径）');
  try {
    execFileSync(process.execPath, [path.join(TREE, 'scripts', 'check-i18n.js')], { cwd: TREE, stdio: 'pipe' });
    ok('check-i18n 零漏网');
  } catch (e) { bad('check-i18n 报红: ' + String(e.stdout || e.message).slice(0, 200)); }

  fs.rmSync(HOME, { recursive: true, force: true });
  console.log('');
  console.log(fail.length ? '✗ 验包失败 ' + fail.length + ' 项:\n  - ' + fail.join('\n  - ') : '✅ 包内验收全部通过（A–H）');
  process.exit(fail.length ? 1 : 0);
})().catch((e) => { console.log('!! 验包异常: ' + e.stack); fs.rmSync(HOME, { recursive: true, force: true }); process.exit(3); });
