import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 空间优先 UI：面板反重力页的 2×2 额度格与窄卡布局。断言走真实 panel.html 的 DOM 桩
// （scripts/panel-antigravity-compact.cjs），而不是静态读源码——三个账号的渲染由真实函数出。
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

test('面板反重力空间优先布局：三个账号四桶都保留，2×2 收纳且列表压窄', async () => {
  const out = await runStub();
  assert.equal(out.code, 0, 'DOM 桩未通过：\n' + (out.stdout + out.stderr).slice(-2000));
  assert.match(out.stdout, /ANTIGRAVITY COMPACT OK/);
});
