const { describe, it, before } = require('node:test');
const assert = require('node:assert');

// 화면 코드(ESM .mjs)를 동적 import로 불러 테스트한다
let v;
before(async () => {
  v = await import('../static/main/src/lastView.mjs');
});

function memStorage() {
  const m = new Map();
  return {
    m,
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, val) => { m.set(k, String(val)); },
    removeItem: k => { m.delete(k); },
  };
}
const throwing = {
  getItem() { throw new Error('SecurityError'); },
  setItem() { throw new Error('QuotaExceeded'); },
  removeItem() { throw new Error('SecurityError'); },
};
const PROJECTS = [{ key: 'TEST', name: 'Test' }, { key: 'HR', name: '인사' }];
const MAIN = { moduleKey: 'pii-scanner-page', cloudId: 'cloud-a', siteUrl: 'https://a.example.net' };

describe('siteScope', () => {
  it('메인 화면에서만 사이트 범위를 준다', () => {
    assert.strictEqual(v.siteScope(MAIN), 'cloud-a');
    assert.strictEqual(v.siteScope({ moduleKey: 'pii-scanner-page', siteUrl: 'https://b.example.net' }), 'https://b.example.net');
    assert.strictEqual(v.siteScope({ ...MAIN, moduleKey: 'pii-scanner-panel' }), null);
    assert.strictEqual(v.siteScope({ ...MAIN, moduleKey: 'pii-scanner-admin' }), null);
    assert.strictEqual(v.siteScope({ moduleKey: 'pii-scanner-page' }), null);
    assert.strictEqual(v.siteScope(null), null);
  });
});

describe('프로젝트 기억', () => {
  it('저장한 key를 목록에 있으면 복원한다', () => {
    const s = memStorage();
    assert.ok(v.saveProject('cloud-a', 'TEST', s));
    assert.deepStrictEqual([...s.m.values()], ['TEST']); // 값은 key 하나뿐
    assert.strictEqual(v.restoreProject('cloud-a', PROJECTS, s), 'TEST');
  });
  it('사이트별로 나뉜다', () => {
    const s = memStorage();
    v.saveProject('cloud-a', 'TEST', s);
    assert.strictEqual(v.restoreProject('cloud-b', PROJECTS, s), '');
    v.saveProject('cloud-b', 'HR', s);
    assert.strictEqual(v.restoreProject('cloud-a', PROJECTS, s), 'TEST');
    assert.strictEqual(v.restoreProject('cloud-b', PROJECTS, s), 'HR');
  });
  it('목록에 없으면(권한 없음·삭제됨) 저장값을 지우고 빈 선택', () => {
    const s = memStorage();
    v.saveProject('cloud-a', 'GONE', s);
    assert.strictEqual(v.restoreProject('cloud-a', PROJECTS, s), '');
    assert.strictEqual(s.m.size, 0);
  });
  it('빈 값으로 저장하면 지운다', () => {
    const s = memStorage();
    v.saveProject('cloud-a', 'TEST', s);
    v.saveProject('cloud-a', '', s);
    assert.strictEqual(s.m.size, 0);
  });
  it('형식이 맞지 않는 값은 저장·복원하지 않는다', () => {
    const s = memStorage();
    assert.strictEqual(v.saveProject('cloud-a', '900101-1234567', s), false);
    assert.strictEqual(s.m.size, 0);
  });
  it('범위가 없으면(이슈 패널·관리 페이지) 아무것도 하지 않는다', () => {
    const s = memStorage();
    assert.strictEqual(v.saveProject(null, 'TEST', s), false);
    assert.strictEqual(v.restoreProject(null, PROJECTS, s), '');
    assert.strictEqual(s.m.size, 0);
  });
  it('localStorage 예외는 삼킨다', () => {
    assert.strictEqual(v.saveProject('cloud-a', 'TEST', throwing), false);
    assert.strictEqual(v.restoreProject('cloud-a', PROJECTS, throwing), '');
    assert.strictEqual(v.restoreTab('cloud-a', throwing), null);
    assert.strictEqual(v.saveTab('cloud-a', 'audit', throwing), false);
  });
  it('브라우저 밖(window 없음)에서도 예외 없이 빈 값', () => {
    assert.strictEqual(v.restoreProject('cloud-a', PROJECTS), '');
    assert.strictEqual(v.saveProject('cloud-a', 'TEST'), false);
  });
});

describe('탭 기억', () => {
  it('files·audit만 저장·복원한다', () => {
    const s = memStorage();
    assert.strictEqual(v.restoreTab('cloud-a', s), null);
    v.saveTab('cloud-a', 'audit', s);
    assert.strictEqual(v.restoreTab('cloud-a', s), 'audit');
    assert.strictEqual(v.saveTab('cloud-a', 'other', s), false);
    s.m.set([...s.m.keys()][0], 'bogus');
    assert.strictEqual(v.restoreTab('cloud-a', s), null);
  });
});
