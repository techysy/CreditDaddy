import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLoomyCallback } from './loomyWechat.js';

const STATE = '333e1939cc65de2bb9cbcba7e42cbfb86c0e3a09916917f5';
const CODE = '051AbC0123456789';
const base = 'https://loomy.xunfei.cn/oauth/wechat/callback';

test('parses the official WeChat callback URL', () => {
  assert.deepEqual(parseLoomyCallback(`${base}?code=${CODE}&state=${STATE}`), { code: CODE, state: STATE });
});

test('rejects other hosts, paths and protocols', () => {
  assert.throws(() => parseLoomyCallback(`https://evil.example/oauth/wechat/callback?code=${CODE}&state=${STATE}`));
  assert.throws(() => parseLoomyCallback(`https://loomy.xunfei.cn/other?code=${CODE}&state=${STATE}`));
  assert.throws(() => parseLoomyCallback(`http://loomy.xunfei.cn/oauth/wechat/callback?code=${CODE}&state=${STATE}`));
});

test('rejects missing, malformed or duplicated code/state', () => {
  assert.throws(() => parseLoomyCallback(base));
  assert.throws(() => parseLoomyCallback(`${base}?code=${CODE}`));
  assert.throws(() => parseLoomyCallback(`${base}?code=${CODE}&state=short`));
  assert.throws(() => parseLoomyCallback(`${base}?code=${CODE}&state=${STATE}&state=${STATE}`));
  assert.throws(() => parseLoomyCallback('not a url'));
});
