/**
 * Antigravity（反重力）桌面客户端安装与运行态探测 —— 只读探测，绝不读取/导入/写回凭据。
 *
 * Windows 本机实测（2026-12-28，Antigravity 2.43.1）：
 *   安装路径  %LOCALAPPDATA%\Programs\antigravity\Antigravity.exe
 *   进程名    Antigravity.exe
 *   数据目录  %APPDATA%\Antigravity
 *   URL 协议  antigravity://（HKCU\Software\Classes\antigravity\shell\open\command）
 *
 * 测试钩子：_setDetectForTests / _setPathsForTests —— 装了 Antigravity 的机器跑测试时
 * 隔离真机安装路径与数据目录（qwenwork / quwork 同款教训）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { procRunningCached } from './winProc.js';
import { customExeCandidates } from './clientDirs.js';

export const ANTIGRAVITY_EXE = 'Antigravity.exe';
export const ANTIGRAVITY_MAC_APP = 'Antigravity.app';
export const ANTIGRAVITY_URL_SCHEME = 'antigravity://';

const exists = (p) => {
  try { return Boolean(p) && fs.existsSync(p); } catch { return false; }
};

let detectOverride = null;
let pathsOverride = null;

/** 测试钩子：注入完整 detectAntigravity 实现（传 null 恢复真实探测） */
export function _setDetectForTests(fn) { detectOverride = fn || null; }

/** 测试钩子：覆盖数据目录 / 安装路径（传 null 恢复；clientPath 显式设 null 可模拟未安装） */
export function _setPathsForTests(overrides) { pathsOverride = overrides || null; }

/** 数据目录（仅用于 exists 元信息；不读取其中任何凭据文件） */
export function antigravityDataDir() {
  if (pathsOverride && Object.hasOwn(pathsOverride, 'dataDir')) return pathsOverride.dataDir;
  if (process.env.ANTIGRAVITY_DATA_DIR) return process.env.ANTIGRAVITY_DATA_DIR;
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Antigravity');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Antigravity');
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'Antigravity');
}

/**
 * 候选客户端可执行路径（顺序：自定义目录 → 环境变量显式路径 → 平台默认安装位置）。
 * 自定义目录未命中时仍回落内置候选，避免目录填错或移动后完全找不到已安装的默认客户端。
 */
export function candidateClientPaths() {
  if (pathsOverride && Object.hasOwn(pathsOverride, 'installDir')) {
    if (!pathsOverride.installDir) return [];
    const name = process.platform === 'darwin' ? ANTIGRAVITY_MAC_APP : ANTIGRAVITY_EXE;
    return [path.join(pathsOverride.installDir, name)];
  }
  const out = [...customExeCandidates('antigravity')];
  if (process.env.ANTIGRAVITY_CLIENT_PATH) out.push(process.env.ANTIGRAVITY_CLIENT_PATH);
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    out.push(
      path.join(local, 'Programs', 'antigravity', ANTIGRAVITY_EXE),
      path.join(local, 'Programs', 'Antigravity', ANTIGRAVITY_EXE),
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Antigravity', ANTIGRAVITY_EXE),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Antigravity', ANTIGRAVITY_EXE),
    );
  } else if (process.platform === 'darwin') {
    out.push(
      path.join('/Applications', ANTIGRAVITY_MAC_APP),
      path.join(os.homedir(), 'Applications', ANTIGRAVITY_MAC_APP),
    );
  }
  return [...new Set(out.filter(Boolean))];
}

/** 返回第一个真实存在的 Antigravity 客户端路径（未找到 → null）。 */
export function candidateClientPath() {
  if (pathsOverride && Object.hasOwn(pathsOverride, 'clientPath')) return pathsOverride.clientPath || null;
  return candidateClientPaths().find((p) => exists(p)) || null;
}

/** 轮询口径：读 winProc 全量快照，不 spawn 子进程（/api/status 每 30s 一轮）。 */
export function antigravityRunningCached() {
  return procRunningCached([ANTIGRAVITY_EXE]);
}

/** 本机 Antigravity 安装 / 运行综合探测（/api/status 与 /api/local/detect 共用）。 */
export function detectAntigravity() {
  if (detectOverride) return detectOverride();
  const dataDir = antigravityDataDir();
  const clientPath = candidateClientPath();
  return {
    dataDir,
    exists: exists(dataDir),
    clientInstalled: Boolean(clientPath),
    clientPath,
    running: antigravityRunningCached(),
  };
}

/** 客户端拉起提示（无安装 → null） */
export function clientOpenHint() {
  const p = candidateClientPath();
  return p ? { path: p } : null;
}
