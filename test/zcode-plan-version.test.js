/**
 * zcodePlanVersion — plan 补全端点专用版本指纹探测（exe PE 四段 build 版本）。
 *
 * 背景（2026-11-28 实测）：上游 zcode-plan/anthropic 对三段版本一律不放行——
 * 3.14.3 = 200 空信封软拒、4.0.0 = 405/3012 硬拒；四段（4.0.0.10870，exe 的
 * ProductVersion）或不发版本头才出真流。注册表 DisplayVersion 只有三段，
 * 所以这里只认 PE 四段，任何非四段形态必须归 null（= 不发头）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const zc = await import('../src/zcodeClient.js');

// 探测路径依赖 win32 判定；跨平台跑测时把 platform 钉成 win32（探测本体已注入假读器，不碰系统）。
// planExeCandidates 只认 LOCALAPPDATA/ProgramFiles 两个环境变量（无 homedir 兜底）——
// Linux/macOS 上两者皆缺 → 候选为空 → 注入的探针根本不被调用；钉 win32 时补一个夹具值。
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
const realLocalAppData = process.env.LOCALAPPDATA;
function asWin32() {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  if (realLocalAppData === undefined) process.env.LOCALAPPDATA = 'C:\\Users\\t\\AppData\\Local';
}
function restorePlatform() {
  if (realPlatform) Object.defineProperty(process, 'platform', realPlatform);
  if (realLocalAppData === undefined) delete process.env.LOCALAPPDATA;
}

test('PE 探到四段 → 原样返回', async () => {
  asWin32();
  try {
    let seen = [];
    zc._setPlanVersionProbeForTests(async (exe) => { seen.push(exe); return '4.0.0.10870'; });
    zc._resetPlanVersionCache(undefined);
    assert.equal(await zc.zcodePlanVersion(), '4.0.0.10870');
    assert.ok(seen.length >= 1, '应尝试读候选 exe');
  } finally { zc._setPlanVersionProbeForTests(null); restorePlatform(); }
});

test('三段（注册表形态）→ null：三段指纹被上游软拒/硬拒，绝不外发', async () => {
  asWin32();
  try {
    zc._setPlanVersionProbeForTests(async () => '4.0.0');
    zc._resetPlanVersionCache(undefined);
    assert.equal(await zc.zcodePlanVersion(), null);
  } finally { zc._setPlanVersionProbeForTests(null); restorePlatform(); }
});

test('读不到 / 垃圾值 / 探测抛错 → null，且不写死回退', async () => {
  asWin32();
  try {
    for (const bad of ['', '   ', 'unknown', '4.0', '4.0.0.10870-beta+1']) {
      zc._setPlanVersionProbeForTests(async () => bad);
      zc._resetPlanVersionCache(undefined);
      assert.equal(await zc.zcodePlanVersion(), null, `「${bad}」不是可用的四段版本`);
    }
    zc._setPlanVersionProbeForTests(async () => { throw new Error('powershell missing'); });
    zc._resetPlanVersionCache(undefined);
    assert.equal(await zc.zcodePlanVersion(), null);
  } finally { zc._setPlanVersionProbeForTests(null); restorePlatform(); }
});

test('结果缓存：多次调用只探测一次；reset 后重探', async () => {
  asWin32();
  try {
    let calls = 0;
    zc._setPlanVersionProbeForTests(async () => { calls++; return '4.1.2.9'; });
    zc._resetPlanVersionCache(undefined);
    assert.equal(await zc.zcodePlanVersion(), '4.1.2.9');
    assert.equal(await zc.zcodePlanVersion(), '4.1.2.9');
    assert.equal(calls, 1, '缓存必须挡住重复 PowerShell 探测');
    zc._resetPlanVersionCache(undefined);
    assert.equal(await zc.zcodePlanVersion(), '4.1.2.9');
    assert.equal(calls, 2, 'reset(undefined) 后应重新探测');
  } finally { zc._setPlanVersionProbeForTests(null); restorePlatform(); }
});

test('非 win32 平台 → null（无候选路径，不发头）', async () => {
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
  try {
    let probed = 0;
    zc._setPlanVersionProbeForTests(async () => { probed++; return '4.0.0.1'; });
    zc._resetPlanVersionCache(undefined);
    assert.equal(await zc.zcodePlanVersion(), null);
    assert.equal(probed, 0, '非 Windows 不应触发 PE 读取');
  } finally { zc._setPlanVersionProbeForTests(null); restorePlatform(); }
});
