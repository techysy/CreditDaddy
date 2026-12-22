import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  isWbEncrypted,
  buildEnvelopeAAD,
  openEnvelope,
  sealEnvelope,
  resetMasterKeyCacheForTest,
  decryptSessionJson,
  sessionToAccount,
  writeWorkbuddySession,
} from '../src/workbuddyLocal.js';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

function makeFakeJwt({ sub = 'u-test-1', iss = 'https://www.codebuddy.cn/auth', exp = Math.floor(Date.now() / 1000) + 3600, phone = '13800138000' } = {}) {
  return [
    b64({ alg: 'none', typ: 'JWT' }),
    b64({ sub, iss, exp, preferred_username: phone, name: '测试用户' }),
    'sig',
  ].join('.');
}

test('isWbEncrypted：正确识别 $wbEncrypted 信封格式', () => {
  assert.equal(isWbEncrypted(null), false);
  assert.equal(isWbEncrypted('plain text token'), false);
  assert.equal(isWbEncrypted({}), false);
  assert.equal(isWbEncrypted({ $wbEncrypted: 1, envelope: 'abc' }), true);
  assert.equal(isWbEncrypted({ $wbEncrypted: 0, envelope: 'abc' }), false);
});

test('buildEnvelopeAAD & sealEnvelope / openEnvelope：加解密往返保持内容一致', () => {
  const dummyKey = crypto.createHash('sha256').update('test-secret-key-32', 'utf8').digest();
  const plaintext = 'eyJhbGciOiJSUzI1NiJ9.test.jwt';
  const sealed = sealEnvelope(plaintext, dummyKey, { suite: 1, keyId: 'k1' });

  assert.equal(isWbEncrypted(sealed), true);
  const decrypted = openEnvelope(sealed, dummyKey);
  assert.equal(decrypted, plaintext);
});

test('decryptSessionJson：递归解密 session 中的加密字段，不影响明文字段', async () => {
  const dummyKey = crypto.createHash('sha256').update('test-secret-key-32', 'utf8').digest();
  resetMasterKeyCacheForTest(dummyKey);

  const sealedToken = sealEnvelope('my-access-token', dummyKey);
  const sealedPhone = sealEnvelope('13912345678', dummyKey);

  const rawSession = {
    account: {
      uid: 'acc-1',
      nickname: '测试昵称',
      phoneNumber: sealedPhone,
    },
    auth: {
      accessToken: sealedToken,
      refreshToken: 'plain-refresh-token',
    },
  };

  const decrypted = await decryptSessionJson(rawSession);
  assert.equal(decrypted.account.phoneNumber, '13912345678');
  assert.equal(decrypted.auth.accessToken, 'my-access-token');
  assert.equal(decrypted.auth.refreshToken, 'plain-refresh-token');

  resetMasterKeyCacheForTest(null);
});

test('sessionToAccount：支持 $wbEncrypted 格式，且手机号脱敏时从 JWT payload 恢复真实手机号', async () => {
  const dummyKey = crypto.createHash('sha256').update('test-secret-key-32', 'utf8').digest();
  resetMasterKeyCacheForTest(dummyKey);

  const jwt = makeFakeJwt({ sub: 'user-wb-1', phone: '13900139000' });
  const sealedToken = sealEnvelope(jwt, dummyKey);

  const rawSession = {
    account: {
      uid: 'user-wb-1',
      nickname: 'WorkBuddy5.8用户',
      phoneNumber: '139****9000', // 客户端已脱敏
    },
    auth: {
      accessToken: sealedToken,
      refreshToken: 'refresh-123',
      domain: 'www.codebuddy.cn',
    },
  };

  const acc = await sessionToAccount(rawSession, 'WorkBuddy 当前登录');
  assert.ok(acc, '应成功解析出账号');
  assert.equal(acc.uid, 'user-wb-1');
  assert.equal(acc.token, jwt);
  assert.equal(acc.provider, 'workbuddy');
  assert.equal(acc.meta.phone, '13900139000', '应从 JWT 恢复未脱敏的真实手机号');

  resetMasterKeyCacheForTest(null);
});

test('sessionToAccount：加密会话 + 密钥不可用 → 返回 null（不同步阻塞、不抛异常）', async () => {
  // 模拟取钥失败：clientPath 指向一个不存在的 exe，取钥 60s 退避后返回 null
  const sealedToken = sealEnvelope('opaque-token', crypto.createHash('sha256').update('other-key', 'utf8').digest());
  const rawSession = {
    account: { uid: 'locked-1', nickname: '加密账号' },
    auth: { accessToken: sealedToken, refreshToken: 'r', domain: 'www.codebuddy.cn' },
  };
  const rec = await sessionToAccount(rawSession, 'test', path.join(os.tmpdir(), 'nonexistent-electron.exe'));
  assert.equal(rec, null, '解不开的加密会话应如实返回 null，而不是挂起或崩溃');
});

test('writeWorkbuddySession：原模板为 $wbEncrypted 时写回重新封包为加密信封', async () => {
  const dummyKey = crypto.createHash('sha256').update('test-secret-key-32', 'utf8').digest();
  resetMasterKeyCacheForTest(dummyKey);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-local-test-'));

  const sealedOrigToken = sealEnvelope('orig-token', dummyKey, { suite: 1 });
  const targetAccount = {
    uid: 'target-u',
    name: '目标账号',
    token: 'new-plain-access-token',
    refreshToken: 'new-plain-refresh-token',
    meta: {
      session: {
        account: { uid: 'target-u', nickname: '目标账号' },
        auth: {
          accessToken: sealedOrigToken,
          refreshToken: sealedOrigToken,
        },
      },
    },
  };

  const saved = {
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
  };
  // 覆盖 auth 目录为临时目录，隔离本机真实 ~/.workbuddy/auth
  process.env.LOCALAPPDATA = tmpDir;
  process.env.XDG_DATA_HOME = tmpDir;
  process.env.HOME = tmpDir;
  process.env.USERPROFILE = tmpDir;

  try {
    const res = await writeWorkbuddySession(targetAccount);
    assert.ok(fs.existsSync(res.file));
    const written = JSON.parse(fs.readFileSync(res.file, 'utf8'));
    assert.equal(isWbEncrypted(written.auth.accessToken), true, '写回的文件中 accessToken 应保持为加密信封');
    const decryptedWrittenToken = openEnvelope(written.auth.accessToken, dummyKey);
    assert.equal(decryptedWrittenToken, 'new-plain-access-token');
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetMasterKeyCacheForTest(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
