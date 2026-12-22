const { describe, it, before } = require('node:test');
const assert = require('node:assert');

// 같은 번들을 쓰는 세 화면(이슈 패널·관리·메인)을 컨텍스트로 나누는지
let s;
let lv;
before(async () => {
  s = await import('../static/main/src/screen.mjs');
  lv = await import('../static/main/src/lastView.mjs');
});

const ISSUE = { id: '10042', key: 'TEST-7' };

describe('screenOf', () => {
  it('moduleKey로 화면을 정한다', () => {
    assert.strictEqual(s.screenOf({ moduleKey: 'pii-scanner-panel', extension: { type: 'jira:issuePanel', issue: ISSUE } }), 'panel');
    assert.strictEqual(s.screenOf({ moduleKey: 'pii-scanner-admin', extension: { type: 'jira:adminPage' } }), 'admin');
    assert.strictEqual(s.screenOf({ moduleKey: 'pii-scanner-page', extension: { type: 'jira:globalPage' } }), 'page');
  });

  it('moduleKey가 없으면 extension.type으로 정한다', () => {
    assert.strictEqual(s.screenOf({ extension: { type: 'jira:issuePanel', issue: ISSUE } }), 'panel');
    assert.strictEqual(s.screenOf({ extension: { type: 'jira:adminPage' } }), 'admin');
    assert.strictEqual(s.screenOf({ extension: { type: 'jira:globalPage' } }), 'page');
  });

  it('모르는 화면은 메인 화면으로 그리지만 확실한 화면으로 치지 않는다', () => {
    assert.strictEqual(s.screenOf(null), 'page');
    assert.strictEqual(s.screenOf({ moduleKey: 'other' }), 'page');
    assert.strictEqual(s.knownScreenOf({ moduleKey: 'other' }), null);
    assert.strictEqual(s.knownScreenOf(undefined), null);
  });
});

describe('panelIssueOf', () => {
  it('이슈 패널에서만 이슈 ID를 준다(없으면 key)', () => {
    assert.strictEqual(s.panelIssueOf({ moduleKey: 'pii-scanner-panel', extension: { issue: ISSUE } }), '10042');
    assert.strictEqual(s.panelIssueOf({ extension: { type: 'jira:issuePanel', issue: { key: 'TEST-7' } } }), 'TEST-7');
    assert.strictEqual(s.panelIssueOf({ moduleKey: 'pii-scanner-page', extension: { issue: ISSUE } }), null);
    assert.strictEqual(s.panelIssueOf({ moduleKey: 'pii-scanner-panel', extension: {} }), null);
  });
});

describe('마지막 보기 기억은 메인 화면에서만', () => {
  it('extension.type으로 판단해도 이슈 패널·관리 페이지는 기억하지 않는다', () => {
    assert.strictEqual(lv.siteScope({ extension: { type: 'jira:globalPage' }, cloudId: 'cloud-a' }), 'cloud-a');
    assert.strictEqual(lv.siteScope({ extension: { type: 'jira:issuePanel', issue: ISSUE }, cloudId: 'cloud-a' }), null);
    assert.strictEqual(lv.siteScope({ extension: { type: 'jira:adminPage' }, cloudId: 'cloud-a' }), null);
    // 어느 화면인지 모르면 기억하지 않는다
    assert.strictEqual(lv.siteScope({ cloudId: 'cloud-a' }), null);
  });
});
