/**
 * 自定义客户端安装目录（2026-11-30 用户需求：「本机扫描不到时支持自定义安装目录」）。
 *
 * 背景：各产品线的安装位置探测都吃写死的候选（%LOCALAPPDATA%\Programs\… 等），
 * 装在 D:/E: 盘或非常规目录的客户端一律扫不到——WorkBuddy 靠注册表/进程自动发现
 * （issue #46）也只是兜底，其余产品线连兜底都没有：「打开客户端」没反应、
 * 切换被硬拦「未安装」、ZCode 版本指纹探测失明。这里做通用机制：
 * 面板设置 → 通用按产品线手填安装目录，存 settings.json 的 clientInstallDirs，
 * 各线 candidate 列表把用户目录排在最前（用户显式配置 > 自动探测 > 内置候选）。
 *
 * 同步口径：detect 家族与 candidateClientPath 全是同步（30s 状态轮询不能 await），
 * 所以本模块维护进程内缓存——daemon 启动时 warmClientDirs() 从 settings.json
 * 灌一次，PUT /api/settings 保存后 setClientInstallDirs() 即时刷新，
 * 桌面壳的 open-*-client 处理器经 loadServerModule 直读同一份（同进程同模块实例）。
 *
 * 目录语义（win32）：**安装目录本身**（即含 exe 的那级，如 D:\Apps\Trae CN）；
 * （darwin）：.app 束路径或其父目录皆可，resolve 时两种都试。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** 产品线 → 安装目录里要找的 exe / bundle 名（win32 按 exe，darwin 按 .app）。
 *  名字对齐各线内置候选，别造新词；多名的线按优先级排列。 */
const PRODUCT_EXES = {
  zcode: { win: ['ZCode.exe'], mac: ['ZCode.app'] },
  qoder: { win: ['Qoder.exe', 'Qoder CN.exe'], mac: ['Qoder.app', 'Qoder CN.app'], resources: true },
  qwenwork: { win: ['QwenWork.exe', 'QwenWorkCN.exe'], mac: ['QwenWork.app', 'QwenWorkCN.app'], resources: true },
  workbuddy: { win: ['WorkBuddy.exe', 'WorkBuddyAI.exe', 'CodeBuddy CN.exe', 'CodeBuddy.exe'], mac: ['WorkBuddy.app', 'WorkBuddyAI.app', 'CodeBuddy CN.app', 'CodeBuddy.app'] },
  mirasim: { win: ['Mira.exe', 'Mirasim.exe'], mac: ['Mira.app', 'Mirasim.app'] },
  catpaw: { win: ['妙手.exe'], mac: ['妙手.app'] },
  trae: { win: ['Trae CN.exe', 'Trae.exe', 'TRAE SOLO CN.exe', 'TRAE SOLO.exe'], mac: ['Trae CN.app', 'Trae.app', 'TRAE SOLO CN.app', 'TRAE SOLO.app'] },
  minimax: { win: ['MiniMax Code.exe'], mac: ['MiniMax Code.app'] },
  loomy: { win: ['Loomy.exe'], mac: ['Loomy.app'] },
  dumate: { win: ['DuMate.exe'], mac: ['DuMate.app'] },
  quwork: { win: ['QuWork.exe'], mac: ['QuWork.app'] },
  autoclaw: { win: ['AutoClaw2.exe', 'AutoClaw.exe'], mac: ['AutoClaw.app', 'AutoClaw2.app'] },
  doubao: { win: ['Doubao.exe'], mac: ['Doubao.app'] },
  lobsterai: { win: ['LobsterAI.exe'], mac: ['LobsterAI.app'] },
  antigravity: { win: ['Antigravity.exe'], mac: ['Antigravity.app'] },
  xiaohuanxiong: { win: ['商汤小浣熊.exe', '办公小浣熊.exe'], mac: ['商汤小浣熊.app', '办公小浣熊.app', 'Office Raccoon.app'] },
};

export const CUSTOM_DIR_PRODUCTS = Object.keys(PRODUCT_EXES);

let DIRS_CACHE = {};   // product -> 绝对路径（已清洗）；warm/set 维护，同步读零 IO

/** 清洗用户输入：去引号/首尾空格；空串/非字符串 → null。不做存在性判定（保存时 daemon 判）。 */
export function normalizeInstallDir(v) {
  if (typeof v !== 'string') return null;
  const s = v.trim().replace(/^"(.*)"$/, '$1').trim();
  return s || null;
}

/** 读某产品线的自定义安装目录（未配置/清洗后为空 → null）。 */
export function customInstallDir(product) {
  const d = DIRS_CACHE[product];
  return typeof d === 'string' && d.trim() ? d : null;
}

/** 自定义目录下的全部候选 exe/bundle 路径（按 PRODUCT_EXES 优先级；目录不存在也照样列，
 *  由调用方 existsSync 过滤——保持各线「候选列表 + find」的既有形状）。 */
export function customExeCandidates(product) {
  const dir = customInstallDir(product);
  if (!dir) return [];
  const spec = PRODUCT_EXES[product];
  if (!spec) return [];
  const names = process.platform === 'darwin' ? spec.mac : spec.win;
  const out = [];
  for (const n of names) {
    out.push(path.join(dir, n));
    if (process.platform === 'win32' && n.endsWith('.exe')) {
      // 豆包这类「安装目录里再套一层」的形态：dir\Application\exe 也认
      out.push(path.join(dir, 'Application', n));
      out.push(path.join(dir, 'Application', 'app', n));
    }
    if (process.platform === 'darwin' && n.endsWith('.app')) {
      // 用户可能直接填 .app 束本身
      out.push(path.join(dir, 'Contents', 'MacOS', n.slice(0, -4)));
    }
  }
  if (process.platform === 'darwin') {
    // 目录本身就是 .app 时：dir 即 bundle
    if (dir.toLowerCase().endsWith('.app')) {
      out.unshift(dir);
      out.unshift(path.join(dir, 'Contents', 'MacOS', path.basename(dir, '.app')));
    }
  }
  return out;
}

/** 自定义目录下的 resources 目录候选（qoder/qwenwork 靠 resources 判安装与 runtime-info）。 */
export function customResourcesCandidates(product) {
  const dir = customInstallDir(product);
  if (!dir || !PRODUCT_EXES[product]?.resources) return [];
  const out = [path.join(dir, 'resources')];
  if (process.platform === 'darwin' && dir.toLowerCase().endsWith('.app')) {
    out.unshift(path.join(dir, 'Contents', 'Resources'));
  }
  return out;
}

/** 双变体线（qoder/qwenwork）专用：自定义目录 + 具体变体 installName → resources 候选。
 *  宽容解析——用户填父目录（D:\Apps）或具体安装目录（D:\Apps\QoderCN）都命中：
 *    win:  dir/<installName>/resources、dir/resources
 *    mac:  dir/<installName>.app/Contents/Resources、dir/Contents/Resources（dir 即 .app 时） */
export function customVariantResourceDirs(product, installName) {
  const dir = customInstallDir(product);
  if (!dir) return [];
  if (process.platform === 'darwin') {
    const out = [path.join(dir, `${installName}.app`, 'Contents', 'Resources')];
    if (dir.toLowerCase().endsWith('.app')) out.unshift(path.join(dir, 'Contents', 'Resources'));
    return out;
  }
  return [path.join(dir, installName, 'resources'), path.join(dir, 'resources')];
}

/** 双变体线的安装目录候选（qwenwork 靠 installDir+版本子目录找 exe）：
 *  win: dir/<installName>、dir 本身；mac: dir/<installName>.app、dir（dir 即 .app 时）。 */
export function customVariantInstallDirs(product, installName) {
  const dir = customInstallDir(product);
  if (!dir) return [];
  if (process.platform === 'darwin') {
    const out = [path.join(dir, `${installName}.app`)];
    if (dir.toLowerCase().endsWith('.app')) out.unshift(dir);
    return out;
  }
  return [path.join(dir, installName), dir];
}

/** 指定变体名单的 exe 候选（变体线 workbuddy/qoder/codebuddy-ide 与桌面壳共用）：
 *  在自定义目录内按 names 逐个找 <name>.exe（win）/ <name>.app（mac），绝不跨变体命中。 */
export function customVariantExes(product, names) {
  const dir = customInstallDir(product);
  if (!dir) return [];
  const out = [];
  for (const name of names) {
    if (process.platform === 'darwin') {
      if (path.basename(dir).toLowerCase() === `${name.toLowerCase()}.app`) out.push(dir);
      out.push(path.join(dir, `${name}.app`));
    } else {
      out.push(path.join(dir, name + '.exe'));
    }
  }
  return out;
}

/** 解析某产品线当前可用的客户端 exe（自定义目录优先，其次内置候选由调用方兜底）。
 *  只认自定义目录——返回 null 不代表没装，代表「自定义目录里没找到」，
 *  调用方（各线 candidateClientPath）继续走自己的内置候选。 */
export function resolveCustomClientExe(product) {
  for (const p of customExeCandidates(product)) {
    try { if (fs.existsSync(p)) return p; } catch { /* 不可读 ≠ 不存在，但候选遍历下一种 */ }
  }
  return null;
}

/** 存在性校验（daemon 保存时用）：目录存在且是目录；返回 { ok, exeFound, resolvedExe } */
export function validateInstallDir(product, dir) {
  const d = normalizeInstallDir(dir);
  if (!d) return { ok: false, error: 'empty' };
  let st = null;
  try { st = fs.statSync(d); } catch { st = null; }
  const isDir = st && st.isDirectory();
  const isBundle = process.platform === 'darwin' && st && d.toLowerCase().endsWith('.app');
  if (!isDir && !isBundle) return { ok: false, error: 'missing' };
  let exe = null;
  for (const p of customExeCandidates(product)) {
    try { if (fs.existsSync(p)) { exe = p; break; } } catch {}
  }
  return { ok: true, exeFound: Boolean(exe), resolvedExe: exe, dir: d };
}

/** 从 settings 对象灌缓存（daemon 启动 / 保存后调用；也供桌面壳经 loadServerModule 预热）。 */
export function setClientInstallDirs(map) {
  const next = {};
  if (map && typeof map === 'object' && !Array.isArray(map)) {
    for (const [k, v] of Object.entries(map)) {
      if (!PRODUCT_EXES[k]) continue;
      const d = normalizeInstallDir(v);
      if (d) next[k] = d;
    }
  }
  DIRS_CACHE = next;
  return next;
}

/** 异步预热：从 settings.json 读 clientInstallDirs 灌缓存。store 动态 import 避免循环依赖。 */
export async function warmClientDirs() {
  try {
    const { loadSettings } = await import('./store.js');
    const s = await loadSettings();
    setClientInstallDirs(s?.clientInstallDirs);
  } catch { /* 读不到 = 无自定义目录，内置候选照常 */ }
  return DIRS_CACHE;
}

/** 测试用：直接灌/清缓存 */
export function _setDirsCacheForTest(map) { return setClientInstallDirs(map); }
