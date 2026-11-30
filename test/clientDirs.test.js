/**
 * 自定义客户端安装目录（2026-11-30 通用机制）回归。
 *
 * 承诺清单：
 *  A) clientDirs 核心：输入清洗、缓存注入、候选生成、存在性校验、未知产品线过滤
 *  B) 接线行为代表：loomy candidateClientPath 吃自定义目录（其余线同型，静态钉在 C/D）
 *  C) daemon：GET 回显 / PUT 校验（未知线 400、目录不存在 400、空=清除）/ 保存刷缓存 /
 *     单独保存回 200（400 误报同款教训）
 *  D) 面板：区块在场、loadSettings 灌 state、保存全量 map、线名清单与 clientDirs 在册
 *     产品线**必须一致**（新线漏进面板 = 静默不可配）
 *  E) 桌面壳：customClientCands 模块级定义（跨函数作用域纪律）、12 个 open-*-client
 *     处理器全部前置自定义候选、qwenwork 走 customInstallDir、autoclaw 走 src 侧
 */
'use strict';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const cd = await import('../src/clientDirs.js');

function withTempInstall(product, exeName, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-custom-dir-'));
  fs.writeFileSync(path.join(dir, exeName), 'stub');
  cd._setDirsCacheForTest({ [product]: dir });
  try { return fn(dir); } finally { cd._setDirsCacheForTest(null); fs.rmSync(dir, { recursive: true, force: true }); }
}
const exeName = (base) => (process.platform === 'darwin' ? `${base}.app` : `${base}.exe`);

test('A1 输入清洗：引号/空白剥掉，空串与非字符串 → null', () => {
  assert.equal(cd.normalizeInstallDir('  "D:\\Apps\\Trae CN"  '), 'D:\\Apps\\Trae CN');
  assert.equal(cd.normalizeInstallDir('   '), null);
  assert.equal(cd.normalizeInstallDir(''), null);
  assert.equal(cd.normalizeInstallDir(null), null);
  assert.equal(cd.normalizeInstallDir(42), null);
});

test('A2 缓存注入与产品线过滤：未知线不进缓存，空值=清除', () => {
  const kept = cd._setDirsCacheForTest({ zcode: 'D:\\Z', loomy: '  ', bogus: 'X:\\Y' });
  assert.deepEqual(kept, { zcode: 'D:\\Z' }, '未知产品线与空值必须被滤掉');
  assert.equal(cd.customInstallDir('zcode'), 'D:\\Z');
  assert.equal(cd.customInstallDir('bogus'), null);
  cd._setDirsCacheForTest(null);
  assert.equal(cd.customInstallDir('zcode'), null);
});

test('A3 候选生成：按名单出 exe + 豆包式嵌套，未配置返回空数组', () => {
  cd._setDirsCacheForTest({ loomy: 'E:\\Apps\\Loomy' });
  const cands = cd.customExeCandidates('loomy');
  assert.ok(cands.some((p) => p.endsWith(exeName('Loomy'))), '名单内 exe 必在候选');
  assert.ok(!cands.some((p) => p.includes('ZCode')), '不串线');
  cd._setDirsCacheForTest(null);
  assert.deepEqual(cd.customExeCandidates('loomy'), [], '未配置 = 空候选');
});

test('A4 存在性校验：目录不存在拒绝；含 exe 的目录 exeFound', () => {
  withTempInstall('loomy', exeName('Loomy'), (dir) => {
    const ok = cd.validateInstallDir('loomy', dir);
    assert.equal(ok.ok, true);
    assert.equal(ok.exeFound, true);
    assert.ok(ok.resolvedExe && ok.resolvedExe.endsWith(exeName('Loomy')));
  });
  const miss = cd.validateInstallDir('loomy', 'Q:\\不存在的路径-CD-TEST');
  assert.equal(miss.ok, false);
  assert.equal(miss.error, 'missing');
  const empty = cd.validateInstallDir('loomy', '   ');
  assert.equal(empty.ok, false);
  assert.equal(empty.error, 'empty');
});

test('A5 resolveCustomClientExe：目录在场但没 exe → null（填错不谎报）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-custom-empty-'));
  cd._setDirsCacheForTest({ loomy: dir });
  assert.equal(cd.resolveCustomClientExe('loomy'), null);
  cd._setDirsCacheForTest(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('B 接线行为代表：loomy candidateClientPath 优先吃自定义目录', async () => {
  const loomy = await import('../src/loomyLocal.js');
  withTempInstall('loomy', exeName('Loomy'), (dir) => {
    const p = loomy.candidateClientPath();
    assert.ok(p && p.startsWith(dir), `应命中自定义目录，实得 ${p}`);
  });
  // 清除后回落内置候选（本机真装了 Loomy 与否都可能，只断言不再指向临时目录）
  const after = loomy.candidateClientPath();
  assert.ok(!after || !after.includes('cd-custom-dir-'));
});

test('B2 变体线交叉钉：trae clientPathOf 不跨变体命中', async () => {
  const trae = await import('../src/traeLocal.js');
  // 自定义目录里只放国际版 exe：国内版探测必须不命中它
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-custom-trae-'));
  fs.writeFileSync(path.join(dir, exeName('Trae')), 'stub');
  cd._setDirsCacheForTest({ trae: dir });
  try {
    const paths = trae.candidateClientPaths();
    assert.ok(paths.intl && paths.intl.startsWith(dir), 'intl 应命中自定义目录');
    assert.ok(!paths.cn || !paths.cn.includes('cd-custom-trae-'), 'cn 绝不跨变体命中 intl 的 exe');
  } finally {
    cd._setDirsCacheForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('C daemon：GET 回显 + PUT 校验 + 缓存刷新 + 单独保存回 200', () => {
  const d = read('src', 'daemon.js');
  assert.match(d, /clientInstallDirs: settings\.clientInstallDirs && typeof settings\.clientInstallDirs === 'object' \? settings\.clientInstallDirs : \{\}/,
    'GET /api/settings 缺 clientInstallDirs 回显');
  assert.match(d, /if \(!CUSTOM_DIR_PRODUCTS\.includes\(product\)\) return json\(res, 400, \{ error: `未知产品线 \$\{product\}` \}\)/,
    '未知产品线必须 400');
  assert.match(d, /const check = validateInstallDir\(product, v\);[\s\S]{0,160}if \(!check\.ok\) return json\(res, 400/,
    '目录不存在必须 400（不静默收下）');
  assert.match(d, /await saveSettings\(\{ clientInstallDirs: cleaned \}\);\s*\n\s*setClientInstallDirs\(cleaned\);/,
    '落盘后必须即时刷进程内缓存（detect 家族同步只吃缓存）');
  assert.match(d, /if \(body\?\.clientInstallDirs !== undefined\) \{[\s\S]{0,240}return json\(res, 200, \{ ok: true, panelKeyEnabled: panelKeyRequired\(\), locale: getLocale\(\), resolved \}\)/,
    '单独保存安装目录必须回 200（autoclawInviteDefault 400 误报同款教训）');
});

test('D 面板：区块/保存/回滚在场，线名清单与 clientDirs 在册产品线一致', () => {
  const p = read('src', 'panel.html');
  assert.match(p, /id="cfg-client-dirs"/, '安装目录区块没渲染容器');
  assert.match(p, /id="cfg-client-dirs-ok"/, '保存按钮丢了');
  assert.match(p, /state\.clientInstallDirs = d\.clientInstallDirs/, 'loadSettings 没灌 state');
  assert.match(p, /fillClientDirs\(opts && opts\.clientDirsFocus \? \{ focus: opts\.clientDirsFocus \} : undefined\);/, '打开设置弹窗没按入口渲染清单');
  assert.match(p, /method: 'PUT', json: \{ clientInstallDirs: map \}/, '保存没发全量 map');
  assert.match(p, /fillClientDirs\(\);\s*\/\/ 存失败回滚/, '存失败没回滚输入框');
  // 渐进披露（2026-11-30 用户口径「自动检测不到再提示才合理」）：
  // 整块默认隐藏，只有已配置或点过入口才可见；入口挂在「未安装」chip 与扫描空结果处。
  assert.match(p, /id="cfg-client-dirs-field" hidden/, '区块必须默认隐藏');
  assert.match(p, /field\.hidden = !\(configured \|\| state\.clientDirsHint\)/,
    '可见性规则丢了：已配置（可改可清）∪ 点过入口才显示');
  assert.match(p, /function clientDirsEntry\(id\)/, '入口按钮辅助丢了');
  assert.match(p, /data-cd-entry="/, '入口按钮标记丢了');
  assert.match(p, /closest\('\[data-cd-entry\]'\)/, '入口点击委托丢了');
  assert.match(p, /openSettingsModal\(\{ clientDirsFocus: b\.dataset\.cdEntry \}\)/, '入口没定位到设置里的该线');
  assert.match(p, /clientDirsEntry\('workbuddy'\)|clientDirsEntry\('loomy'\)|clientDirsEntry\('catpaw'\)|clientDirsEntry\('mirasim'\)/,
    '产品页「未安装」处没挂入口');
  assert.match(p, /clientDirsEntry\(state\.addProduct/, '本机导入扫描空结果处没挂入口');
  // 交叉钉：面板线名清单 == clientDirs 在册产品线（新线漏进面板 = 静默不可配）
  const linesBlock = p.slice(p.indexOf('const CLIENT_DIR_LINES = ['));
  const ids = [...linesBlock.slice(0, linesBlock.indexOf('];')).matchAll(/\['([a-z]+)'/g)].map((m) => m[1]);
  const uniq = new Set(ids);
  for (const id of cd.CUSTOM_DIR_PRODUCTS) {
    assert.ok(uniq.has(id), `产品线 ${id} 在 clientDirs 在册但面板清单缺失——用户永远配不了它`);
  }
});

test('E 桌面壳：customClientCands 模块级 + 全部 open-*-client 前置自定义候选', () => {
  const m = read('desktop', 'main.js');
  // 跨函数作用域纪律（load is not defined 事故）：必须模块级定义，处理器都在 registerAuthWindowIpc 内
  assert.match(m, /^async function customClientCands\(product, names\) \{/m, 'customClientCands 必须模块级定义');
  const uses = [...m.matchAll(/await customClientCands\('([a-z]+)'/g)].map((x) => x[1]);
  for (const prod of ['zcode', 'mirasim', 'catpaw', 'doubao', 'trae', 'qoder', 'minimax', 'loomy', 'dumate', 'quwork', 'workbuddy']) {
    assert.ok(uses.includes(prod), `open-${prod}-client 没吃自定义目录`);
  }
  // qwenwork：版本子目录扫描根并进 customInstallDir（形态特殊，不走 customClientCands）
  assert.match(m, /mod\.customInstallDir\('qwenwork'\)/, 'open-qwenwork-client 缺自定义根');
  // autoclaw：走 src 侧 candidateClientPath（已含自定义优先），壳不重复实现
  assert.match(m, /const \{ candidateClientPath \} = await load\('src\/autoclawLocal\.js'\)/, 'open-autoclaw-client 应保持经 src 探测');
});

test('E2 启动预热：startScheduler 灌缓存（重启后恢复）', () => {
  const c = read('src', 'checkin.js');
  assert.match(c, /warmClientDirs\(\)\.catch\(\(\) => \{\}\);/, 'startScheduler 缺安装目录预热');
});
