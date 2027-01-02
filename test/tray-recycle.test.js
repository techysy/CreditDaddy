/**
 * 常驻轻量化选项的纯逻辑回归（issue #95）：src/trayRecycle.js。
 *
 * 桌面壳 main.js 不进 npm test 的动态路径，归一化与配对判定必须在 src/ 下可单测
 * （buildInfo.js 同款理由）；壳侧与 daemon 经各自方式引用同一份实现，行为不会分叉。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TRAY_RECYCLE_DELAY_OPTIONS,
  TRAY_RECYCLE_DELAY_DEFAULT,
  normalizeTrayRecycleDelayMs,
  resolveGpuMode,
} from '../src/trayRecycle.js';

test('normalizeTrayRecycleDelayMs：白名单档位原样通过（数字与等值字符串）', () => {
  for (const o of TRAY_RECYCLE_DELAY_OPTIONS) {
    assert.equal(normalizeTrayRecycleDelayMs(o.value), o.value, `数字档位 ${o.value} 应原样通过`);
    assert.equal(normalizeTrayRecycleDelayMs(String(o.value)), o.value, `字符串档位 '${o.value}' 应通过`);
  }
});

test('normalizeTrayRecycleDelayMs：烂值一律回默认 10 分钟（不崩、不漂移到别的档位）', () => {
  for (const bad of [NaN, undefined, null, '', '   ', 'abc', -1, 60000, 120000, 599999, 600001, Infinity, {}, [], true]) {
    assert.equal(normalizeTrayRecycleDelayMs(bad), TRAY_RECYCLE_DELAY_DEFAULT, `烂值 ${String(bad)} 应回默认`);
  }
  // 手改 settings.json 塞半分钟这类值：宁可回默认，也不静默当 1 分钟用
  assert.equal(normalizeTrayRecycleDelayMs(30000), TRAY_RECYCLE_DELAY_DEFAULT);
});

test('normalizeTrayRecycleDelayMs：默认档位是 10 分钟（1.9.1 现状不变，issue #95 只加选项不改默认）', () => {
  assert.equal(TRAY_RECYCLE_DELAY_DEFAULT, 10 * 60 * 1000);
  assert.deepEqual(TRAY_RECYCLE_DELAY_OPTIONS.map((o) => o.value), [0, 180000, 300000, 600000], '档位清单 = 立即/3/5/10 分钟');
  // 0 是合法档位（立即回收），绝不能被「烂值回默认」吃掉
  assert.equal(normalizeTrayRecycleDelayMs(0), 0);
});

test('resolveGpuMode：与透明更新窗互斥（T-620 白框防线的判定核心）', () => {
  assert.deepEqual(resolveGpuMode({ disableHardwareAcceleration: true }), { disabled: true, updateWindowTransparent: false },
    '禁 GPU 必须同时关掉更新窗透明（互斥由同一函数保证，防止两处各改各的）');
  assert.deepEqual(resolveGpuMode({ disableHardwareAcceleration: false }), { disabled: false, updateWindowTransparent: true });
  assert.deepEqual(resolveGpuMode({}), { disabled: false, updateWindowTransparent: true }, '缺字段 = 1.9.1 现状');
  assert.deepEqual(resolveGpuMode(null), { disabled: false, updateWindowTransparent: true }, 'settings 读不到 = 现状');
  // === true 才触发：手改 JSON 塞 'true' / 1 不生效（与 main.js 早期同步读的判定一致）
  assert.deepEqual(resolveGpuMode({ disableHardwareAcceleration: 'true' }), { disabled: false, updateWindowTransparent: true });
  assert.deepEqual(resolveGpuMode({ disableHardwareAcceleration: 1 }), { disabled: false, updateWindowTransparent: true });
});
