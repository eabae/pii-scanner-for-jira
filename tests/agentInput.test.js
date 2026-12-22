const { describe, it } = require('node:test');
const assert = require('node:assert');
const { normalizeProjectKey, normalizeIssueKey, normalizeAttachmentId } = require('../src/agentInput');

describe('Rovo action input validation', () => {
  it('accepts and normalizes project keys', () => {
    assert.strictEqual(normalizeProjectKey('hr'), 'HR');
    assert.strictEqual(normalizeProjectKey(' SUP_2 '), 'SUP_2');
  });

  it('rejects JQL injection in project keys', () => {
    for (const bad of ['HR" OR project != "X', 'HR OR 1=1', 'HR"', '', '1ABC', 'A-B', null, undefined, {}, 'H R']) {
      assert.strictEqual(normalizeProjectKey(bad), null, `should reject ${JSON.stringify(bad)}`);
    }
  });

  it('accepts issue keys and numeric ids only', () => {
    assert.strictEqual(normalizeIssueKey('hr-12'), 'HR-12');
    assert.strictEqual(normalizeIssueKey(10001), '10001');
    assert.strictEqual(normalizeIssueKey('HR-12/../../myself'), null);
    assert.strictEqual(normalizeIssueKey('HR-0'), null);
  });

  it('accepts numeric attachment ids only', () => {
    assert.strictEqual(normalizeAttachmentId('10042'), '10042');
    assert.strictEqual(normalizeAttachmentId(10042), '10042');
    assert.strictEqual(normalizeAttachmentId('10042?x=1'), null);
    assert.strictEqual(normalizeAttachmentId('abc'), null);
    assert.strictEqual(normalizeAttachmentId(1.5), null);
  });
});
