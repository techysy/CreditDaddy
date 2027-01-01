import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const ZHOME = fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-4.0-test-'));
process.env.ZCODE_HOME = ZHOME;
process.env.CREDITDADDY_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'creditdaddy-z4-'));

const zc = await import('../src/zcrypto.js');
const zl = await import('../src/zcodeLocal.js');
const zauth = await import('../src/zcodeAuth.js');
const zclient = await import('../src/zcodeClient.js');
const store = await import('../src/store.js');

test('ZCode 4.0: enc:v1 与 enc:v2:os 编解码往返及格式识别', () => {
  const secret = zc.defaultSecret(ZHOME);
  const plainText = 'my-secret-access-token-98765';

  // 1. 旧版 enc:v1 格式
  const v1 = zc.encryptWithSecret(plainText, secret);
  assert.ok(v1.startsWith('enc:v1:'));
  assert.equal(zc.isEncrypted(v1), true);
  assert.equal(zc.decryptWithSecret(v1, secret), plainText);
  assert.equal(zc.safeDecrypt(v1, secret), plainText);

  // 2. 新版 enc:v2:os 格式（测试注入 OS Key）
  const testKey = crypto.randomBytes(32);
  const fp = zc.keyFingerprint(testKey);
  zc._setOsKeyForTest(fp, testKey);

  const v2 = zc.encryptWithSecret(plainText, secret, { format: 'v2:os', osKey: testKey });
  assert.ok(v2.startsWith(`enc:v2:os:${fp}:`), '应以 enc:v2:os:<fingerprint>: 开头');
  assert.equal(zc.isEncrypted(v2), true);
  assert.equal(zc.decryptWithSecret(v2, secret), plainText);
  assert.equal(zc.safeDecrypt(v2, secret), plainText);
});

test('ZCode 4.0: 兼容识别 zai_cn 渠道身份与 linked_bigmodel', () => {
  const secret = zc.defaultSecret(ZHOME);
  const testKey = crypto.randomBytes(32);
  const fp = zc.keyFingerprint(testKey);
  zc._setOsKeyForTest(fp, testKey);
  const enc = (v) => zc.encryptWithSecret(v, secret, { format: 'v2:os', osKey: testKey });

  // 模拟 ZCode 4.0 zai_cn 官方国内登录凭据
  const creds = {
    'oauth:active_provider': enc('zai_cn'),
    'oauth:zai_cn:access_token': enc('jwt.header.eyJ1c2VyX2lkIjoiOTk4ODEyMyJ9.sig'),
    'oauth:zai_cn:user_info': enc(JSON.stringify({
      id: '9988123',
      user_id: '9988123',
      username: '旅行者9988',
      displayName: '旅行者9988',
      email: 'traveler@z.ai',
    })),
    'oauth:linked_bigmodel': enc(JSON.stringify({
      userId: '9988123',
      customerId: '33841786516987046',
      accessToken: 'bm_access_token_12345678901234567890',
    })),
    zcodejwttoken: enc('zcode_jwt_token_sample_value_123456'),
  };

  assert.equal(zc.isLoggedIn(creds), true);
  const id = zc.identityWithSecret(creds, secret);
  assert.equal(id.provider, 'zai_cn');
  assert.equal(id.userId, '9988123');
  assert.equal(id.displayName, '旅行者9988');
  assert.equal(id.email, 'traveler@z.ai');
  assert.ok(id.linkedBigModel);
  assert.equal(id.linkedBigModel.customerId, '33841786516987046');
  assert.equal(id.linkedBigModel.accessToken, 'bm_access_token_12345678901234567890');
});

test('ZCode 4.0: candidateTokens 能提取 zai_cn 与 linked_bigmodel 的 token', () => {
  const secret = zc.defaultSecret(ZHOME);
  const enc = (v) => zc.encryptWithSecret(v, secret);
  const account = {
    provider: 'zcode',
    meta: {
      credentials: {
        'oauth:active_provider': enc('zai_cn'),
        'oauth:zai_cn:access_token': enc('zai_cn_access_token_token_1234567890'),
        'oauth:linked_bigmodel': enc(JSON.stringify({
          customerId: '33841786516987046',
          accessToken: 'linked_bm_token_value_1234567890',
        })),
        zcodejwttoken: enc('zcode_jwt_token_value_1234567890'),
      },
    },
  };

  const tokens = zclient.candidateTokens(account);
  assert.ok(tokens.includes('zai_cn_access_token_token_1234567890'));
  assert.ok(tokens.includes('linked_bm_token_value_1234567890'));
  assert.ok(tokens.includes('zcode_jwt_token_value_1234567890'));
});

test('ZCode 4.0: startZcodeLogin 区分 zai_cn、bigmodel 与 zai', async () => {
  // 1. zai_cn 国内版初始化：请求官方后端，应返回基准域名为 zchat.z.ai 的黑白 Z 授权页面
  const cnFlow = await zauth.startZcodeLogin('zcode-zai-cn');
  assert.equal(cnFlow.data.provider, 'zai_cn');
  assert.ok(cnFlow.url.startsWith('https://zchat.z.ai/'), `授权地址必须指向 zchat.z.ai，当前为：${cnFlow.url}`);
  assert.ok(cnFlow.url.includes('callback/zai_cn') || cnFlow.url.includes('callback%2Fzai_cn'));

  // 2. bigmodel 国内旧版初始化：兼容老平台
  const bmFlow = await zauth.startZcodeLogin('zcode-bigmodel');
  assert.equal(bmFlow.data.provider, 'bigmodel');
  assert.ok(bmFlow.url.startsWith('https://bigmodel.cn/login'));

  // 3. zai 国际版初始化：兼容海外平台
  const zaiFlow = await zauth.startZcodeLogin('zcode-zai');
  assert.equal(zaiFlow.data.provider, 'zai');
  assert.ok(zaiFlow.url.startsWith('https://chat.z.ai/'));
});

test('ZCode 4.0: buildCredentials 组装包含 zai_cn 与 linkedBigModel 并预填 Coding Plan 身份', () => {
  const secret = zc.defaultSecret(ZHOME);
  const creds = zauth.buildCredentials({
    provider: 'zai_cn',
    jwt: 'jwt-token-12345',
    accessToken: 'access-token-12345',
    refreshToken: 'refresh-token-12345',
    user: { id: '9988123', name: '旅行者9988', email: 'traveler@z.ai' },
    userId: '9988123',
    linkedBigModel: { customerId: '33841786516987046', accessToken: 'bm-token-12345' },
  }, secret);

  assert.equal(zc.safeDecrypt(creds['oauth:active_provider'], secret), 'zai_cn');
  assert.equal(zc.safeDecrypt(creds['oauth:zai_cn:access_token'], secret), 'access-token-12345');
  assert.equal(zc.safeDecrypt(creds['account-provider:account:zai-individual-coding-plan:identity'], secret), '9988123');
  assert.equal(zc.safeDecrypt(creds['account-provider:account:bigmodel-individual-coding-plan:identity'], secret), '33841786516987046');
});

test('ZCode 4.0: switchTo 冷切换支持 zai_cn 账号', () => {
  const p = zl.zcodePaths();
  fs.mkdirSync(path.dirname(p.credentials), { recursive: true });
  fs.writeFileSync(p.credentials, JSON.stringify({ old: 'creds' }));
  fs.writeFileSync(p.config, JSON.stringify({ provider: { 'builtin:bigmodel': { enabled: true } } }));
  fs.writeFileSync(p.setting, JSON.stringify({ modelProviderFamilySelectedKeys: { zai: 'old-key' } }));
  fs.writeFileSync(p.providerConfig, JSON.stringify({ schemaVersion: 1, config: {} }));

  const secret = zc.defaultSecret(ZHOME);
  const enc = (v) => zc.encryptWithSecret(v, secret);

  const zaiCnAccount = {
    id: 'acc_zai_cn',
    provider: 'zcode',
    uid: '9988123',
    token: 'zcode-creds:9988123',
    meta: {
      loginProvider: 'zai_cn',
      credentials: {
        'oauth:active_provider': enc('zai_cn'),
        'oauth:zai_cn:access_token': enc('x'.repeat(64)),
        'oauth:zai_cn:user_info': enc(JSON.stringify({ id: '9988123', username: '旅行者9988' })),
        'oauth:linked_bigmodel': enc(JSON.stringify({ customerId: '33841786516987046', accessToken: 'bm_x'.repeat(32) })),
        zcodejwttoken: enc('j'.repeat(64)),
      },
    },
  };

  const r = zl.switchTo(zaiCnAccount, { force: true });
  assert.equal(r.switched, true);

  // 1. credentials.json 写入且补齐两套 Coding Plan identity
  const curCreds = JSON.parse(fs.readFileSync(p.credentials, 'utf8'));
  assert.equal(zc.safeDecrypt(curCreds['oauth:active_provider'], secret), 'zai_cn');
  assert.equal(zc.safeDecrypt(curCreds['account-provider:account:zai-individual-coding-plan:identity'], secret), '9988123');
  assert.equal(zc.safeDecrypt(curCreds['account-provider:account:bigmodel-individual-coding-plan:identity'], secret), '33841786516987046');

  // 2. setting.json 自动启用 zai 家族
  const curSetting = JSON.parse(fs.readFileSync(p.setting, 'utf8'));
  assert.equal(curSetting.providerFamilyDomain, 'zai');
  assert.equal(curSetting.modelProviderFamilySelectedKeys.zai, 'coding-plan:builtin:zai-start-plan');

  // 3. config.json 启用 builtin:zai 与 builtin:zai-start-plan
  const curConfig = JSON.parse(fs.readFileSync(p.config, 'utf8'));
  assert.equal(curConfig.provider['builtin:zai'].enabled, true);
  assert.equal(curConfig.provider['builtin:zai-start-plan'].enabled, true);
  assert.equal(curConfig.provider['builtin:bigmodel'].enabled, false);

  // 4. provider_config.json 指向 zai-individual-coding-plan
  const curPcfg = JSON.parse(fs.readFileSync(p.providerConfig, 'utf8'));
  assert.equal(curPcfg.config.defaultModelSelection.providerId, 'account:zai-individual-coding-plan');
});

test('ZCode 4.0: zcodeFlavor 精确区分 zai_cn、zai_cn_linked、zai、bigmodel 与 both', () => {
  // 1. ZCode 4.0 国内渠道（带 BigModel 绑定）
  const fZaiCnLinked = store.zcodeFlavor({
    loginProvider: 'zai_cn',
    linkedBigModel: { customerId: '3851788492835867' },
    credentials: {
      'oauth:active_provider': 'zai_cn',
      'oauth:zai_cn:access_token': 'tok1',
      'oauth:linked_bigmodel': 'linked',
    },
  });
  assert.equal(fZaiCnLinked, 'zai_cn_linked');

  // 2. ZCode 4.0 国内渠道（无 BigModel 绑定）
  const fZaiCn = store.zcodeFlavor({
    loginProvider: 'zai_cn',
    credentials: {
      'oauth:active_provider': 'zai_cn',
      'oauth:zai_cn:access_token': 'tok1',
    },
  });
  assert.equal(fZaiCn, 'zai_cn');

  // 3. 国际版 Z.ai 渠道
  const fZai = store.zcodeFlavor({
    loginProvider: 'zai',
    credentials: {
      'oauth:active_provider': 'zai',
      'oauth:zai:access_token': 'tok-zai',
    },
  });
  assert.equal(fZai, 'zai');

  // 4. 智谱 BigModel 老渠道
  const fBig = store.zcodeFlavor({
    loginProvider: 'bigmodel',
    credentials: {
      'oauth:active_provider': 'bigmodel',
      'oauth:bigmodel:access_token': 'tok-bm',
      zcodejwttoken: 'jwt',
    },
  });
  assert.equal(fBig, 'bigmodel');

  // 5. 旧版双登录 (同时存有国际 Z.ai 与 BigModel 访问凭据)
  const fBoth = store.zcodeFlavor({
    loginProvider: 'zai',
    credentials: {
      'oauth:zai:access_token': 'tok-zai',
      'oauth:bigmodel:access_token': 'tok-bm',
    },
  });
  assert.equal(fBoth, 'both');
});

test('ZCode 4.0: identityLabel 支持在无 displayName/username/email 时由 userId 兜底', () => {
  assert.equal(zc.identityLabel({ displayName: '张三' }), '张三');
  assert.equal(zc.identityLabel({ username: 'zhangsan' }), 'zhangsan');
  assert.equal(zc.identityLabel({ email: 'zhangsan@example.com' }), 'zhangsan@example.com');
  // UID 长度 > 8 缩写
  assert.equal(zc.identityLabel({ userId: '33841786516987046' }), 'UID 3384...7046');
  // 短 UID 原样展示
  assert.equal(zc.identityLabel({ userId: '12345' }), 'UID 12345');
  assert.equal(zc.identityLabel({}), null);
});

test('ZCode 4.0: 本机扫描候选账号匹配已有账号时继承备注名并回显 flavor', () => {
  const existing = [
    {
      id: 'acc-131',
      name: '#131',
      provider: 'zcode',
      token: 'zcode-creds:33841786516987046',
      uid: '33841786516987046',
      meta: {
        loginProvider: 'bigmodel',
        credentials: { 'oauth:bigmodel:access_token': 'bm-tok' },
      },
    },
  ];

  const findExisting = (provider, token, uid) => existing.find((a) => (!provider || a.provider === provider)
    && (a.token === token || (uid && a.uid && String(a.uid) === String(uid))));

  // 模拟从客户端扫描到一个无 name、仅有 userId 的凭据
  const scanned = {
    provider: 'zcode',
    token: 'zcode-creds:33841786516987046',
    uid: '33841786516987046',
    name: null,
    meta: {
      credentials: { 'oauth:bigmodel:access_token': 'bm-tok' },
    },
  };

  const matched = findExisting(scanned.provider, scanned.token, scanned.uid);
  assert.ok(matched);
  assert.equal(matched.name, '#131');

  const candName = matched?.name || scanned.name || null;
  assert.equal(candName, '#131');

  const flavor = store.zcodeFlavor(scanned.meta) || matched?.flavor;
  assert.equal(flavor, 'bigmodel');
});

// ── 2026-11-30 卡死事故回归：resolveOsKey 同步路径绝不 spawn PowerShell ──
// 事故根因：enc:v2:os 凭据解密时 resolveOsKey 里 execFileSync('powershell.exe') 同步跑在
// Electron 主进程（daemon 在壳内），原生模块缺失时一触发就把窗口冻成「未响应」。
// 修复契约：同步 resolveOsKey 只吃缓存/原生模块，未命中返回 null 并 kick 一发异步预取；
// PowerShell 读取只在 prefetchOsKey 的异步路径里发生。

function withIsolatedZhome(fn) {
  return async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-oskey-'));
    const v2 = path.join(dir, '.zcode', 'v2');
    fs.mkdirSync(v2, { recursive: true });
    const prev = process.env.ZCODE_HOME;
    process.env.ZCODE_HOME = dir;
    zc._resetOsKeyStateForTest();
    try { return await fn(dir, v2); } finally {
      if (prev === undefined) delete process.env.ZCODE_HOME; else process.env.ZCODE_HOME = prev;
      zc._resetOsKeyStateForTest();
      zc._setPsReadForTest(null);
      zc._setNativeKeyringForTest(undefined);
    }
  };
}

test('ZCode 4.0 回归: 无 enc:v2:os 密文时预取不碰读取器（自我门控，非 Windows 也成立）', withIsolatedZhome(async (dir, v2) => {
  fs.writeFileSync(path.join(v2, 'credentials.json'), JSON.stringify({
    zcodejwttoken: zc.encryptWithSecret('jwt.plain.sig', zc.defaultSecret(dir)),
  }));
  let psCalled = false;
  zc._setNativeKeyringForTest(null);
  zc._setPsReadForTest(async () => { psCalled = true; return null; });
  assert.equal(await zc.prefetchOsKey({}), null, '纯 v1 环境预取应直接返回 null');
  assert.equal(zc.resolveOsKey({}), null, '纯 v1 环境同步取密钥应返回 null');
  assert.equal(psCalled, false, '无 os 密文绝不能白开 PowerShell');
}));

test('ZCode 4.0 回归: enc:v2:os 冷缓存下 resolveOsKey 同步返回 null 且不 spawn（卡死根因钉死）', withIsolatedZhome(async (dir, v2) => {
  const key = crypto.randomBytes(32);
  fs.writeFileSync(path.join(v2, 'credentials.json'), JSON.stringify({
    'oauth:zai_cn:access_token': `enc:v2:os:${zc.keyFingerprint(key)}:aaaaaaaaaaaaaaaa.AAAAAAAAAAA.AAAAAAAAAAA`,
  }));
  let psCalls = 0;
  zc._setNativeKeyringForTest(null); // 钉死「原生模块缺失」这一最易触发同步 spawn 的分支
  zc._setPsReadForTest(async () => { psCalls += 1; return key.toString('base64url'); });

  // 冷缓存：同步调用必须立刻返回 null（旧代码此刻会 execFileSync 阻塞 → 窗口未响应）
  assert.equal(zc.resolveOsKey({}), null, '冷缓存同步路径应返回 null，不得阻塞');
  if (process.platform === 'win32') {
    assert.ok(zc._osKeyPrefetchInFlight() >= 1, '未命中应 kick 一发后台预取');
    const got = await zc.prefetchOsKey({}); // 复用同一次在途预取
    assert.ok(Buffer.isBuffer(got) && got.equals(key), '异步预取应解出 32 字节主密钥');
    assert.ok(zc.resolveOsKey({}).equals(key), '落缓存后同步路径应命中');
    assert.equal(psCalls, 1, 'PowerShell 读取只在异步预取里发生（同 key 并发合流）');
  }
}));

test('ZCode 4.0 回归: 指纹不匹配的缓存密钥同步返回 null', withIsolatedZhome(async (dir, v2) => {
  const key = crypto.randomBytes(32);
  const other = crypto.randomBytes(32);
  fs.writeFileSync(path.join(v2, 'credentials.json'), JSON.stringify({
    'oauth:zai_cn:access_token': `enc:v2:os:${zc.keyFingerprint(other)}:aaaaaaaaaaaaaaaa.AAAAAAAAAAA.AAAAAAAAAAA`,
  }));
  zc._setNativeKeyringForTest(null);
  zc._setPsReadForTest(async () => key.toString('base64url'));
  if (process.platform === 'win32') {
    await zc.prefetchOsKey({});
    assert.equal(zc.resolveOsKey({ fingerprint: zc.keyFingerprint(other) }), null, '指纹对不上必须返回 null');
    assert.deepEqual(zc.resolveOsKey({ fingerprint: zc.keyFingerprint(key) }), key, '指纹对得上应命中');
  }
}));

test('ZCode 4.0 回归: 预取失败进入冷却，不在轮询里反复开 PowerShell', withIsolatedZhome(async (dir, v2) => {
  fs.writeFileSync(path.join(v2, 'credentials.json'), JSON.stringify({
    'oauth:zai_cn:access_token': 'enc:v2:os:deadbeefdeadbeefdeadbeef:aaaaaaaaaaaaaaaa.AAAAAAAAAAA.AAAAAAAAAAA',
  }));
  let psCalls = 0;
  zc._setNativeKeyringForTest(null);
  zc._setPsReadForTest(async () => { psCalls += 1; return null; }); // 永远失败
  if (process.platform !== 'win32') return;
  await zc.prefetchOsKey({});
  await zc.prefetchOsKey({});
  await zc.prefetchOsKey({});
  assert.equal(psCalls, 1, '失败后冷却期内只重试一次');
}));

// ── 2026-12-28「切旧版多出账号 + 4.0 标签」回归 ──
// 真机现象：ZCode 4.0 账号切到旧版凭据后列表从 4 个变 6 个。
// 实锤根因：同一 Z.ai 登录在 4.0 换登录体系后身份 ID 从数字（11839208）变 UUID
// （9b5de166-…），导致 token `zcode-creds:<userId>` 与 uid 双双对不上老记录；
// store.findDuplicate 只按 token/uid 判重 → 同一人导入两次、凭空多一条。
// 判据：zcodeV4 认 enc:v2:os 凭据指纹；zcodeLoginIdentity 按渠道+身份认人。

function mkZcodeCreds(provider, uid, email, { v4 = false } = {}) {
  const secret = zc.defaultSecret(ZHOME);
  const key = crypto.randomBytes(32);
  const fp = zc.keyFingerprint(key);
  zc._setOsKeyForTest(fp, key);
  const enc = (v) => v4 ? zc.encryptWithSecret(v, secret, { format: 'v2:os', osKey: key }) : zc.encryptWithSecret(v, secret);
  return {
    'oauth:active_provider': enc(provider),
    [`oauth:${provider}:access_token`]: enc('at-' + uid + '-' + 'x'.repeat(32)),
    [`oauth:${provider}:user_info`]: enc(JSON.stringify({ id: uid, user_id: uid, displayName: email, email })),
    zcodejwttoken: enc('jwt-' + uid + '-' + 'y'.repeat(32)),
  };
}

test('ZCode 4.0: zcodeV4 只认 enc:v2:os 凭据，与渠道 flavor 正交', () => {
  const old = { credentials: mkZcodeCreds('zai', '11922143', 'techysy@gmail.com', { v4: false }) };
  const v4 = { credentials: mkZcodeCreds('zai_cn', '33841786516987046', '13194973656@phone.local', { v4: true }) };
  assert.equal(store.zcodeV4(old), false, '3.x 的 enc:v1 凭据不是 4.0');
  assert.equal(store.zcodeV4(v4), true, 'enc:v2:os 是 4.0 凭据指纹');
  assert.equal(store.zcodeV4(null), false);
  assert.equal(store.publicAccount({ provider: 'zcode', token: 'zcode-creds:1', meta: old }).zcodeV4, false);
  assert.equal(store.publicAccount({ provider: 'zcode', token: 'zcode-creds:2', meta: v4 }).zcodeV4, true);
  assert.equal(store.publicAccount({ provider: 'qoder', token: 't', meta: v4 }).zcodeV4, false, '非 ZCode 不下发');
});

test('ZCode 4.0 回归: 同一登录的旧数字 uid 与新 UUID 凭据被判为同一登录（4→6 多账号根因）', () => {
  const secret = zc.defaultSecret(ZHOME);
  // 旧版 #github（10-04 导入）：uid=null，token 用数字身份；新版 i@shiyangyu.com（12-27 导入）：UUID
  const oldAcc = {
    id: 'old', name: '#github', provider: 'zcode', token: 'zcode-creds:11839208', uid: null,
    email: 'i@shiyangyu.com', createdAt: '2026-10-04T12:32:44.201Z',
    meta: { loginProvider: 'zai', credentials: mkZcodeCreds('zai', '11839208', 'i@shiyangyu.com', { v4: false }) },
  };
  const newAcc = {
    id: 'new', name: 'i@shiyangyu.com', provider: 'zcode', token: 'zcode-creds:9b5de166-c54b-469c-8190-ef2787fc8bb4',
    uid: '9b5de166-c54b-469c-8190-ef2787fc8bb4', email: 'i@shiyangyu.com', createdAt: '2026-12-27T16:41:18.107Z',
    meta: { loginProvider: 'zai', credentials: mkZcodeCreds('zai', '9b5de166-c54b-469c-8190-ef2787fc8bb4', 'i@shiyangyu.com', { v4: true }) },
  };
  // 老逻辑确实漏判（钉死根因不是凭空猜测）
  assert.equal(store.findDuplicate([oldAcc], newAcc.provider, newAcc.token, newAcc.uid), undefined);
  assert.equal(zl.isSameZcodeLogin(oldAcc, newAcc, secret), true, '同渠道 + 同 email 必须认成同一登录');

  // 另一条不同渠道 / 不同人绝不能误并
  const other = {
    id: 'other', name: '#google', provider: 'zcode', token: 'zcode-creds:11922143',
    email: 'techysy@gmail.com',
    meta: { loginProvider: 'zai', credentials: mkZcodeCreds('zai', '11922143', 'techysy@gmail.com', { v4: false }) },
  };
  assert.equal(zl.isSameZcodeLogin(oldAcc, other, secret), false);
  const cn = {
    id: 'cn', name: '#131', provider: 'zcode', token: 'zcode-creds:33841786516987046',
    meta: { loginProvider: 'zai_cn', credentials: mkZcodeCreds('zai_cn', '33841786516987046', '13194973656@phone.local', { v4: true }) },
  };
  assert.equal(zl.isSameZcodeLogin(oldAcc, cn, secret), false, 'zai 与 zai_cn 是不同渠道，不跨渠道合并');
});

test('ZCode 4.0 回归: addAccount 身份级去重不新增重复条目，且保留老账号备注名', async () => {
  const accounts = await import('../src/accounts.js');
  const secret = zc.defaultSecret(ZHOME);
  const oldCreds = mkZcodeCreds('zai', '11839208', 'i@shiyangyu.com', { v4: false });
  const newCreds = mkZcodeCreds('zai', '9b5de166-c54b-469c-8190-ef2787fc8bb4', 'i@shiyangyu.com', { v4: true });
  const first = await accounts.addAccount({
    name: '#github', provider: 'zcode', token: 'zcode-creds:11839208', uid: null,
    email: 'i@shiyangyu.com', source: 'local-app',
    meta: { credentials: oldCreds, loginProvider: 'zai', canonicalHash: zc.canonicalHash(oldCreds) },
  }, { trusted: true });
  assert.equal(first.duplicate, false);

  const second = await accounts.addAccount({
    name: 'i@shiyangyu.com', provider: 'zcode', token: 'zcode-creds:9b5de166-c54b-469c-8190-ef2787fc8bb4',
    uid: '9b5de166-c54b-469c-8190-ef2787fc8bb4', email: 'i@shiyangyu.com', source: 'local-app',
    meta: { credentials: newCreds, loginProvider: 'zai', canonicalHash: zc.canonicalHash(newCreds) },
  }, { trusted: true });
  assert.equal(second.duplicate, true, '同一登录二次导入应判重复，绝不多一条');
  assert.equal(second.account.id, first.account.id);
  assert.equal(second.account.name, '#github', '备注名不丢');

  const all = (await import('../src/store.js')).loadAccounts ? await (await import('../src/store.js')).loadAccounts() : [];
  assert.equal(all.filter((a) => a.provider === 'zcode').length, 1);
  assert.equal(zl.isSameZcodeLogin(all[0], { meta: { credentials: newCreds } }, secret), true);
});

test('ZCode 4.0 回归: dedupeZcodeAccounts 把存量重复登录合并成一条且幂等', async () => {
  const accounts = await import('../src/accounts.js');
  const store = await import('../src/store.js');
  const c1 = mkZcodeCreds('zai', '11839208', 'i@shiyangyu.com', { v4: false });
  const c2 = mkZcodeCreds('zai', '9b5de166-c54b-469c-8190-ef2787fc8bb4', 'i@shiyangyu.com', { v4: true });
  await store.withAccounts((list) => {
    // 清掉上一个用例留下的账号，保证只测这两条存量记录
    list.length = 0;
    list.push(
      { id: 'a-old', name: '#github', provider: 'zcode', token: 'zcode-creds:11839208', uid: null, email: 'i@shiyangyu.com', createdAt: '2026-10-04T12:32:44.201Z', lastResult: { status: 'checked-in', at: '2026-12-20T00:00:00Z' }, meta: { credentials: c1, loginProvider: 'zai', canonicalHash: zc.canonicalHash(c1) } },
      { id: 'a-new', name: 'i@shiyangyu.com', provider: 'zcode', token: 'zcode-creds:9b5de166-c54b-469c-8190-ef2787fc8bb4', uid: '9b5de166-c54b-469c-8190-ef2787fc8bb4', email: 'i@shiyangyu.com', createdAt: '2026-12-27T16:41:18.107Z', meta: { credentials: c2, loginProvider: 'zai', canonicalHash: zc.canonicalHash(c2) } },
    );
  });
  const n = await accounts.dedupeZcodeAccounts();
  assert.equal(n, 1, '应合并掉 1 条重复');
  const zs = (await store.loadAccounts()).filter((a) => a.provider === 'zcode');
  assert.equal(zs.length, 1);
  assert.equal(zs[0].id, 'a-old', '保留老记录 id / 备注名 / 领取记录');
  assert.equal(zs[0].name, '#github');
  assert.equal(zs[0].lastResult.status, 'checked-in');
  assert.equal(zs[0].token, 'zcode-creds:9b5de166-c54b-469c-8190-ef2787fc8bb4', '凭据与 uid 更新为最新');
  assert.equal(await accounts.dedupeZcodeAccounts(), 0, '二次运行幂等');
});

test('ZCode 4.0 回归: isLoggedIn 拒绝注销/切号残留的空壳凭据（仅有 identity/linked_bigmodel/project-key-location）', () => {
  assert.equal(zc.isLoggedIn({
    'account-provider:account:bigmodel-individual-coding-plan:identity': 'enc:v2:os:abc:x.y.z',
    'account-provider:account:zai-start-plan:identity': 'enc:v2:os:abc:x.y.z',
    'project-key-location:v2:%5B%22https%3A%2F%2Fbigmodel.cn%22%2C%22bigmodel%22%2C%2233841786516987046%22%5D': 'enc:v2:os:abc:x.y.z',
  }), false, '仅残留 identity / project-key-location 时必须判未登录，杜绝导入无 token 空壳账号');
  assert.equal(zc.isLoggedIn({ 'oauth:linked_bigmodel': 'enc:v2:os:abc:x.y.z' }), false, '仅有 linked_bigmodel 不算已登录');
  assert.equal(zc.isLoggedIn({ 'oauth:zai_cn:access_token': '   ' }), false, '空白 access_token 不算已登录');
  assert.equal(zc.isLoggedIn({ 'oauth:zai_cn:access_token': 'real-token' }), true);
  assert.equal(zc.isLoggedIn({ zcodejwttoken: 'real-jwt' }), true);
});
