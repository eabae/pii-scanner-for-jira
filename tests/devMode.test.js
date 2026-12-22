const { describe, it, before } = require('node:test');
const assert = require('node:assert');

// 스캔 로그·build 번호는 Forge development 환경에서만 보인다 (결정 32)
let d;
before(async () => {
  d = await import('../static/main/src/devMode.mjs');
});

describe('isDevelopmentContext', () => {
  it('environmentType이 DEVELOPMENT일 때만 true', () => {
    assert.strictEqual(d.isDevelopmentContext({ environmentType: 'DEVELOPMENT' }), true);
  });

  it('STAGING·PRODUCTION은 false', () => {
    assert.strictEqual(d.isDevelopmentContext({ environmentType: 'STAGING' }), false);
    assert.strictEqual(d.isDevelopmentContext({ environmentType: 'PRODUCTION' }), false);
  });

  it('값이 없거나 모르는 값이면 false', () => {
    for (const ctx of [undefined, null, {}, { environmentType: null }, { environmentType: '' }, { environmentType: 'development' }, 'DEVELOPMENT', 42]) {
      assert.strictEqual(d.isDevelopmentContext(ctx), false, JSON.stringify(ctx));
    }
  });

  it('읽다가 예외가 나도 false (던지지 않는다)', () => {
    const ctx = {};
    Object.defineProperty(ctx, 'environmentType', { get() { throw new Error('boom'); } });
    assert.strictEqual(d.isDevelopmentContext(ctx), false);
  });
});
