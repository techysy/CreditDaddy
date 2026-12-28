/**
 * LobsterAI / Antigravity / 办公小浣熊 三条产品线的「打开客户端」入口与运行态呼吸灯回归。
 * 全走临时目录与 winProc 快照桩，绝不读取/启动真机客户端。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

const clientDirs = await import('../src/clientDirs.js');
const winProc = await import('../src/winProc.js');
const lb = await import('../src/lobsteraiLocal.js');
const ag = await import('../src/antigravityLocal.js');
const xhx = await import('../src/xiaohuanxiongLocal.js');

const SPECS = [
  {
    id: 'lobsterai',
    mod: lb,
    exe: process.platform === 'darwin' ? 'LobsterAI.app' : 'LobsterAI.exe',
    winExe: 'LobsterAI.exe',
    detect: () => lb.detectLobsterai(),
    statusKey: 'lobsteraiClient',
    ipc: 'open-lobsterai-client',
    preloadFn: 'openLobsteraiClient',
    btnId: 'lbt-open',
    spanId: 'lb-actions',
  },
  {
    id: 'antigravity',
    mod: ag,
    exe: process.platform === 'darwin' ? 'Antigravity.app' : 'Antigravity.exe',
    winExe: 'Antigravity.exe',
    detect: () => ag.detectAntigravity(),
    statusKey: 'antigravityClient',
    ipc: 'open-antigravity-client',
    preloadFn: 'openAntigravityClient',
    btnId: 'agt-open',
    spanId: 'ag-actions',
  },
  {
    id: 'xiaohuanxiong',
    mod: xhx,
    exe: process.platform === 'darwin' ? '商汤小浣熊.app' : '商汤小浣熊.exe',
    winExe: '商汤小浣熊.exe',
    detect: () => xhx.detectXiaohuanxiong(),
    statusKey: 'xiaohuanxiongClient',
    ipc: 'open-xiaohuanxiong-client',
    preloadFn: 'openXiaohuanxiongClient',
    btnId: 'xhxt-open',
    spanId: 'xhx-actions',
  },
];

for (const s of SPECS) {
  test(`${s.id}: 安装探测/自定义目录优先/回落默认/运行态快照/测试隔离`, () => {
    const tmpInstall = fs.mkdtempSync(path.join(os.tmpdir(), `cd-${s.id}-inst-`));
    const tmpCustom = fs.mkdtempSync(path.join(os.tmpdir(), `cd-${s.id}-cust-`));
    const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), `cd-${s.id}-data-`));
    const tmpEmpty = fs.mkdtempSync(path.join(os.tmpdir(), `cd-${s.id}-empty-`));
    try {
      const customExe = path.join(tmpCustom, s.exe);
      fs.writeFileSync(customExe, 'stub');
      const installExe = path.join(tmpInstall, s.exe);
      fs.writeFileSync(installExe, 'stub');

      // 1) 未安装态隔离（即便本机真装了也不泄漏）
      s.mod._setPathsForTests({ clientPath: null, dataDir: path.join(tmpData, 'missing') });
      winProc._setSnapshotForTests([]);
      const none = s.detect();
      assert.equal(none.clientInstalled, false);
      assert.equal(none.clientPath, null);
      assert.equal(none.exists, false);
      assert.equal(none.running, false);
      assert.equal(s.mod.clientOpenHint(), null);

      // 2) 进程快照命中 → running = true（含中文进程名 商汤小浣熊.exe）
      winProc._setSnapshotForTests([s.winExe]);
      const runningDet = s.detect();
      assert.equal(runningDet.running, true);

      // 3) 自定义目录优先（且错填目录时仍回落候选列表中的内置项）
      s.mod._setPathsForTests({ dataDir: tmpData });
      clientDirs._setDirsCacheForTest({ [s.id]: tmpEmpty });
      const fallbackCands = s.mod.candidateClientPaths();
      assert.ok(fallbackCands.some((p) => p.startsWith(tmpEmpty)), '自定义目录必须排在候选列表最前');
      if (process.platform === 'win32' || process.platform === 'darwin') {
        assert.ok(fallbackCands.length >= 2, '自定义目录未命中时仍需保留默认回退路径');
      }

      clientDirs._setDirsCacheForTest({ [s.id]: tmpCustom });
      assert.equal(s.mod.candidateClientPath(), customExe);
      const detCustom = s.detect();
      assert.equal(detCustom.clientInstalled, true);
      assert.equal(detCustom.clientPath, customExe);
      assert.equal(detCustom.exists, true);
      assert.deepEqual(s.mod.clientOpenHint(), { path: customExe });

      // 4) installDir 注入覆盖
      clientDirs._setDirsCacheForTest(null);
      s.mod._setPathsForTests({ installDir: tmpInstall, dataDir: tmpData });
      assert.equal(s.mod.candidateClientPath(), installExe);

      // 5) _setDetectForTests 完整注入
      s.mod._setDetectForTests(() => ({ clientInstalled: true, clientPath: 'mock', running: true, exists: true, dataDir: 'mock' }));
      assert.equal(s.detect().clientPath, 'mock');
      assert.equal(s.detect().running, true);
    } finally {
      s.mod._setDetectForTests(null);
      s.mod._setPathsForTests(null);
      clientDirs._setDirsCacheForTest(null);
      winProc._resetProcForTests();
      for (const d of [tmpInstall, tmpCustom, tmpData, tmpEmpty]) {
        fs.rmSync(d, { recursive: true, force: true });
      }
    }
  });

  test(`${s.id}: 前后端、preload、主进程 IPC、clientDirs 与呼吸灯接线完整`, () => {
    assert.ok(clientDirs.CUSTOM_DIR_PRODUCTS.includes(s.id));

    const daemon = read('src', 'daemon.js');
    assert.ok(daemon.includes(`${s.statusKey}:`), `daemon /api/status 缺少 ${s.statusKey}`);
    assert.ok(daemon.includes(`${s.id}: detect`), `daemon /api/local/detect 缺少 ${s.id}`);

    const preload = read('desktop', 'preload.js');
    assert.ok(preload.includes(`${s.preloadFn}: () => ipcRenderer.invoke('${s.ipc}')`),
      `preload 缺少 ${s.preloadFn}`);

    const main = read('desktop', 'main.js');
    assert.ok(main.includes(`ipcMain.handle('${s.ipc}'`), `desktop/main.js 缺少 ${s.ipc}`);
    assert.ok(main.includes(`src/${s.id}Local.js`), `desktop/main.js ${s.ipc} 未复用 src/${s.id}Local.js`);

    const panel = read('src', 'panel.html');
    assert.ok(panel.includes(`id="${s.spanId}"`), `panel.html 缺少 ${s.spanId}`);
    assert.ok(panel.includes(`id="${s.btnId}"`), `panel.html 缺少 ${s.btnId}`);
    assert.ok(panel.includes(`window.creditdaddy.${s.preloadFn}`), `panel.html 未调用 ${s.preloadFn}`);
    assert.ok(panel.includes(`dot(`) && panel.includes(`${s.statusKey}`), `panel.html 未联动 ${s.statusKey} 呼吸灯`);
  });
}

test('winProc CSV 解析兼容 LobsterAI / Antigravity / 商汤小浣熊 镜像名', () => {
  const csv = [
    '"LobsterAI.exe","1234","Console","1","120,000 K"',
    '"Antigravity.exe","5678","Console","1","240,000 K"',
    '"商汤小浣熊.exe","9012","Console","1","180,000 K"',
  ].join('\r\n');
  const set = winProc.parseTasklistCsv(csv);
  assert.ok(set.has('lobsterai.exe'));
  assert.ok(set.has('antigravity.exe'));
  assert.ok(set.has('商汤小浣熊.exe'));
});
