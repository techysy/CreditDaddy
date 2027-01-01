import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.CREDITDADDY_HOME = await fs.mkdtemp(path.join(os.tmpdir(), 'creditdaddy-ann-doc-'));

const {
  ANNOUNCE_DOC_CACHE_TTL_MS,
  ANNOUNCEMENTS_CANDIDATE_URLS,
  announceDocCandidateUrls,
  createAnnounceDocService,
  normalizeAnnounceDocName,
  resolveAnnounceDocPath,
} = await import('../src/announcements.js');
const { startDaemon } = await import('../src/daemon.js');
const { closeArchiveStream } = await import('../src/logger.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('文档名白名单：合法归一化 + 路径穿越/绝对路径/非 docs 前缀一律拒绝', () => {
  // 合法：完整路径 / 带 .md 裸文件名 / 裸文件名（自动补 docs/ 与 .md）
  assert.equal(normalizeAnnounceDocName('docs/anti-resale-notice.md'), 'docs/anti-resale-notice.md');
  assert.equal(normalizeAnnounceDocName('anti-resale-notice.md'), 'docs/anti-resale-notice.md');
  assert.equal(normalizeAnnounceDocName('anti-resale-notice'), 'docs/anti-resale-notice.md');
  assert.equal(normalizeAnnounceDocName('  docs/anti-resale-notice.md  '), 'docs/anti-resale-notice.md');

  const bad = [
    '', null, undefined, 123, {},
    '../package.json',
    'docs/../package.json',
    'docs/../../etc/passwd',
    'docs/sub/anti-resale-notice.md',
    '/etc/passwd',
    '/docs/anti-resale-notice.md',
    'C:\\Windows\\win.ini',
    'docs\\..\\package.json',
    'docs/anti-resale-notice.txt',
    'src/daemon.js',
    'package.json',
    'docs/ANTI-RESALE.md',
    'docs/..md',
    'docs/.md',
  ];
  for (const b of bad) {
    assert.equal(normalizeAnnounceDocName(b), null, `应拒绝: ${JSON.stringify(b)}`);
    assert.equal(resolveAnnounceDocPath(b, ROOT), null, `应拒绝解析: ${JSON.stringify(b)}`);
  }
  // 合法解析结果落在应用根 docs/ 内
  const r = resolveAnnounceDocPath('docs/anti-resale-notice.md', ROOT);
  assert.ok(r && r.abs === path.join(ROOT, 'docs', 'anti-resale-notice.md'));
});

test('文档服务：随包兜底读取（离线源失败 → source: bundled）', async () => {
  const svc = createAnnounceDocService({
    candidateUrls: ['https://m1.test/announcements.json'],
    fetchImpl: async () => { throw new Error('offline'); },
  });
  const r = await svc.getDoc({ name: 'docs/anti-resale-notice.md' });
  assert.equal(r.ok, true);
  assert.equal(r.name, 'docs/anti-resale-notice.md');
  assert.equal(r.source, 'bundled');
  assert.match(r.markdown, /CreditDaddy 永久免费开源/);
  // check=1 全挂 → 也回退随包
  const r2 = await svc.getDoc({ name: 'docs/anti-resale-notice.md', check: true });
  assert.equal(r2.ok, true);
  assert.equal(r2.source, 'bundled');
  assert.match(r2.markdown, /CreditDaddy 永久免费开源/);
});

test('文档服务：check=1 在线优先（镜像链同款，按序尝试，失败逐级顺延）', async () => {
  const attempted = [];
  const svc = createAnnounceDocService({
    candidateUrls: [
      'https://u1.test/announcements.json',
      'https://u2.test/announcements.json',
      'https://u3.test/announcements.json',
      'https://u4.test/announcements.json',
    ],
    fetchImpl: async (url) => {
      attempted.push(url);
      if (url.includes('u1')) throw new Error('down');
      if (url.includes('u2')) return { ok: false, status: 502, text: async () => '' };
      return { ok: true, status: 200, text: async () => '# 在线最新版\n\n正文' };
    },
  });
  const r = await svc.getDoc({ name: 'docs/anti-resale-notice.md', check: true });
  assert.equal(r.ok, true);
  assert.equal(r.source, 'online');
  assert.equal(r.markdown, '# 在线最新版\n\n正文');
  assert.deepEqual(attempted, [
    'https://u1.test/docs/anti-resale-notice.md',
    'https://u2.test/docs/anti-resale-notice.md',
    'https://u3.test/docs/anti-resale-notice.md',
  ]);
  // 镜像链与公告候选源同款：把 announcements.json 换成 md 路径
  assert.deepEqual(
    announceDocCandidateUrls('docs/anti-resale-notice.md'),
    ANNOUNCEMENTS_CANDIDATE_URLS.map((u) => u.replace(/announcements\.json$/, 'docs/anti-resale-notice.md')),
  );
});

test('文档服务：10 分钟内存缓存（TTL 内不重拉；过期后重新拉）', async () => {
  let now = 1_000_000;
  let calls = 0;
  const svc = createAnnounceDocService({
    candidateUrls: ['https://m.test/announcements.json'],
    ttlMs: ANNOUNCE_DOC_CACHE_TTL_MS,
    nowFn: () => now,
    fetchImpl: async () => { calls++; return { ok: true, status: 200, text: async () => `# v${calls}` }; },
  });
  const a = await svc.getDoc({ name: 'docs/anti-resale-notice.md', check: true });
  assert.equal(a.source, 'online');
  assert.equal(a.markdown, '# v1');
  now += 60 * 1000;
  const b = await svc.getDoc({ name: 'docs/anti-resale-notice.md' });
  assert.equal(b.markdown, '# v1');
  assert.equal(b.source, 'online');
  assert.equal(calls, 1, 'TTL 内命中缓存不得重拉');
  now += ANNOUNCE_DOC_CACHE_TTL_MS + 1000;
  const c = await svc.getDoc({ name: 'docs/anti-resale-notice.md', check: true });
  assert.equal(c.markdown, '# v2');
  assert.equal(calls, 2);
});

test('文档服务：非法名回 400、随包缺失回 404', async () => {
  const svc = createAnnounceDocService({
    candidateUrls: [],
    fetchImpl: async () => { throw new Error('no'); },
  });
  const bad = await svc.getDoc({ name: '../package.json', check: true });
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 400);
  const missing = await svc.getDoc({ name: 'docs/nonexistent-doc.md', check: true });
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 404);
});

test('daemon HTTP：GET /api/announce-doc 白名单校验与随包读取', async () => {
  const { server, port } = await startDaemon(0, '127.0.0.1');
  try {
    const base = `http://127.0.0.1:${port}`;
    const res = await fetch(base + '/api/announce-doc?name=' + encodeURIComponent('docs/anti-resale-notice.md'));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.name, 'docs/anti-resale-notice.md');
    assert.ok(['online', 'bundled'].includes(body.source));
    assert.match(body.markdown, /CreditDaddy 永久免费开源/);

    // 裸文件名 / 不带 .md 也能命中同一文档
    const res2 = await fetch(base + '/api/announce-doc?name=anti-resale-notice');
    assert.equal(res2.status, 200);
    const body2 = await res2.json();
    assert.equal(body2.name, 'docs/anti-resale-notice.md');

    // 路径穿越 / 绝对路径 / 非 docs 前缀一律 400
    for (const badName of ['../package.json', 'docs/../package.json', 'docs/../../src/daemon.js', '/etc/passwd', 'C:\\Windows\\win.ini', 'src/daemon.js', 'package.json', 'docs/a/b.md', 'docs/x.txt', '']) {
      const r = await fetch(base + '/api/announce-doc?name=' + encodeURIComponent(badName));
      assert.equal(r.status, 400, `应拒绝 ${JSON.stringify(badName)}`);
      const j = await r.json();
      assert.ok(j.error, '应返回 error');
    }
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
});

test.after(() => closeArchiveStream());
