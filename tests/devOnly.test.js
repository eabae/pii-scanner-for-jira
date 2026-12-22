const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { isDevelopmentEnv, demoDevOnlyError } = require('../src/devOnly');

// 데모 데이터 리졸버는 Forge development 환경에서만 동작한다 (결정 44)
describe('isDevelopmentEnv', () => {
  it('environmentType이 DEVELOPMENT일 때만 true', () => {
    assert.strictEqual(isDevelopmentEnv({ environmentType: 'DEVELOPMENT' }), true);
  });

  it('STAGING·PRODUCTION은 false', () => {
    assert.strictEqual(isDevelopmentEnv({ environmentType: 'STAGING' }), false);
    assert.strictEqual(isDevelopmentEnv({ environmentType: 'PRODUCTION' }), false);
  });

  it('값이 없거나 모르는 값이면 false', () => {
    for (const ctx of [undefined, null, {}, { environmentType: null }, { environmentType: '' }, { environmentType: 'development' }, 'DEVELOPMENT', 42]) {
      assert.strictEqual(isDevelopmentEnv(ctx), false, JSON.stringify(ctx));
    }
  });

  it('읽다가 예외가 나도 false (던지지 않는다)', () => {
    const ctx = {};
    Object.defineProperty(ctx, 'environmentType', { get() { throw new Error('boom'); } });
    assert.strictEqual(isDevelopmentEnv(ctx), false);
  });
});

describe('demoDevOnlyError', () => {
  it('development면 null (진행)', () => {
    assert.strictEqual(demoDevOnlyError({ environmentType: 'DEVELOPMENT' }), null);
  });

  it('그 밖이면 demo_dev_only 오류', () => {
    for (const ctx of [{ environmentType: 'PRODUCTION' }, { environmentType: 'STAGING' }, undefined]) {
      assert.deepStrictEqual(demoDevOnlyError(ctx), { ok: false, code: 'demo_dev_only' });
    }
  });

  it('demo_dev_only 문장이 en/ko에 있다', () => {
    for (const lang of ['en', 'ko']) {
      const msgs = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'static/main/src', `${lang}.json`), 'utf8'));
      assert.ok(msgs.errors?.demo_dev_only, `${lang}.json errors.demo_dev_only`);
    }
  });

  it('데모 리졸버 세 개가 모두 판별을 거친다', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src/index.js'), 'utf8');
    for (const key of ['getDemoStatus', 'createDemoData', 'removeDemoData']) {
      const start = src.indexOf(`resolver.define('${key}'`);
      assert.ok(start >= 0, key);
      const next = src.indexOf('resolver.define(', start + 1);
      const body = src.slice(start, next < 0 ? undefined : next);
      assert.match(body, /demoDevOnlyError\(context\)/, key);
    }
  });
});
