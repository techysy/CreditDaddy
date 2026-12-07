/**
 * OAuth / 浏览器登录回环回调页统一模板：内联 SVG 圆徽（不依赖系统 emoji 字体，各平台渲染一致）。
 */
import { t } from './i18n.js';

export const ICON_OK = '<svg width="72" height="72" viewBox="0 0 72 72" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="36" cy="36" r="34" fill="#22c55e"/><path d="M22 37.5 31.5 47 50 27" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
export const ICON_WARN = '<svg width="72" height="72" viewBox="0 0 72 72" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="36" cy="36" r="34" fill="#f59e0b"/><path d="M36 20v22" stroke="#fff" stroke-width="5" stroke-linecap="round"/><circle cx="36" cy="50" r="3.5" fill="#fff"/></svg>';

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

export function renderAuthCallbackPage({
  pageTitle,
  heading = t('授权成功'),
  body = t('你可以关闭此页面并回到 CreditDaddy。'),
  ok = true,
} = {}) {
  const safeDocTitle = escapeHtml(pageTitle || heading);
  const safeHeading = escapeHtml(heading);
  const safeBody = escapeHtml(body);
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeDocTitle}</title>`
    + '<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#fafafa;font-family:system-ui,-apple-system,\'Segoe UI\',sans-serif">'
    + '<div style="text-align:center;padding:36px 44px;background:#fff;border:1px solid #e5e7eb;border-radius:16px;box-shadow:0 8px 30px rgba(0,0,0,.06)">'
    + (ok ? ICON_OK : ICON_WARN)
    + `<p style="margin:18px 0 6px;font-size:17px;font-weight:600;color:#111827">${safeHeading}</p>`
    + `<p style="margin:0;font-size:14px;color:#6b7280">${safeBody}</p></div></body>`;
}
