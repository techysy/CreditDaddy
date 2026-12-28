/**
 * 办公小浣熊（商汤小浣熊）桌面客户端安装与运行态探测 —— 只读探测，绝不读取/导入/写回凭据。
 *
 * Windows 本机实测（2026-12-28，商汤小浣熊 1.3.2）：
 *   安装路径  C:\Program Files\@raccoonoffice-desktop\商汤小浣熊.exe
 *   进程名    商汤小浣熊.exe（winProc.js 走 GBK 解码 + CSV 解析，兼容中文镜像名）
 *   数据目录  %APPDATA%\office-raccoon
 *   URL 协议  office-raccoon://、raccoon-work://
 *
 * 测试钩子：_setDetectForTests / _setPathsForTests —— 装了商汤小浣熊的机器跑测试时
 * 隔离真机安装路径与数据目录（qwenwork / quwork 同款教训）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { procRunningCached } from './winProc.js';
import { customExeCandidates } from './clientDirs.js';

export const XIAOHUANXIONG_EXE = '商汤小浣熊.exe';
export const XIAOHUANXIONG_EXES = ['商汤小浣熊.exe', '办公小浣熊.exe'];
export const XIAOHUANXIONG_MAC_APPS = ['商汤小浣熊.app', '办公小浣熊.app', 'Office Raccoon.app'];
export const XIAOHUANXIONG_URL_SCHEME = 'office-raccoon://';

const exists = (p) => {
  try { return Boolean(p) && fs.existsSync(p); } catch { return false; }
};

let detectOverride = null;
let pathsOverride = null;

/** 测试钩子：注入完整 detectXiaohuanxiong 实现（传 null 恢复真实探测） */
export function _setDetectForTests(fn) { detectOverride = fn || null; }

/** 测试钩子：覆盖数据目录 / 安装路径（传 null 恢复；clientPath 显式设 null 可模拟未安装） */
export function _setPathsForTests(overrides) { pathsOverride = overrides || null; }

/** 数据目录（仅用于 exists 元信息；不读取其中任何凭据文件） */
export function xiaohuanxiongDataDir() {
  if (pathsOverride && Object.hasOwn(pathsOverride, 'dataDir')) return pathsOverride.dataDir;
  if (process.env.XIAOHUANXIONG_DATA_DIR) return process.env.XIAOHUANXIONG_DATA_DIR;
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'office-raccoon');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'office-raccoon');
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'office-raccoon');
}

/**
 * 候选客户端可执行路径（顺序：自定义目录 → 环境变量显式路径 → 平台默认安装位置）。
 * 自定义目录未命中时仍回落内置候选，避免目录填错或移动后完全找不到已安装的默认客户端。
 */
export function candidateClientPaths() {
  if (pathsOverride && Object.hasOwn(pathsOverride, 'installDir')) {
    if (!pathsOverride.installDir) return [];
    const names = process.platform === 'darwin' ? XIAOHUANXIONG_MAC_APPS : XIAOHUANXIONG_EXES;
    return names.map((n) => path.join(pathsOverride.installDir, n));
  }
  const out = [...customExeCandidates('xiaohuanxiong')];
  if (process.env.XIAOHUANXIONG_CLIENT_PATH) out.push(process.env.XIAOHUANXIONG_CLIENT_PATH);
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    out.push(
      path.join(pf, '@raccoonoffice-desktop', XIAOHUANXIONG_EXE),
      path.join(pf86, '@raccoonoffice-desktop', XIAOHUANXIONG_EXE),
      path.join(local, 'Programs', '@raccoonoffice-desktop', XIAOHUANXIONG_EXE),
      path.join(local, 'Programs', '商汤小浣熊', XIAOHUANXIONG_EXE),
      path.join(pf, '商汤小浣熊', XIAOHUANXIONG_EXE),
      path.join(local, 'Programs', '办公小浣熊', '办公小浣熊.exe'),
    );
  } else if (process.platform === 'darwin') {
    for (const app of XIAOHUANXIONG_MAC_APPS) {
      out.push(path.join('/Applications', app), path.join(os.homedir(), 'Applications', app));
    }
  }
  return [...new Set(out.filter(Boolean))];
}

/** 返回第一个真实存在的商汤小浣熊客户端路径（未找到 → null）。 */
export function candidateClientPath() {
  if (pathsOverride && Object.hasOwn(pathsOverride, 'clientPath')) return pathsOverride.clientPath || null;
  return candidateClientPaths().find((p) => exists(p)) || null;
}

/** 轮询口径：读 winProc 全量快照，不 spawn 子进程（/api/status 每 30s 一轮）。 */
export function xiaohuanxiongRunningCached() {
  return procRunningCached(XIAOHUANXIONG_EXES);
}

/** 本机办公小浣熊安装 / 运行综合探测（/api/status 与 /api/local/detect 共用）。 */
export function detectXiaohuanxiong() {
  if (detectOverride) return detectOverride();
  const dataDir = xiaohuanxiongDataDir();
  const clientPath = candidateClientPath();
  return {
    dataDir,
    exists: exists(dataDir),
    clientInstalled: Boolean(clientPath),
    clientPath,
    running: xiaohuanxiongRunningCached(),
  };
}

/** 客户端拉起提示（无安装 → null） */
export function clientOpenHint() {
  const p = candidateClientPath();
  return p ? { path: p } : null;
}
