import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  extractVersionSection,
  extractReleaseSummary,
  buildReleaseNotes,
  githubHeadingSlug,
  SUMMARY_START,
  SUMMARY_END,
} from '../scripts/extract-release-notes.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadDesktopChangelogParser() {
  const src = fs.readFileSync(path.join(ROOT, 'desktop', 'main.js'), 'utf8');
  const start = src.indexOf('const SUMMARY_START_RE =');
  const end = src.indexOf("ipcMain.handle('changelog-brief'");
  assert.ok(start > 0 && end > start, 'desktop/main.js 应保留统一的更新日志解析函数');
  const snippet = src.slice(start, end) + '\n;({ parseChangelogLines, parseMdSections });';
  return vm.runInNewContext(snippet, {});
}

function loadPanelChangelogRenderer() {
  const html = fs.readFileSync(path.join(ROOT, 'src', 'panel.html'), 'utf8');
  const start = html.indexOf('function clRenderInline(');
  const end = html.indexOf('function openChangelogModal(');
  assert.ok(start > 0 && end > start, 'panel.html 应包含 clRenderInline..clRenderSections');
  const els = new Map();
  const mkEl = (id) => {
    const el = {
      id, hidden: false, innerHTML: '', textContent: '', scrollTop: 0, dataset: {},
      classList: {
        _s: new Set(),
        toggle(c, f) { const on = f === undefined ? !this._s.has(c) : Boolean(f); if (on) this._s.add(c); else this._s.delete(c); return on; },
        contains(c) { return this._s.has(c); },
      },
      querySelectorAll() { return []; },
    };
    return el;
  };
  const ctx = {
    $: (id) => { if (!els.has(id)) els.set(id, mkEl(id)); return els.get(id); },
    T: (s) => s,
    esc: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    updState: { current: '1.9.0' },
  };
  vm.runInNewContext(html.slice(start, end), ctx);
  return { ctx, els };
}

test('extract-release-notes：v1.9.0 精准提取聚类精简版并附链接与校验和', () => {
  const md = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
  const sec = extractVersionSection(md, '1.9.0');
  assert.ok(sec);
  assert.equal(sec.slug, '190-2026-12-31');
  assert.equal(githubHeadingSlug('[1.9.0] (2026-12-31)'), '190-2026-12-31');

  const sum = extractReleaseSummary(md, '1.9.0');
  assert.equal(sum.usedSummaryMarkers, true);
  assert.ok(!sum.summary.includes(SUMMARY_START) && !sum.summary.includes(SUMMARY_END));
  assert.ok(sum.summary.includes('### 界面与主题'));
  assert.ok(!sum.summary.includes('**完整变更明细**'), 'Release 摘要不得混入完整明细');
  assert.ok(!sum.summary.includes('#### '), 'Release 摘要应保持一级模块聚类');

  const notes = buildReleaseNotes({
    markdown: md,
    version: '1.9.0',
    tag: 'v1.9.0',
    repo: 'techysy/CreditDaddy',
    prevTag: 'v1.8.9',
  });
  assert.ok(notes.startsWith('## v1.9.0\n'));
  assert.ok(sum.summary.length < 1800, `聚类精简版摘要正文过长：${sum.summary.length} chars`);
  assert.ok(notes.length < 3800, `完整 Release Note（含 URL 与安装表）过长：${notes.length} chars`);
  assert.match(notes, /CHANGELOG\.md#190-2026-12-31/);
  assert.match(notes, /CHANGELOG\.en\.md#190-2026-12-31/);
  assert.match(notes, /## 📦 安装/);
  assert.match(notes, /SHA256SUMS-desktop\.txt/);
  assert.match(notes, /creditdaddy-1\.9\.0\.tgz\.sha256/);
  assert.match(notes, /Full Changelog: https:\/\/github\.com\/techysy\/CreditDaddy\/compare\/v1\.8\.9\.\.\.v1\.9\.0/);
});

test('extract-release-notes：老版本（无 summary 标记）自动回退完整段落', () => {
  const md = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
  const sum = extractReleaseSummary(md, '1.8.9');
  assert.equal(sum.usedSummaryMarkers, false);
  assert.ok(sum.summary.length > 100);
  const notes = buildReleaseNotes({ markdown: md, version: '1.8.9', tag: 'v1.8.9', prevTag: 'v1.8.8' });
  assert.ok(notes.startsWith('## v1.8.9\n'));
  assert.ok(notes.includes('千问办公用量同步细化到逐次调用'));
  assert.match(notes, /compare\/v1\.8\.8\.\.\.v1\.8\.9/);
});

test('build-desktop-win.yml 改用 scripts/extract-release-notes.js 生成 Release Note', () => {
  const yml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'build-desktop-win.yml'), 'utf8');
  assert.match(yml, /node scripts\/extract-release-notes\.js/);
  assert.doesNotMatch(yml, /awk "\/\\^## \\\[/, '不应再使用旧 awk 直接倾倒完整 CHANGELOG');
});

test('desktop/main.js 解析器：四语 v1.9.0 无摘要重复、保留 类型×模块 层级、兼容 Release body 与老版本', () => {
  const { parseChangelogLines, parseMdSections } = loadDesktopChangelogParser();
  const files = ['CHANGELOG.md', 'CHANGELOG.en.md', 'CHANGELOG.ja.md', 'CHANGELOG.ko.md'];
  for (const f of files) {
    const md = fs.readFileSync(path.join(ROOT, f), 'utf8');
    const sections = parseMdSections(md);
    const v190 = sections.find((s) => s.version === '1.9.0');
    assert.ok(v190, `${f} 应解析出 1.9.0`);
    assert.ok(v190.theme.length > 20, `${f} 1.9.0 应保留核心摘要 theme`);
    assert.equal(v190.groups.length, 5, `${f} 1.9.0 应包含 5 个类型分组`);
    assert.ok(v190.groups.every((g) => g.title && g.subgroups.length >= 1), `${f} 每个类型分组下应有模块子组`);
    assert.ok(v190.groups.some((g) => g.subgroups.some((sg) => Boolean(sg.title))), `${f} 应解析出 #### 模块子标题`);
    const groupedCount = v190.groups.reduce((a, g) => a + g.subgroups.reduce((b, sg) => b + sg.entries.length, 0), 0);
    assert.equal(groupedCount, v190.entries.length, `${f} groups 条目总数应与 entries 一致`);
    assert.ok(v190.entries.length >= 30, `${f} 1.9.0 完整明细应完整保留（当前 ${v190.entries.length}）`);
    assert.ok(!v190.topics.includes('界面与主题'), `${f} 解析完整文件时不应混入 release-summary 标题`);
    assert.ok(!v190.entries.some((e) => /^悬浮胶囊与 9 套主题/.test(e)), `${f} 不应重复收入摘要条目`);
    // 历史版本向后兼容
    const v189 = sections.find((s) => s.version === '1.8.9');
    assert.ok(v189 && v189.entries.length >= 5, `${f} 老版本 1.8.9 应正常解析`);
  }

  // 在线 Release Note 正文模式
  const zhMd = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
  const releaseBody = buildReleaseNotes({ markdown: zhMd, version: '1.9.0', tag: 'v1.9.0', prevTag: 'v1.8.9' });
  const parsedRel = parseChangelogLines(releaseBody.split('\n'), { version: 'v1.9.0', date: '2026-12-31' }, { source: 'release' });
  assert.ok(parsedRel.theme.includes('CreditDaddy v1.9.0'));
  assert.equal(parsedRel.groups.length, 5, 'Release Note 应解析出 5 个模块聚类');
  assert.equal(parsedRel.entries.length, 10, 'Release Note 应精确解析出 10 条精简要点（不混入底部安装表）');
  assert.ok(!parsedRel.entries.some((e) => /Windows|SHA256SUMS/.test(e)));
});

test('panel.html clRenderSections：正确渲染分层 v1.9.0、精简 Release Note 与老版本平铺条目', () => {
  const { parseChangelogLines, parseMdSections } = loadDesktopChangelogParser();
  const { ctx, els } = loadPanelChangelogRenderer();

  const zhMd = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
  const sections = parseMdSections(zhMd);
  const v190Full = sections.find((s) => s.version === '1.9.0');
  const v189 = sections.find((s) => s.version === '1.8.9');
  const releaseBody = buildReleaseNotes({ markdown: zhMd, version: '1.9.0', tag: 'v1.9.0', prevTag: 'v1.8.9' });
  const v190Brief = parseChangelogLines(releaseBody.split('\n'), { version: '1.9.0', date: '2026-12-31' }, { source: 'release' });

  // 1) 完整分层文件渲染
  ctx.clRenderSections({ ok: true, online: false, sections: [v190Full, v189] });
  const fullHtml = els.get('changelog-body').innerHTML;
  assert.ok(fullHtml.includes('class="cl-groups"'), '分层版本应渲染 .cl-groups 容器');
  assert.ok(fullHtml.includes('class="cl-group-head">新增<'), '应渲染 ### 类型分组标题');
  assert.ok(fullHtml.includes('class="cl-subgroup-head">界面与弹窗<'), '应渲染 #### 模块子标题');
  assert.ok(fullHtml.includes('data-cl-more='), '超过默认条数应渲染展开按钮');
  assert.ok(fullHtml.includes('v1.8.9') && fullHtml.includes('千问办公用量同步细化到逐次调用'), '老版本平铺条目应保留');
  assert.ok(!fullHtml.includes('<!-- release-summary'), '不得泄漏 HTML 注释标记');

  // 2) 聚类精简版 Release Note 渲染
  ctx.clRenderSections({ ok: true, online: true, sections: [v190Brief] });
  const briefHtml = els.get('changelog-body').innerHTML;
  assert.ok(briefHtml.includes('class="cl-groups"'));
  assert.ok(briefHtml.includes('class="cl-group-head">界面与主题<'));
  assert.ok(briefHtml.includes('class="cl-group-head">下架与发布调整<'));
  assert.equal(els.get('cl-src-badge').textContent, '在线最新');
});

test('panel.html 「GitHub 完整日志」指向 main 分支完整 CHANGELOG；「打开 Releases」保持下载语义', () => {
  const panel = fs.readFileSync(path.join(ROOT, 'src', 'panel.html'), 'utf8');
  // 2027-01-02 反馈：完整日志按钮此前在桌面壳里被接到 /releases（单一版本发布页），
  // 用户预期是完整项目日志。两条语义必须分开：
  assert.match(panel, /function openFullChangelog\(\) \{\s*\n\s*window\.open\('https:\/\/github\.com\/techysy\/CreditDaddy\/blob\/main\/CHANGELOG\.md'/,
    'openFullChangelog 必须开 blob/main/CHANGELOG.md（完整日志）');
  // 更新弹窗的「打开 Releases」（下载语义）不许复用完整日志函数兜底
  assert.match(panel, /relBtn\.onclick = \(\) => \{ if \(updBridge\) updBridge\.openReleases\(\); else window\.open\('https:\/\/github\.com\/techysy\/CreditDaddy\/releases'/,
    '「打开 Releases」必须始终指向 /releases（下载语义）');
  // 更新日志弹窗的降级出口（无壳通道时开外部链接）走完整日志
  assert.match(panel, /const openReleases = openFullChangelog;/, '弹窗降级出口保持走 openFullChangelog');
});
