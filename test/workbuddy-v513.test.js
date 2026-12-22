/**
 * issue #84：WorkBuddy 5.13+ 凭据目录迁移（~/.workbuddy/auth、~/.workbuddy-ai/auth）
 * 与加密模板写回回归测试。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  workbuddyAuthDir,
  legacyWorkbuddyAuthDir,
  workbuddyV513AuthDir,
  readWorkbuddySessions,
  currentWorkbuddyUid,
  currentWorkbuddyUids,
  detectWorkbuddy,
  writeWorkbuddySession,
  sealEnvelope,
  openEnvelope,
  isWbEncrypted,
  resetMasterKeyCacheForTest,
} from '../src/workbuddyLocal.js';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function makeJwt({ sub, iss = 'https://www.codebuddy.cn/auth/realms/copilot', exp = 1890000000 } = {}) {
  return [b64({ alg: 'none', typ: 'JWT' }), b64({ sub, iss, exp }), 'sig'].join('.');
}

async function withIsolatedEnv(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-v513-'));
  const keys = ['HOME', 'USERPROFILE', 'LOCALAPPDATA', 'XDG_DATA_HOME'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const home = path.join(root, 'home');
  const local = path.join(root, 'local');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(local, { recursive: true });
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.LOCALAPPDATA = local;
  process.env.XDG_DATA_HOME = local;
  try {
    await fn({ root, home, local });
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    resetMasterKeyCacheForTest(null);
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('未迁移（≤5.12）：无 ~/.workbuddy/auth 时保持旧目录，切号不凭空建新目录', async () => {
  await withIsolatedEnv(async () => {
    assert.equal(workbuddyAuthDir(), legacyWorkbuddyAuthDir());
    const legacy = legacyWorkbuddyAuthDir();
    fs.mkdirSync(legacy, { recursive: true });
    const tokA = makeJwt({ sub: 'u-old-a' });
    const tokB = makeJwt({ sub: 'u-old-b' });
    fs.writeFileSync(path.join(legacy, 'workbuddy-desktop.info'), JSON.stringify({
      account: { uid: 'u-old-a', nickname: 'A' },
      auth: { accessToken: tokA, refreshToken: 'rA', domain: 'www.codebuddy.cn' },
      accounts: [],
    }));

    const res = await writeWorkbuddySession({
      provider: 'workbuddy',
      uid: 'u-old-b',
      name: 'B',
      token: tokB,
      refreshToken: 'rB',
    });
    assert.equal(res.file, path.join(legacy, 'workbuddy-desktop.info'));
    assert.equal(res.previousUid, 'u-old-a');
    assert.equal(fs.existsSync(workbuddyV513AuthDir('cn')), false, '未迁移环境不应创建 ~/.workbuddy/auth');
    assert.equal(await currentWorkbuddyUid(), 'u-old-b');
  });
});

test('5.13+ 迁移后：新目录 ~/.workbuddy/auth 优先，旧目录更新的冻结文件不得抢占当前登录', async () => {
  await withIsolatedEnv(async () => {
    const newDir = workbuddyV513AuthDir('cn');
    const legacyDir = legacyWorkbuddyAuthDir();
    fs.mkdirSync(newDir, { recursive: true });
    fs.mkdirSync(legacyDir, { recursive: true });

    const tokA = makeJwt({ sub: 'u-real-a' });
    const tokB = makeJwt({ sub: 'u-stale-b' });
    const newFile = path.join(newDir, 'workbuddy-desktop.info');
    const legacyFile = path.join(legacyDir, 'workbuddy-desktop.info');

    fs.writeFileSync(newFile, JSON.stringify({
      account: { uid: 'u-real-a', nickname: '真实客户端账号' },
      auth: { accessToken: tokA, refreshToken: 'rA', domain: 'www.codebuddy.cn' },
      accounts: [],
    }));
    fs.writeFileSync(legacyFile, JSON.stringify({
      account: { uid: 'u-stale-b', nickname: '旧目录残留账号' },
      auth: { accessToken: tokB, refreshToken: 'rB', domain: 'www.codebuddy.cn' },
      accounts: [],
    }));
    // 故意把旧目录文件 mtime 调新（模拟升级前 CreditDaddy 1.8.8 误写旧目录）
    const older = new Date(Date.now() - 60_000);
    const newer = new Date(Date.now() + 60_000);
    fs.utimesSync(newFile, older, older);
    fs.utimesSync(legacyFile, newer, newer);

    assert.equal(workbuddyAuthDir(), newDir);
    const sessions = await readWorkbuddySessions();
    assert.equal(sessions.dir, newDir);
    assert.equal(await currentWorkbuddyUid(), 'u-real-a', '必须以新目录为当前客户端登录');

    const accA = sessions.accounts.find((a) => a.uid === 'u-real-a');
    const accB = sessions.accounts.find((a) => a.uid === 'u-stale-b');
    assert.equal(accA?.current, true);
    assert.equal(accB?.current, false, '旧目录冻结文件应降级为历史会话而非当前登录');
    assert.equal(accB?.source, 'WorkBuddy 历史会话');
  });
});

test('5.13+ 切号：写入新目录并清除登出标记，同时镜像已存在的旧目录（兼顾回退 5.13.1）', async () => {
  await withIsolatedEnv(async () => {
    const newDir = workbuddyV513AuthDir('cn');
    const legacyDir = legacyWorkbuddyAuthDir();
    fs.mkdirSync(newDir, { recursive: true });
    fs.mkdirSync(legacyDir, { recursive: true });

    const tokA = makeJwt({ sub: 'u-a' });
    const tokB = makeJwt({ sub: 'u-b' });
    const newFile = path.join(newDir, 'workbuddy-desktop.info');
    const legacyFile = path.join(legacyDir, 'workbuddy-desktop.info');

    fs.writeFileSync(newFile, JSON.stringify({
      account: { uid: 'u-a', nickname: 'A' },
      auth: { accessToken: tokA, refreshToken: 'rA', domain: 'www.codebuddy.cn' },
      accounts: [],
    }));
    fs.writeFileSync(newFile + '.logged-out', '1');
    fs.writeFileSync(legacyFile, JSON.stringify({
      account: { uid: 'u-a', nickname: 'A' },
      auth: { accessToken: tokA, refreshToken: 'rA', domain: 'www.codebuddy.cn' },
      accounts: [],
    }));
    fs.writeFileSync(legacyFile + '.logged-out', '1');

    const res = await writeWorkbuddySession({
      provider: 'workbuddy',
      uid: 'u-b',
      name: 'B',
      token: tokB,
      refreshToken: 'rB',
    });

    assert.equal(res.file, newFile);
    assert.equal(res.previousUid, 'u-a');
    assert.equal(JSON.parse(fs.readFileSync(newFile, 'utf8')).account.uid, 'u-b');
    assert.equal(JSON.parse(fs.readFileSync(legacyFile, 'utf8')).account.uid, 'u-b', '已存在的旧目录应同步镜像');
    assert.equal(fs.existsSync(newFile + '.logged-out'), false);
    assert.equal(fs.existsSync(legacyFile + '.logged-out'), false);
    assert.equal(await currentWorkbuddyUid(), 'u-b');
  });
});

test('5.13+ 全新安装（无旧目录）：切号只写新目录，不凭空建旧目录', async () => {
  await withIsolatedEnv(async () => {
    const newDir = workbuddyV513AuthDir('cn');
    fs.mkdirSync(newDir, { recursive: true });
    const tok = makeJwt({ sub: 'u-fresh' });

    const res = await writeWorkbuddySession({
      provider: 'workbuddy',
      uid: 'u-fresh',
      name: 'Fresh',
      token: tok,
      refreshToken: 'rF',
    });

    assert.equal(res.file, path.join(newDir, 'workbuddy-desktop.info'));
    assert.equal(fs.existsSync(legacyWorkbuddyAuthDir()), false, '旧目录原本不存在时不应被创建');
    assert.equal(await currentWorkbuddyUid(), 'u-fresh');
  });
});

test('5.13+ 仅旧目录有 .migrated 标记时，workbuddyAuthDir 仍指向新目录并自动建目录写入', async () => {
  await withIsolatedEnv(async () => {
    const legacyDir = legacyWorkbuddyAuthDir();
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'workbuddy-desktop.info.migrated'), '');

    const expectedNew = workbuddyV513AuthDir('cn');
    assert.equal(workbuddyAuthDir(), expectedNew);

    const tok = makeJwt({ sub: 'u-mig' });
    const res = await writeWorkbuddySession({
      provider: 'workbuddy',
      uid: 'u-mig',
      name: 'Migrated',
      token: tok,
      refreshToken: 'rM',
    });
    assert.equal(res.file, path.join(expectedNew, 'workbuddy-desktop.info'));
    assert.equal(fs.existsSync(res.file), true);
  });
});

test('5.13+ 新目录已登出时，旧目录残留不得伪报已登录', async () => {
  await withIsolatedEnv(async () => {
    const newDir = workbuddyV513AuthDir('cn');
    const legacyDir = legacyWorkbuddyAuthDir();
    fs.mkdirSync(newDir, { recursive: true });
    fs.mkdirSync(legacyDir, { recursive: true });

    const tok = makeJwt({ sub: 'u-old' });
    const newFile = path.join(newDir, 'workbuddy-desktop.info');
    fs.writeFileSync(newFile, JSON.stringify({
      account: { uid: 'u-old', nickname: 'Old' },
      auth: { accessToken: tok, refreshToken: 'r', domain: 'www.codebuddy.cn' },
      accounts: [],
    }));
    fs.writeFileSync(newFile + '.logged-out', '1');
    fs.writeFileSync(path.join(legacyDir, 'workbuddy-desktop.info'), JSON.stringify({
      account: { uid: 'u-old', nickname: 'Old' },
      auth: { accessToken: tok, refreshToken: 'r', domain: 'www.codebuddy.cn' },
      accounts: [],
    }));

    assert.equal(await currentWorkbuddyUid(), null);
    assert.equal(detectWorkbuddy().signedIn, false);
  });
});

test('5.13+ 国际版 ~/.workbuddy-ai/auth 独立分流，切换国际号不覆盖国内版新目录', async () => {
  await withIsolatedEnv(async () => {
    const cnDir = workbuddyV513AuthDir('cn');
    const intlDir = workbuddyV513AuthDir('intl');
    fs.mkdirSync(cnDir, { recursive: true });
    fs.mkdirSync(intlDir, { recursive: true });

    const tokCn = makeJwt({ sub: 'u-cn-1', iss: 'https://www.codebuddy.cn/auth/realms/copilot' });
    const tokIntl1 = makeJwt({ sub: 'u-intl-1', iss: 'https://www.codebuddy.ai/auth/realms/copilot' });
    const tokIntl2 = makeJwt({ sub: 'u-intl-2', iss: 'https://www.codebuddy.ai/auth/realms/copilot' });

    fs.writeFileSync(path.join(cnDir, 'workbuddy-desktop.info'), JSON.stringify({
      account: { uid: 'u-cn-1', nickname: 'CN' },
      auth: { accessToken: tokCn, refreshToken: 'rCn', domain: 'www.codebuddy.cn' },
      accounts: [],
    }));
    fs.writeFileSync(path.join(intlDir, 'workbuddy-desktop-ai.info'), JSON.stringify({
      account: { uid: 'u-intl-1', nickname: 'Intl1' },
      auth: { accessToken: tokIntl1, refreshToken: 'rI1', domain: 'www.codebuddy.ai' },
      accounts: [],
    }));

    assert.equal(workbuddyAuthDir('intl'), intlDir);
    assert.deepEqual(await currentWorkbuddyUids(), { cn: 'u-cn-1', intl: 'u-intl-1' });

    const res = await writeWorkbuddySession({
      provider: 'workbuddy-intl',
      uid: 'u-intl-2',
      name: 'Intl2',
      token: tokIntl2,
      refreshToken: 'rI2',
    });

    assert.equal(res.file, path.join(intlDir, 'workbuddy-desktop-ai.info'));
    assert.equal(res.previousUid, 'u-intl-1');
    assert.deepEqual(await currentWorkbuddyUids(), { cn: 'u-cn-1', intl: 'u-intl-2' });
  });
});

test('5.13+ 加密模板写回：沿用现有 keyId 封包 token 与 nickname，补齐 account.type 且不二次封包', async () => {
  await withIsolatedEnv(async () => {
    const key = crypto.createHash('sha256').update('v513-master-key-test', 'utf8').digest();
    resetMasterKeyCacheForTest(key);

    const newDir = workbuddyV513AuthDir('cn');
    fs.mkdirSync(newDir, { recursive: true });
    const newFile = path.join(newDir, 'workbuddy-desktop.info');
    const customOpts = { suite: 1, keyId: 'deadbeef01234567' };

    fs.writeFileSync(newFile, JSON.stringify({
      account: {
        uid: 'u-enc-a',
        nickname: sealEnvelope('旧昵称', key, customOpts),
      },
      auth: {
        accessToken: sealEnvelope(makeJwt({ sub: 'u-enc-a' }), key, customOpts),
        refreshToken: sealEnvelope('old-rt', key, customOpts),
        domain: 'www.codebuddy.cn',
      },
      accounts: [],
    }));

    const newTok = makeJwt({ sub: 'u-enc-b' });
    const preSealedRt = sealEnvelope('already-sealed-rt', key, customOpts);
    await writeWorkbuddySession({
      provider: 'workbuddy',
      uid: 'u-enc-b',
      name: '新昵称',
      token: newTok,
      meta: {
        session: {
          account: { uid: 'u-enc-b' }, // 刻意缺少 type
          auth: { refreshToken: preSealedRt, domain: 'www.codebuddy.cn' },
          accounts: [],
        },
      },
    });

    const written = JSON.parse(fs.readFileSync(newFile, 'utf8'));
    assert.equal(written.account.type, 'personal', '缺少 account.type 时应兜底 personal');
    assert.equal(isWbEncrypted(written.auth.accessToken), true);
    assert.equal(openEnvelope(written.auth.accessToken, key), newTok);
    assert.equal(
      JSON.parse(Buffer.from(written.auth.accessToken.envelope, 'base64').toString('utf8')).keyId,
      'deadbeef01234567',
    );
    assert.equal(isWbEncrypted(written.account.nickname), true, '现有模板加密 nickname 时写回也应封包');
    assert.equal(openEnvelope(written.account.nickname, key), '新昵称');
    assert.deepEqual(written.auth.refreshToken, preSealedRt, '已是信封的 refreshToken 不应被二次封包');
    assert.equal(await currentWorkbuddyUid(), 'u-enc-b');
  });
});
