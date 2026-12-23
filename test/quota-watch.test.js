/**
 * 额度线探活（runQuotaWatchTick / startQuotaWatch，2026-12-20 盘点补的缺口）：
 *  - 覆盖范围：只管「没有签到动作、但注册了额度读取」的账号（签到线与下架线不进）
 *  - 凭据失效（e.auth / 401 / 403）→ lastProbe=dead + 提醒日志
 *  - 网络抖动 / 其他失败 → lastProbe=warn（不判死，避免一次抖动误报）
 *  - 成功 → lastProbe=ok，清掉上次的红/黄（重新导入后自动复活）
 *  - dead 之后降频重试：不足 QW_DEAD_RETRY_MS 的轮次跳过，不打上游
 *  - 状态没翻转不重复落盘（防运行日志被同一条「仍然失效」刷满）
 * 全部注入 quota 桩，无网络。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

for (const k of ['https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY', 'ALL_PROXY', 'all_proxy']) delete process.env[k];

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-watch-test-'));
process.env.CREDITDADDY_HOME = HOME;

const store = await import('../src/store.js');
const checkin = await import('../src/checkin.js');
const { productImpl } = await import('../src/providers.js');

function authDead() { const e = new Error('鉴权失败 (HTTP 401)，token 可能已过期'); e.auth = true; throw e; }
function networkFail() { throw new Error('fetch failed: ECONNRESET'); }

async function seed(provider, extra = {}) {
  const acc = {
    id: 'qw-' + Math.random().toString(36).slice(2),
    name: '探活测试号',
    provider,
    token: 'tok-' + Math.random().toString(36).slice(2),
    meta: {},
    ...extra,
  };
  const accounts = await store.loadAccounts();
  accounts.push(acc);
  await store.saveAccounts(accounts);
  return acc;
}

async function lastProbeOf(id) {
  return (await store.loadAccounts()).find((x) => x.id === id)?.meta?.lastProbe || null;
}

/** quota 桩：按 provider 分发，并记录每个号被打了几次 */
function stubQuota(byProvider) {
  const calls = [];
  const impl = async (account) => {
    calls.push(account.id);
    const h = byProvider[account.provider];
    if (!h) return { total: 1, used: 0, remaining: 1 };
    return h(account);
  };
  impl.calls = calls;
  return impl;
}

test('覆盖范围：只探「无签到动作」的线；签到线、下架线、无额度读取的线不进', async () => {
  assert.equal(checkin.isQuotaWatchAccount({ provider: 'zcode' }), true, 'ZCode 只读额度，要探');
  assert.equal(checkin.isQuotaWatchAccount({ provider: 'qwenwork' }), true, '千问办公只读额度，要探');
  assert.equal(checkin.isQuotaWatchAccount({ provider: 'antigravity' }), true, '反重力只读额度，要探');
  assert.equal(checkin.isQuotaWatchAccount({ provider: 'mirasim' }), true, 'mirasim 只读额度，要探');
  assert.equal(checkin.isQuotaWatchAccount({ provider: 'catpaw' }), true, 'catpaw 只读额度，要探');
  assert.equal(checkin.isQuotaWatchAccount({ provider: 'workbuddy' }), false, 'WorkBuddy 有签到，由签到轮负责');
  assert.equal(checkin.isQuotaWatchAccount({ provider: 'autoclaw' }), false, 'AutoClaw 有签到，由签到轮负责');
  assert.equal(checkin.isQuotaWatchAccount({ provider: 'lobsterai' }), false, 'LobsterAI 有签到');
  assert.equal(checkin.isQuotaWatchAccount({ provider: 'croli' }), false, 'Croli 已下架（productImpl 为 undefined）');
  assert.equal(checkin.isQuotaWatchAccount({ provider: 'no-such-line' }), false, '未注册的线');
  assert.equal(checkin.isQuotaWatchAccount({ provider: '' }), false, '无 provider');
  assert.equal(checkin.isQuotaWatchAccount(null), false, '空账号');
  // 范围口径与 providers 表一致：签到线一个都不该落进探活
  for (const provider of ['qoder', 'workbuddy', 'trae', 'minimax', 'doubao', 'lingxi', 'meoo', 'dumate', 'loomy', 'quwork', 'autoclaw', 'lobsterai', 'xiaohuanxiong']) {
    assert.equal(typeof productImpl(provider)?.checkin, 'function', `前置：${provider} 应有签到动作`);
    assert.equal(checkin.isQuotaWatchAccount({ provider }), false, `${provider} 有签到，不该被探活轮重复扫`);
  }
});

test('凭据失效（e.auth）→ lastProbe=dead；重新导入后下一轮探活通过 → 翻回 ok', async () => {
  const acc = await seed('mirasim');
  let restore = stubQuota({ mirasim: authDead });
  await checkin.runQuotaWatchTick({ quotaImpl: restore });
  let lp = await lastProbeOf(acc.id);
  assert.equal(lp.ok, false);
  assert.equal(lp.status, 'dead');
  assert.match(lp.error, /401/);
  assert.ok(lp.at, '要带探测时间');

  restore = stubQuota({ mirasim: () => ({ total: 100, used: 1, remaining: 99 }) });
  await checkin.runQuotaWatchTick({ quotaImpl: restore, now: () => new Date(Date.now() + checkin.QW_DEAD_RETRY_MS + 1000) });
  lp = await lastProbeOf(acc.id);
  assert.equal(lp.ok, true, '用户重新导入后应自动复活');
  assert.equal(lp.status, 'ok');
  assert.equal(lp.error, null);
});

test('网络抖动 / 非 auth 失败 → lastProbe=warn，绝不判死', async () => {
  const acc = await seed('catpaw');
  await checkin.runQuotaWatchTick({ quotaImpl: stubQuota({ catpaw: networkFail }) });
  const lp = await lastProbeOf(acc.id);
  assert.equal(lp.ok, false);
  assert.equal(lp.status, 'warn', '一次抖动不能把号判成凭据失效');
  assert.match(lp.error, /ECONNRESET/);
});

test('HTTP 401/403 即使没标 e.auth 也判 dead（各线上游写法不统一）', async () => {
  const acc = await seed('antigravity');
  const e = new Error('Forbidden'); e.status = 403;
  await checkin.runQuotaWatchTick({ quotaImpl: stubQuota({ antigravity: () => { throw e; } }) });
  assert.equal((await lastProbeOf(acc.id)).status, 'dead');
});

test('dead 之后降频：不足重试间隔的轮次跳过、不打上游；到点才重试', async () => {
  const acc = await seed('zcode');
  const t0 = Date.now();
  const first = stubQuota({ zcode: authDead });
  await checkin.runQuotaWatchTick({ quotaImpl: first, now: () => new Date(t0) });
  assert.equal(first.calls.filter((id) => id === acc.id).length, 1);

  // 才过了 1 小时：跳过（同进程里其它用例种下的 zcode 号会被一起扫，断言只看自己这个）
  const second = stubQuota({ zcode: authDead });
  const r = await checkin.runQuotaWatchTick({ quotaImpl: second, now: () => new Date(t0 + 3600 * 1000) });
  assert.equal(second.calls.filter((id) => id === acc.id).length, 0, 'dead 未到重试时间不该打上游');
  assert.equal(r.skipped >= 1, true);
  assert.equal(r.dead, 0, '本轮不该有任何号被判 dead（都还没到重试时间）');

  // 过了重试间隔：再试一次
  const third = stubQuota({ zcode: authDead });
  await checkin.runQuotaWatchTick({ quotaImpl: third, now: () => new Date(t0 + checkin.QW_DEAD_RETRY_MS + 1000) });
  assert.equal(third.calls.filter((id) => id === acc.id).length, 1, '到点应重试');
});

test('warn 的号 6 小时后才重试（比 dead 密，便于抖动后尽快恢复）', async () => {
  const acc = await seed('qwenwork');
  const t0 = Date.now();
  await checkin.runQuotaWatchTick({ quotaImpl: stubQuota({ qwenwork: networkFail }), now: () => new Date(t0) });
  const soon = stubQuota({ qwenwork: networkFail });
  await checkin.runQuotaWatchTick({ quotaImpl: soon, now: () => new Date(t0 + 3600 * 1000) });
  assert.equal(soon.calls.filter((id) => id === acc.id).length, 0);
  const later = stubQuota({ qwenwork: () => ({ total: 1 }) });
  await checkin.runQuotaWatchTick({ quotaImpl: later, now: () => new Date(t0 + checkin.QUOTA_WATCH_INTERVAL_MS + 1000) });
  assert.equal(later.calls.filter((id) => id === acc.id).length, 1);
  assert.equal((await lastProbeOf(acc.id)).ok, true);
});

test('状态没翻转时不重复落盘（运行日志不被同一条「仍然失效」刷满）', async () => {
  const acc = await seed('mirasim');
  const t0 = Date.now();
  await checkin.runQuotaWatchTick({ quotaImpl: stubQuota({ mirasim: authDead }), now: () => new Date(t0) });
  const firstAt = (await lastProbeOf(acc.id)).at;
  // 到了重试时间、结果还是同样的失效 → 探了（打上游），但 lastProbe 不被改写
  const t1 = t0 + checkin.QW_DEAD_RETRY_MS + 1000;
  await checkin.runQuotaWatchTick({ quotaImpl: stubQuota({ mirasim: authDead }), now: () => new Date(t1) });
  assert.equal((await lastProbeOf(acc.id)).at, firstAt, '同样的失效不该刷新探活时间');
});

test('单个号抛错不拖垮整轮：后面的号照常探', async () => {
  const bad = await seed('mirasim');
  const good = await seed('catpaw');
  const impl = stubQuota({
    mirasim: authDead,
    catpaw: () => ({ total: 5, used: 0, remaining: 5 }),
  });
  const r = await checkin.runQuotaWatchTick({ quotaImpl: impl });
  assert.ok(impl.calls.includes(bad.id) && impl.calls.includes(good.id));
  assert.equal((await lastProbeOf(good.id)).status, 'ok');
  assert.equal(r.dead >= 1 && r.ok >= 1, true);
});

test('探活不碰有签到的账号（签到线由签到轮负责，探活轮零打扰）', async () => {
  const wb = await seed('workbuddy');
  const impl = stubQuota({});
  await checkin.runQuotaWatchTick({ quotaImpl: impl });
  assert.equal(impl.calls.includes(wb.id), false);
  assert.equal(await lastProbeOf(wb.id), null);
});

test('startQuotaWatch 幂等；stopQuotaWatch 后可重新启动', async () => {
  checkin.stopQuotaWatch();
  checkin.startQuotaWatch();
  checkin.startQuotaWatch();   // 重复调用不产生第二个定时器
  checkin.stopQuotaWatch();
  checkin.startQuotaWatch();
  checkin.stopQuotaWatch();
});

// ── 投影与面板呈现 ──

test('store 投影：lastProbe 只回 ok/status/error/at 四项，绝不带其它 meta 字段', async () => {
  const acc = await seed('mirasim', {
    token: 'tok-abcdefghijkl',
    refreshToken: 'rt-abcdefghijkl',
    meta: { lastProbe: { ok: false, status: 'dead', error: '鉴权失败 (HTTP 401)', at: '2026-12-20T10:00:00.000Z' }, cookieSiteSession: { cookie: 'cookie-abcdefghijkl' } },
  });
  const hit = (await store.loadAccounts()).find((x) => x.id === acc.id);
  const panel = store.publicAccount(hit);
  assert.deepEqual(panel.lastProbe, { ok: false, status: 'dead', error: '鉴权失败 (HTTP 401)', at: '2026-12-20T10:00:00.000Z' });
  const dumped = JSON.stringify(panel);
  assert.equal(dumped.includes('abcdefghijkl'), false, '投影不得泄漏 token / rt / cookie 明文');
  assert.equal(panel.tokenMasked.includes('tok-'), true, '脱敏后的 tokenMasked 仍应下发用于显示');
  // 没有探活记录的账号回 null（面板据此不画灯）
  const plain = await seed('catpaw');
  const plainHit = (await store.loadAccounts()).find((x) => x.id === plain.id);
  assert.equal(store.publicAccount(plainHit).lastProbe, null);
});

test('面板产品卡：凭据失效画红点、读取失败画黄点、正常不画（探活灯三态）', async () => {
  const fs2 = await import('node:fs');
  const path2 = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = path2.resolve(path2.dirname(fileURLToPath(import.meta.url)), '..');
  const html = fs2.readFileSync(path2.join(root, 'src/panel.html'), 'utf8');
  // 抽出 cardHtml 里探活灯那一段真实代码来执行（纯字符串拼接，不依赖 DOM）
  const m = html.match(/(const lp = a\.lastProbe;\s*\n\s*const probeDot = [\s\S]*?)\n\s*const credDot = probeDot/);
  assert.ok(m, 'cardHtml 里找不到探活灯代码段（结构变了要同步更新本用例）');
  const src = m[1];   // 含 lp 定义与 probeDot 三态分支
  // 面板里的 T/esc/fmtTime 用最小桩：T 原样回中文（断言中文），esc 转义引号，fmtTime 原样回
  const make = new Function('a', 'T', 'esc', 'fmtTime', `"use strict"; ${src} return probeDot;`);
  const T = (s) => s;
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const dead = make({ lastProbe: { ok: false, status: 'dead', error: '鉴权失败 (HTTP 401)', at: '2026-12-20T10:00:00.000Z' } }, T, esc, String);
  assert.match(dead, /probe-dead/, '凭据失效应是红点');
  assert.match(dead, /凭据已失效，请重新登录或重新导入/);
  assert.match(dead, /鉴权失败 \(HTTP 401\)/, '悬停提示要带失败原因');
  const warn = make({ lastProbe: { ok: false, status: 'warn', error: 'ECONNRESET', at: '2026-12-20T10:00:00.000Z' } }, T, esc, String);
  assert.match(warn, /probe-warn/, '读取失败应是黄点');
  assert.doesNotMatch(warn, /probe-dead/, '读取失败不能画成凭据失效');
  assert.match(warn, /稍后自动重试/);
  assert.equal(make({ lastProbe: { ok: true, status: 'ok', error: null, at: 'x' } }, T, esc, String), '', '探活通过不画告警灯');
  assert.equal(make({ lastProbe: null }, T, esc, String), '', '没有探活记录不画告警灯');
  // 反重力原有呼吸灯不能被挤掉：探活正常时仍走原 credDot 分支
  assert.match(html, /const credDot = probeDot \|\| \(a\.product === 'antigravity'/, '反重力原凭据灯分支要保留');
});
