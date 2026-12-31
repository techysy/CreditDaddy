#!/usr/bin/env node
/**
 * 从 CHANGELOG.md 提取指定版本的聚类精简版 GitHub Release Note。
 *
 * 规则：
 *   1. 优先提取该版本段落内 `<!-- release-summary:start -->` ... `<!-- release-summary:end -->` 之间的内容。
 *   2. 若老版本未包含上述标记（如 v1.8.9 及更早版本），自动回退为该版本完整段落，保持向后兼容。
 *   3. 统一在底部附加：完整变更明细链接（四语）、升级与官方免费渠道提示、安装渠道表、校验和与 Full Changelog 对比链接。
 *
 * 用法：
 *   node scripts/extract-release-notes.js --version 1.9.0 --tag v1.9.0 --repo techysy/CreditDaddy --prev-tag v1.8.9
 *   node scripts/extract-release-notes.js --version 1.9.0 --body-only   # 仅输出摘要正文（不含标题与底部模板）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SUMMARY_START = '<!-- release-summary:start -->';
export const SUMMARY_END = '<!-- release-summary:end -->';

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 计算与 GitHub Markdown 一致的锚点 slug（用于直达对应版本段落） */
export function githubHeadingSlug(headingText) {
  return String(headingText || '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/** 从 CHANGELOG 文本中提取指定版本的标题行与正文 */
export function extractVersionSection(markdown, version) {
  const cleanVer = String(version || '').replace(/^v/i, '').trim();
  const re = new RegExp(`^##\\s*\\[${escapeRegExp(cleanVer)}\\](?:\\s*(.*))?$`);
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  let startIdx = -1;
  let heading = '';
  for (let i = 0; i < lines.length; i++) {
    const m = re.exec(lines[i].trim());
    if (m) {
      startIdx = i;
      heading = lines[i].trim().replace(/^##\s+/, '');
      break;
    }
  }
  if (startIdx < 0) return null;
  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i++) {
    if (/^##\s*\[/.test(lines[i].trim())) {
      endIdx = i;
      break;
    }
  }
  const body = lines.slice(startIdx + 1, endIdx).join('\n').trim();
  return { version: cleanVer, heading, slug: githubHeadingSlug(heading), body };
}

/** 从版本正文中提取聚类精简摘要；若无标记则回退完整版本正文 */
export function extractReleaseSummary(markdown, version) {
  const sec = extractVersionSection(markdown, version);
  if (!sec || !sec.body) {
    return {
      version: String(version || '').replace(/^v/i, '').trim(),
      heading: '',
      slug: '',
      usedSummaryMarkers: false,
      summary: '',
    };
  }
  const lines = sec.body.split('\n');
  const sIdx = lines.findIndex((l) => l.trim() === SUMMARY_START);
  const eIdx = sIdx >= 0 ? lines.findIndex((l, i) => i > sIdx && l.trim() === SUMMARY_END) : -1;
  if (sIdx >= 0 && eIdx > sIdx) {
    return {
      version: sec.version,
      heading: sec.heading,
      slug: sec.slug,
      usedSummaryMarkers: true,
      summary: lines.slice(sIdx + 1, eIdx).join('\n').trim(),
    };
  }
  return {
    version: sec.version,
    heading: sec.heading,
    slug: sec.slug,
    usedSummaryMarkers: false,
    summary: sec.body,
  };
}

/** 生成完整 GitHub Release Note（标题 + 聚类摘要 + 完整日志链接 + 安装渠道与校验和） */
export function buildReleaseNotes({
  markdown,
  version,
  tag,
  repo = 'techysy/CreditDaddy',
  prevTag = '',
  bodyOnly = false,
}) {
  const cleanVer = String(version || tag || '').replace(/^v/i, '').trim();
  const relTag = tag || `v${cleanVer}`;
  const res = extractReleaseSummary(markdown, cleanVer);
  const summary = res.summary || `CreditDaddy ${relTag}: Qoder / WorkBuddy / ZCode 多账号管理与每日积分自动签到。`;

  if (bodyOnly) return summary + '\n';

  const anchor = res.slug ? `#${res.slug}` : '';
  const blobBase = `https://github.com/${repo}/blob/${relTag}`;
  const dlBase = `https://github.com/${repo}/releases/download/${relTag}`;

  const parts = [
    `## ${relTag}`,
    '',
    summary,
    '',
    `完整变更明细：[CHANGELOG.md（简体中文）](${blobBase}/CHANGELOG.md${anchor}) · [English](${blobBase}/CHANGELOG.en.md${anchor}) · [日本語](${blobBase}/CHANGELOG.ja.md${anchor}) · [한국어](${blobBase}/CHANGELOG.ko.md${anchor})`,
    '',
    '> 升级提示：桌面端支持应用内检查更新，覆盖安装会保留原有账号与配置。CreditDaddy 永久免费开源（AGPL-3.0），请认准 GitHub Releases 官方渠道与下方校验和。',
    '',
    '## 📦 安装',
    '',
    '| 渠道 | 说明 |',
    '| --- | --- |',
    `| Windows | \`CreditDaddy-Win-Setup-${cleanVer}.exe\`（推荐，支持应用内检查更新） |`,
    `| macOS | \`CreditDaddy-Mac-Setup-${cleanVer}-arm64.dmg\`（Apple 芯片）/ \`CreditDaddy-Mac-Setup-${cleanVer}-x64.dmg\`（Intel），未公证首次右键打开 |`,
    `| fnOS / NAS | \`CreditDaddy-FnOS-${cleanVer}-x86.fpk\` / \`CreditDaddy-FnOS-${cleanVer}-arm.fpk\`（新标签页）、\`CreditDaddy-FnOS-Window-${cleanVer}-*.fpk\`（桌面窗口） |`,
    `| Linux 服务器 | \`creditdaddy-${cleanVer}-linux-server.tar.gz\`（自带启停脚本与 systemd 单元） |`,
    `| npm 离线包 | \`creditdaddy-${cleanVer}.tgz\`（\`npm i -g ./creditdaddy-${cleanVer}.tgz\`，需 Node.js ≥ 22.5） |`,
    `| Docker | \`ghcr.io/${repo.toLowerCase()}:${cleanVer}\`（\`linux/amd64\` + \`linux/arm64\`） |`,
    '',
    `校验和：[desktop](${dlBase}/SHA256SUMS-desktop.txt) · [mac](${dlBase}/SHA256SUMS-mac.txt) · [fpk](${dlBase}/SHA256SUMS-fpk.txt) · [linux-server](${dlBase}/creditdaddy-${cleanVer}-linux-server.tar.gz.sha256) · [npm](${dlBase}/creditdaddy-${cleanVer}.tgz.sha256)`,
  ];

  if (prevTag) {
    parts.push('', `Full Changelog: https://github.com/${repo}/compare/${prevTag}...${relTag}`);
  }

  return parts.join('\n') + '\n';
}

function parseArgs(argv) {
  const opts = {
    file: path.join(ROOT, 'CHANGELOG.md'),
    version: '',
    tag: '',
    repo: process.env.GITHUB_REPOSITORY || 'techysy/CreditDaddy',
    prevTag: '',
    bodyOnly: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--file' && argv[i + 1]) opts.file = path.resolve(argv[++i]);
    else if (a === '--version' && argv[i + 1]) opts.version = argv[++i];
    else if (a === '--tag' && argv[i + 1]) opts.tag = argv[++i];
    else if (a === '--repo' && argv[i + 1]) opts.repo = argv[++i];
    else if (a === '--prev-tag' && argv[i + 1]) opts.prevTag = argv[++i];
    else if (a === '--body-only') opts.bodyOnly = true;
  }
  if (!opts.version && opts.tag) opts.version = opts.tag.replace(/^v/i, '');
  if (!opts.version) {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    opts.version = String(pkg.version || '').trim();
  }
  if (!opts.tag) opts.tag = `v${opts.version.replace(/^v/i, '')}`;
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  const markdown = fs.readFileSync(opts.file, 'utf8');
  process.stdout.write(buildReleaseNotes({ markdown, ...opts }));
}
