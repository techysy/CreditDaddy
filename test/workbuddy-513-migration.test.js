/**
 * issue #84：WorkBuddy 5.13.0+/5.13.2 迁移凭据目录与多版本启动器兼容回归测试。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  workbuddyLegacyAuthDir,
  workbuddyConfigAuthDir,
  workbuddyAuthDirFor,
  workbuddyAuthDir,
  readWorkbuddySessions,
  currentWorkbuddyUids,
  writeWorkbuddySession,
  detectWorkbuddy,
  resolveWorkbuddyElectronExe,
  looksLikeWbElectronClient,
  isWbEncrypted,
  sealEnvelope,
  openEnvelope,
  resetMasterKeyCacheForTest,
} from '../src/workbuddyLocal.js';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function fakeJwt(sub, iss = 'https://www.workbuddy.cn/auth/realms/copilot') {
  return [b64({ alg: 'none', typ: 'JWT' }), b64({ sub, iss, exp: 1890000000 }), 'sig'].join('.');
}

function withIsolatedEnv(fn) {
  return async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-513-test-'));
    const saved = {
      LOCALAPPDATA: process.env.LOCALAPPDATA,
      XDG_DATA_HOME: process.env.XDG_DATA_HOME,
      WORKBUDDY_CONFIG_DIR: process.env.WORKBUDDY_CONFIG_DIR,
      WORKBUDDY_AI_CONFIG_DIR: process.env.WORKBUDDY_AI_CONFIG_DIR,
    };
    process.env.LOCALAPPDATA = path.join(tmp, 'localappdata');
    process.env.XDG_DATA_HOME = path.join(tmp, 'xdg');
    process.env.WORKBUDDY_CONFIG_DIR = path.join(tmp, 'wb-cn');
    process.env.WORKBUDDY_AI_CONFIG_DIR = path.join(tmp, 'wb-intl');
    try {
      await fn(tmp);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      resetMasterKeyCacheForTest(null);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  };
}

test('issue #84：未迁移时 workbuddyAuthDirFor 回退旧目录；出现 .migrated 或 .info 后切换新目录', withIsolatedEnv(async () => {
  const legacyDir = workbuddyLegacyAuthDir();
  const cnDir = workbuddyConfigAuthDir(false);
  const intlDir = workbuddyConfigAuthDir(true);

  assert.equal(workbuddyAuthDir(), legacyDir);
  assert.equal(workbuddyAuthDirFor('workbuddy-desktop.info'), legacyDir);
  assert.equal(workbuddyAuthDirFor('workbuddy-desktop-ai.info'), legacyDir);

  fs.mkdirSync(cnDir, { recursive: true });
  fs.writeFileSync(path.join(cnDir, 'workbuddy-desktop.info.migrated'), JSON.stringify({ version: 1, result: 'copied', appVersion: '5.13.0' }));
  assert.equal(workbuddyAuthDir(), cnDir);
  assert.equal(workbuddyAuthDirFor('workbuddy-desktop.info'), cnDir);
  // 国际版尚未迁移，仍应保持旧目录
  assert.equal(workbuddyAuthDirFor('workbuddy-desktop-ai.info'), legacyDir);

  fs.mkdirSync(intlDir, { recursive: true });
  fs.writeFileSync(path.join(intlDir, 'workbuddy-desktop-ai.info.migrated'), '{}');
  assert.equal(workbuddyAuthDirFor('workbuddy-desktop-ai.info'), intlDir);
}));

test('issue #84：已迁移后读写均走新目录，旧目录同名文件降级为历史会话且不被写入', withIsolatedEnv(async () => {
  const dummyKey = crypto.createHash('sha256').update('test-513-master-key', 'utf8').digest();
  resetMasterKeyCacheForTest(dummyKey);

  const legacyDir = workbuddyLegacyAuthDir();
  const cnDir = workbuddyConfigAuthDir(false);
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.mkdirSync(cnDir, { recursive: true });

  const oldTok = fakeJwt('uid-legacy', 'https://www.codebuddy.cn/auth/realms/copilot');
  const newTok = fakeJwt('uid-513', 'https://www.workbuddy.cn/auth/realms/copilot');
  const targetTok = fakeJwt('uid-target', 'https://www.workbuddy.cn/auth/realms/copilot');

  // 旧目录有旧版明文会话
  const legacyFile = path.join(legacyDir, 'workbuddy-desktop.info');
  fs.writeFileSync(legacyFile, JSON.stringify({
    account: { uid: 'uid-legacy', nickname: 'LegacyUser' },
    auth: { accessToken: oldTok, refreshToken: 'r-legacy', domain: 'www.codebuddy.cn' },
    accounts: [],
  }));

  // 新目录有 5.13.2 加密会话 + .migrated 标记
  const cnFile = path.join(cnDir, 'workbuddy-desktop.info');
  fs.writeFileSync(path.join(cnDir, 'workbuddy-desktop.info.migrated'), '{"version":1,"result":"copied","appVersion":"5.13.0"}');
  fs.writeFileSync(cnFile, JSON.stringify({
    account: { uid: 'uid-513', nickname: sealEnvelope('WB513', dummyKey, { suite: 1, keyId: 'k513' }) },
    auth: {
      accessToken: sealEnvelope(newTok, dummyKey, { suite: 1, keyId: 'k513' }),
      refreshToken: sealEnvelope('r-513', dummyKey, { suite: 1, keyId: 'k513' }),
      domain: 'www.workbuddy.cn',
    },
    accounts: [],
  }));
  fs.writeFileSync(`${cnFile}.logged-out`, 'stale');
  // 去掉登出标记测试当前态识别
  fs.unlinkSync(`${cnFile}.logged-out`);

  const sessions = await readWorkbuddySessions();
  assert.equal(sessions.dir, cnDir);
  const active = sessions.accounts.find((a) => a.uid === 'uid-513');
  const legacy = sessions.accounts.find((a) => a.uid === 'uid-legacy');
  assert.equal(active?.current, true, '新目录会话必须识别为 current');
  assert.equal(legacy?.current, false, '旧目录同名文件应降级为历史会话，不得抢占客户端当前');
  assert.equal((await currentWorkbuddyUids()).cn, 'uid-513');
  assert.equal(detectWorkbuddy().signedIn, true);

  // 切换写入目标账号：必须写入新目录并保持 $wbEncrypted 信封，旧目录原封不动
  fs.writeFileSync(`${cnFile}.logged-out`, 'x');
  const res = await writeWorkbuddySession({
    provider: 'workbuddy',
    uid: 'uid-target',
    name: 'TargetUser',
    token: targetTok,
    refreshToken: 'r-target',
    meta: {
      domain: 'www.workbuddy.cn',
      session: {
        account: { uid: 'uid-target', nickname: 'TargetUser' },
        auth: { domain: 'www.workbuddy.cn' },
        accounts: [],
      },
    },
  });

  assert.equal(res.file, cnFile);
  assert.equal(res.previousUid, 'uid-513');
  assert.equal(fs.existsSync(`${cnFile}.logged-out`), false, '应清除新目录登出标记');

  const writtenNew = JSON.parse(fs.readFileSync(cnFile, 'utf8'));
  assert.equal(writtenNew.account.uid, 'uid-target');
  assert.equal(isWbEncrypted(writtenNew.auth.accessToken), true, '写回新目录应保留 $wbEncrypted 信封');
  assert.equal(openEnvelope(writtenNew.auth.accessToken, dummyKey), targetTok);

  const untouchedLegacy = JSON.parse(fs.readFileSync(legacyFile, 'utf8'));
  assert.equal(untouchedLegacy.account.uid, 'uid-legacy', '旧目录不应被误写覆盖');
}));

test('issue #84：resolveWorkbuddyElectronExe 解析 5.13.2 activation.record 与 versions 回退', withIsolatedEnv(async (tmp) => {
  if (process.platform !== 'win32') return;
  const installDir = path.join(tmp, 'Programs', 'WorkBuddy');
  const v5132 = path.join(installDir, 'versions', '5.13.2');
  const v5131 = path.join(installDir, 'versions', '5.13.1');
  const stubDir = path.join(installDir, 'versions', '.5.13.2.stub');
  fs.mkdirSync(v5132, { recursive: true });
  fs.mkdirSync(v5131, { recursive: true });
  fs.mkdirSync(stubDir, { recursive: true });

  const launcher = path.join(installDir, 'WorkBuddy.exe');
  const app5132 = path.join(v5132, 'WorkBuddy-app.exe');
  const app5131 = path.join(v5131, 'WorkBuddy-app.exe');
  fs.writeFileSync(launcher, 'stub');
  fs.writeFileSync(app5132, 'app-5132');
  fs.writeFileSync(app5131, 'app-5131');
  fs.writeFileSync(path.join(stubDir, 'WorkBuddy-app.exe'), 'hidden-stub');

  // 无 activation.record 时回退最高版本号（跳过隐藏 .stub 目录）
  assert.equal(resolveWorkbuddyElectronExe(launcher), app5132);

  // 有 activation.record 时优先遵循激活版本（即使不是最高版本）
  fs.writeFileSync(path.join(installDir, 'activation.record'), 'WB-ACTIVATION-1\n5\nhealthy\n5.13.1\n-\n0\n');
  assert.equal(resolveWorkbuddyElectronExe(launcher), app5131);

  // 已是 WorkBuddy-app.exe 原样返回
  assert.equal(resolveWorkbuddyElectronExe(app5132), app5132);
}));

test('issue #84：looksLikeWbElectronClient 识别 2MB 之后的 Electron 指纹并拦截假工具', withIsolatedEnv(async (tmp) => {
  const realish = path.join(tmp, 'WorkBuddy-app.exe');
  // 模拟 5.13.2 实测偏移：ASCII 'Electron' 位于 2,140,936 字节处（超过旧 2MB 上限）
  const offset = 2_140_936;
  const buf = Buffer.alloc(offset + 64, 0x00);
  Buffer.from('Electron').copy(buf, offset);
  fs.writeFileSync(realish, buf);
  assert.equal(looksLikeWbElectronClient(realish), true, '超过 2MB 偏移的真客户端应识别通过');

  const fake = path.join(tmp, 'wb-switch-rust.exe');
  fs.writeFileSync(fake, Buffer.alloc(2048, 0x41));
  assert.equal(looksLikeWbElectronClient(fake), false, '第三方 switch 工具必须拦截');
}));

test('WorkBuddy AI 5.12.5+：resolveWorkbuddyElectronExe 解析 WorkBuddyAI.exe 启动器且国际版切换不覆盖国内版', withIsolatedEnv(async (tmp) => {
  if (process.platform === 'win32') {
    const aiInstall = path.join(tmp, 'Programs', 'WorkBuddyAI');
    const v5125 = path.join(aiInstall, 'versions', '5.12.5');
    fs.mkdirSync(v5125, { recursive: true });
    const aiLauncher = path.join(aiInstall, 'WorkBuddyAI.exe');
    const aiApp = path.join(v5125, 'WorkBuddyAI-app.exe');
    fs.writeFileSync(aiLauncher, 'stub');
    fs.writeFileSync(aiApp, 'app-5125');
    fs.writeFileSync(path.join(aiInstall, 'activation.record'), 'WB-ACTIVATION-1\n1\nhealthy\n5.12.5\n-\n0\n');
    assert.equal(resolveWorkbuddyElectronExe(aiLauncher), aiApp);
    assert.equal(resolveWorkbuddyElectronExe(aiApp), aiApp);
  }

  const dummyKey = crypto.createHash('sha256').update('test-intl-isolate-key', 'utf8').digest();
  resetMasterKeyCacheForTest(dummyKey);
  const cnDir = workbuddyConfigAuthDir(false);
  const legacyDir = workbuddyLegacyAuthDir();
  fs.mkdirSync(cnDir, { recursive: true });
  fs.mkdirSync(legacyDir, { recursive: true });

  const cnFile = path.join(cnDir, 'workbuddy-desktop.info');
  const aiFile = path.join(legacyDir, 'workbuddy-desktop-ai.info');
  const cnTok = fakeJwt('cn-keep', 'https://www.workbuddy.cn/auth/realms/copilot');
  const intlTok = fakeJwt('intl-new', 'https://www.workbuddy.ai/auth/realms/copilot');
  fs.writeFileSync(path.join(cnDir, 'workbuddy-desktop.info.migrated'), '{"version":1,"result":"copied"}');
  fs.writeFileSync(cnFile, JSON.stringify({
    account: { uid: 'cn-keep', nickname: 'CNUser' },
    auth: { accessToken: cnTok, refreshToken: 'r-cn', domain: 'www.workbuddy.cn' },
    accounts: [],
  }));

  const res = await writeWorkbuddySession({
    provider: 'workbuddy-intl',
    uid: 'intl-new',
    name: 'IntlUser',
    token: intlTok,
    refreshToken: 'r-intl',
    meta: {
      domain: 'www.workbuddy.ai',
      session: {
        account: { uid: 'intl-new', nickname: 'IntlUser' },
        auth: { domain: 'www.workbuddy.ai' },
        accounts: [],
      },
    },
  });

  assert.equal(res.file, aiFile);
  const writtenAi = JSON.parse(fs.readFileSync(aiFile, 'utf8'));
  assert.equal(writtenAi.account.uid, 'intl-new');
  const untouchedCn = JSON.parse(fs.readFileSync(cnFile, 'utf8'));
  assert.equal(untouchedCn.account.uid, 'cn-keep', '切换国际版绝不能覆盖国内版 workbuddy-desktop.info');
}));
