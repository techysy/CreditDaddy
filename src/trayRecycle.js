/**
 * 常驻轻量化选项（issue #95）：托盘回收延时 + GPU 硬件加速开关。
 *
 * 桌面壳 main.js 不进 npm test 的动态路径，归一化这类「输入烂值要稳」的纯逻辑必须
 * 放在 src/ 下可单测（buildInfo.js 同款理由）；壳侧经 loadServerModule 引用同一份实现，
 * 静态断言钉住调用点（desktop-tray-lightweight.test.js 同款纪律）。
 */

/** 托盘回收延时档位（毫秒）。issue #95：立即 / 3 / 5 分钟，默认 10 分钟（现状不变）。 */
export const TRAY_RECYCLE_DELAY_OPTIONS = [
  { value: 0, label: '立即' },
  { value: 3 * 60 * 1000, label: '3 分钟' },
  { value: 5 * 60 * 1000, label: '5 分钟' },
  { value: 10 * 60 * 1000, label: '10 分钟' },
];

export const TRAY_RECYCLE_DELAY_DEFAULT = 10 * 60 * 1000;

const DELAY_SET = new Set(TRAY_RECYCLE_DELAY_OPTIONS.map((o) => o.value));

/**
 * 归一化托盘回收延时：只认白名单档位，其余一律回默认 10 分钟（现状不变，向后兼容）。
 * 接受数字或数字字符串（含 '0'）；NaN / 负数 / 非白名单值（如手改 settings.json 塞进 60000）
 * 都不崩、不静默漂移到别的档位，直接回默认。
 */
export function normalizeTrayRecycleDelayMs(v) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  if (!Number.isFinite(n)) return TRAY_RECYCLE_DELAY_DEFAULT;
  return DELAY_SET.has(n) ? n : TRAY_RECYCLE_DELAY_DEFAULT;
}

/**
 * GPU 硬件加速开关（issue #95 需求一）：settings.disableHardwareAcceleration === true 时
 * 壳在 app ready 前禁用硬件加速（省 ~69MB 私有内存，实测 GPU 进程 90→21MB；进程仍在，
 * 只是改走软件渲染——issue 里「GPU 进程整个省掉」的预期不成立，回复时需校准）。
 *
 * ⚠️ 与透明更新窗互斥（1.9.1 白框教训，T-620 实测）：软件光栅化下 Chromium 不做分层窗口
 * alpha 合成，transparent:true 的窗口透明边距会退化为不透明白底。所以读开关的同时回传
 * updateWindowTransparent=false，壳侧把更新窗降级为不透明实底卡（圆角与阴影一并去掉，
 * 否则直角矩形 + 突兀投影更难看）。
 *
 * @param {{disableHardwareAcceleration?: boolean}|null|undefined} settings 早期同步读到的 settings.json
 * @returns {{disabled: boolean, updateWindowTransparent: boolean}}
 */
export function resolveGpuMode(settings) {
  const disabled = settings?.disableHardwareAcceleration === true;
  return { disabled, updateWindowTransparent: !disabled };
}

/** 面板设置 → 通用 的档位文案（面板侧渲染用，与 TRAY_RECYCLE_DELAY_OPTIONS 对齐）。 */
export function trayRecycleDelayOptionsForPanel() {
  return TRAY_RECYCLE_DELAY_OPTIONS;
}
