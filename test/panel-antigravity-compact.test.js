import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 空间优先 UI：面板反重力页按官方 Usage 原型——四个浅灰小卡，每桶 SVG 环形百分比 + 剩余数值。断言走真实 panel.html 的 DOM 桩
// （scripts/panel-antigravity-compact.cjs），而不是静态读源码——五个账号的渲染由真实函数出。
const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'scripts', 'panel-antigravity-compact.cjs');

function runStub() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], { timeout: 30_000 });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('面板反重力额度卡：账号两列 + 桶 2×2 + 环形百分比 + 呼吸灯/Pro/缺桶补 0%', async () => {
  const out = await runStub();
  assert.equal(out.code, 0, 'DOM 桩未通过：\n' + (out.stdout + out.stderr).slice(-2000));
  assert.match(out.stdout, /ANTIGRAVITY COMPACT OK/);
});
