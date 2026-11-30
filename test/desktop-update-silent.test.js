/**
 * 更新静默下载开关回归（1.8.6，feat/update-silent-toggle b07d6f94）。
 *
 * 该提交说明自称「新增 test/desktop-update-silent.test.js」但文件实际没进提交（2026-11-30
 * 出正式包时抓到），本文件补上这笔欠账。桌面壳 main.js 改动不进 npm test 的动态路径
 * （只有静态 grep 用例），装机点按钮才是真验收——所以静态断言必须钉住「调用点可解析」
 * 级别（load is not defined 事故同款纪律），光 grep 标识符出现过不算。
 *
 * 承诺清单：
 *  P1 daemon：GET /api/settings 回 updateSilentDownload（缺省 true）；PUT 收 boolean 落盘；
 *  P2 面板：设置→通用开关仅桌面壳显示（creditdaddy.update 桥接在场才渲染），change 即 PUT；
 *  P3 壳：每次检查前实时读盘写 autoUpdater.autoDownload（改完下轮检查生效、无需重启）；
 *  P4 壳：静默关闭时 update-available 只弹系统通知（不动手下载），点通知开更新窗；
 *  P5 壳：主按钮 available(updater,静默关) → downloadUpdate 真下载；下载中按钮「稍后」非「取消」；
 *  P6 兜底：读设置任何失败一律按 true（现状）回退——壳更新行为不因设置文件异常摆烂。
 */
'use strict';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

test('P1 daemon：/api/settings GET 回 updateSilentDownload 且缺省 true，PUT 收 boolean 落盘', () => {
  const d = read('src', 'daemon.js');
  assert.match(d, /updateSilentDownload: settings\.updateSilentDownload !== false/,
    'GET 回包缺 updateSilentDownload（缺省必须按 true=维持现状）');
  assert.match(d, /if \(typeof body\?\.updateSilentDownload === 'boolean'\) \{\s*\n\s*await saveSettings\(\{ updateSilentDownload: body\.updateSilentDownload \}\)/,
    'PUT 缺 boolean 校验 + saveSettings 落盘');
  assert.match(d, /json\(res, 200, \{ ok: true, panelKeyEnabled: panelKeyRequired\(\), locale: getLocale\(\), updateSilentDownload: body\.updateSilentDownload \}\)/,
    'PUT 单独保存开关必须回 200（autoclawInviteDefault 400 误报同型事故别再犯）');
});

test('P2 面板：开关仅桌面壳显示、change 即 PUT、保存文案在场', () => {
  const p = read('src', 'panel.html');
  assert.match(p, /id="cfg-update-silent-field" hidden/, '字段必须默认 hidden（NAS/纯浏览器部署不渲染）');
  assert.match(p, /const desktopShell = Boolean\(window\.creditdaddy && window\.creditdaddy\.update\)/,
    '显示门禁用壳桥接判定');
  assert.match(p, /field\.hidden = !desktopShell/, '非桌面壳要真的藏起来');
  assert.match(p, /json: \{ updateSilentDownload: e\.target\.checked \}/, 'change 即 PUT 落盘');
  // 文案走 T() 且四语在场（词典纪律：新词条尾部插入）
  assert.match(p, /data-i18n="后台静默下载最新版本"/);
  for (const loc of ['en', 'ja', 'ko', 'zh-TW']) {
    const dict = read('src', 'i18n', `${loc}.json`);
    assert.ok(dict.includes('后台静默下载最新版本'), `${loc} 词典缺开关词条`);
  }
});

test('P3 壳：每次检查前实时读盘写 autoUpdater.autoDownload，改动无需重启', () => {
  const main = read('desktop', 'main.js');
  const checkIdx = main.indexOf('const check = async () => {');
  assert.ok(checkIdx > 0, 'check() 没了？');
  const body = main.slice(checkIdx, main.indexOf('};', checkIdx));
  assert.match(body, /const silent = await readUpdateSilentSetting\(\);/, '检查前必须实时读盘');
  assert.match(body, /autoUpdater\.autoDownload = silent/, '读到即写 autoDownload');
  // 标识符可解析纪律：readUpdateSilentSetting 必须模块级定义（boot 局部函数跨函数不可见事故同款）
  assert.match(main, /^async function readUpdateSilentSetting\(\)/m, 'readUpdateSilentSetting 必须模块级');
});

test('P4 壳：静默关闭时 update-available 只弹通知不动手，点通知开更新窗', () => {
  const main = read('desktop', 'main.js');
  const uaIdx = main.indexOf("autoUpdater.on('update-available'");
  assert.ok(uaIdx > 0);
  const body = main.slice(uaIdx, main.indexOf("autoUpdater.on('update-not-available'"));
  assert.match(body, /updateSilentDownload = await readUpdateSilentSetting\(\);/, 'available 事件也要实时读');
  assert.match(body, /if \(!updateSilentDownload\) \{[\s\S]*new Notification\(/, '关=只弹系统通知');
  assert.match(body, /n\.on\('click', \(\) => openUpdateUi\(\)\)/, '点通知直达更新窗');
  assert.match(body, /silentDownload: updateSilentDownload/, '更新窗 state 要带开关态（按钮分支的输入）');
  // 反向：available 分支绝不直接调 downloadUpdate（下载只能由用户点按钮触发）
  assert.doesNotMatch(body, /downloadUpdate\(/, '静默关闭语义=检测到不动手下载');
});

test('P5 壳与更新窗：主按钮真触发 downloadUpdate；下载中按钮「稍后」非「取消」（updater 通道）', () => {
  const main = read('desktop', 'main.js');
  const win = read('desktop', 'update-window.html');
  // 壳侧：primary 动作在 (updater, 静默关) 态走 downloadUpdate
  assert.match(main, /const item = await autoUpdater\.downloadUpdate\(\);/, '主按钮动作缺 downloadUpdate');
  assert.match(main, /if \(updateState\.available && !updateSilentDownload\) return Tt\('下载并安装新版本 v\{v\}…'/,
    '托盘菜单在静默关时给「下载并安装」入口');
  // 窗侧：available+updater+silentDownload===false 才出主按钮（via==='updater' 且开关开时保持死按钮禁令）
  assert.match(win, /st === 'available' && view\.via === 'updater' && view\.silentDownload === false/,
    '主按钮分支必须三重条件（漏一条就出死按钮或抢后台下载）');
  // 下载中：updater 通道按钮=「稍后」（无取消 API），github 兜底通道才给「取消」
  assert.match(win, /view\.via === 'updater' \? strings\.later : strings\.cancel/,
    'updater 下载中不能叫「取消」（误语义：点了以为停了其实在下）');
});

test('P6 兜底：读设置失败一律按 true（现状）——壳更新行为不因设置异常摆烂', () => {
  const main = read('desktop', 'main.js');
  const fnIdx = main.indexOf('async function readUpdateSilentSetting()');
  const body = main.slice(fnIdx, main.indexOf('\n}', fnIdx) + 2);
  assert.match(body, /s\.updateSilentDownload !== false/, '只有显式 false 才算关');
  assert.match(body, /catch \{ return true; \}/, '读失败必须回 true（维持现状）');
});
