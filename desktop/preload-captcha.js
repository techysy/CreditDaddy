/**
 * 验证码窗（captcha-window.html）的 preload：只暴露窗口自用的最小 API，页面无 nodeIntegration。
 * 与面板（preload.js）、更新窗（preload-update.js）隔离——验证码窗是独立 BrowserWindow，
 * 面板卡死 / 未加载 / 被销毁都不影响它。
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('capApi', {
  /** 内容量好后回报高度，主进程按它贴合窗口（宽 460 固定） */
  fit: (height) => ipcRenderer.sendToHost('cap:fit', Number(height) || 0),
  /** 主动关窗（页面自绘标题栏的 ✕ / ESC） */
  close: () => ipcRenderer.send('cap:close'),
  /** 主进程推来的壳态：{ phase: 'silent'|'waiting', theme } */
  onState: (cb) => {
    const l = (_e, s) => cb(s);
    ipcRenderer.on('cap:state', l);
    return () => ipcRenderer.removeListener('cap:state', l);
  },
});
